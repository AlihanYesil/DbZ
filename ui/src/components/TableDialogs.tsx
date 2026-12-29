// Tablo tasarımcısı, yetkiler ve veri üretme pencereleri.
import React, { useEffect, useState } from 'react'
import { Loader2, Plus, Trash2, X } from 'lucide-react'
import { TableRef } from '../lib/tableOps'
import { alterSql, applySql, createSql, describeTable, toDesign, DesignColumn, TYPE_HINTS } from '../lib/tableDesign'
import { applyGrants, generateRows, grantSql, listGrants, prepareGeneration, GenColumn, GenMode, Grantee, PRIVILEGES } from '../lib/tableExtras'
import { Table } from '../lib/transfer'
import { L, locale } from '../i18n'

interface Common {
  table: TableRef
  onClose: () => void
  onDone: (message: string) => void | Promise<void>
}

const INPUT = 'w-full px-2 py-1 rounded-lg outline-none border focus:border-[var(--accent)] disabled:opacity-40'
const INPUT_STYLE = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }

function Shell({ title, width, busy, error, onClose, children, footer }: { title: string; width: number; busy: boolean; error: string; onClose: () => void; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}>
      <div className="w-full max-h-full flex flex-col rounded-2xl animate-pop overflow-hidden text-[12px]" style={{ maxWidth: width, background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}>
        <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <h3 className="text-[14px] font-semibold">{title}</h3>
          <button type="button" onClick={onClose} disabled={busy} title={L('Kapat')} className="p-1 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-35">
            <X size={15} />
          </button>
        </div>
        <div className="p-4 space-y-3 overflow-auto">
          {children}
          {error && <div className="break-words select-text whitespace-pre-wrap" style={{ color: 'var(--err)' }}>{error}</div>}
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t" style={{ borderColor: 'var(--border)' }}>{footer}</div>
      </div>
    </div>
  )
}

function Button({ children, onClick, disabled, primary, danger }: { children: React.ReactNode; onClick: () => void; disabled?: boolean; primary?: boolean; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg disabled:opacity-40 ${primary || danger ? 'font-semibold text-white' : 'hover:bg-[var(--bg-hover)]'}`}
      style={{ background: danger ? 'var(--err)' : primary ? 'var(--accent-solid)' : undefined }}
    >
      {children}
    </button>
  )
}

/** Uygulanacak SQL'i gösterip onay ister. */
function Confirm({ table, statements }: { table: TableRef; statements: string[] }) {
  return (
    <div className="rounded-xl p-3 space-y-2" style={{ background: 'var(--err-soft)' }}>
      <div className="font-semibold" style={{ color: 'var(--err)' }}>
        {L('Emin misin? Aşağıdaki SQL')} {table.conn.name} › {table.database} {L('üzerinde çalıştırılacak.')}
      </div>
      <pre className="max-h-[180px] overflow-auto select-text whitespace-pre-wrap font-mono text-[11.5px]">{statements.join(';\n')};</pre>
    </div>
  )
}

/* ───────────── Tasarımcı ───────────── */

const blank = (): DesignColumn => ({ original: null, name: '', type: '', nullable: true, primary: false, auto: false, defaultValue: '', locked: false })

export function TableDesigner({ table, isNew, onClose, onDone }: Common & { isNew: boolean }) {
  const engine = table.conn.engine
  const [name, setName] = useState('')
  const [before, setBefore] = useState<Table | null>(null)
  const [columns, setColumns] = useState<DesignColumn[] | null>(
    isNew ? [{ ...blank(), name: 'id', type: TYPE_HINTS[engine]?.[0] ?? '', nullable: false, primary: true, auto: true }] : null
  )
  const [statements, setStatements] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (isNew) return
    let current = true
    describeTable(table)
      .then((t) => {
        if (!current) return
        setBefore(t)
        setColumns(toDesign(t, engine))
      })
      .catch((e) => current && setError((e as Error).message))
    return () => {
      current = false
    }
  }, [table, engine, isNew])

  // tasarım değişince eski onay geçersiz
  useEffect(() => setStatements(null), [columns, name])

  const change = (i: number, patch: Partial<DesignColumn>) => setColumns((prev) => prev!.map((c, x) => (x === i ? { ...c, ...patch } : c)))

  const act = async (work: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const prepare = () =>
    act(async () => {
      if (isNew && !name.trim()) throw new Error(L('Tablo adı yazın.'))
      const sql = isNew ? createSql({ ...table, name: name.trim() }, columns!) : await alterSql(table, before!, columns!)
      if (!sql.length) throw new Error(L('Değişiklik yok.'))
      setStatements(sql)
    })

  const apply = () =>
    act(async () => {
      await applySql(table, statements!)
      await onDone(isNew ? L('{0} oluşturuldu', name.trim()) : L('{0} güncellendi', table.name))
      onClose()
    })

  return (
    <Shell
      title={isNew ? L('Yeni tablo: {0}', table.schema) : L('Tasarla: {0}.{1}', table.schema, table.name)}
      width={860}
      busy={busy}
      error={error}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>{L('Vazgeç')}</Button>
          {statements ? (
            <Button danger onClick={apply} disabled={busy}>
              {busy && <Loader2 size={13} className="animate-spin" />} {L('Evet, uygula')}
            </Button>
          ) : (
            <Button primary onClick={prepare} disabled={busy || !columns}>{L('Kaydet')}</Button>
          )}
        </>
      }
    >
      {isNew && <input aria-label={L('Tablo adı')} placeholder={L('Tablo adı')} value={name} onChange={(e) => setName(e.target.value)} className={INPUT} style={INPUT_STYLE} />}
      {!columns && !error && <Loader2 size={18} className="animate-spin" style={{ color: 'var(--accent)' }} />}
      {columns && (
        <>
          <datalist id="dbz-types">
            {TYPE_HINTS[engine]?.map((t) => <option key={t} value={t} />)}
          </datalist>
          <table className="w-full">
            {/* uzun tablolarda kaydırırken başlıklar görünür kalır */}
            <thead className="sticky -top-4 z-10" style={{ background: 'var(--bg-surface)' }}>
              <tr className="text-left align-bottom" style={{ color: 'var(--text-muted)' }}>
                <th className="pb-1">{L('Sütun')}</th>
                <th className="pb-1">{L('Tip')}</th>
                <th className="pb-1 text-center">{L('Boş olabilir')}</th>
                <th className="pb-1 text-center">{L('Birincil')}</th>
                <th className="pb-1 text-center">{L('Otomatik')}</th>
                <th className="pb-1" title={L('Yeni satırda bu sütuna değer verilmezse yazılır. Mevcut satırlar değişmez.\nÖrnek: 0, N\'Aktif\', getdate()')}>
                  {L('Varsayılan değer')}
                  <div className="font-normal text-[11px]">{L('Yeni satırda boş bırakılırsa yazılır')}</div>
                </th>
                <th />
              </tr>
            </thead>
            <tbody>
              {columns.map((c, i) => (
                <tr key={i}>
                  <td className="pr-1.5 py-0.5"><input aria-label={L('Sütun adı {0}', i + 1)} value={c.name} onChange={(e) => change(i, { name: e.target.value })} className={INPUT} style={INPUT_STYLE} /></td>
                  <td className="pr-1.5"><input aria-label={L('Tip {0}', i + 1)} list="dbz-types" value={c.type} disabled={c.locked} onChange={(e) => change(i, { type: e.target.value })} className={INPUT} style={INPUT_STYLE} /></td>
                  <td className="text-center"><input type="checkbox" aria-label={L('Boş {0}', i + 1)} checked={c.nullable && !c.primary} disabled={c.locked || c.primary} onChange={(e) => change(i, { nullable: e.target.checked })} /></td>
                  <td className="text-center"><input type="checkbox" aria-label={L('Birincil {0}', i + 1)} checked={c.primary} disabled={c.locked} onChange={(e) => change(i, { primary: e.target.checked, nullable: e.target.checked ? false : c.nullable })} /></td>
                  {/* mevcut sütunda otomatik artan sonradan değiştirilemez */}
                  <td className="text-center"><input type="checkbox" aria-label={L('Otomatik {0}', i + 1)} checked={c.auto} disabled={c.original !== null} onChange={(e) => change(i, { auto: e.target.checked })} /></td>
                  <td className="pr-1.5"><input aria-label={L('Varsayılan {0}', i + 1)} value={c.defaultValue} disabled={c.locked || c.auto} onChange={(e) => change(i, { defaultValue: e.target.value })} className={INPUT} style={INPUT_STYLE} /></td>
                  <td>
                    <button type="button" title={L('Sütunu kaldır')} onClick={() => setColumns(columns.filter((_, x) => x !== i))} className="p-1 rounded-lg hover:bg-[var(--bg-hover)]">
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Button onClick={() => setColumns([...columns, blank()])}><Plus size={13} /> {L('Sütun ekle')}</Button>
          {statements && <Confirm table={table} statements={statements} />}
          {!isNew && <div style={{ color: 'var(--text-muted)' }}>{L('Silinen sütunun verisi geri gelmez.')}</div>}
        </>
      )}
    </Shell>
  )
}

/* ───────────── Yetkiler ───────────── */

export function PrivilegesModal({ table, onClose, onDone }: Common) {
  const [users, setUsers] = useState<Grantee[] | null>(null)
  const [edits, setEdits] = useState<Record<string, string[]>>({})
  const [statements, setStatements] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    listGrants(table)
      .then((u) => current && setUsers(u))
      .catch((e) => current && setError((e as Error).message))
    return () => {
      current = false
    }
  }, [table])

  const toggle = (user: Grantee, privilege: string, on: boolean) => {
    const now = edits[user.key] ?? user.granted
    setEdits({ ...edits, [user.key]: on ? [...now, privilege] : now.filter((p) => p !== privilege) })
    setStatements(null)
    setError('')
  }

  const prepare = () => {
    const sql = grantSql(table, users!, edits)
    if (sql.length) setStatements(sql)
    else setError(L('Değişiklik yok.'))
  }

  const apply = async () => {
    setBusy(true)
    setError('')
    try {
      await applyGrants(table, statements!)
      await onDone(L('Yetkiler güncellendi'))
      onClose()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <Shell
      title={L('Yetkiler: {0}.{1}', table.schema, table.name)}
      width={620}
      busy={busy}
      error={error}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>{L('Vazgeç')}</Button>
          {statements ? (
            <Button danger onClick={apply} disabled={busy}>{L('Evet, uygula')}</Button>
          ) : (
            <Button primary onClick={prepare} disabled={!users}>{L('Kaydet')}</Button>
          )}
        </>
      }
    >
      {!users && !error && <Loader2 size={18} className="animate-spin" style={{ color: 'var(--accent)' }} />}
      {users && (
        <>
          <div style={{ color: 'var(--text-muted)' }}>{L('Yalnızca bu tabloya doğrudan verilen yetkiler gösterilir; rol ya da veritabanı üzerinden gelenler burada işaretli değildir.')}</div>
          {users.length === 0 && <div>{L('Yetki verilecek kullanıcı yok.')}</div>}
          <table className="w-full">
            <thead>
              <tr style={{ color: 'var(--text-muted)' }}>
                <th className="text-left pb-1">{L('Kullanıcı / rol')}</th>
                {PRIVILEGES.map((p) => <th key={p} className="pb-1">{p}</th>)}
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.key}>
                  <td className="py-0.5">{u.label}</td>
                  {PRIVILEGES.map((p) => (
                    <td key={p} className="text-center">
                      <input type="checkbox" aria-label={`${u.label} ${p}`} checked={(edits[u.key] ?? u.granted).includes(p)} disabled={busy} onChange={(e) => toggle(u, p, e.target.checked)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {statements && <Confirm table={table} statements={statements} />}
        </>
      )}
    </Shell>
  )
}

/* ───────────── Veri üretme ───────────── */

const MODES: [GenMode, string][] = [['random', L('Rastgele')], ['fixed', L('Sabit değer')], ['null', 'NULL'], ['default', L('Boş geç')]]
const MAX_ROWS = 100_000

export function DataGenModal({ table, onClose, onDone }: Common) {
  const [columns, setColumns] = useState<GenColumn[] | null>(null)
  const [count, setCount] = useState('100')
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(0)
  const [error, setError] = useState('')

  useEffect(() => {
    let current = true
    prepareGeneration(table)
      .then((r) => current && setColumns(r.columns))
      .catch((e) => current && setError((e as Error).message))
    return () => {
      current = false
    }
  }, [table])

  const n = Number(count)
  const valid = Number.isInteger(n) && n > 0 && n <= MAX_ROWS
  const change = (i: number, patch: Partial<GenColumn>) => {
    setColumns((prev) => prev!.map((c, x) => (x === i ? { ...c, ...patch } : c)))
    setAsking(false)
  }

  const apply = async () => {
    setBusy(true)
    setError('')
    let written = 0
    try {
      await generateRows(table, columns!, n, (d) => setDone((written = d)))
      await onDone(L('{0} satır eklendi', n.toLocaleString(locale)))
      onClose()
    } catch (e) {
      setError(`${written ? L('{0} satır eklendi, sonrası eklenemedi. ', written) : ''}${(e as Error).message}`)
      setBusy(false)
      setAsking(false)
    }
  }

  return (
    <Shell
      title={L('Veri üret: {0}.{1}', table.schema, table.name)}
      width={680}
      busy={busy}
      error={error}
      onClose={onClose}
      footer={
        <>
          {busy && <span>{done} / {n}</span>}
          <Button onClick={onClose} disabled={busy}>{L('Vazgeç')}</Button>
          {asking ? (
            <Button danger onClick={apply} disabled={busy}>
              {busy && <Loader2 size={13} className="animate-spin" />} {L('Evet, ekle')}
            </Button>
          ) : (
            <Button primary onClick={() => setAsking(true)} disabled={!columns || !valid}>{L('Üret')}</Button>
          )}
        </>
      }
    >
      <label className="flex items-center gap-2">
        {L('Satır sayısı')}
        <input aria-label={L('Satır sayısı')} type="number" min={1} max={MAX_ROWS} value={count} disabled={busy} onChange={(e) => { setCount(e.target.value); setAsking(false) }} className={`${INPUT} !w-32`} style={INPUT_STYLE} />
      </label>
      {!columns && !error && <Loader2 size={18} className="animate-spin" style={{ color: 'var(--accent)' }} />}
      {columns?.map((g, i) => (
        <div key={g.column.name} className="grid grid-cols-[1fr_130px_1fr] items-center gap-2">
          <span className="truncate" title={g.column.type}>{g.column.name} <span style={{ color: 'var(--text-muted)' }}>{g.column.type}</span></span>
          <select aria-label={L('Üretim {0}', g.column.name)} value={g.mode} disabled={busy} onChange={(e) => change(i, { mode: e.target.value as GenMode })} className={INPUT} style={INPUT_STYLE}>
            {MODES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
          {g.mode === 'fixed' ? (
            <input aria-label={L('Değer {0}', g.column.name)} value={g.value} disabled={busy} onChange={(e) => change(i, { value: e.target.value })} className={INPUT} style={INPUT_STYLE} />
          ) : (
            <span style={{ color: 'var(--text-muted)' }}>{g.note}</span>
          )}
        </div>
      ))}
      {asking && (
        <div className="rounded-xl p-3 font-semibold" style={{ background: 'var(--err-soft)', color: 'var(--err)' }}>
          {L('Emin misin?')} {table.conn.name} › {table.database} › {table.schema}.{table.name} {L('tablosuna')} {n.toLocaleString(locale)} {L('test satırı eklenecek.')}
        </div>
      )}
    </Shell>
  )
}
