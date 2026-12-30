import {
  ArrowRight,
  Clock,
  Command,
  FileCode2,
  Plus,
  ShieldCheck,
  Zap,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react'
import { ConnectionProfile, HistoryEntry } from '../types/db'
import { formatRelativeTime, formatSeconds } from '../lib/utils'
import { EngineBadge, DbzLogo } from './EngineBadge'
import { ConnectionFiles } from './ConnectionFiles'
import { L } from '../i18n'

interface HomeLaunchpadProps {
  connections: ConnectionProfile[]
  history: HistoryEntry[]
  connectedIds: Set<string>
  onNewConnection: () => void
  onOpenQuery: (conn: ConnectionProfile, sql?: string) => void
  onConnect: (conn: ConnectionProfile) => void
  onOpenPalette: () => void
  onConnectionsImported: () => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

export function HomeLaunchpad({
  connections,
  history,
  connectedIds,
  onNewConnection,
  onOpenQuery,
  onConnect,
  onOpenPalette,
  onConnectionsImported,
  onToast,
}: HomeLaunchpadProps) {
  return (
    <div className="h-full w-full overflow-y-auto bg-dot-grid">
      <div className="max-w-[960px] mx-auto px-8 py-12 space-y-10">
        {/* Hero */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <DbzLogo size={42} />
              <div>
                <h1 className="text-[28px] font-bold tracking-tight leading-none">
                  db<span style={{ color: 'var(--accent)' }}>Z</span>
                </h1>
                <p className="text-[12.5px] mt-1" style={{ color: 'var(--text-muted)' }}>
                  {L('PostgreSQL, SQL Server, MySQL / MariaDB, Oracle, MongoDB, Redis ve SQLite için ultra-hızlı yerel veritabanı istemcisi')}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-4 pt-1 text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>
              <span className="inline-flex items-center gap-1.5">
                <Zap size={13} style={{ color: 'var(--accent)' }} /> {L('Yerel .NET 10')}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck size={13} style={{ color: 'var(--ok)' }} /> {L('Şifreli Kayıt')}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onOpenPalette}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-[12.5px] font-medium border transition-colors hover:bg-[var(--bg-hover)]"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
            >
              <Command size={14} /> {L('Komut Paleti')}
              <kbd className="px-1.5 py-0.5 rounded text-[10px] font-mono-sql" style={{ background: 'var(--bg-elevated)' }}>Ctrl+K</kbd>
            </button>
            <button
              type="button"
              onClick={onNewConnection}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-[12.5px] font-semibold text-white transition-all hover:brightness-110 shadow-lg"
              style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #6366f1 100%)' }}
            >
              <Plus size={15} /> {L('Yeni Bağlantı')}
            </button>
          </div>
        </div>

        {/* Connections Grid */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[12px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              {L('Bağlantılarınız (')}{connections.length})
            </h2>
            <ConnectionFiles connections={connections} onImported={onConnectionsImported} onToast={onToast} />
          </div>

          {connections.length === 0 ? (
            <div
              className="rounded-2xl border border-dashed p-10 text-center space-y-4"
              style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)' }}
            >
              <div className="flex items-center justify-center gap-3">
                <div className="px-3.5 py-2 rounded-xl text-[12.5px] font-semibold" style={{ background: 'var(--pg-soft)', color: 'var(--pg)' }}>
                  PostgreSQL
                </div>
                <div className="px-3.5 py-2 rounded-xl text-[12.5px] font-semibold" style={{ background: 'var(--mssql-soft)', color: 'var(--mssql)' }}>
                  MS SQL Server
                </div>
                <div className="px-3.5 py-2 rounded-xl text-[12.5px] font-semibold" style={{ background: 'var(--mysql-soft)', color: 'var(--mysql)' }}>
                  MySQL / MariaDB
                </div>
                <div className="px-3.5 py-2 rounded-xl text-[12.5px] font-semibold" style={{ background: 'var(--redis-soft)', color: 'var(--redis)' }}>
                  Redis
                </div>
                <div className="px-3.5 py-2 rounded-xl text-[12.5px] font-semibold" style={{ background: 'var(--sqlite-soft)', color: 'var(--sqlite)' }}>
                  SQLite
                </div>
              </div>
              <div className="max-w-md mx-auto space-y-1">
                <h3 className="text-[16px] font-semibold">{L('İlk veritabanı bağlantınızı oluşturun')}</h3>
                <p className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                  {L('Bağlantı URI veya string\'i yapıştırarak saniyeler içinde başlayabilir, tablolarınızı görüntüleyebilir ve SQL sorguları çalıştırabilirsiniz.')}
                </p>
              </div>
              <button
                type="button"
                onClick={onNewConnection}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-[13px] font-semibold text-white"
                style={{ background: 'var(--accent-solid)' }}
              >
                <Plus size={15} /> {L('Bağlantı Ekle')}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {connections.map((c) => {
                const isConnected = connectedIds.has(c.id)
                return (
                  <div
                    key={c.id}
                    className="group rounded-2xl border p-4 flex flex-col gap-3 transition-all hover:border-[var(--accent-ring)] hover:-translate-y-0.5 cursor-pointer"
                    style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)', boxShadow: '0 4px 16px rgba(0,0,0,0.12)' }}
                    onClick={() => onConnect(c)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="w-3 h-3 rounded-full shrink-0"
                          style={{
                            background: c.color,
                            boxShadow: isConnected ? `0 0 12px ${c.color}` : undefined,
                          }}
                        />
                        <div className="min-w-0">
                          <div className="text-[14px] font-semibold truncate">{c.name}</div>
                          <div className="text-[11px] font-mono-sql truncate" style={{ color: 'var(--text-dim)' }}>
                            {c.engine === 'sqlite' ? c.host : `${c.host}:${c.port}`}{c.database && c.engine !== 'sqlite' ? ` / ${c.database}` : ''}
                          </div>
                        </div>
                      </div>
                      <EngineBadge engine={c.engine} />
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t text-[11.5px]" style={{ borderColor: 'var(--border)' }}>
                      <span style={{ color: isConnected ? 'var(--ok)' : 'var(--text-muted)' }}>
                        {isConnected ? L('● Bağlı') : c.lastConnectedAt ? L('Son: {0}', formatRelativeTime(c.lastConnectedAt)) : L('Hazır')}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          onOpenQuery(c)
                        }}
                        className="inline-flex items-center gap-1 font-semibold px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)]"
                        style={{ color: 'var(--accent)' }}
                      >
                        <FileCode2 size={12.5} /> {L('Sorgu')} <ArrowRight size={11.5} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>

        {/* Recent Queries + Shortcuts */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="md:col-span-2 space-y-2.5">
            <h2 className="text-[12px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              {L('Son Sorgular')}
            </h2>
            <div className="rounded-2xl border overflow-hidden divide-y" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
              {history.length === 0 ? (
                <div className="p-6 text-center text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                  {L('Çalıştırdığınız sorgular burada listelenecek.')}
                </div>
              ) : (
                history.slice(0, 5).map((h) => {
                  const target = connections.find((c) => c.id === h.connectionId)
                  return (
                    <div
                      key={h.id}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
                      style={{ borderColor: 'var(--border)' }}
                      onClick={() => target && onOpenQuery(target, h.sql)}
                    >
                      <div className="min-w-0 flex items-center gap-2.5">
                        {h.ok ? (
                          <CheckCircle2 size={14} style={{ color: 'var(--ok)' }} className="shrink-0" />
                        ) : (
                          <AlertCircle size={14} style={{ color: 'var(--err)' }} className="shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="text-[12px] font-mono-sql truncate">{h.sql.replace(/\s+/g, ' ')}</div>
                          <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
                            {h.connectionName} • {h.database}
                          </div>
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 text-[11px] tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                        <Clock size={11} /> {formatSeconds(h.elapsedMs)}
                      </span>
                    </div>
                  )
                })
              )}
            </div>
          </div>

          <div className="space-y-2.5">
            <h2 className="text-[12px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
              {L('Kısayollar')}
            </h2>
            <div className="rounded-2xl border p-4 space-y-2.5 text-[12px]" style={{ background: 'var(--bg-surface)', borderColor: 'var(--border)' }}>
              <ShortcutRow keys="Ctrl + F" label={L('Yeni sorgu sekmesi')} />
              <ShortcutRow keys="Ctrl + K" label={L('Komut paleti')} />
              <ShortcutRow keys="Ctrl + Enter" label={L('Sorguyu çalıştır')} />
              <ShortcutRow keys="F5" label={L('Seçili / tüm sorgu')} />
              <ShortcutRow keys="Ctrl + Shift + F" label={L('SQL formatla')} />
              <ShortcutRow keys="Esc" label={L('Seçimi kapat / değişiklikleri geri al')} />
              <ShortcutRow keys="Ctrl + S" label={L('Kaydet (sorgu / tablo değişiklikleri)')} />
              <ShortcutRow keys="F2" label={L('Seçili hücreyi düzenle')} />
              <ShortcutRow keys="F5" label={L('Açık tabloyu yenile')} />
              <ShortcutRow keys="Ctrl + W" label={L('Sekmeyi kapat')} />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function ShortcutRow({ keys, label }: { keys: string; label: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
      <kbd
        className="px-2 py-0.5 rounded-md text-[10.5px] font-mono-sql border shrink-0"
        style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
      >
        {keys}
      </kbd>
    </div>
  )
}
