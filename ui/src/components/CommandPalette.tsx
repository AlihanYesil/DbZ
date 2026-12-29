import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bookmark,
  FileCode2,
  History,
  Palette,
  Plus,
  Search,
  Server,
  Eye,
  Table2,
} from 'lucide-react'
import { ConnectionProfile, DbObjectInfo, SavedQuery } from '../types/db'
import { EngineBadge } from './EngineBadge'
import { L } from '../i18n'
import { ThemeId, THEMES } from '../lib/theme'
import { cachedTables, databaseKey, loadTables, OpenDatabase, rank } from '../lib/paletteSearch'

// Binlerce tabloda pencere takılmasın; daha fazlası yazdıkça süzülür
const MAX_SHOWN = 100

interface CommandPaletteProps {
  connections: ConnectionProfile[]
  savedQueries: SavedQuery[]
  /** Tabloları aranacak veritabanları */
  openDatabases: OpenDatabase[]
  onOpenTable: (conn: ConnectionProfile, db: string, obj: DbObjectInfo) => void
  onClose: () => void
  onNewConnection: () => void
  onOpenQuery: (conn: ConnectionProfile, sql?: string, title?: string) => void
  onSelectConnection: (conn: ConnectionProfile) => void
  onPickTheme: () => void
  onSetTheme: (id: ThemeId) => void
  onOpenHistory: () => void
}

interface PaletteAction {
  id: string
  group: string
  label: string
  subtitle?: string
  icon: React.ReactNode
  badge?: React.ReactNode
  run: () => void
}

export function CommandPalette({
  connections,
  savedQueries,
  openDatabases,
  onOpenTable,
  onClose,
  onNewConnection,
  onOpenQuery,
  onSelectConnection,
  onPickTheme,
  onSetTheme,
  onOpenHistory,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // veritabanı başına: tablolar, okunurken undefined, okunamadıysa hata
  const [tables, setTables] = useState<Record<string, DbObjectInfo[] | undefined>>(() =>
    Object.fromEntries(openDatabases.map((d) => [databaseKey(d), cachedTables(d)]))
  )
  const [failed, setFailed] = useState<Record<string, string>>({})

  useEffect(() => {
    let alive = true
    for (const d of openDatabases) {
      const key = databaseKey(d)
      loadTables(d).then(
        (list) => alive && setTables((prev) => ({ ...prev, [key]: list })),
        (e) => alive && setFailed((prev) => ({ ...prev, [key]: (e as Error).message }))
      )
    }
    return () => {
      alive = false
    }
    // pencere açılırken bir kez okunur
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const tableItems = useMemo(
    () =>
      openDatabases.flatMap((d) => {
        const conn = connections.find((c) => c.id === d.connectionId)
        if (!conn) return []
        return (tables[databaseKey(d)] ?? []).map((obj) => ({
          label: obj.name,
          detail: `${obj.schema === d.database ? '' : `${obj.schema}.${obj.name}  ·  `}${conn.name} / ${d.database}`,
          conn,
          database: d.database,
          obj,
        }))
      }),
    [openDatabases, connections, tables]
  )

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const { shown: actions, more } = useMemo<{ shown: PaletteAction[]; more: number }>(() => {
    const list: PaletteAction[] = [
      {
        id: 'act-new-conn',
        group: L('Hızlı İşlemler'),
        label: L('Yeni Veritabanı Bağlantısı'),
        subtitle: L('PostgreSQL veya SQL Server ekle'),
        icon: <Plus size={15} />,
        run: onNewConnection,
      },
      {
        id: 'act-history',
        group: L('Hızlı İşlemler'),
        label: L('Sorgu Geçmişi & Kayıtlı Sorgular'),
        subtitle: L('Son çalıştırılan sorguları aç'),
        icon: <History size={15} />,
        run: onOpenHistory,
      },
      {
        id: 'act-theme',
        group: L('Hızlı İşlemler'),
        label: L('Temayı Değiştir'),
        subtitle: L('Arayüz ve pencere başlık çubuğunu güncelle'),
        icon: <Palette size={15} />,
        run: onPickTheme,
      },
    ]

    for (const c of connections) {
      list.push({
        id: `conn-${c.id}`,
        group: L('Bağlantılar'),
        label: c.name,
        subtitle: `${c.host}:${c.port} / ${c.database}`,
        icon: <Server size={15} style={{ color: c.color }} />,
        badge: <EngineBadge engine={c.engine} compact />,
        run: () => onSelectConnection(c),
      })
      list.push({
        id: `q-${c.id}`,
        group: L('Yeni SQL Sorgusu'),
        label: L('{0} — Yeni Sorgu', c.name),
        subtitle: L('{0} üzerinde SQL editörü aç', c.database),
        icon: <FileCode2 size={15} style={{ color: 'var(--accent)' }} />,
        badge: <EngineBadge engine={c.engine} compact />,
        run: () => onOpenQuery(c),
      })
    }

    for (const sq of savedQueries) {
      const target = connections.find((c) => c.id === sq.connectionId) ?? connections[0]
      if (!target) continue
      list.push({
        id: `sq-${sq.id}`,
        group: L('Kayıtlı Sorgular'),
        label: sq.name,
        subtitle: sq.sql.slice(0, 80).replace(/\s+/g, ' '),
        icon: <Bookmark size={15} style={{ color: 'var(--warn)' }} />,
        run: () => onOpenQuery(target, sq.sql, sq.name),
      })
    }

    if (!query.trim()) return { shown: list, more: 0 }
    for (const t of THEMES) {
      list.push({ id: `theme-${t.id}`, group: L('Tema'), label: t.name, icon: <Palette size={15} style={{ color: t.colors[2] }} />, run: () => onSetTheme(t.id) })
    }
    const hits = rank(
      [...tableItems, ...list.map((action) => ({ label: action.label, detail: `${action.subtitle ?? ''} ${action.group}`, action }))],
      query
    )
    const shown = hits.slice(0, MAX_SHOWN).map((hit): PaletteAction => {
      if ('action' in hit) return hit.action
      const { conn, database, obj, label, detail } = hit
      const isTable = obj.kind === 'table'
      return {
        id: `tbl-${conn.id}:${database}:${obj.schema}:${obj.name}`,
        group: isTable ? L('Tablo') : 'View',
        label,
        subtitle: detail,
        icon: isTable ? <Table2 size={15} style={{ color: 'var(--accent)' }} /> : <Eye size={15} style={{ color: 'var(--accent)' }} />,
        badge: <EngineBadge engine={conn.engine} compact />,
        run: () => onOpenTable(conn, database, obj),
      }
    })
    return { shown, more: hits.length - shown.length }
  }, [tableItems, onOpenTable, connections, savedQueries, query, onNewConnection, onOpenHistory, onPickTheme, onSetTheme, onSelectConnection, onOpenQuery])

  useEffect(() => {
    setActiveIdx(0)
  }, [query])

  useEffect(() => {
    listRef.current?.querySelector('[data-active]')?.scrollIntoView({ block: 'nearest' })
  }, [activeIdx])

  const reading = openDatabases.some((d) => !tables[databaseKey(d)] && !failed[databaseKey(d)])
  const status = [
    reading && L('Tablolar okunuyor…'),
    ...openDatabases.filter((d) => failed[databaseKey(d)]).map((d) => L('{0} tabloları okunamadı: {1}', d.database, failed[databaseKey(d)])),
    more > 0 && L('{0} sonuç daha var, aramayı daraltın', more),
    openDatabases.length === 0 && L('Tablo aramak için soldan bir veritabanı açın'),
  ].filter(Boolean)

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose()
    else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIdx((i) => Math.min(actions.length - 1, i + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx((i) => Math.max(0, i - 1))
    } else if (e.key === 'Enter' && actions[activeIdx]) {
      e.preventDefault()
      actions[activeIdx].run()
      onClose()
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh] px-4 animate-fade"
      style={{ background: 'rgba(3, 6, 12, 0.65)', backdropFilter: 'blur(6px)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-[560px] rounded-2xl overflow-hidden animate-pop"
        style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3.5 border-b" style={{ borderColor: 'var(--border)' }}>
          <Search size={17} style={{ color: 'var(--accent)' }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKey}
            placeholder={L('Tablo, bağlantı, sorgu veya komut ara...')}
            className="flex-1 bg-transparent outline-none text-[14px]"
            style={{ color: 'var(--text)' }}
          />
          <kbd className="px-1.5 py-0.5 rounded text-[10px] font-mono-sql" style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}>
            ESC
          </kbd>
        </div>

        <div ref={listRef} className="max-h-[380px] overflow-y-auto p-2 space-y-0.5">
          {actions.length === 0 ? (
            <div className="py-10 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              {L('Eşleşen sonuç bulunamadı.')}
            </div>
          ) : (
            actions.map((a, idx) => (
              <button
                key={a.id}
                type="button"
                data-active={idx === activeIdx || undefined}
                // liste klavyeyle kayarken duran fare seçimi çalmasın
                onMouseMove={() => idx !== activeIdx && setActiveIdx(idx)}
                onClick={() => {
                  a.run()
                  onClose()
                }}
                className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-colors"
                style={{
                  background: idx === activeIdx ? 'var(--bg-active)' : 'transparent',
                }}
              >
                <span className="shrink-0" style={{ color: idx === activeIdx ? 'var(--accent)' : 'var(--text-muted)' }}>
                  {a.icon}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium truncate">{a.label}</div>
                  {a.subtitle && (
                    <div className="text-[11px] truncate font-mono-sql" style={{ color: 'var(--text-dim)' }}>
                      {a.subtitle}
                    </div>
                  )}
                </div>
                {a.badge}
                <span className="text-[10px] shrink-0" style={{ color: 'var(--text-dim)' }}>
                  {a.group}
                </span>
              </button>
            ))
          )}
        </div>
        {status.length > 0 && (
          <div className="px-4 py-2 border-t text-[11px] space-y-0.5" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
            {status.map((line) => (
              <div key={String(line)} className="truncate" title={String(line)}>
                {line}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
