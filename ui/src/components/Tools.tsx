// Araç pencereleri: sunucu izleme, arama, SQL yedeği, eşitleme, otomasyon.
import React, { useEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw, X } from 'lucide-react'
import { CellValue, ConnectionProfile, DatabaseInfo, DbObjectInfo, SchemaInfo } from '../types/db'
import { rpc } from '../lib/rpc'
import { dbQuery } from '../lib/dbQuery'
import { killSql, searchable, searchWhere, sessionsSql, SearchColumn } from '../lib/tools'
import { dumpDatabaseSql } from '../lib/dump'
import { dataDiff, structureDiff, SyncResult, SyncSide } from '../lib/sync'
import { describeTable } from '../lib/tableDesign'
import { listObjects } from '../lib/transfer'
import { saveBinary } from '../lib/saveFile'
import { fullTools, quoteIdent } from '../lib/utils'
import { explainMonitorError } from '../lib/performance'
import { PerformancePanel } from './PerformancePanel'
import { L } from '../i18n'

export type ToolKind = 'monitor' | 'search' | 'dump' | 'sync' | 'jobs'

interface Props {
  tool: ToolKind
  connections: ConnectionProfile[]
  initial: { connectionId: string; database: string; schema: string } | null
  onClose: () => void
  onOpenQuery: (conn: ConnectionProfile, database: string, sql: string) => void
}

const FIELD = 'px-2 py-1 rounded-lg border text-[12px] outline-none focus:border-[var(--accent)] disabled:opacity-50'
const STYLE = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }
const BUTTON = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold text-white disabled:opacity-40'
const primary = { background: 'var(--accent-solid)' }

const TITLES: Record<ToolKind, string> = {
  monitor: L('Sunucu İzleme'),
  search: L('Veritabanında Ara'),
  dump: L('SQL Yedeği'),
  sync: L('Eşitleme'),
  jobs: L('Otomasyon'),
}

export function ToolModal({ tool, onClose, ...rest }: Props) {
  const [busy, setBusy] = useState(false)
  const Body = { monitor: Monitor, search: Search, dump: Dump, sync: Sync, jobs: Jobs }[tool]
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}>
      <div role="dialog" aria-label={TITLES[tool]} className="w-full max-w-[900px] h-[620px] max-h-full flex flex-col rounded-2xl animate-pop overflow-hidden text-[12px]" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}>
        <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <span className="text-[14px] font-semibold">{TITLES[tool]}</span>
          <button type="button" onClick={onClose} disabled={busy} title={L('Kapat')} className="p-1 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-35"><X size={15} /></button>
        </div>
        <div className="flex-1 flex flex-col gap-3 p-4 overflow-auto">
          <Body {...rest} onClose={onClose} busy={busy} setBusy={setBusy} />
        </div>
      </div>
    </div>
  )
}

type BodyProps = Omit<Props, 'tool'> & { busy: boolean; setBusy: (b: boolean) => void }

const ErrorBox = ({ text }: { text: string }) =>
  text ? <div className="rounded-lg p-2 break-words whitespace-pre-line" style={{ background: 'var(--err-soft)', color: 'var(--err)' }}>{text}</div> : null

/** Bağlantı + veritabanı (+ şema) seçimi. */
function useTarget(connections: ConnectionProfile[], initial: Props['initial'], filter: (c: ConnectionProfile) => boolean) {
  const usable = connections.filter(filter)
  const [connectionId, setConnectionId] = useState(() => (usable.some((c) => c.id === initial?.connectionId) ? initial!.connectionId : usable[0]?.id ?? ''))
  const [database, setDatabase] = useState(initial?.connectionId === connectionId ? initial?.database ?? '' : '')
  const [schema, setSchema] = useState(initial?.connectionId === connectionId ? initial?.schema ?? '' : '')
  const [databases, setDatabases] = useState<string[]>([])
  const [schemas, setSchemas] = useState<string[]>([])
  const [error, setError] = useState('')
  const conn = usable.find((c) => c.id === connectionId) ?? null

  useEffect(() => {
    setDatabases([])
    setError('')
    if (!connectionId) return
    let stale = false
    rpc<DatabaseInfo[]>('schema.databases', { connectionId })
      .then((list) => {
        if (stale) return
        const names = list.map((d) => d.name)
        setDatabases(names)
        setDatabase((d) => (names.includes(d) ? d : names.includes(conn?.database ?? '') ? conn!.database : names[0] ?? ''))
      })
      .catch((e) => !stale && setError((e as Error).message))
    return () => {
      stale = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId])

  useEffect(() => {
    setSchemas([])
    if (!connectionId || !databases.includes(database)) return
    let stale = false
    rpc<SchemaInfo[]>('schema.schemas', { connectionId, database })
      .then((list) => {
        if (stale) return
        const names = list.map((s) => s.name)
        setSchemas(names)
        setSchema((s) => (names.includes(s) ? s : names.find((n) => n === 'dbo' || n === 'public') ?? names[0] ?? ''))
      })
      .catch((e) => !stale && setError((e as Error).message))
    return () => {
      stale = true
    }
  }, [connectionId, database, databases])

  const picker = (label: string, withSchema: boolean) => (
    <div className="flex items-center gap-2 flex-wrap">
      {label && <span className="w-14 font-semibold">{label}</span>}
      <select aria-label={L('{0} bağlantı', label)} value={connectionId} onChange={(e) => { setConnectionId(e.target.value); setDatabase(''); setSchema('') }} className={FIELD} style={STYLE}>
        {usable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      <select aria-label={L('{0} veritabanı', label)} value={database} onChange={(e) => setDatabase(e.target.value)} className={FIELD} style={STYLE}>
        {databases.map((d) => <option key={d}>{d}</option>)}
      </select>
      {withSchema && (
        <select aria-label={L('{0} şema', label)} value={schema} onChange={(e) => setSchema(e.target.value)} className={FIELD} style={STYLE}>
          {schemas.map((s) => <option key={s}>{s}</option>)}
        </select>
      )}
      {error && <span style={{ color: 'var(--err)' }}>{error}</span>}
    </div>
  )
  const ready = Boolean(conn && databases.includes(database))
  return { conn, database, schema, ready, picker }
}

const sql = (c: ConnectionProfile) => fullTools(c.engine)

function Grid({ head, rows, action }: { head: string[]; rows: CellValue[][]; action?: (row: CellValue[]) => React.ReactNode }) {
  return (
    <div className="flex-1 min-h-0 overflow-auto rounded-lg border" style={{ borderColor: 'var(--border)' }}>
      <table className="w-full text-left border-collapse">
        <thead className="sticky top-0" style={{ background: 'var(--bg-sidebar)' }}>
          <tr>{head.map((h) => <th key={h} className="px-2 py-1.5">{h}</th>)}{action && <th />}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t" style={{ borderColor: 'var(--border)' }}>
              {head.map((_, c) => <td key={c} className="px-2 py-1 font-mono-sql max-w-[260px] truncate" title={String(r[c] ?? '')}>{String(r[c] ?? '')}</td>)}
              {action && <td className="px-2 py-1 text-right whitespace-nowrap">{action(r)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Monitor({ connections, initial, onOpenQuery, onClose }: BodyProps) {
  const usable = connections.filter((c) => sql(c) && c.engine !== 'sqlite')
  const [id, setId] = useState(() => (usable.some((c) => c.id === initial?.connectionId) ? initial!.connectionId : usable[0]?.id ?? ''))
  const [rows, setRows] = useState<CellValue[][]>([])
  const [error, setError] = useState('')
  const [auto, setAuto] = useState(false)
  const [asking, setAsking] = useState<CellValue>(null)
  const [view, setView] = useState<'sessions' | 'performance'>('sessions')
  const conn = usable.find((c) => c.id === id)

  const load = async () => {
    if (!conn) return
    try {
      setRows(await dbQuery(conn.id, conn.database, sessionsSql(conn.engine), 1000))
      setError('')
    } catch (e) {
      setError(explainMonitorError((e as Error).message))
    }
  }

  useEffect(() => {
    setRows([])
    if (view !== 'sessions') return
    void load()
    if (!auto) return
    const timer = setInterval(() => void load(), 3000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, auto, view])

  const kill = async (session: CellValue) => {
    setAsking(null)
    try {
      await dbQuery(conn!.id, conn!.database, killSql(conn!.engine, session))
      await load()
    } catch (e) {
      setError((e as Error).message)
    }
  }

  if (!usable.length) return <div>{L('SQL Server, PostgreSQL ya da MySQL bağlantısı gerekir.')}</div>
  return (
    <>
      <div className="flex items-center gap-3">
        <select aria-label={L('İzlenecek bağlantı')} value={id} onChange={(e) => setId(e.target.value)} className={FIELD} style={STYLE}>
          {usable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <div role="tablist" className="flex rounded-lg border p-0.5" style={{ borderColor: 'var(--border)' }}>
          {([['sessions', L('Oturumlar')], ['performance', L('Performans')]] as const).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={view === key} onClick={() => setView(key)} className="px-2.5 py-1 rounded-md font-medium" style={{ background: view === key ? 'var(--bg-active)' : undefined, color: view === key ? 'var(--accent)' : undefined }}>{label}</button>
          ))}
        </div>
        {view === 'sessions' && (
          <>
            <button type="button" onClick={() => void load()} className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]" title={L('Yenile')}><RefreshCw size={13} /></button>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> {L('3 saniyede bir yenile')}</label>
            <span style={{ color: 'var(--text-muted)' }}>{rows.length} {L('oturum')}</span>
          </>
        )}
      </div>
      {view === 'performance' && conn && (
        <PerformancePanel
          key={conn.id}
          conn={conn}
          onOpenQuery={(database, text) => {
            onOpenQuery(conn, database, text)
            onClose()
          }}
        />
      )}
      {view === 'sessions' && <ErrorBox text={error} />}
      {view === 'sessions' && <Grid
        head={['No', L('Kullanıcı'), L('Veritabanı'), L('Durum'), L('İstemci'), L('Sorgu')]}
        rows={rows}
        action={(r) =>
          asking === r[0] ? (
            <button type="button" onClick={() => void kill(r[0])} className="font-semibold" style={{ color: 'var(--err)' }}>{L('Emin misin? Sonlandır')}</button>
          ) : (
            <button type="button" onClick={() => setAsking(r[0])} style={{ color: 'var(--err)' }}>{L('Sonlandır')}</button>
          )
        }
      />}
    </>
  )
}

function Search({ connections, initial, onOpenQuery, onClose, busy, setBusy }: BodyProps) {
  const target = useTarget(connections, initial, sql)
  const [term, setTerm] = useState('')
  const [allTypes, setAllTypes] = useState(false)
  const [found, setFound] = useState<{ schema: string; table: string; count: number; where: string }[]>([])
  const [status, setStatus] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const stop = useRef(false)
  useEffect(() => () => { stop.current = true }, [])

  const run = async () => {
    const { conn, database } = target
    if (!conn || !term) return
    setBusy(true)
    stop.current = false
    setFound([])
    setErrors([])
    try {
      const all = await listObjects({ connectionId: conn.id, database, engine: conn.engine })
      const tables = all.filter((o: DbObjectInfo) => o.kind === 'table')
      for (const [i, t] of tables.entries()) {
        if (stop.current) break
        setStatus(`${i + 1} / ${tables.length}: ${t.name}`)
        try {
          const info = await describeTable({ conn, database, schema: t.schema, name: t.name })
          const columns: SearchColumn[] = searchable(info.columns.map((c) => ({ name: c.name, type: c.type })), allTypes)
          if (!columns.length) continue
          const where = searchWhere(conn.engine, columns, term)
          const full = `${quoteIdent(t.schema, conn.engine)}.${quoteIdent(t.name, conn.engine)}`
          const count = Number((await dbQuery(conn.id, database, `SELECT COUNT(*) FROM ${full} WHERE ${where}`))[0]?.[0])
          if (count) setFound((f) => [...f, { schema: t.schema, table: t.name, count, where: `SELECT * FROM ${full}\nWHERE ${where};` }])
        } catch (e) {
          setErrors((list) => [...list, `${t.name}: ${(e as Error).message}`])
        }
      }
      setStatus(stop.current ? L('Durduruldu.') : L('{0} tablo tarandı.', tables.length))
    } catch (e) {
      setErrors([(e as Error).message])
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {target.picker('', false)}
      <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); void run() }}>
        <input aria-label={L('Aranan metin')} autoFocus value={term} onChange={(e) => setTerm(e.target.value)} placeholder={L('Aranacak değer')} className={`${FIELD} flex-1`} style={STYLE} />
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={allTypes} onChange={(e) => setAllTypes(e.target.checked)} /> {L('Sayı ve tarihlerde de ara')}</label>
        {busy ? (
          <button type="button" onClick={() => (stop.current = true)} className={BUTTON} style={{ background: 'var(--err)' }}>{L('Durdur')}</button>
        ) : (
          <button type="submit" disabled={!term || !target.ready} className={BUTTON} style={primary}>{L('Ara')}</button>
        )}
      </form>
      <div style={{ color: 'var(--text-muted)' }}>{status}</div>
      <Grid
        head={[L('Şema'), L('Tablo'), L('Bulunan satır')]}
        rows={found.map((f) => [f.schema, f.table, f.count])}
        action={(r) => (
          <button type="button" style={{ color: 'var(--accent)' }} onClick={() => { const hit = found.find((f) => f.schema === r[0] && f.table === r[1])!; onOpenQuery(target.conn!, target.database, hit.where); onClose() }}>
            {L('Sorguda aç')}
          </button>
        )}
      />
      <ErrorBox text={errors.slice(0, 5).join(' • ')} />
    </>
  )
}

function Dump({ connections, initial, busy, setBusy }: BodyProps) {
  const target = useTarget(connections, initial, sql)
  const [withData, setWithData] = useState(true)
  const [status, setStatus] = useState('')
  const [warnings, setWarnings] = useState<string[]>([])
  const [error, setError] = useState('')

  const run = async () => {
    setBusy(true)
    setError('')
    setWarnings([])
    try {
      const name = `${target.database.split(/[\\/]/).pop()}-${new Date().toISOString().slice(0, 10)}.sql`
      const saved = await saveBinary(name, 'SQL', '.sql', async () => {
        const result = await dumpDatabaseSql(target.conn!, target.database, withData, setStatus)
        setWarnings(result.warnings)
        return new TextEncoder().encode(result.sql)
      })
      setStatus(saved ? L('Kaydedildi: {0}', saved) : '')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {target.picker('', false)}
      <label className="flex items-center gap-1.5"><input type="checkbox" checked={withData} onChange={(e) => setWithData(e.target.checked)} /> {L('Verileri de al')}</label>
      <div style={{ color: 'var(--text-muted)' }}>
        {L('Geri yüklemek için boş bir veritabanına sağ tıklayıp “SQL Dosyası Çalıştır” deyin. Yedek bellekte hazırlanır; çok büyük veritabanları için sunucunun kendi yedek aracını kullanın.')}
      </div>
      <div><button type="button" disabled={busy || !target.ready} onClick={() => void run()} className={BUTTON} style={primary}>{busy && <Loader2 size={13} className="animate-spin" />} {L('Yedek al')}</button></div>
      <div>{status}</div>
      <ErrorBox text={error} />
      {warnings.map((w) => <div key={w} style={{ color: 'var(--warn)' }}>{w}</div>)}
    </>
  )
}

function Sync({ connections, initial, busy, setBusy }: BodyProps) {
  const source = useTarget(connections, initial, sql)
  const target = useTarget(connections, initial, (c) => c.engine === source.conn?.engine)
  const [mode, setMode] = useState<'structure' | 'data'>('structure')
  const [extras, setExtras] = useState(false)
  const [withObjects, setWithObjects] = useState(true)
  const [tables, setTables] = useState<string[]>([])
  const [table, setTable] = useState('')
  const [result, setResult] = useState<SyncResult | null>(null)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [asking, setAsking] = useState(false)

  // seçim değişirse eski betik geçersiz
  useEffect(() => {
    setResult(null)
    setAsking(false)
    setStatus('')
  }, [source.conn?.id, source.database, source.schema, target.conn?.id, target.database, target.schema, mode, extras, table, withObjects])

  useEffect(() => {
    setTables([])
    if (mode !== 'data' || !source.ready || !source.schema) return
    let stale = false
    listObjects({ connectionId: source.conn!.id, database: source.database, engine: source.conn!.engine })
      .then((all) => {
        if (stale) return
        const names = all.filter((o) => o.kind === 'table' && o.schema === source.schema).map((o) => o.name)
        setTables(names)
        setTable((t) => (names.includes(t) ? t : names[0] ?? ''))
      })
      .catch((e) => !stale && setError((e as Error).message))
    return () => {
      stale = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, source.ready, source.conn?.id, source.database, source.schema])

  const side = (t: typeof source): SyncSide => ({ conn: t.conn!, database: t.database, schema: t.schema })
  const same = source.conn?.id === target.conn?.id && source.database === target.database && source.schema === target.schema

  const compare = async () => {
    setBusy(true)
    setError('')
    setResult(null)
    try {
      setResult(mode === 'structure' ? await structureDiff(side(source), side(target), extras, setStatus, withObjects) : await dataDiff(side(source), side(target), table, extras))
      setStatus('')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const apply = async () => {
    setBusy(true)
    setError('')
    setAsking(false)
    let done = 0
    try {
      for (const statement of result!.statements) {
        setStatus(`${done + 1} / ${result!.statements.length}`)
        await dbQuery(target.conn!.id, target.database, statement)
        done++
      }
      setStatus(L('{0} komut çalıştırıldı.', done))
      setResult(null)
    } catch (e) {
      setError(L('{0} komut çalıştı, sonraki hata verdi: {1}', done, (e as Error).message))
      setResult(null)
    } finally {
      setBusy(false)
    }
  }

  // yordam gövdelerinin içinde ';' vardır; SQL Server'da her tanım ayrı toplu iştir
  const separator = target.conn?.engine === 'mssql' ? '\nGO\n' : '\n\n'
  const script = result?.statements.map((s) => `${s.replace(/;\s*$/, '')};`).join(withObjects && mode === 'structure' ? separator : '\n') ?? ''

  return (
    <>
      {source.picker(L('Kaynak'), true)}
      {target.picker(L('Hedef'), true)}
      <div className="flex items-center gap-3 flex-wrap">
        <label className="flex items-center gap-1.5"><input type="radio" checked={mode === 'structure'} onChange={() => setMode('structure')} /> {L('Yapı')}</label>
        <label className="flex items-center gap-1.5"><input type="radio" checked={mode === 'data'} onChange={() => setMode('data')} /> {L('Veri')}</label>
        {mode === 'data' && (
          <select aria-label={L('Eşitlenecek tablo')} value={table} onChange={(e) => setTable(e.target.value)} className={FIELD} style={STYLE}>
            {tables.map((t) => <option key={t}>{t}</option>)}
          </select>
        )}
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={extras} onChange={(e) => setExtras(e.target.checked)} />
          {mode === 'structure' ? (withObjects ? L('Hedefteki fazla tablo, sütun ve nesneleri sil') : L('Hedefteki fazla tablo ve sütunları sil')) : L('Hedefteki fazla satırları sil')}
        </label>
        {mode === 'structure' && (
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={withObjects} onChange={(e) => setWithObjects(e.target.checked)} />
            {L('View, fonksiyon ve trigger\'lar')}
          </label>
        )}
        <button type="button" disabled={busy || same || !source.ready || !target.ready} onClick={() => void compare()} className={BUTTON} style={primary}>{busy && <Loader2 size={13} className="animate-spin" />} {L('Karşılaştır')}</button>
      </div>
      {same && <div style={{ color: 'var(--warn)' }}>{L('Kaynak ve hedef aynı.')}</div>}
      <div style={{ color: 'var(--text-muted)' }}>{status}</div>
      <ErrorBox text={error} />
      {result && (
        <>
          {result.notes.map((n) => <div key={n} style={{ color: 'var(--text-secondary)' }}>{n}</div>)}
          <textarea aria-label={L('Eşitleme betiği')} readOnly value={script || L('Fark yok.')} className="flex-1 min-h-[140px] rounded-lg border p-2 font-mono-sql text-[11px]" style={STYLE} />
          {result.statements.length > 0 && (
            <div>
              {asking ? (
                <button type="button" onClick={() => void apply()} className={BUTTON} style={{ background: 'var(--err)' }}>{L('Emin misin?')} {target.database} {L('üzerinde çalıştır')}</button>
              ) : (
                <button type="button" onClick={() => setAsking(true)} className={BUTTON} style={primary}>{L('Hedefte çalıştır (')}{result.statements.length} {L('komut)')}</button>
              )}
            </div>
          )}
        </>
      )}
    </>
  )
}

interface Job {
  id: string
  name: string
  kind: 'query' | 'backup'
  connectionId: string
  database: string
  sql: string
  folder: string
  schedule: '' | 'hourly' | 'daily' | 'weekly'
  time: string
}

const EMPTY: Job = { id: '', name: '', kind: 'query', connectionId: '', database: '', sql: '', folder: '', schedule: '', time: '03:00' }

function Jobs({ connections, initial, busy, setBusy }: BodyProps) {
  const usable = connections.filter(sql)
  const [jobs, setJobs] = useState<Job[]>([])
  const [job, setJob] = useState<Job>({ ...EMPTY, connectionId: initial?.connectionId || usable[0]?.id || '', database: initial?.database ?? '' })
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const conn = usable.find((c) => c.id === job.connectionId)
  const patch = (p: Partial<Job>) => setJob((j) => ({ ...j, ...p }))

  const act = async (work: () => Promise<string>) => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      setMessage(await work())
      setJobs(await rpc<Job[]>('jobs.list'))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void act(async () => '')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const save = () =>
    act(async () => {
      const saved = await rpc<Job>('jobs.save', { ...job })
      setJob(saved)
      return saved.schedule ? L('Kaydedildi ve sistemin zamanlayıcısına eklendi.') : L('Kaydedildi (zamanlanmadı).')
    })

  const run = () =>
    act(async () => {
      const saved = await rpc<Job>('jobs.save', { ...job })
      setJob(saved)
      return (await rpc<{ message: string }>('jobs.run', { id: saved.id })).message
    })

  return (
    <div className="flex gap-4 min-h-0 flex-1">
      <div className="w-52 shrink-0 space-y-1 overflow-auto">
        <button type="button" onClick={() => setJob({ ...EMPTY, connectionId: usable[0]?.id ?? '' })} className="w-full text-left px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)]" style={{ color: 'var(--accent)' }}>{L('+ Yeni iş')}</button>
        {jobs.map((j) => (
          <button key={j.id} type="button" onClick={() => { setJob(j); setMessage(''); setError('') }} className="w-full text-left px-2 py-1 rounded-lg truncate hover:bg-[var(--bg-hover)]" style={{ background: j.id === job.id ? 'var(--bg-hover)' : undefined }}>
            {j.name} <span style={{ color: 'var(--text-dim)' }}>{j.schedule ? '⏱' : ''}</span>
          </button>
        ))}
      </div>
      <div className="flex-1 min-w-0 flex flex-col gap-2">
        <input aria-label={L('İş adı')} placeholder={L('İş adı')} value={job.name} onChange={(e) => patch({ name: e.target.value })} className={FIELD} style={STYLE} />
        <div className="flex gap-2 flex-wrap">
          <select aria-label={L('İş bağlantısı')} value={job.connectionId} onChange={(e) => patch({ connectionId: e.target.value, database: '', kind: 'query' })} className={FIELD} style={STYLE}>
            {usable.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <input aria-label={L('İş veritabanı')} placeholder={L('Veritabanı ({0})', conn?.database ?? '')} value={job.database} onChange={(e) => patch({ database: e.target.value })} className={FIELD} style={STYLE} />
          <select aria-label={L('İş türü')} value={job.kind} onChange={(e) => patch({ kind: e.target.value as Job['kind'] })} className={FIELD} style={STYLE}>
            <option value="query">{L('Sorgu çalıştır (sonuç CSV)')}</option>
            {conn?.engine === 'mssql' && <option value="backup">{L('SQL Server yedeği (.bak)')}</option>}
          </select>
        </div>
        {job.kind === 'query' && <textarea aria-label={L('İş sorgusu')} placeholder="SQL" value={job.sql} onChange={(e) => patch({ sql: e.target.value })} className={`${FIELD} flex-1 min-h-[140px] font-mono-sql`} style={STYLE} />}
        <input aria-label={L('Çıktı klasörü')} placeholder={job.kind === 'backup' ? L('Sunucudaki klasör, ör. D:\\Yedek') : L('CSV klasörü, ör. C:\\Raporlar')} value={job.folder} onChange={(e) => patch({ folder: e.target.value })} className={FIELD} style={STYLE} />
        <div className="flex items-center gap-2">
          <select aria-label={L('Zamanlama')} value={job.schedule} onChange={(e) => patch({ schedule: e.target.value as Job['schedule'] })} className={FIELD} style={STYLE}>
            <option value="">{L('Zamanlama yok')}</option>
            <option value="hourly">{L('Saatte bir')}</option>
            <option value="daily">{L('Her gün')}</option>
            <option value="weekly">{L('Haftada bir')}</option>
          </select>
          {job.schedule && <input aria-label={L('Saat')} type="time" value={job.time} onChange={(e) => patch({ time: e.target.value })} className={FIELD} style={STYLE} />}
        </div>
        <div style={{ color: 'var(--text-muted)' }}>{L('Zamanlanmış işler dbZ kapalıyken de, bilgisayar açık ve oturumunuz açıkken çalışır.')}</div>
        <div className="flex gap-2">
          <button type="button" disabled={busy || !job.name || !conn} onClick={() => void save()} className={BUTTON} style={primary}>{L('Kaydet')}</button>
          <button type="button" disabled={busy || !job.name || !conn} onClick={() => void run()} className={BUTTON} style={{ background: 'var(--ok-solid, var(--ok))' }}>{busy && <Loader2 size={13} className="animate-spin" />} {L('Kaydet ve şimdi çalıştır')}</button>
          {job.id && <button type="button" disabled={busy} onClick={() => void act(async () => { await rpc('jobs.delete', { id: job.id }); setJob({ ...EMPTY, connectionId: usable[0]?.id ?? '' }); return L('Silindi.') })} className={BUTTON} style={{ background: 'var(--err)' }}>{L('Sil')}</button>}
        </div>
        <div>{message}</div>
        <ErrorBox text={error} />
      </div>
    </div>
  )
}
