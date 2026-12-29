import { useEffect } from 'react'

export function TabMenu({ x, y, items, onClose }: { x: number; y: number; items: { label: string; disabled?: boolean; run: () => void }[]; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('click', onClose)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', onClose)
    return () => {
      window.removeEventListener('click', onClose)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', onClose)
    }
  }, [onClose])

  return (
    <div
      role="menu"
      className="fixed z-50 min-w-[180px] rounded-xl p-1.5 animate-pop"
      style={{ left: Math.min(x, window.innerWidth - 195), top: y, background: 'var(--bg-elevated)', boxShadow: 'var(--shadow-md)' }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          onClick={() => {
            item.run()
            onClose()
          }}
          className="w-full px-2.5 py-1.5 rounded-lg text-[12px] text-left hover:bg-[var(--bg-hover)] disabled:opacity-40"
          style={{ color: 'var(--text)' }}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}
