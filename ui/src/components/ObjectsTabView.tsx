import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Bug, Eye, FileCode2, FunctionSquare, Layers, LayoutList, List, Loader2, RefreshCw, Search, Table2 } from 'lucide-react'
import { ConnectionProfile, DbObjectInfo, ObjectListKind } from '../types/db'
import { rpc } from '../lib/rpc'
import { formatBytes } from '../lib/utils'
import { L, locale } from '../i18n'

// Navicat'teki "Nesneler" görünümü: bir şemanın tabloları ya da view'ları liste halinde

type SortKey = 'name' | 'estimatedRows' | 'sizeBytes' | 'comment'

const ITEM_HEIGHT = 26

export function ObjectsTabView({
  connection,
  database,
  schema,
  objectKind,
  onOpen,
  onDebug,
  onMenu,
  version,
  onNew,
}: {
  connection: ConnectionProfile
  database: string
  schema: string
  objectKind: ObjectListKind
  onOpen: (obj: DbObjectInfo, subTab: 'data' | 'structure') => void
  /** tablolarda sağ tık menüsü */
  onMenu: (obj: DbObjectInfo, x: number, y: number) => void
  onDebug: (obj: DbObjectInfo) => void
  /** tablo silinince / eklenince artar, liste yenilenir */
  version: number
  /** yeni view / fonksiyon / prosedür şablonu */
  onNew: (kind: 'view' | 'function' | 'procedure') => void
}) {
  const [objects, setObjects] = useState<DbObjectInfo[] | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'name', desc: false })
  const [selected, setSelected] = useState<string | null>(null)
  // liste: yukarıdan aşağı dizilip yana doğru devam eder; ayrıntı: satır ve boyut sütunlu tablo
  const [view, setView] = useState<'list' | 'details'>(() => (localStorage.getItem('dbz_objects_view') === 'details' ? 'details' : 'list'))
  const requestRef = useRef(0)
  const listRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    const request = ++requestRef.current
    setLoading(true)
    setError('')
    try {
      const all = await rpc<DbObjectInfo[]>('schema.objects', { connectionId: connection.id, database, schema })
      // başka bir şemaya geçildiyse geç gelen yanıtı yok say
      if (request !== requestRef.current) return
      const kinds = { table: ['table'], view: ['view', 'matview'], function: ['function'], procedure: ['procedure'], routine: ['function', 'procedure'] }[objectKind]
      setObjects(all.filter((o) => kinds.includes(o.kind)))
    } catch (e) {
      if (request === requestRef.current) setError((e as Error).message)
    } finally {
      if (request === requestRef.current) setLoading(false)
    }
  }, [connection.id, database, schema, objectKind])

  useEffect(() => {
    setObjects(null)
    setSelected(null)
    setSearch('')
    void load()
  }, [load])

  useEffect(() => {
    if (version) void load()
  }, [version])

  const shown = useMemo(() => {
    const q = search.trim().toLocaleLowerCase('tr')
    const list = (objects ?? []).filter(
      (o) => !q || o.name.toLocaleLowerCase('tr').includes(q) || (o.comment ?? '').toLocaleLowerCase('tr').includes(q)
    )
    const { key, desc } = sort
    return list.sort((a, b) => {
      const diff =
        key === 'name' || key === 'comment'
          ? String(a[key] ?? '').localeCompare(String(b[key] ?? ''), 'tr')
          : (a[key] ?? -1) - (b[key] ?? -1)
      return (desc ? -diff : diff) || a.name.localeCompare(b.name, 'tr')
    })
  }, [objects, search, sort])

  const has = (key: 'estimatedRows' | 'sizeBytes' | 'comment') => (objects ?? []).some((o) => o[key] != null)
  const columns: { key: SortKey; label: string; className: string }[] = [
    { key: 'name', label: L('Ad'), className: 'w-[var(--ad)]' },
    ...(has('estimatedRows') ? [{ key: 'estimatedRows' as const, label: L('Satır'), className: 'w-[130px] justify-end' }] : []),
    ...(has('sizeBytes') ? [{ key: 'sizeBytes' as const, label: L('Boyut'), className: 'w-[110px] justify-end' }] : []),
    ...(has('comment') ? [{ key: 'comment' as const, label: L('Açıklama'), className: 'flex-1' }] : []),
  ]

  // ayrıntı görünümünde ad sütunu en uzun ada göre açılır (eş aralıklı yazıda harf başına ~7,3 px)
  const nameWidth = Math.max(360, Math.ceil((objects ?? []).reduce((n, o) => Math.max(n, o.name.length), 0) * 7.3) + 56)

  const current = shown.find((o) => o.name === selected)
  const routines = objectKind === 'function' || objectKind === 'procedure' || objectKind === 'routine'
  const Icon = { table: Table2, view: Eye, function: FunctionSquare, procedure: FileCode2, routine: FunctionSquare }[objectKind]
  const noun = { table: L('tablo'), view: 'view', function: L('fonksiyon'), procedure: L('prosedür'), routine: L('fonksiyon / prosedür') }[objectKind]

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && current) {
      e.preventDefault()
      onOpen(current, 'data')
      return
    }
    // liste görünümünde sol / sağ ok bir sütun atlar
    const perColumn = Math.max(1, Math.floor(((listRef.current?.clientHeight ?? 0) - 16) / ITEM_HEIGHT))
    const step =
      e.key === 'ArrowDown' ? 1
      : e.key === 'ArrowUp' ? -1
      : view === 'list' && e.key === 'ArrowRight' ? perColumn
      : view === 'list' && e.key === 'ArrowLeft' ? -perColumn
      : 0
    if (step === 0) return
    e.preventDefault()
    const at = shown.findIndex((o) => o.name === selected)
    const next = shown[at < 0 ? 0 : Math.max(0, Math.min(shown.length - 1, at + step))]
    if (!next) return
    setSelected(next.name)
    listRef.current?.querySelector(`[data-name="${CSS.escape(next.name)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  const toggleView = () => {
    const next = view === 'list' ? 'details' : 'list'
    localStorage.setItem('dbz_objects_view', next)
    setView(next)
  }

  const itemProps = (o: DbObjectInfo) => ({
    'data-name': o.name,
    onClick: () => setSelected(o.name),
    onDoubleClick: () => onOpen(o, 'data'),
    onContextMenu: (e: React.MouseEvent) => {
      if (connection.engine === 'mongodb' && objectKind !== 'table') return
      e.preventDefault()
      setSelected(o.name)
      onMenu(o, e.clientX, e.clientY)
    },
  })

  return (
    <div className="flex flex-col h-full w-full overflow-hidden" style={{ background: 'var(--bg-surface)' }}>
      <div className="flex items-center gap-1.5 px-3 py-2 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
        <ToolButton disabled={!current} onClick={() => current && onOpen(current, 'data')} icon={<Icon size={13} />}>
          {L('Aç')}
        </ToolButton>
        {!routines && (
          <ToolButton disabled={!current} onClick={() => current && onOpen(current, 'structure')} icon={<Layers size={13} />}>
            {L('Yapı')}
          </ToolButton>
        )}
        {objectKind === 'view' && connection.engine !== 'mongodb' && (
          <ToolButton disabled={false} onClick={() => onNew('view')} icon={<Eye size={13} />}>{L('Yeni View')}</ToolButton>
        )}
        {routines && connection.engine !== 'mongodb' && (
          <>
            {(connection.engine === 'postgres' || connection.engine === 'oracle') && (
              <ToolButton disabled={!current} onClick={() => current && onDebug(current)} icon={<Bug size={13} />}>{L('Hata Ayıkla')}</ToolButton>
            )}
            {objectKind !== 'procedure' && (
              <ToolButton disabled={false} onClick={() => onNew('function')} icon={<FunctionSquare size={13} />}>{L('Yeni Fonksiyon')}</ToolButton>
            )}
            {objectKind !== 'function' && connection.engine !== 'sqlite' && (
              <ToolButton disabled={false} onClick={() => onNew('procedure')} icon={<FileCode2 size={13} />}>{L('Yeni Prosedür')}</ToolButton>
            )}
          </>
        )}
        <ToolButton disabled={loading} onClick={() => void load()} icon={<RefreshCw size={13} />}>
          {L('Yenile')}
        </ToolButton>
        <ToolButton disabled={false} onClick={toggleView} icon={view === 'list' ? <LayoutList size={13} /> : <List size={13} />}>
          {view === 'list' ? L('Ayrıntılar') : L('Liste')}
        </ToolButton>
        <span className="ml-2 text-[11.5px] font-mono-sql" style={{ color: 'var(--text-dim)' }}>
          {database === schema ? schema : `${database}.${schema}`} • {shown.length} {noun}
        </span>
        <div className="relative ml-auto">
          <Search size={12.5} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-dim)' }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={L('{0} ara…', { table: L('Tablo'), view: 'View', function: L('Fonksiyon'), procedure: L('Prosedür'), routine: L('Fonksiyon') }[objectKind])}
            className="w-[240px] pl-7 pr-2.5 py-1.5 rounded-lg text-[12px] outline-none border focus:border-[var(--accent)]"
            style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
          />
        </div>
      </div>

      <div
        ref={listRef}
        tabIndex={0}
        onKeyDown={onKeyDown}
        // fare tekerleği listeyi yana kaydırır
        onWheel={(e) => {
          if (view === 'list' && !e.shiftKey && listRef.current) listRef.current.scrollLeft += e.deltaY
        }}
        className={`flex-1 min-h-0 outline-none ${view === 'list' ? 'overflow-x-auto overflow-y-hidden' : 'overflow-auto'}`}
      >
        {view === 'list' && shown.length > 0 && (
          // genişlik verilmez: her sütun içindeki en uzun ad kadar olur, adlar kesilmez
          <div className="flex flex-col flex-wrap content-start h-full p-2">
            {shown.map((o) => (
              <div
                key={o.name}
                {...itemProps(o)}
                title={[
                  o.name,
                  o.estimatedRows != null ? L('{0} satır', o.estimatedRows.toLocaleString(locale)) : '',
                  o.sizeBytes != null ? formatBytes(o.sizeBytes) : '',
                  o.kind === 'procedure' ? L('Prosedür') : o.kind === 'function' ? L('Fonksiyon') : '',
                  o.comment ?? '',
                ].filter(Boolean).join(' • ')}
                className={`flex items-center gap-2 min-w-[200px] pl-2 pr-5 rounded-md text-[12px] shrink-0 cursor-default select-none ${selected === o.name ? '' : 'hover:bg-[var(--bg-hover)]'}`}
                style={{ height: ITEM_HEIGHT, background: selected === o.name ? 'var(--accent-soft)' : undefined }}
              >
                <ItemIcon kind={o.kind} />
                <span className="whitespace-nowrap font-mono-sql">{o.name}</span>
              </div>
            ))}
          </div>
        )}

        {view === 'details' && (
        <div style={{ minWidth: nameWidth + 480, '--ad': `${nameWidth}px` } as React.CSSProperties}>
          <div
            className="sticky top-0 z-10 flex border-b text-[11.5px] font-semibold select-none"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
          >
            {columns.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => setSort((s) => ({ key: c.key, desc: s.key === c.key && !s.desc }))}
                className={`flex items-center gap-1 px-3 py-2 shrink-0 hover:bg-[var(--bg-hover)] ${c.className}`}
              >
                {c.label}
                {sort.key === c.key && (sort.desc ? <ArrowDown size={11} /> : <ArrowUp size={11} />)}
              </button>
            ))}
          </div>

          {shown.map((o) => (
            <div
              key={o.name}
              {...itemProps(o)}
              className={`flex items-center text-[12px] cursor-default select-none ${selected === o.name ? '' : 'hover:bg-[var(--bg-hover)]'}`}
              style={{ background: selected === o.name ? 'var(--accent-soft)' : undefined }}
            >
              {columns.map((c) => (
                <div key={c.key} className={`flex items-center gap-2 px-3 py-1 shrink-0 min-w-0 ${c.className}`}>
                  {c.key === 'name' && <ItemIcon kind={o.kind} />}
                  <span
                    className={`truncate ${c.key === 'comment' ? '' : 'font-mono-sql tabular-nums'}`}
                    style={{ color: c.key === 'name' ? 'var(--text)' : 'var(--text-muted)' }}
                    title={c.key === 'name' || c.key === 'comment' ? String(o[c.key] ?? '') : undefined}
                  >
                    {c.key === 'estimatedRows'
                      ? o.estimatedRows?.toLocaleString(locale) ?? '—'
                      : c.key === 'sizeBytes'
                      ? o.sizeBytes == null ? '—' : formatBytes(o.sizeBytes)
                      : o[c.key]}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
        )}

        {loading && !objects && (
          <div className="flex justify-center py-10">
            <Loader2 size={18} className="animate-spin" style={{ color: 'var(--accent)' }} />
          </div>
        )}
        {error && (
          <div className="px-4 py-6 text-[12px]" style={{ color: 'var(--err)' }}>
            {error}
          </div>
        )}
        {!loading && !error && objects && shown.length === 0 && (
          <div className="px-4 py-6 text-[12px]" style={{ color: 'var(--text-dim)' }}>
            {search ? L('Eşleşme yok') : L('Bu şemada {0} yok', noun)}
          </div>
        )}
      </div>
    </div>
  )
}

/** Soldaki ağaçla aynı simge ve renk */
function ItemIcon({ kind }: { kind: string }) {
  const [Icon, color] =
    kind === 'procedure' ? [FileCode2, 'var(--warn)'] as const
    : kind === 'function' ? [FunctionSquare, 'var(--ok)'] as const
    : kind === 'table' ? [Table2, 'var(--accent)'] as const
    : [Eye, 'var(--pg)'] as const
  return <Icon size={12.5} className="shrink-0" style={{ color }} />
}

function ToolButton({
  disabled,
  onClick,
  icon,
  children,
}: {
  disabled: boolean
  onClick: () => void
  icon: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[12px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40 disabled:pointer-events-none"
      style={{ color: 'var(--text-secondary)' }}
    >
      {icon} {children}
    </button>
  )
}
