import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Bookmark,
  FileCode2,
  History,
  Moon,
  Plus,
  Search,
  Server,
  Sun,
} from 'lucide-react'
import { ConnectionProfile, SavedQuery } from '../types/db'
import { EngineBadge } from './EngineBadge'
import { L } from '../i18n'

interface CommandPaletteProps {
  connections: ConnectionProfile[]
  savedQueries: SavedQuery[]
  theme: 'dark' | 'light'
  onClose: () => void
  onNewConnection: () => void
  onOpenQuery: (conn: ConnectionProfile, sql?: string, title?: string) => void
  onSelectConnection: (conn: ConnectionProfile) => void
  onToggleTheme: () => void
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
  theme,
  onClose,
  onNewConnection,
  onOpenQuery,
  onSelectConnection,
  onToggleTheme,
  onOpenHistory,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const actions = useMemo<PaletteAction[]>(() => {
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
        label: theme === 'dark' ? L('Açık Temaya Geç') : L('Koyu Temaya Geç'),
        subtitle: L('Arayüz ve pencere başlık çubuğunu güncelle'),
        icon: theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />,
        run: onToggleTheme,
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

    const q = query.trim().toLowerCase()
    if (!q) return list
    return list.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        (a.subtitle ?? '').toLowerCase().includes(q) ||
        a.group.toLowerCase().includes(q)
    )
  }, [connections, savedQueries, query, theme, onNewConnection, onOpenHistory, onToggleTheme, onSelectConnection, onOpenQuery])

  useEffect(() => {
    setActiveIdx(0)
  }, [query])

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
            placeholder={L('Bağlantı, sorgu veya komut ara...')}
            className="flex-1 bg-transparent outline-none text-[14px]"
            style={{ color: 'var(--text)' }}
          />
          <kbd className="px-1.5 py-0.5 rounded text-[10px] font-mono-sql" style={{ background: 'var(--bg-elevated)', color: 'var(--text-muted)' }}>
            ESC
          </kbd>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-2 space-y-0.5">
          {actions.length === 0 ? (
            <div className="py-10 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              {L('Eşleşen komut bulunamadı.')}
            </div>
          ) : (
            actions.map((a, idx) => (
              <button
                key={a.id}
                type="button"
                onMouseEnter={() => setActiveIdx(idx)}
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
      </div>
    </div>
  )
}
