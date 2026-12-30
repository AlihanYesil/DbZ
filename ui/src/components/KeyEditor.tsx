// Yapı sekmesindeki indeks ve yabancı anahtar listeleri: ekle / sil.
import React, { useEffect, useState } from 'react'
import { Loader2, Plus, Trash2, X } from 'lucide-react'
import { ConnectionProfile, DbObjectInfo, SchemaInfo, TableStructure } from '../types/db'
import { rpc } from '../lib/rpc'
import { dbQuery } from '../lib/dbQuery'
import {
  addForeignKeySql,
  createIndexSql,
  dropForeignKeySql,
  dropIndexSql,
  fkActions,
  KeyTable,
  uniqueConstraintQuery,
} from '../lib/keyOps'
import { L } from '../i18n'

interface Props {
  connection: ConnectionProfile
  database: string
  structure: TableStructure
  editable: boolean
  onChanged: () => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

type Dialog =
  | { kind: 'index' }
  | { kind: 'fk' }
  | { kind: 'drop'; title: string; sql: string }
  | null

const INPUT = 'w-full px-2 py-1 rounded-lg outline-none border focus:border-[var(--accent)] text-[12px]'
const INPUT_STYLE = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }

export function KeyEditor({ connection, database, structure, editable, onChanged, onToast }: Props) {
  const [dialog, setDialog] = useState<Dialog>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const target: KeyTable = { engine: connection.engine, schema: structure.schema, table: structure.table }
  const fkSupported = connection.engine !== 'sqlite'

  const open = (next: Dialog) => {
    setError('')
    setDialog(next)
  }

  const apply = async (sql: string, message: string) => {
    setBusy(true)
    setError('')
    try {
      await dbQuery(connection.id, database, sql)
      setDialog(null)
      onToast('success', message)
      onChanged()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const askDropIndex = async (name: string) => {
    try {
      const check = uniqueConstraintQuery(target, name)
      const isConstraint = check ? (await dbQuery(connection.id, database, check)).length > 0 : false
      open({ kind: 'drop', title: L('"{0}" indeksi silinsin mi?', name), sql: dropIndexSql(target, name, isConstraint) })
    } catch (e) {
      onToast('error', L('İndeks silinemiyor'), (e as Error).message)
    }
  }

  // Çok sütunlu anahtar sütun başına bir satır gelir
  const foreignKeys = [...new Set(structure.foreignKeys.map((f) => f.name))].map((name) => {
    const parts = structure.foreignKeys.filter((f) => f.name === name)
    return {
      ...parts[0],
      from: [...new Set(parts.map((p) => p.fromColumn))].join(', '),
      to: [...new Set(parts.map((p) => p.toColumn))].join(', '),
    }
  })

  return (
    <>
      <Card title={L('İndeksler')} count={structure.indexes.length} onAdd={editable ? () => open({ kind: 'index' }) : undefined} addLabel={L('İndeks Ekle')}>
        {structure.indexes.map((idx) => (
          <Row
            key={idx.name}
            name={idx.name}
            columns={idx.columns.join(', ')}
            detail={[idx.isPrimary ? 'PRIMARY' : idx.isUnique ? 'UNIQUE' : '', idx.type].filter(Boolean).join(' · ')}
            // birincil anahtar tasarımcıdan; SQLite'ın kendi indeksleri silinemez
            onDrop={editable && !idx.isPrimary && !idx.name.startsWith('sqlite_autoindex') ? () => askDropIndex(idx.name) : undefined}
          />
        ))}
      </Card>

      <Card
        title={L('Yabancı Anahtarlar')}
        count={foreignKeys.length}
        onAdd={editable && fkSupported ? () => open({ kind: 'fk' }) : undefined}
        addLabel={L('Yabancı Anahtar Ekle')}
        note={editable && !fkSupported ? L('SQLite, var olan tabloda yabancı anahtar eklemeye / silmeye izin vermez.') : undefined}
      >
        {foreignKeys.map((f) => (
          <Row
            key={f.name}
            name={f.name}
            columns={`${f.from} → ${f.toSchema}.${f.toTable} (${f.to})`}
            detail={[f.onDelete && f.onDelete !== 'NO ACTION' ? L('silinince {0}', f.onDelete) : '', f.onUpdate && f.onUpdate !== 'NO ACTION' ? L('güncellenince {0}', f.onUpdate) : ''].filter(Boolean).join(' · ')}
            onDrop={editable && fkSupported ? () => open({ kind: 'drop', title: L('"{0}" yabancı anahtarı silinsin mi?', f.name), sql: dropForeignKeySql(target, f.name) }) : undefined}
          />
        ))}
      </Card>

      {dialog?.kind === 'drop' && (
        <Shell title={dialog.title} busy={busy} error={error} onClose={() => setDialog(null)} okLabel={L('Evet, sil')} danger onOk={() => apply(dialog.sql, L('Silindi'))}>
          <Sql text={dialog.sql} />
        </Shell>
      )}
      {dialog?.kind === 'index' && (
        <IndexDialog target={target} structure={structure} busy={busy} error={error} onClose={() => setDialog(null)} onApply={(sql) => apply(sql, L('İndeks eklendi'))} />
      )}
      {dialog?.kind === 'fk' && (
        <ForeignKeyDialog connection={connection} database={database} target={target} structure={structure} busy={busy} error={error} onClose={() => setDialog(null)} onApply={(sql) => apply(sql, L('Yabancı anahtar eklendi'))} />
      )}
    </>
  )
}

interface DialogProps {
  target: KeyTable
  structure: TableStructure
  busy: boolean
  error: string
  onClose: () => void
  onApply: (sql: string) => void
}

const autoName = (prefix: string, parts: string[]) => [prefix, ...parts].join('_').slice(0, 60)

function IndexDialog({ target, structure, busy, error, onClose, onApply }: DialogProps) {
  const [name, setName] = useState('')
  const [unique, setUnique] = useState(false)
  const [columns, setColumns] = useState<string[]>([])
  const finalName = name.trim() || autoName(unique ? 'UX' : 'IX', [target.table, ...columns])
  const sql = columns.length ? createIndexSql(target, finalName, columns, unique) : ''

  return (
    <Shell title={L('İndeks Ekle')} busy={busy} error={error} onClose={onClose} okLabel={L('Ekle')} disabled={!sql} onOk={() => onApply(sql)}>
      <input aria-label={L('İndeks adı')} placeholder={columns.length ? finalName : L('İndeks adı (boş: otomatik)')} value={name} onChange={(e) => setName(e.target.value)} className={INPUT} style={INPUT_STYLE} />
      <label className="flex items-center gap-2 cursor-pointer">
        <input type="checkbox" checked={unique} onChange={(e) => setUnique(e.target.checked)} /> {L('Benzersiz (UNIQUE)')}
      </label>
      <Picker label={L('Sütunlar (işaretleme sırası indeks sırasıdır)')} options={structure.columns.map((c) => c.name)} value={columns} onChange={setColumns} />
      {sql && <Sql text={sql} />}
    </Shell>
  )
}

function ForeignKeyDialog({ connection, database, target, structure, busy, error, onClose, onApply }: DialogProps & { connection: ConnectionProfile; database: string }) {
  const [name, setName] = useState('')
  const [columns, setColumns] = useState<string[]>([])
  const [tables, setTables] = useState<DbObjectInfo[]>([])
  const [ref, setRef] = useState('')
  const [refStructure, setRefStructure] = useState<TableStructure | null>(null)
  const [refColumns, setRefColumns] = useState<string[]>([])
  const [onDelete, setOnDelete] = useState('NO ACTION')
  const [onUpdate, setOnUpdate] = useState('NO ACTION')
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    let stale = false
    const base = { connectionId: connection.id, database }
    ;(async () => {
      const schemas = await rpc<SchemaInfo[]>('schema.schemas', base)
      const objects = await Promise.all(schemas.map((s) => rpc<DbObjectInfo[]>('schema.objects', { ...base, schema: s.name })))
      if (!stale) setTables(objects.flat().filter((o) => o.kind === 'table'))
    })().catch((e) => !stale && setLoadError((e as Error).message))
    return () => {
      stale = true
    }
  }, [connection.id, database])

  const refTable = tables[Number(ref)] && ref !== '' ? tables[Number(ref)] : null

  useEffect(() => {
    setRefStructure(null)
    setRefColumns([])
    if (!refTable) return
    let stale = false
    rpc<TableStructure>('schema.tableStructure', { connectionId: connection.id, database, schema: refTable.schema, table: refTable.name })
      .then((s) => {
        if (stale) return
        setRefStructure(s)
        setRefColumns(s.columns.filter((c) => c.isPrimaryKey).map((c) => c.name))
      })
      .catch((e) => !stale && setLoadError((e as Error).message))
    return () => {
      stale = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref])

  const finalName = name.trim() || autoName('FK', [target.table, ...columns])
  const complete = refTable && columns.length > 0 && columns.length === refColumns.length
  const sql = complete
    ? addForeignKeySql(target, { name: finalName, columns, refSchema: refTable.schema, refTable: refTable.name, refColumns, onDelete, onUpdate })
    : ''
  const actions = fkActions(connection.engine)

  return (
    <Shell title={L('Yabancı Anahtar Ekle')} busy={busy} error={error || loadError} onClose={onClose} okLabel={L('Ekle')} disabled={!sql} onOk={() => onApply(sql)}>
      <input aria-label={L('Anahtar adı')} placeholder={columns.length ? finalName : L('Ad (boş: otomatik)')} value={name} onChange={(e) => setName(e.target.value)} className={INPUT} style={INPUT_STYLE} />
      <Picker label={L('Bu tablonun sütunları')} options={structure.columns.map((c) => c.name)} value={columns} onChange={setColumns} />
      <select aria-label={L('Bağlanılan tablo')} value={ref} onChange={(e) => setRef(e.target.value)} className={INPUT} style={INPUT_STYLE}>
        <option value="">{L('Bağlanılan tablo…')}</option>
        {tables.map((t, i) => <option key={`${t.schema}.${t.name}`} value={i}>{t.schema}.{t.name}</option>)}
      </select>
      {refStructure && <Picker label={L('Bağlanılan sütunlar (aynı sırayla)')} options={refStructure.columns.map((c) => c.name)} value={refColumns} onChange={setRefColumns} />}
      <div className="grid grid-cols-2 gap-2">
        <label>{L('Silinince')}
          <select value={onDelete} onChange={(e) => setOnDelete(e.target.value)} className={INPUT} style={INPUT_STYLE}>{actions.map((a) => <option key={a}>{a}</option>)}</select>
        </label>
        <label>{L('Güncellenince')}
          <select value={onUpdate} onChange={(e) => setOnUpdate(e.target.value)} className={INPUT} style={INPUT_STYLE}>{actions.map((a) => <option key={a}>{a}</option>)}</select>
        </label>
      </div>
      {refTable && columns.length !== refColumns.length && <div style={{ color: 'var(--warn)' }}>{L('İki tarafta aynı sayıda sütun seçin.')}</div>}
      {sql && <Sql text={sql} />}
    </Shell>
  )
}

function Picker({ label, options, value, onChange }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div>
      <div className="mb-1" style={{ color: 'var(--text-muted)' }}>{label}</div>
      <div className="max-h-32 overflow-auto rounded-lg border p-1.5" style={{ borderColor: 'var(--border-strong)' }}>
        {options.map((o) => {
          const at = value.indexOf(o)
          return (
            <label key={o} className="flex items-center gap-2 px-1 py-0.5 cursor-pointer font-mono-sql">
              <input type="checkbox" aria-label={`${label}: ${o}`} checked={at >= 0} onChange={() => onChange(at >= 0 ? value.filter((v) => v !== o) : [...value, o])} />
              {o}
              {at >= 0 && value.length > 1 && <span style={{ color: 'var(--accent)' }}>{at + 1}</span>}
            </label>
          )
        })}
      </div>
    </div>
  )
}

function Sql({ text }: { text: string }) {
  return (
    <pre className="whitespace-pre-wrap break-all rounded-lg p-2 font-mono-sql text-[11px]" style={{ background: 'var(--bg-editor)', color: 'var(--text-secondary)' }}>{text}</pre>
  )
}

function Shell(props: { title: string; busy: boolean; error: string; okLabel: string; disabled?: boolean; danger?: boolean; onOk: () => void; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}>
      <div role="dialog" aria-label={props.title} className="w-full max-w-[520px] max-h-full flex flex-col rounded-2xl animate-pop overflow-hidden text-[12px]" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}>
        <div className="flex items-center justify-between gap-3 px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <span className="text-[14px] font-semibold">{props.title}</span>
          <button type="button" onClick={props.onClose} disabled={props.busy} title={L('Kapat')} className="p-1 rounded-lg hover:bg-[var(--bg-hover)]"><X size={15} /></button>
        </div>
        <div className="p-4 space-y-3 overflow-auto">
          {props.children}
          {props.error && <div className="rounded-lg p-2" style={{ background: 'var(--err-soft)', color: 'var(--err)' }}>{props.error}</div>}
        </div>
        <div className="flex justify-end gap-2 px-4 py-3 border-t" style={{ borderColor: 'var(--border)' }}>
          <button type="button" onClick={props.onClose} disabled={props.busy} className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)]">{L('Vazgeç')}</button>
          <button type="button" onClick={props.onOk} disabled={props.busy || props.disabled} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold text-white disabled:opacity-40" style={{ background: props.danger ? 'var(--err)' : 'var(--accent-solid)' }}>
            {props.busy && <Loader2 size={13} className="animate-spin" />} {props.okLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

function Card({ title, count, onAdd, addLabel, note, children }: { title: string; count: number; onAdd?: () => void; addLabel: string; note?: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border overflow-hidden" style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)' }}>
      <div className="flex items-center gap-2 px-3.5 py-2 border-b" style={{ borderColor: 'var(--border)', background: 'var(--bg-sidebar)' }}>
        <span className="text-[12.5px] font-semibold">{title}</span>
        <span className="text-[11px] px-2 py-0.5 rounded-full tabular-nums" style={{ background: 'var(--bg-hover)', color: 'var(--text-muted)' }}>{count}</span>
        {onAdd && (
          <button type="button" onClick={onAdd} className="ml-auto inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11.5px] hover:bg-[var(--bg-hover)]" style={{ color: 'var(--accent)' }}>
            <Plus size={12} /> {addLabel}
          </button>
        )}
      </div>
      {note && <div className="px-3.5 py-2 text-[11.5px]" style={{ color: 'var(--text-dim)' }}>{note}</div>}
      <div className="text-[12px]">{children}</div>
    </div>
  )
}

function Row({ name, columns, detail, onDrop }: { name: string; columns: string; detail: string; onDrop?: () => void }) {
  return (
    <div className="grid grid-cols-[1fr_1.4fr_1fr_28px] items-center gap-2 px-3.5 py-2 border-b last:border-b-0 hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)' }}>
      <span className="font-mono-sql font-medium truncate" title={name}>{name}</span>
      <span className="font-mono-sql truncate" style={{ color: 'var(--val-date)' }} title={columns}>{columns}</span>
      <span className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }} title={detail}>{detail}</span>
      {onDrop ? (
        <button type="button" onClick={onDrop} title={L('Sil: {0}', name)} className="p-1 rounded-lg hover:bg-[var(--err-soft)]" style={{ color: 'var(--err)' }}><Trash2 size={13} /></button>
      ) : <span />}
    </div>
  )
}
