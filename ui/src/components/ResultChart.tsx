// Sorgu sonucundan tek serili grafik. Değerlerin tablo görünümü "Sonuçlar" sekmesidir.
import { useState } from 'react'
import { QueryResult } from '../types/db'
import { L, locale } from '../i18n'

const MAX = 200
const W = 900
const H = 340
const LEFT = 70
const BOTTOM = 60
const TOP = 12

const field = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }

export function ResultChart({ result, dark }: { result: QueryResult; dark: boolean }) {
  const columns = result.columns
  const numeric = columns.map((c, i) => ({ c, i })).filter((x) => x.c.isNumeric)
  const [x, setX] = useState(() => Math.max(0, columns.findIndex((c) => !c.isNumeric)))
  const [y, setY] = useState(() => numeric.find((n) => n.i !== x)?.i ?? numeric[0]?.i ?? -1)
  const [kind, setKind] = useState<'bar' | 'line'>('bar')
  const [hover, setHover] = useState<number | null>(null)

  if (!numeric.length || !result.rows.length) {
    return <div className="p-6 text-[12px]" style={{ color: 'var(--text-muted)' }}>{L('Grafik için en az bir sayısal sütun ve bir satır gerekir.')}</div>
  }

  const column = numeric.some((n) => n.i === y) ? y : numeric[0].i
  const points = result.rows.slice(0, MAX).map((r) => ({ label: String(r[x] ?? 'NULL'), value: Number(r[column] ?? 0) || 0 }))
  const top = Math.max(0, ...points.map((p) => p.value))
  const bottom = Math.min(0, ...points.map((p) => p.value))
  // eksen yuvarlak sayılarla bölünür: 1, 2, 5 × 10ⁿ
  const rough = (top - bottom || 1) / 4
  const unit = 10 ** Math.floor(Math.log10(rough))
  const tick = unit * ([1, 2, 5, 10].find((m) => m * unit >= rough) ?? 10)
  const max = Math.ceil(top / tick) * tick
  const min = Math.floor(bottom / tick) * tick
  const span = max - min || 1
  const ticks = Array.from({ length: Math.round(span / tick) + 1 }, (_, i) => min + i * tick)
  const step = (W - LEFT - 12) / points.length
  const py = (v: number) => TOP + ((max - v) / span) * (H - TOP - BOTTOM)
  const px = (i: number) => LEFT + i * step + step / 2
  const bar = Math.max(1, Math.min(48, step - 2))
  const color = dark ? '#3987e5' : '#2a78d6'
  const format = (v: number) => v.toLocaleString(locale, { maximumFractionDigits: 2 })
  const every = Math.ceil(points.length / 12)

  // veri ucu yuvarlak, taban düz
  const barPath = (i: number, v: number) => {
    const left = px(i) - bar / 2
    const base = py(0)
    const end = py(v)
    const r = Math.min(4, bar / 2, Math.abs(base - end))
    const s = v >= 0 ? 1 : -1
    return `M${left} ${base}V${end + s * r}Q${left} ${end} ${left + r} ${end}H${left + bar - r}Q${left + bar} ${end} ${left + bar} ${end + s * r}V${base}Z`
  }

  return (
    <div className="flex flex-col h-full overflow-auto p-3 gap-2 text-[12px]">
      <div className="flex items-center gap-2 flex-wrap">
        <label>{L('Etiket')} <select aria-label={L('Grafik etiketi')} value={x} onChange={(e) => setX(Number(e.target.value))} className="px-2 py-1 rounded-lg border" style={field}>{columns.map((c, i) => <option key={i} value={i}>{c.name}</option>)}</select></label>
        <label>{L('Değer')} <select aria-label={L('Grafik değeri')} value={column} onChange={(e) => setY(Number(e.target.value))} className="px-2 py-1 rounded-lg border" style={field}>{numeric.map((n) => <option key={n.i} value={n.i}>{n.c.name}</option>)}</select></label>
        <select aria-label={L('Grafik türü')} value={kind} onChange={(e) => setKind(e.target.value as 'bar' | 'line')} className="px-2 py-1 rounded-lg border" style={field}>
          <option value="bar">{L('Sütun')}</option>
          <option value="line">{L('Çizgi')}</option>
        </select>
        {result.rows.length > MAX && <span style={{ color: 'var(--text-dim)' }}>{L('İlk')} {MAX} {L('satır çiziliyor.')}</span>}
        <span className="ml-auto tabular-nums" style={{ color: 'var(--text-secondary)' }}>
          {hover !== null && points[hover] ? `${points[hover].label}: ${format(points[hover].value)}` : `${columns[column].name}`}
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" style={{ maxHeight: '100%' }} role="img" aria-label={L('{0} grafiği', columns[column].name)} onMouseLeave={() => setHover(null)}>
        {ticks.map((v) => {
          return (
            <g key={v}>
              <line x1={LEFT} x2={W - 12} y1={py(v)} y2={py(v)} stroke="var(--border)" />
              <text x={LEFT - 6} y={py(v) + 3} textAnchor="end" fontSize="10" fill="var(--text-muted)">{format(v)}</text>
            </g>
          )
        })}
        {kind === 'bar'
          ? points.map((p, i) => <path key={i} d={barPath(i, p.value)} fill={color} opacity={hover === null || hover === i ? 1 : 0.55} />)
          : <polyline points={points.map((p, i) => `${px(i)},${py(p.value)}`).join(' ')} fill="none" stroke={color} strokeWidth={2} />}
        {kind === 'line' && hover !== null && points[hover] && <circle cx={px(hover)} cy={py(points[hover].value)} r={4} fill={color} stroke="var(--bg-surface)" strokeWidth={2} />}
        {points.map((p, i) => i % every === 0 && (
          <text key={i} x={px(i)} y={H - BOTTOM + 14} fontSize="10" textAnchor="end" transform={`rotate(-30 ${px(i)} ${H - BOTTOM + 14})`} fill="var(--text-muted)">{p.label.slice(0, 18)}</text>
        ))}
        {points.map((_, i) => <rect key={i} x={LEFT + i * step} y={TOP} width={step} height={H - TOP - BOTTOM} fill="transparent" onMouseEnter={() => setHover(i)} />)}
      </svg>
    </div>
  )
}
