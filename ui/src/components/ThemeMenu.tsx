import { useEffect } from 'react'
import { Check } from 'lucide-react'
import { L } from '../i18n'
import { ThemeId, THEMES } from '../lib/theme'

/** Tema hemen uygulanır, menü açık kalır: temalar art arda denenebilir */
export function ThemeMenu({ value, onChange, onClose }: { value: ThemeId; onChange: (id: ThemeId) => void; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])

  return (
    <div className="fixed inset-0 z-50" onClick={onClose}>
      <div
        role="menu"
        aria-label={L('Tema')}
        className="absolute right-3 top-12 w-[210px] rounded-xl p-1.5 animate-pop"
        style={{ background: 'var(--bg-elevated)', boxShadow: 'var(--shadow-md)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {THEMES.map((t) => (
          <button
            key={t.id}
            type="button"
            role="menuitemradio"
            aria-checked={t.id === value}
            autoFocus={t.id === value}
            onClick={() => onChange(t.id)}
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[12px] text-left hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text)', background: t.id === value ? 'var(--bg-active)' : undefined }}
          >
            <span className="flex w-9 h-5 rounded-md overflow-hidden border shrink-0" style={{ borderColor: 'var(--border-strong)' }}>
              {t.colors.map((c, i) => (
                <span key={i} className="flex-1" style={{ background: c }} />
              ))}
            </span>
            <span className="flex-1">{t.name}</span>
            {t.id === value && <Check size={14} style={{ color: 'var(--accent)' }} />}
          </button>
        ))}
      </div>
    </div>
  )
}
