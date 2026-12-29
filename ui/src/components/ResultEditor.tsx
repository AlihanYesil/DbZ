// Sorgu sonucunu tablo sekmesindeki gibi düzenleme: hücre, yeni satır, silme, kaydetme.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createLookup } from '../lib/lookup'
import { Loader2, Plus, RotateCcw, Save, Trash2, X } from 'lucide-react'
import { CellValue, ConnectionProfile, DataChangesResult, DbObjectInfo, QueryResult, SchemaInfo, TableStructure } from '../types/db'
import { rpc } from '../lib/rpc'
import { dbQuery } from '../lib/dbQuery'
import { valueProblem } from '../lib/values'
import { Name, parseEditableSelect } from '../lib/editableQuery'
import { DataGrid, deleteRows, RowRef } from './DataGrid'
import { L } from '../i18n'

export interface EditTarget {
  database: string
  schema: string
  table: string
  structure: TableStructure
  pkCols: string[]
  /** sonuç sütunları, tablodaki gerçek adlarıyla */
  columns: QueryResult['columns']
}

export type TargetState = { target: EditTarget } | { reason: string }

/** Sorgunun hangi tabloya yazılabileceğini bulur; bulunamazsa nedenini söyler. */
export async function findEditTarget(conn: ConnectionProfile, database: string, sql: string, result: QueryResult): Promise<TargetState> {
  const source = parseEditableSelect(sql)
  if (!source) return { reason: L('Salt okunur: yalnızca tek tablodan, takma ad ve hesaplama olmadan okuyan sorgular düzenlenebilir.') }
  const e = conn.engine
  // PostgreSQL tırnaksız adları küçük harfe çevirir; diğerleri büyük/küçük harfe bakmaz
  const matches = (actual: string, typed: Name) =>
    e === 'postgres' ? actual === (typed.quoted ? typed.value : typed.value.toLowerCase()) : actual.toLowerCase() === typed.value.toLowerCase()
  const base = { connectionId: conn.id, database }

  let schema: Name | null = source.schema
  if (!schema) {
    const current =
      e === 'mssql' ? 'SELECT SCHEMA_NAME()' : e === 'postgres' ? 'SELECT current_schema()' : e === 'mysql' ? 'SELECT DATABASE()' : null
    schema = { value: current ? String((await dbQuery(conn.id, database, current))[0]?.[0] ?? '') : 'main', quoted: true }
  }
  const wanted = schema
  const found = (await rpc<SchemaInfo[]>('schema.schemas', base)).find((s) => matches(s.name, wanted))
  const object =
    found && (await rpc<DbObjectInfo[]>('schema.objects', { ...base, schema: found.name })).find((o) => matches(o.name, source.table))
  if (!found || !object || object.kind !== 'table') return { reason: L('Salt okunur: kaynak bir tablo değil (view ya da bulunamayan nesne).') }

  const structure = await rpc<TableStructure>('schema.tableStructure', { ...base, schema: found.name, table: object.name })
  const pkCols = structure.columns.filter((c) => c.isPrimaryKey).map((c) => c.name)
  if (!pkCols.length) return { reason: L('Salt okunur: {0} tablosunda birincil anahtar yok.', object.name) }

  const columns: QueryResult['columns'] = []
  for (const c of result.columns) {
    const same = structure.columns.filter((s) => s.name === c.name)
    const real = same.length ? same : structure.columns.filter((s) => s.name.toLowerCase() === c.name.toLowerCase())
    if (real.length !== 1 || columns.some((x) => x.name === real[0].name)) return { reason: L('Salt okunur: "{0}" sütunu tabloya bağlanamadı.', c.name) }
    columns.push({ ...c, name: real[0].name })
  }
  const missing = pkCols.filter((k) => !columns.some((c) => c.name === k))
  if (missing.length) return { reason: L('Salt okunur: düzenlemek için sorguya birincil anahtarı ekleyin ({0}).', missing.join(', ')) }
  return { target: { database, schema: found.name, table: object.name, structure, pkCols, columns } }
}

export interface Pending {
  updates: Record<number, Record<string, CellValue>>
  deletes: Set<number>
  inserts: Array<Record<string, CellValue>>
}

export const emptyPending = (): Pending => ({ updates: {}, deletes: new Set(), inserts: [] })

export const pendingCount = (p: Pending) =>
  Object.values(p.updates).reduce((s, o) => s + Object.keys(o).length, 0) + p.deletes.size + p.inserts.length

export function ResultEditor({
  connection,
  target,
  result,
  pending,
  onChange,
  onSaved,
  searchQuery,
  onToast,
}: {
  connection: ConnectionProfile
  target: EditTarget
  result: QueryResult
  pending: Pending
  onChange: (update: (p: Pending) => Pending) => void
  onSaved: () => Promise<void>
  searchQuery: string
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}) {
  const [selected, setSelected] = useState<{ row: number; isInsert: boolean } | null>(null)
  const [selectedRows, setSelectedRows] = useState<RowRef[]>([])
  const [focusTrigger, setFocusTrigger] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [previewSql, setPreviewSql] = useState<string | null>(null)
  const count = pendingCount(pending)
  const rootRef = useRef<HTMLDivElement>(null)
  const lookup = useMemo(() => createLookup(connection, target.database), [connection, target.database])

  const meta = useMemo(
    () => target.columns.map((c) => target.structure.columns.find((s) => s.name === c.name)!),
    [target]
  )

  const original = (row: number, column: string) => result.rows[row]?.[target.columns.findIndex((c) => c.name === column)] ?? null

  const editCell = (row: number, column: string, value: CellValue) =>
    onChange((p) => {
      const updates = { ...p.updates }
      const values = { ...(updates[row] ?? {}) }
      if (original(row, column) === value) delete values[column]
      else values[column] = value
      if (Object.keys(values).length) updates[row] = values
      else delete updates[row]
      return { ...p, updates }
    })

  const addRow = () => {
    onChange((p) => ({ ...p, inserts: [...p.inserts, {}] }))
    setFocusTrigger((n) => n + 1)
  }

  const toggleDelete = (row: number) =>
    onChange((p) => {
      const deletes = new Set(p.deletes)
      if (!deletes.delete(row)) deletes.add(row)
      return { ...p, deletes }
    })

  const removeInsert = (index: number) => onChange((p) => ({ ...p, inserts: p.inserts.filter((_, i) => i !== index) }))

  const save = useCallback(
    async (previewOnly: boolean) => {
      if (!count || saving) return
      const rowKeys = (row: number) => Object.fromEntries(target.pkCols.map((k) => [k, original(row, k)]))
      const updates = Object.entries(pending.updates).filter(([i]) => !pending.deletes.has(Number(i)))
      const rows = [
        ...updates.map(([i, values]) => ({ label: L('Satır {0}', Number(i) + 1), values })),
        ...pending.inserts.map((values, i) => ({ label: L('Yeni satır {0}', i + 1), values })),
      ]
      for (const { label, values } of rows) {
        for (const [name, value] of Object.entries(values)) {
          const column = target.structure.columns.find((c) => c.name === name)
          const problem = column && valueProblem(column, value)
          if (problem) return setError(`${label}, ${name} (${column.dataType}): ${problem}`)
        }
      }
      setError(null)
      setSaving(true)
      try {
        const payload = {
          connectionId: connection.id,
          database: target.database,
          schema: target.schema,
          table: target.table,
          inserts: pending.inserts,
          updates: updates.map(([i, values]) => ({ keys: rowKeys(Number(i)), values })),
          deletes: [...pending.deletes].map(rowKeys),
        }
        const res = await rpc<DataChangesResult>('table.applyChanges', { ...payload, previewOnly })
        if (previewOnly) return setPreviewSql(res.previewSql ?? '')
        if (!res.ok) return setError(res.error ?? L('Bilinmeyen hata'))
        onToast('success', L('Değişiklikler kaydedildi'), L('{0} eklendi, {1} güncellendi, {2} silindi', payload.inserts.length, payload.updates.length, payload.deletes.length))
        await onSaved()
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setSaving(false)
      }
    },
    [connection.id, target, result, pending, count, saving, onSaved, onToast]
  )

  const discard = () => {
    onChange(() => emptyPending())
    setError(null)
  }

  // Ctrl+S: bekleyen değişiklikleri kaydet. Esc: geri al (açık hücre / pencere yoksa).
  const keys = useRef({ save, discard, count, previewSql })
  keys.current = { save, discard, count, previewSql }
  useEffect(() => {
    let blocked = false
    const before = (e: KeyboardEvent) => {
      if (!rootRef.current?.offsetParent) return
      const target = e.target as HTMLElement
      if (e.key === 'Escape') {
        blocked = e.repeat || keys.current.previewSql !== null || Boolean(target.closest?.('input, textarea, select, .cm-content')) || Boolean(document.querySelector('.fixed.inset-0'))
        setPreviewSql(null)
      }
      const isSave = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's'
      if (!isSave || e.repeat || !keys.current.count || target.closest?.('.cm-content')) return
      e.preventDefault()
      // açık hücre düzenlemesi önce tamamlanır
      ;(document.activeElement as HTMLElement | null)?.blur()
      setTimeout(() => void keys.current.save(false), 0)
    }
    const after = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || blocked || e.defaultPrevented || !rootRef.current?.offsetParent || !keys.current.count) return
      keys.current.discard()
      onToast('info', L('Bekleyen değişiklikler geri alındı'))
    }
    window.addEventListener('keydown', before, true)
    window.addEventListener('keydown', after)
    return () => {
      window.removeEventListener('keydown', before, true)
      window.removeEventListener('keydown', after)
    }
  }, [onToast])

  return (
    <div ref={rootRef} className="flex flex-col h-full overflow-hidden" data-pending-changes={count || undefined}>
      <div className="flex items-center gap-1.5 px-3 py-1 border-b shrink-0 text-[11.5px]" style={{ borderColor: 'var(--border)', background: 'var(--bg-chrome)' }}>
        <Button onClick={addRow} icon={<Plus size={12} />}>{L('Yeni satır')}</Button>
        <Button
          disabled={!selected && selectedRows.length < 2}
          onClick={() =>
            selectedRows.length > 1
              ? deleteRows(selectedRows, pending.deletes, toggleDelete, removeInsert)
              : selected && (selected.isInsert ? removeInsert(selected.row) : toggleDelete(selected.row))
          }
          icon={<Trash2 size={12} />}
        >
          {L('Satırı sil')}
        </Button>
        <span className="font-mono-sql truncate" style={{ color: 'var(--text-dim)' }}>{target.schema}.{target.table}</span>
        {count > 0 && (
          <div className="ml-auto flex items-center gap-1.5">
            <span style={{ color: 'var(--warn)' }}>{count} {L('bekleyen değişiklik')}</span>
            <Button onClick={() => void save(true)} disabled={saving} icon={null}>SQL</Button>
            <Button onClick={discard} disabled={saving} icon={<RotateCcw size={12} />}>{L('Geri al')}</Button>
            <button type="button" onClick={() => void save(false)} disabled={saving} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold text-white disabled:opacity-50" style={{ background: 'var(--accent-solid)' }}>
              {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />} {L('Kaydet')}
            </button>
          </div>
        )}
      </div>
      {error && (
        <div className="flex items-start gap-2 px-3 py-1.5 text-[12px] shrink-0" style={{ background: 'var(--err-soft)', color: 'var(--err)' }}>
          <span className="flex-1 select-text break-words">{error}</span>
          <button type="button" title={L('Kapat')} onClick={() => setError(null)}><X size={13} /></button>
        </div>
      )}
      <div className="flex-1 min-h-0">
        <DataGrid
          columns={target.columns}
          rows={result.rows}
          tableColumnsMeta={meta}
          engine={connection.engine}
          schema={target.schema}
          table={target.table}
          editable
          pendingUpdates={pending.updates}
          pendingDeletes={pending.deletes}
          pendingInserts={pending.inserts}
          onEditCell={editCell}
          onEditInsertCell={(i, column, value) => onChange((p) => ({ ...p, inserts: p.inserts.map((row, x) => (x === i ? { ...row, [column]: value } : row)) }))}
          onRevertCell={(row, column) => editCell(row, column, original(row, column))}
          onRevertInsertCell={(i, column) =>
            onChange((p) => ({ ...p, inserts: p.inserts.map((row, x) => (x === i ? Object.fromEntries(Object.entries(row).filter(([k]) => k !== column)) : row)) }))
          }
          onToggleDeleteRow={toggleDelete}
          lookup={lookup}
          onDeleteInsertRow={removeInsert}
          onSelectedRowChange={setSelected}
          onSelectedRowsChange={setSelectedRows}
          focusNewRowTrigger={focusTrigger}
          onAddRow={addRow}
          onAppendRows={(rows) => onChange((p) => ({ ...p, inserts: [...p.inserts, ...rows] }))}
          onCopyToast={(m) => onToast('success', m)}
          searchQuery={searchQuery}
        />
      </div>
      {previewSql !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.72)' }} onClick={() => setPreviewSql(null)}>
          <pre className="w-full max-w-[640px] max-h-[60vh] overflow-auto rounded-2xl p-4 text-[12px] font-mono-sql select-text whitespace-pre-wrap" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }} onClick={(e) => e.stopPropagation()}>
            {previewSql}
          </pre>
        </div>
      )}
    </div>
  )
}

function Button({ children, onClick, disabled, icon }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; icon: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40" style={{ color: 'var(--text-secondary)' }}>
      {icon} {children}
    </button>
  )
}
