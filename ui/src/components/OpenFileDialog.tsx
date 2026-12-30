// Windows'tan açılan .sql dosyasının hangi bağlantıda açılacağını sorar.
import { FileCode2, Plus, X } from 'lucide-react'
import { ConnectionProfile } from '../types/db'
import { EngineBadge } from './EngineBadge'
import { L } from '../i18n'

export function OpenFileDialog({ names, connections, preferred, onPick, onNewConnection, onClose }: {
  names: string[]
  connections: ConnectionProfile[]
  preferred?: string
  onPick: (conn: ConnectionProfile) => void
  onNewConnection: () => void
  onClose: () => void
}) {
  const first = connections.some((c) => c.id === preferred) ? preferred : connections[0]?.id
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade"
      style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') return onClose()
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        e.preventDefault()
        const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-connection]')]
        const at = items.indexOf(document.activeElement as HTMLElement)
        items[Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
      }}
    >
      <div role="dialog" aria-label={L('Hangi bağlantıda açılsın?')} className="w-full max-w-[460px] max-h-full flex flex-col rounded-2xl overflow-hidden text-[12.5px] animate-pop" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}>
        <div className="flex items-center gap-2 px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <h3 className="text-[14px] font-semibold">{L('Hangi bağlantıda açılsın?')}</h3>
          <button type="button" onClick={onClose} title={L('Kapat')} className="ml-auto p-1 rounded-lg hover:bg-[var(--bg-hover)]">
            <X size={15} />
          </button>
        </div>
        <div className="px-4 pt-3 space-y-1">
          {names.slice(0, 5).map((name, i) => (
            <div key={i} className="flex items-center gap-2 font-mono-sql break-all" style={{ color: 'var(--text-secondary)' }}>
              <FileCode2 size={13} className="shrink-0" style={{ color: 'var(--accent)' }} /> {name}
            </div>
          ))}
          {names.length > 5 && <div style={{ color: 'var(--text-dim)' }}>{L('ve {0} dosya daha', names.length - 5)}</div>}
        </div>
        <div className="p-3 space-y-0.5 overflow-auto">
          {connections.map((c) => (
            <button
              key={c.id}
              type="button"
              data-connection={c.id}
              autoFocus={c.id === first}
              onClick={() => onPick(c)}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left hover:bg-[var(--bg-hover)] focus:bg-[var(--accent-soft)] outline-none"
            >
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: c.color || 'var(--accent)' }} />
              <span className="flex-1 truncate font-medium">{c.name}</span>
              <EngineBadge engine={c.engine} compact />
            </button>
          ))}
          {connections.length === 0 && (
            <button type="button" autoFocus onClick={onNewConnection} className="w-full inline-flex items-center gap-2 px-2.5 py-2 rounded-lg hover:bg-[var(--bg-hover)]">
              <Plus size={13} /> {L('Önce bir bağlantı ekleyin')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
