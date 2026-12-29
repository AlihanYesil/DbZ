import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeftRight, ArrowRight, Loader2, Play, Square, X } from 'lucide-react'
import { ConnectionProfile, ConnectionTestResult, DatabaseInfo } from '../types/db'
import { rpc } from '../lib/rpc'
import { engineLabel } from '../lib/utils'
import {
  Endpoint,
  ObjectKind,
  TransferObject,
  TransferOptions,
  TransferProgress,
  existingInTarget,
  listObjects,
  transfer,
} from '../lib/transfer'
import { L, locale } from '../i18n'

interface Side {
  connectionId: string
  database: string
  databases: DatabaseInfo[]
  loading: boolean
  error: string
}

const EMPTY: Side = { connectionId: '', database: '', databases: [], loading: false, error: '' }

const GROUPS: { title: string; kinds: ObjectKind[] }[] = [
  { title: L('Tablolar'), kinds: ['table'] },
  { title: 'View', kinds: ['view', 'matview'] },
  { title: 'Procedure', kinds: ['procedure'] },
  { title: 'Function', kinds: ['function'] },
]

const OPTIONS: { key: keyof TransferOptions; label: string }[] = [
  { key: 'createTables', label: L('Tabloları oluştur') },
  { key: 'copyData', label: L('Kayıtları aktar') },
  { key: 'indexes', label: L('Index\'ler') },
  { key: 'foreignKeys', label: L('Foreign key\'ler') },
  { key: 'triggers', label: L('Trigger\'lar') },
  { key: 'dropExisting', label: L('Hedefte varsa sil ve yeniden oluştur') },
  { key: 'continueOnError', label: L('Hatada devam et') },
]

const keyOf = (o: TransferObject) => `${o.kind}|${o.schema}|${o.name}`

const fieldStyle = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }
const fieldClass = 'w-full px-2.5 py-1.5 rounded-lg border text-[12px] outline-none focus:border-[var(--accent)] disabled:opacity-50'

export function TransferModal({ connections, onClose }: { connections: ConnectionProfile[]; onClose: () => void }) {
  const [source, setSource] = useState<Side>(EMPTY)
  const [target, setTarget] = useState<Side>(EMPTY)
  const [objects, setObjects] = useState<TransferObject[]>([])
  const [loadingObjects, setLoadingObjects] = useState(false)
  const [objectError, setObjectError] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState('')
  const [options, setOptions] = useState<TransferOptions>({
    createTables: true,
    copyData: true,
    indexes: true,
    foreignKeys: true,
    triggers: false,
    dropExisting: false,
    continueOnError: true,
  })
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<TransferProgress | null>(null)
  const [log, setLog] = useState<{ level: string; message: string }[]>([])
  const [confirmDrop, setConfirmDrop] = useState<string[] | null>(null)
  const cancelRef = useRef(false)
  const logRef = useRef<HTMLDivElement>(null)
  const objectRequest = useRef(0)

  const conn = (side: Side) => connections.find((c) => c.id === side.connectionId)
  const endpoint = (side: Side): Endpoint => ({
    connectionId: side.connectionId,
    database: side.database,
    engine: conn(side)!.engine,
  })

  const pickConnection = async (set: React.Dispatch<React.SetStateAction<Side>>, connectionId: string) => {
    set({ ...EMPTY, connectionId, loading: Boolean(connectionId) })
    if (!connectionId) return
    // Kullanıcı bu arada başka bağlantı seçtiyse eski yanıtı yok say
    const apply = (next: Partial<Side>) =>
      set((s) => (s.connectionId === connectionId ? { ...s, loading: false, ...next } : s))
    try {
      const res = await rpc<ConnectionTestResult>('connections.connect', { connectionId })
      if (!res.ok) throw new Error(res.error || L('Bağlantı kurulamadı'))
      apply({ databases: await rpc<DatabaseInfo[]>('schema.databases', { connectionId }) })
    } catch (e) {
      apply({ error: (e as Error).message })
    }
  }

  useEffect(() => {
    const request = ++objectRequest.current
    setObjects([])
    setSelected(new Set())
    setObjectError('')
    setLoadingObjects(Boolean(source.database))
    if (!source.database) return
    listObjects(endpoint(source))
      .then((list) => {
        if (request !== objectRequest.current) return
        setObjects(list.map((o) => ({ kind: o.kind as TransferObject['kind'], schema: o.schema, name: o.name })))
      })
      .catch((e) => request === objectRequest.current && setObjectError((e as Error).message))
      .finally(() => request === objectRequest.current && setLoadingObjects(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.connectionId, source.database])

  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight)
  }, [log])

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q ? objects.filter((o) => `${o.schema}.${o.name}`.toLowerCase().includes(q)) : objects
  }, [objects, filter])

  const toggle = (list: TransferObject[], value: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      list.forEach((o) => (value ? next.add(keyOf(o)) : next.delete(keyOf(o))))
      return next
    })

  const chosen = objects.filter((o) => selected.has(keyOf(o)))
  const sameChoice =
    source.connectionId === target.connectionId && source.database !== '' && source.database === target.database
  const ready = Boolean(source.database && target.database && chosen.length > 0 && !sameChoice)
  const crossEngine = conn(source) && conn(target) && conn(source)!.engine !== conn(target)!.engine

  const append = (level: string, message: string) => setLog((prev) => [...prev.slice(-499), { level, message }])

  const execute = async () => {
    setConfirmDrop(null)
    setRunning(true)
    cancelRef.current = false
    setLog([])
    const result = await transfer(endpoint(source), endpoint(target), chosen, options, {
      log: append,
      progress: setProgress,
      cancelled: () => cancelRef.current,
    })
    const rows = L('{0} satır', result.rows.toLocaleString(locale))
    if (result.cancelled) append('warn', L('İptal edildi. {0} aktarıldı; yazılan veriler hedefte kalır.', rows))
    else if (result.errors) append('error', L('Bitti: {0} hata, {1} aktarıldı.', result.errors, rows))
    else append('ok', L('Aktarım tamamlandı: {0}.', rows))
    setRunning(false)
  }

  const start = async () => {
    if (!options.dropExisting) return execute()
    setRunning(true)
    try {
      // tablolar yalnızca "oluştur" açıksa silinir
      const droppable = chosen.filter((o) => o.kind !== 'table' || options.createTables)
      const existing = await existingInTarget(endpoint(source), endpoint(target), droppable)
      setRunning(false)
      if (existing.length === 0) return execute()
      setConfirmDrop(existing)
    } catch (e) {
      setRunning(false)
      append('error', (e as Error).message)
    }
  }

  const sidePicker = (title: string, side: Side, set: React.Dispatch<React.SetStateAction<Side>>) => (
    <div className="flex-1 min-w-0 space-y-1.5">
      <div className="text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>
        {title}
      </div>
      <select
        className={fieldClass}
        style={fieldStyle}
        disabled={running}
        value={side.connectionId}
        onChange={(e) => pickConnection(set, e.target.value)}
      >
        <option value="">{L('Bağlantı seçin…')}</option>
        {connections.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} ({engineLabel(c.engine)})
          </option>
        ))}
      </select>
      <select
        className={fieldClass}
        style={fieldStyle}
        disabled={running || side.databases.length === 0}
        value={side.database}
        onChange={(e) => set((s) => ({ ...s, database: e.target.value }))}
      >
        <option value="">{side.loading ? L('Bağlanıyor…') : L('Veritabanı seçin…')}</option>
        {side.databases.map((d) => (
          <option key={d.name} value={d.name}>
            {d.name}
          </option>
        ))}
      </select>
      {side.error && (
        <div className="text-[11px] break-words" style={{ color: 'var(--err)' }}>
          {side.error}
        </div>
      )}
    </div>
  )

  const levelColor: Record<string, string> = {
    ok: 'var(--ok)',
    warn: 'var(--warn)',
    error: 'var(--err)',
    info: 'var(--text-secondary)',
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}>
      <div
        className="w-full max-w-[860px] max-h-full flex flex-col rounded-2xl animate-pop overflow-hidden"
        style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <span className="inline-flex items-center gap-2 text-[14px] font-semibold">
            <ArrowLeftRight size={16} style={{ color: 'var(--accent)' }} /> {L('Veri Transferi')}
          </span>
          <button
            type="button"
            onClick={onClose}
            disabled={running}
            title={running ? L('Önce aktarımı iptal edin') : L('Kapat')}
            className="p-1 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-35"
          >
            <X size={15} />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto">
          <div className="flex items-start gap-3">
            {sidePicker(L('Kaynak'), source, setSource)}
            <ArrowRight size={18} className="mt-9 shrink-0" style={{ color: 'var(--text-dim)' }} />
            {sidePicker(L('Hedef'), target, setTarget)}
          </div>

          {sameChoice && (
            <div className="text-[11.5px]" style={{ color: 'var(--err)' }}>
              {L('Kaynak ve hedef aynı veritabanı olamaz.')}
            </div>
          )}
          {crossEngine && (
            <div className="text-[11.5px]" style={{ color: 'var(--warn)' }}>
              {L('Farklı sistemler arası aktarımda yalnızca tablolar, veriler, anahtarlar ve basit index\'ler taşınır. Varsayılan değerler, check kuralları ve kod nesneleri taşınmaz.')}
            </div>
          )}

          <div className="grid grid-cols-[1fr_250px] gap-3">
            <div className="rounded-xl border flex flex-col min-w-0 h-[260px]" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center gap-2 p-2 border-b" style={{ borderColor: 'var(--border)' }}>
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder={L('Nesne ara…')}
                  className={fieldClass}
                  style={fieldStyle}
                />
                <span className="text-[11px] shrink-0 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                  {chosen.length} {L('seçili')}
                </span>
              </div>
              <div className="flex-1 overflow-y-auto p-2 text-[12px]">
                {loadingObjects ? (
                  <div className="flex items-center gap-2" style={{ color: 'var(--text-muted)' }}>
                    <Loader2 size={13} className="animate-spin" /> {L('Nesneler okunuyor…')}
                  </div>
                ) : objectError ? (
                  <div style={{ color: 'var(--err)' }}>{objectError}</div>
                ) : objects.length === 0 ? (
                  <div style={{ color: 'var(--text-dim)' }}>{L('Kaynak veritabanı seçince nesneler burada listelenir.')}</div>
                ) : (
                  GROUPS.map((g) => {
                    const list = visible.filter((o) => g.kinds.includes(o.kind))
                    if (list.length === 0) return null
                    const count = list.filter((o) => selected.has(keyOf(o))).length
                    return (
                      <div key={g.title} className="mb-2">
                        <label className="flex items-center gap-2 font-semibold cursor-pointer py-0.5">
                          <input
                            type="checkbox"
                            disabled={running}
                            checked={count === list.length}
                            ref={(el) => {
                              if (el) el.indeterminate = count > 0 && count < list.length
                            }}
                            onChange={(e) => toggle(list, e.target.checked)}
                          />
                          {g.title} ({list.length})
                        </label>
                        {list.map((o) => (
                          <label key={keyOf(o)} className="flex items-center gap-2 pl-5 py-0.5 cursor-pointer font-mono-sql text-[11.5px]">
                            <input
                              type="checkbox"
                              disabled={running}
                              checked={selected.has(keyOf(o))}
                              onChange={(e) => toggle([o], e.target.checked)}
                            />
                            <span className="truncate">
                              {o.schema}.{o.name}
                            </span>
                          </label>
                        ))}
                      </div>
                    )
                  })
                )}
              </div>
            </div>

            <div className="space-y-1.5 text-[12px]">
              <div className="text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>
                {L('Seçenekler')}
              </div>
              {OPTIONS.map((o) => (
                <label key={o.key} className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    disabled={running}
                    checked={options[o.key]}
                    onChange={(e) => setOptions({ ...options, [o.key]: e.target.checked })}
                  />
                  <span style={{ color: o.key === 'dropExisting' && options.dropExisting ? 'var(--err)' : undefined }}>
                    {o.label}
                  </span>
                </label>
              ))}
            </div>
          </div>

          {progress && (running || log.length > 0) && (
            <div className="space-y-1">
              <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-hover)' }}>
                <div
                  className="h-full transition-all"
                  style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%`, background: 'var(--accent-solid)' }}
                />
              </div>
              <div className="flex justify-between text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                <span className="truncate">{progress.step}</span>
                <span className="shrink-0">
                  {progress.done}/{progress.total} {L('nesne •')} {progress.rows.toLocaleString(locale)} {L('satır')}
                </span>
              </div>
            </div>
          )}

          {log.length > 0 && (
            <div
              ref={logRef}
              className="max-h-[120px] overflow-y-auto rounded-xl p-2 text-[11.5px] font-mono-sql select-text"
              style={{ background: 'var(--bg-editor)' }}
            >
              {log.map((l, i) => (
                <div key={i} style={{ color: levelColor[l.level] }}>
                  {l.message}
                </div>
              ))}
            </div>
          )}

          {confirmDrop && (
            <div className="rounded-xl border p-3 space-y-2 text-[12px]" style={{ borderColor: 'var(--err)', background: 'var(--err-soft)' }}>
              <div className="font-semibold">
                {L('Hedefteki “')}{target.database}{L('” veritabanında şu')} {confirmDrop.length} {L('nesne silinip yeniden oluşturulacak. İçlerindeki veriler geri getirilemez.')}
              </div>
              <div className="max-h-[80px] overflow-y-auto font-mono-sql text-[11.5px]">{confirmDrop.join(', ')}</div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setConfirmDrop(null)} className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)]">
                  {L('Vazgeç')}
                </button>
                <button type="button" onClick={execute} className="px-3 py-1.5 rounded-lg font-semibold text-white" style={{ background: 'var(--err)' }}>
                  {L('Sil ve aktar')}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 px-4 py-3 border-t" style={{ borderColor: 'var(--border)' }}>
          {running ? (
            <button
              type="button"
              onClick={() => (cancelRef.current = true)}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-[12px] font-semibold"
              style={{ background: 'var(--err-soft)', color: 'var(--err)' }}
            >
              <Square size={11} fill="currentColor" /> {L('İptal')}
            </button>
          ) : (
            <button
              type="button"
              disabled={!ready || confirmDrop !== null}
              onClick={start}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-[12px] font-semibold text-white disabled:opacity-40"
              style={{ background: 'var(--accent-solid)' }}
            >
              <Play size={11} fill="currentColor" /> {L('Başlat')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
