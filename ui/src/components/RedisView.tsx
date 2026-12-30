import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronRight, Loader2, Pencil, Plus, RefreshCw, Search, Terminal, Trash2, X } from 'lucide-react'
import type { ConnectionProfile } from '../types/db'
import { rpc } from '../lib/rpc'
import { blobId, RedisBlob, RedisKey, scanPattern, treeRows } from '../lib/redisTree'
import { blobText, prettyJson, readableValue } from '../lib/redisValue'
import { L, locale } from '../i18n'

interface Item {
  field?: RedisBlob | null
  value: RedisBlob
  score?: string | null
  index?: number | null
  id?: string | null
}

interface Value {
  type: string
  ttlMs: number
  length: number
  items: Item[]
  cursor: string
  truncated: boolean
}

interface Props {
  connection: ConnectionProfile
  database: string
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

const TYPES = ['string', 'hash', 'list', 'set', 'zset', 'stream']
const TYPE_COLOR: Record<string, string> = {
  string: '#38bdf8', hash: '#c084fc', list: '#34d399', set: '#fbbf24', zset: '#fb7185', stream: '#2dd4bf',
}

const inputStyle = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }
const inputClass = 'px-2.5 py-1.5 rounded-lg text-[12px] font-mono-sql outline-none border focus:border-[var(--accent)]'
const buttonClass = 'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50'

const TypeTag = ({ type }: { type: string }) => (
  <span className="text-[9px] font-bold w-[42px] shrink-0 text-center rounded" style={{ color: TYPE_COLOR[type] ?? 'var(--text-muted)', background: 'var(--bg-hover)' }}>
    {type.toUpperCase()}
  </span>
)

export function RedisView({ connection, database, onToast }: Props) {
  const base = useMemo(() => ({ connectionId: connection.id, database }), [connection.id, database])
  const [search, setSearch] = useState('')
  const [keys, setKeys] = useState<RedisKey[]>([])
  const [cursor, setCursor] = useState('0')
  const [total, setTotal] = useState(0)
  const [scanning, setScanning] = useState(false)
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<RedisKey | null>(null)
  const [value, setValue] = useState<Value | null>(null)
  const [adding, setAdding] = useState(false)
  const [showConsole, setShowConsole] = useState(false)
  const scanRun = useRef(0)
  const listRef = useRef<HTMLDivElement>(null)

  const fail = useCallback((title: string, e: unknown) => onToast('error', title, (e as Error).message), [onToast])

  const scan = useCallback(
    async (pattern: string, from = '0') => {
      const run = ++scanRun.current
      setScanning(true)
      try {
        const res = await rpc<{ keys: RedisKey[]; cursor: string; total: number }>('redis.scan', { ...base, pattern, cursor: from })
        if (run !== scanRun.current) return
        setKeys((prev) => {
          if (from === '0') return res.keys
          const seen = new Set(prev.map((k) => blobId(k.key)))
          return [...prev, ...res.keys.filter((k) => !seen.has(blobId(k.key)))]
        })
        setCursor(res.cursor)
        setTotal(res.total)
      } catch (e) {
        if (run === scanRun.current) fail(L('Anahtarlar okunamadı'), e)
      } finally {
        if (run === scanRun.current) setScanning(false)
      }
    },
    [base, fail]
  )

  useEffect(() => {
    const timer = setTimeout(() => void scan(scanPattern(search)), search ? 300 : 0)
    return () => clearTimeout(timer)
  }, [search, scan])

  const load = useCallback(
    async (key: RedisKey, from = '0') => {
      try {
        const res = await rpc<Value>('redis.get', { ...base, key: key.key, cursor: from })
        setValue((prev) => (from !== '0' && prev ? { ...res, items: [...prev.items, ...res.items] } : res))
      } catch (e) {
        fail(L('Değer okunamadı'), e)
      }
    },
    [base, fail]
  )

  const select = (key: RedisKey) => {
    setSelected(key)
    setValue(null)
    void load(key)
  }

  /** Yazma işlemi; başarılıysa değeri yeniden okur. */
  const write = async (op: string, extra: Record<string, unknown> = {}) => {
    if (!selected) return false
    try {
      await rpc('redis.write', { ...base, key: selected.key, op, ...extra })
      if (op === 'delete') {
        setKeys((prev) => prev.filter((k) => blobId(k.key) !== blobId(selected.key)))
        setTotal((n) => Math.max(0, n - 1))
        setSelected(null)
        setValue(null)
      } else if (op === 'rename') {
        const renamed = { ...selected, key: extra.newKey as RedisBlob }
        setKeys((prev) => prev.map((k) => (blobId(k.key) === blobId(selected.key) ? renamed : k)))
        select(renamed)
      } else {
        await load(selected)
      }
      return true
    } catch (e) {
      fail(L('İşlem yapılamadı'), e)
      return false
    }
  }

  const rows = useMemo(() => treeRows(keys, open, search.trim() !== '' && keys.length <= 200), [keys, open, search])
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => listRef.current, estimateSize: () => 24, overscan: 20 })

  return (
    <div className="flex flex-col w-full h-full overflow-hidden" style={{ background: 'var(--bg-surface)' }}>
      <div className="flex flex-1 min-h-0">
        {/* Anahtar ağacı */}
        <div className="w-[300px] shrink-0 flex flex-col border-r min-h-0" style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border)' }}>
          <div className="p-2 space-y-1.5 border-b" style={{ borderColor: 'var(--border)' }}>
            <div className="relative">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-dim)' }} />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={L('Anahtar ara (ör. user:*)')} className={`${inputClass} w-full pl-7`} style={inputStyle} />
            </div>
            <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
              <span>
                db{database} • {keys.length.toLocaleString(locale)} / {total.toLocaleString(locale)} {L('anahtar')}
              </span>
              <span className="flex items-center gap-1">
                <button type="button" className={buttonClass} title={L('Yeni anahtar')} onClick={() => setAdding(true)}>
                  <Plus size={13} />
                </button>
                <button type="button" className={buttonClass} title={L('Yenile')} onClick={() => void scan(scanPattern(search))}>
                  {scanning ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
                </button>
              </span>
            </div>
          </div>
          <div ref={listRef} className="flex-1 overflow-auto">
            <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
              {virtual.getVirtualItems().map((v) => {
                const row = rows[v.index]
                const active = row.item && selected && blobId(selected.key) === row.id
                return (
                  <div
                    key={row.id}
                    onClick={() => {
                      if (row.item) return select(row.item)
                      setOpen((prev) => {
                        const next = new Set(prev)
                        if (!next.delete(row.id)) next.add(row.id)
                        return next
                      })
                    }}
                    className="absolute left-0 right-0 flex items-center gap-1.5 pr-2 cursor-pointer hover:bg-[var(--bg-hover)] text-[12px]"
                    style={{ top: v.start, height: v.size, paddingLeft: 8 + row.depth * 14, background: active ? 'var(--bg-active)' : undefined }}
                  >
                    {row.item ? (
                      <TypeTag type={row.item.type} />
                    ) : (
                      <ChevronRight size={12} className={`shrink-0 ${open.has(row.id) ? 'rotate-90' : ''}`} style={{ color: 'var(--text-dim)' }} />
                    )}
                    <span className="flex-1 truncate font-mono-sql">{row.label}</span>
                    {row.count !== undefined && <span className="text-[10px]" style={{ color: 'var(--text-dim)' }}>{row.count}</span>}
                  </div>
                )
              })}
            </div>
          </div>
          {cursor !== '0' && (
            <button type="button" className={`${buttonClass} justify-center m-1.5`} disabled={scanning} onClick={() => void scan(scanPattern(search), cursor)}>
              {L('Daha fazla yükle')}
            </button>
          )}
        </div>

        {/* Değer */}
        <div className="flex-1 min-w-0 flex flex-col min-h-0">
          {adding ? (
            <NewKey
              base={base}
              onClose={() => setAdding(false)}
              onCreated={(key) => {
                setAdding(false)
                setKeys((prev) => [...prev, key])
                setTotal((n) => n + 1)
                select(key)
              }}
              onError={(e) => fail(L('Anahtar oluşturulamadı'), e)}
            />
          ) : selected && value ? (
            value.type === 'none' ? (
              <Empty text={L('Bu anahtar artık yok (süresi dolmuş veya silinmiş).')} />
            ) : (
              <ValuePanel key={blobId(selected.key)} name={selected.key} value={value} write={write} reload={() => load(selected)} more={() => load(selected, value.cursor)} />
            )
          ) : (
            <Empty text={selected ? L('Yükleniyor…') : L('Soldan bir anahtar seçin.')} />
          )}
        </div>
      </div>

      <div className="border-t shrink-0" style={{ borderColor: 'var(--border)' }}>
        <button type="button" className={buttonClass} onClick={() => setShowConsole(!showConsole)}>
          <Terminal size={13} /> {L('Komut konsolu')}
        </button>
        <div className={showConsole ? '' : 'hidden'}>
          <Console base={base} onRan={() => { void scan(scanPattern(search)); if (selected) void load(selected) }} />
        </div>
      </div>
    </div>
  )
}

const Empty = ({ text }: { text: string }) => (
  <div className="flex-1 flex items-center justify-center text-[12.5px]" style={{ color: 'var(--text-muted)' }}>{text}</div>
)

function ValuePanel({
  name, value, write, reload, more,
}: {
  name: RedisBlob
  value: Value
  write: (op: string, extra?: Record<string, unknown>) => Promise<boolean>
  reload: () => void
  more: () => void
}) {
  const [rename, setRename] = useState<string | null>(null)
  const [ttl, setTtl] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const seconds = value.ttlMs < 0 ? -1 : Math.ceil(value.ttlMs / 1000)

  return (
    <>
      <div className="flex items-center gap-2 px-3 py-2 border-b flex-wrap" style={{ borderColor: 'var(--border)' }}>
        <TypeTag type={value.type} />
        {rename === null ? (
          <>
            <span className="font-mono-sql text-[13px] font-semibold truncate max-w-[420px]" title={name.t}>{name.t}</span>
            {!name.b && (
              <button type="button" className={buttonClass} title={L('Yeniden adlandır')} onClick={() => setRename(name.t)}><Pencil size={12} /></button>
            )}
          </>
        ) : (
          <form className="flex gap-1" onSubmit={async (e) => { e.preventDefault(); if (rename && rename !== name.t && (await write('rename', { newKey: { t: rename } }))) setRename(null); else setRename(null) }}>
            <input autoFocus value={rename} onChange={(e) => setRename(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setRename(null)} className={`${inputClass} w-[320px]`} style={inputStyle} />
            <button type="submit" className={buttonClass}>{L('Tamam')}</button>
          </form>
        )}
        <span className="flex-1" />
        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {value.length.toLocaleString(locale)} {value.type === 'string' ? L('bayt') : L('öğe')}
        </span>
        {ttl === null ? (
          <button type="button" className={buttonClass} title={L('Yaşam süresini değiştir')} onClick={() => setTtl(seconds < 0 ? '' : String(seconds))}>
            TTL: {seconds < 0 ? L('süresiz') : L('{0} sn', seconds)}
          </button>
        ) : (
          <form className="flex gap-1" onSubmit={async (e) => { e.preventDefault(); if (await write('ttl', { seconds: Number(ttl) || -1 })) setTtl(null) }}>
            <input autoFocus type="number" value={ttl} placeholder={L('saniye (boş: süresiz)')} onChange={(e) => setTtl(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setTtl(null)} className={`${inputClass} w-[160px]`} style={inputStyle} />
            <button type="submit" className={buttonClass}>{L('Ayarla')}</button>
          </form>
        )}
        <button type="button" className={buttonClass} title={L('Yenile')} onClick={reload}><RefreshCw size={13} /></button>
        <button
          type="button"
          className={buttonClass}
          style={{ color: 'var(--err)' }}
          onClick={() => (confirmDelete ? void write('delete') : setConfirmDelete(true))}
          onBlur={() => setConfirmDelete(false)}
        >
          <Trash2 size={13} /> {confirmDelete ? L('Silinsin mi? Tekrar tıkla') : L('Anahtarı sil')}
        </button>
      </div>
      {value.type === 'string' ? (
        <StringEditor item={value.items[0]} truncated={value.truncated} write={write} />
      ) : TYPES.includes(value.type) ? (
        <ItemTable value={value} write={write} more={more} />
      ) : (
        <Empty text={L('\'{0}\' tipi burada gösterilemiyor; komut konsolunu kullanın.', value.type)} />
      )}
    </>
  )
}

function StringEditor({ item, truncated, write }: { item: Item; truncated: boolean; write: (op: string, extra?: Record<string, unknown>) => Promise<boolean> }) {
  const [text, setText] = useState(item.value.t)
  useEffect(() => setText(item.value.t), [item])
  const readOnly = truncated || Boolean(item.value.b)
  const dirty = !readOnly && text !== item.value.t
  const save = () => dirty && void write('setString', { value: { t: text } })
  const readable = useMemo(() => (truncated ? null : readableValue(item.value.b ? blobText(item.value) : text)), [truncated, item, text])
  const [raw, setRaw] = useState(!readable)
  const formatted = !raw && readable

  return (
    <div className="flex-1 min-h-0 flex flex-col p-3 gap-2">
      {readOnly && (
        <div className="text-[11.5px]" style={{ color: 'var(--warn)' }}>
          {item.value.b ? L('İkili (binary) değer: yalnızca görüntülenir.') : L('Değer çok büyük: ilk 1 MB gösteriliyor, düzenlenemez.')}
        </div>
      )}
      {readable && (
        <div className="flex items-center gap-1 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
          {[false, true].map((mode) => (
            <button
              key={String(mode)}
              type="button"
              className={buttonClass}
              aria-pressed={raw === mode}
              style={{ background: raw === mode ? 'var(--bg-active)' : undefined, color: raw === mode ? 'var(--text)' : undefined }}
              onClick={() => setRaw(mode)}
            >
              {mode ? L('Ham veri') : L('Okunabilir')}
            </button>
          ))}
          <span className="ml-1.5 truncate">
            {readable.format === 'PHP' ? L('PHP verisi (serialize)') : 'JSON'}
            {formatted && !readOnly && ` • ${L('düzenlemek için Ham veri\'ye geçin')}`}
          </span>
        </div>
      )}
      <textarea
        value={formatted ? formatted.text : text}
        readOnly={readOnly || Boolean(formatted)}
        spellCheck={false}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); save() }
          if (e.key === 'Escape') setText(item.value.t)
        }}
        className={`${inputClass} flex-1 min-h-0 resize-none`}
        style={inputStyle}
      />
      <div className="flex justify-end gap-2">
        <button type="button" className={buttonClass} disabled={readOnly || Boolean(formatted)} onClick={() => setText(prettyJson(text) ?? text)}>{L('JSON biçimlendir')}</button>
        <button type="button" className={buttonClass} disabled={!dirty} onClick={() => setText(item.value.t)}>{L('Geri al (Esc)')}</button>
        <button type="button" className="px-3 py-1.5 rounded-lg text-[12px] font-semibold text-white disabled:opacity-50" style={{ background: 'var(--accent-solid)' }} disabled={!dirty} onClick={save}>
          {L('Kaydet (Ctrl+S)')}
        </button>
      </div>
    </div>
  )
}

interface Draft {
  item: Item | null // null: yeni öğe
  field: string
  value: string
  score: string
}

function ItemTable({ value, write, more }: { value: Value; write: (op: string, extra?: Record<string, unknown>) => Promise<boolean>; more: () => void }) {
  const type = value.type
  const [draft, setDraft] = useState<Draft | null>(null)
  const hasField = type === 'hash' || type === 'stream'
  const fieldTitle = type === 'hash' ? L('Alan') : type === 'stream' ? L('Kayıt / alan') : type === 'list' ? L('Sıra') : type === 'zset' ? L('Skor') : ''

  const remove = (item: Item) => {
    if (type === 'hash') void write('hdel', { field: item.field })
    else if (type === 'list') void write('lrem', { index: item.index, oldValue: item.value })
    else if (type === 'set') void write('srem', { value: item.value })
    else if (type === 'zset') void write('zrem', { value: item.value })
    else void write('xdel', { id: item.id })
  }

  const save = async () => {
    if (!draft) return
    const { item } = draft
    const val = item?.value.b ? item.value : { t: draft.value }
    const field = item?.field?.b ? item.field : { t: draft.field }
    const op =
      type === 'hash' ? 'hset' : type === 'list' ? (item ? 'lset' : 'lpush') : type === 'set' ? 'sadd' : type === 'zset' ? 'zadd' : 'xadd'
    const oldValue = type === 'hash' ? item?.field : item?.value
    if (await write(op, { field, value: val, score: draft.score, index: item?.index, oldValue })) setDraft(null)
  }

  const form = draft && (
    <form
      className="flex gap-2 p-2 border-b items-center"
      style={{ borderColor: 'var(--border)', background: 'var(--bg-sidebar)' }}
      onSubmit={(e) => { e.preventDefault(); void save() }}
      onKeyDown={(e) => e.key === 'Escape' && setDraft(null)}
    >
      {hasField && (
        <input autoFocus value={draft.field} disabled={Boolean(draft.item?.field?.b)} placeholder={L('Alan')} onChange={(e) => setDraft({ ...draft, field: e.target.value })} className={`${inputClass} w-[180px]`} style={inputStyle} />
      )}
      {type === 'zset' && (
        <input value={draft.score} placeholder={L('Skor')} onChange={(e) => setDraft({ ...draft, score: e.target.value })} className={`${inputClass} w-[100px]`} style={inputStyle} />
      )}
      <input autoFocus={!hasField} value={draft.value} disabled={Boolean(draft.item?.value.b)} placeholder={L('Değer')} onChange={(e) => setDraft({ ...draft, value: e.target.value })} className={`${inputClass} flex-1`} style={inputStyle} />
      <button type="submit" className="px-3 py-1.5 rounded-lg text-[12px] font-semibold text-white" style={{ background: 'var(--accent-solid)' }}>
        {draft.item ? L('Güncelle') : L('Ekle')}
      </button>
      <button type="button" className={buttonClass} onClick={() => setDraft(null)}><X size={13} /></button>
    </form>
  )

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-2 py-1 border-b" style={{ borderColor: 'var(--border)' }}>
        <button type="button" className={buttonClass} onClick={() => setDraft({ item: null, field: '', value: '', score: '0' })}>
          <Plus size={13} /> {L('Öğe ekle')}
        </button>
      </div>
      {form}
      <div className="flex-1 overflow-auto">
        <table className="w-full text-[12px] font-mono-sql">
          <thead className="sticky top-0" style={{ background: 'var(--bg-sidebar)', color: 'var(--text-muted)' }}>
            <tr className="text-left">
              {fieldTitle && <th className="px-3 py-1.5 w-[220px]">{fieldTitle}</th>}
              <th className="px-3 py-1.5">{L('Değer')}</th>
              <th className="w-[80px]" />
            </tr>
          </thead>
          <tbody>
            {value.items.map((item, i) => (
              <tr key={i} className="border-b hover:bg-[var(--bg-hover)] align-top" style={{ borderColor: 'var(--border)' }}>
                {fieldTitle && (
                  <td className="px-3 py-1 break-all select-text">
                    {type === 'hash' ? item.field?.t : type === 'list' ? item.index : type === 'zset' ? item.score : `${item.id} • ${item.field?.t}`}
                  </td>
                )}
                <td className="px-3 py-1 break-all select-text whitespace-pre-wrap">{item.value.t}</td>
                <td className="px-2 py-0.5 whitespace-nowrap text-right">
                  {type !== 'stream' && !item.value.b && (
                    <button type="button" className={buttonClass} title={L('Düzenle')} onClick={() => setDraft({ item, field: item.field?.t ?? '', value: item.value.t, score: item.score ?? '0' })}>
                      <Pencil size={12} />
                    </button>
                  )}
                  <button type="button" className={buttonClass} title={L('Sil')} style={{ color: 'var(--err)' }} onClick={() => remove(item)}>
                    <Trash2 size={12} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {value.cursor !== '0' && (
          <button type="button" className={`${buttonClass} m-2`} onClick={more}>{L('Daha fazla yükle')}</button>
        )}
        {value.truncated && <div className="p-2 text-[11.5px]" style={{ color: 'var(--warn)' }}>{L('En yeni 500 kayıt gösteriliyor.')}</div>}
      </div>
    </div>
  )
}

function NewKey({
  base, onClose, onCreated, onError,
}: {
  base: { connectionId: string; database: string }
  onClose: () => void
  onCreated: (key: RedisKey) => void
  onError: (e: unknown) => void
}) {
  const [type, setType] = useState('string')
  const [name, setName] = useState('')
  const [field, setField] = useState('')
  const [value, setValue] = useState('')
  const [score, setScore] = useState('0')

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name) return
    try {
      await rpc('redis.write', { ...base, key: { t: name }, op: 'create', type, field: { t: field }, value: { t: value }, score })
      onCreated({ key: { t: name }, type })
    } catch (err) {
      onError(err)
    }
  }

  return (
    <form onSubmit={create} className="p-4 space-y-2.5 max-w-[640px]">
      <div className="text-[13px] font-semibold">{L('Yeni anahtar')}</div>
      <div className="flex gap-2">
        <select value={type} onChange={(e) => setType(e.target.value)} className={inputClass} style={inputStyle}>
          {TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={L('Anahtar adı (ör. user:1)')} className={`${inputClass} flex-1`} style={inputStyle} />
      </div>
      {(type === 'hash' || type === 'stream') && (
        <input value={field} onChange={(e) => setField(e.target.value)} placeholder={L('Alan')} className={`${inputClass} w-full`} style={inputStyle} />
      )}
      {type === 'zset' && (
        <input value={score} onChange={(e) => setScore(e.target.value)} placeholder={L('Skor')} className={`${inputClass} w-full`} style={inputStyle} />
      )}
      <textarea value={value} onChange={(e) => setValue(e.target.value)} placeholder={L('İlk değer')} rows={5} className={`${inputClass} w-full`} style={inputStyle} />
      <div className="flex gap-2 justify-end">
        <button type="button" className={buttonClass} onClick={onClose}>{L('Vazgeç')}</button>
        <button type="submit" disabled={!name} className="px-4 py-1.5 rounded-lg text-[12px] font-semibold text-white disabled:opacity-50" style={{ background: 'var(--accent-solid)' }}>
          {L('Oluştur')}
        </button>
      </div>
    </form>
  )
}

function Console({ base, onRan }: { base: { connectionId: string; database: string }; onRan: () => void }) {
  const [line, setLine] = useState('')
  const [log, setLog] = useState<{ command: string; output: string; ok: boolean }[]>([])
  const past = useRef<string[]>([])
  const at = useRef(0)
  const outRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    outRef.current?.scrollTo(0, outRef.current.scrollHeight)
  }, [log])

  const run = async () => {
    const command = line.trim()
    if (!command) return
    past.current.push(command)
    at.current = past.current.length
    setLine('')
    try {
      const res = await rpc<{ ok: boolean; output: string }>('redis.command', { ...base, command })
      setLog((prev) => [...prev.slice(-99), { command, output: res.output, ok: res.ok }])
      // Okuma dışındaki komutlardan sonra liste ve değer yenilenir
      if (res.ok && !/^(get|mget|hget|hgetall|lrange|smembers|zrange|xrange|type|ttl|pttl|keys|scan|info|exists|dbsize|ping)\b/i.test(command)) onRan()
    } catch (e) {
      setLog((prev) => [...prev, { command, output: (e as Error).message, ok: false }])
    }
  }

  return (
    <div className="border-t" style={{ borderColor: 'var(--border)', background: 'var(--bg-editor)' }}>
      <div ref={outRef} className="h-[180px] overflow-auto px-3 py-2 text-[12px] font-mono-sql select-text">
        {log.map((entry, i) => (
          <div key={i} className="mb-1.5">
            <div style={{ color: 'var(--accent)' }}>&gt; {entry.command}</div>
            <pre className="whitespace-pre-wrap break-all" style={{ color: entry.ok ? 'var(--text)' : 'var(--err)' }}>{entry.output}</pre>
          </div>
        ))}
      </div>
      <input
        value={line}
        onChange={(e) => setLine(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void run()
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            at.current = Math.max(0, Math.min(past.current.length, at.current + (e.key === 'ArrowUp' ? -1 : 1)))
            setLine(past.current[at.current] ?? '')
          }
        }}
        spellCheck={false}
        placeholder={L('Komut yazıp Enter\'a basın (ör. HGETALL user:1)')}
        className="w-full px-3 py-2 text-[12px] font-mono-sql outline-none border-t"
        style={inputStyle}
      />
    </div>
  )
}
