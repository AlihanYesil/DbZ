import { Fragment } from 'react'
import { LucideIcon } from 'lucide-react'

export interface ToolbarItem {
  id: string
  label: string
  icon: LucideIcon
  color: string
  title?: string
  active?: boolean
  onClick: () => void
}

/** Navicat tarzı büyük simgeli araç çubuğu; gruplar ince çizgiyle ayrılır. */
export function Toolbar({ groups }: { groups: ToolbarItem[][] }) {
  return (
    <nav
      className="flex items-stretch gap-1 px-2 py-1 border-b shrink-0 overflow-x-auto select-none"
      style={{ background: 'var(--bg-chrome)', borderColor: 'var(--border)' }}
    >
      {groups.map((items, g) => (
        <Fragment key={g}>
          {g > 0 && <div className="w-px my-1.5 mx-1 shrink-0" style={{ background: 'var(--border-strong)' }} />}
          {items.map(({ id, label, icon: Icon, color, title, active, onClick }) => (
            <button
              key={id}
              type="button"
              title={title}
              onClick={onClick}
              className={`flex flex-col items-center justify-center gap-0.5 min-w-[68px] px-2 py-1 rounded-lg shrink-0 text-[11px] font-medium transition-colors ${active ? '' : 'hover:bg-[var(--bg-hover)]'}`}
              style={{ background: active ? 'var(--accent-soft)' : undefined, color: 'var(--text-secondary)' }}
            >
              <Icon size={22} strokeWidth={1.6} style={{ color }} />
              <span className="whitespace-nowrap">{label}</span>
            </button>
          ))}
        </Fragment>
      ))}
    </nav>
  )
}
