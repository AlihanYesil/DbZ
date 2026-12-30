import { useState } from 'react'
import {
  AlertCircle,
  Bookmark,
  CheckCircle2,
  Clock,
  History,
  Play,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { HistoryEntry, SavedQuery } from '../types/db'
import { formatRelativeTime, formatSeconds } from '../lib/utils'
import { EngineBadge } from './EngineBadge'
import { L } from '../i18n'

interface HistoryDrawerProps {
  initialTab?: 'history' | 'saved'
  history: HistoryEntry[]
  savedQueries: SavedQuery[]
  onClose: () => void
  onOpenSql: (sql: string, connectionId?: string | null, database?: string | null, title?: string) => void
  onClearHistory: () => void
  onDeleteSaved: (id: string) => void
}

export function HistoryDrawer({
  initialTab = 'history',
  history,
  savedQueries,
  onClose,
  onOpenSql,
  onClearHistory,
  onDeleteSaved,
}: HistoryDrawerProps) {
  const [tab, setTab] = useState<'history' | 'saved'>(initialTab)
  const [search, setSearch] = useState('')
  const q = search.trim().toLowerCase()

  const filteredHistory = q
    ? history.filter(
        (h) =>
          h.sql.toLowerCase().includes(q) ||
          h.connectionName.toLowerCase().includes(q) ||
          h.database.toLowerCase().includes(q)
      )
    : history

  const filteredSaved = q
    ? savedQueries.filter((s) => s.name.toLowerCase().includes(q) || s.sql.toLowerCase().includes(q))
    : savedQueries

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end animate-fade"
      style={{ background: 'rgba(3, 6, 12, 0.45)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-[440px] h-full flex flex-col border-l animate-drawer"
        style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border-strong)', boxShadow: 'var(--shadow-lg)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-1 p-1 rounded-xl" style={{ background: 'var(--bg-editor)' }}>
            <button
              type="button"
              onClick={() => setTab('history')}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[12px] font-medium transition-colors"
              style={{
                background: tab === 'history' ? 'var(--bg-active)' : 'transparent',
                color: tab === 'history' ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              <History size={13} /> {L('Geçmiş (')}{history.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('saved')}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[12px] font-medium transition-colors"
              style={{
                background: tab === 'saved' ? 'var(--bg-active)' : 'transparent',
                color: tab === 'saved' ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              <Bookmark size={13} /> {L('Kayıtlı (')}{savedQueries.length})
            </button>
          </div>
          <div className="flex items-center gap-1">
            {tab === 'history' && history.length > 0 && (
              <button
                type="button"
                onClick={onClearHistory}
                title={L('Geçmişi Temizle')}
                className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--err)' }}
              >
                <Trash2 size={14} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Search */}
        <div className="px-4 py-2.5 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="relative">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-dim)' }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={L('SQL veya bağlantı içinde ara...')}
              className="w-full pl-8 pr-3 py-1.5 rounded-lg text-[12px] outline-none border"
              style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
            />
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {tab === 'history' ? (
            filteredHistory.length === 0 ? (
              <div className="py-16 text-center text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                {L('Henüz çalıştırılmış sorgu yok.')}
              </div>
            ) : (
              filteredHistory.map((h) => (
                <div
                  key={h.id}
                  className="group p-3 rounded-xl border transition-colors hover:border-[var(--accent-ring)] cursor-pointer"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                  onClick={() => {
                    onOpenSql(h.sql, h.connectionId, h.database)
                    onClose()
                  }}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <EngineBadge engine={h.engine} compact />
                      <span className="text-[11.5px] font-medium truncate">{h.connectionName}</span>
                      <span className="text-[10.5px] font-mono-sql truncate" style={{ color: 'var(--text-dim)' }}>
                        / {h.database}
                      </span>
                    </div>
                    <span className="text-[10.5px] shrink-0" style={{ color: 'var(--text-dim)' }}>
                      {formatRelativeTime(h.executedAt)}
                    </span>
                  </div>
                  <pre
                    className="text-[11.5px] font-mono-sql m-0 line-clamp-3 overflow-hidden whitespace-pre-wrap break-all"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {h.sql}
                  </pre>
                  <div className="flex items-center justify-between mt-2 pt-2 border-t text-[11px] tabular-nums" style={{ borderColor: 'var(--border)' }}>
                    <div className="flex items-center gap-2.5">
                      {h.ok ? (
                        <span className="inline-flex items-center gap-1" style={{ color: 'var(--ok)' }}>
                          <CheckCircle2 size={11.5} /> {h.rowCount} {L('satır')}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1" style={{ color: 'var(--err)' }}>
                          <AlertCircle size={11.5} /> {L('Hata')}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                        <Clock size={11} /> {formatSeconds(h.elapsedMs)}
                      </span>
                    </div>
                    <span className="inline-flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity font-medium" style={{ color: 'var(--accent)' }}>
                      <Play size={10.5} /> {L('Editörde Aç')}
                    </span>
                  </div>
                </div>
              ))
            )
          ) : filteredSaved.length === 0 ? (
            <div className="py-16 text-center text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
              {L('Henüz kayıtlı sorgu yok. SQL editöründe')} <strong>{L('Kaydet')}</strong> {L('ile ekleyebilirsiniz.')}
            </div>
          ) : (
            filteredSaved.map((sq) => (
              <div
                key={sq.id}
                className="group p-3 rounded-xl border transition-colors hover:border-[var(--accent-ring)] cursor-pointer"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}
                onClick={() => {
                  onOpenSql(sq.sql, sq.connectionId, sq.database, sq.name)
                  onClose()
                }}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[13px] font-semibold inline-flex items-center gap-1.5">
                    <Bookmark size={12.5} style={{ color: 'var(--warn)' }} /> {sq.name}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      onDeleteSaved(sq.id)
                    }}
                    className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-[var(--err-soft)] transition-opacity"
                    style={{ color: 'var(--err)' }}
                  >
                    <Trash2 size={12.5} />
                  </button>
                </div>
                <pre className="text-[11.5px] font-mono-sql m-0 line-clamp-3 whitespace-pre-wrap" style={{ color: 'var(--text-secondary)' }}>
                  {sq.sql}
                </pre>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
