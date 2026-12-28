import { ENGINES } from '../lib/utils'
import { DbEngine } from '../types/db'

// assets/dbZ.ico ile aynı çizim (pencere ve görev çubuğu simgesi)
export function DbzLogo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 256 256" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="dbzGrad" x1="0" y1="0" x2="256" y2="256" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0ea5e9" />
          <stop offset="100%" stopColor="#4f46e5" />
        </linearGradient>
      </defs>
      <rect x="8" y="8" width="240" height="240" rx="52" fill="url(#dbzGrad)" />
      <ellipse cx="128" cy="64" rx="72" ry="24" fill="white" />
      <rect x="56" y="64" width="144" height="128" fill="white" />
      <ellipse cx="128" cy="192" rx="72" ry="24" fill="white" />
      <path d="M200 64a72 24 0 0 1-144 0" stroke="#2d78e6" strokeWidth="9" />
      <path d="M94 112h68L94 180h68" stroke="#312e81" strokeWidth="22" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function EngineBadge({ engine, compact = false }: { engine: DbEngine; compact?: boolean }) {
  const { css, short } = ENGINES[engine]
  return (
    <span
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold tracking-wide shrink-0"
      style={{
        background: `var(--${css}-soft)`,
        color: `var(--${css})`,
      }}
    >
      <span
        className="w-1.5 h-1.5 rounded-full"
        style={{ background: `var(--${css})` }}
      />
      {compact || engine !== 'mssql' ? short : 'MSSQL'}
    </span>
  )
}
