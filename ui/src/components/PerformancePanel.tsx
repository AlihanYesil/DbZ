// Sunucu İzleme > Performans: yoğunluk, işlemci ve en çok yoran sorgular
import React, { useCallback, useEffect, useState } from 'react'
import { ExternalLink, RefreshCw } from 'lucide-react'
import { ConnectionProfile } from '../types/db'
import { CpuPoint, explainMonitorError, perSecond, readCpu, readSample, readTop, Sample, TopOrder, TopQuery } from '../lib/performance'
import { L, locale } from '../i18n'

const EVERY = 3000
const KEEP = 100 // 5 dakika
const W = 400
const H = 96

const fmt = (v: number, digits = 1) => v.toLocaleString(locale, { maximumFractionDigits: digits })
const ms = (v: number) => (v >= 60000 ? L('{0} dk', fmt(v / 60000)) : v >= 1000 ? L('{0} sn', fmt(v / 1000)) : `${fmt(v)} ms`)

const percent = (v: number) => L('%{0}', fmt(v, 0))

interface Point {
  value: number
  label: string
}

function Trend({ title, points, max, format = fmt, empty }: { title: string; points: Point[]; max?: number; format?: (v: number) => string; empty: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const peak = Math.max(...points.map((p) => p.value), 0)
  const top = max ?? (Math.ceil(peak * 1.1) || 1)
  const x = (i: number) => (points.length < 2 ? W : (i / (points.length - 1)) * W)
  const y = (v: number) => H - 2 - (Math.min(v, top) / top) * (H - 6)
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join('')
  const at = hover !== null ? points[hover] : undefined
  return (
    <div className="flex-1 min-w-[260px] rounded-lg border p-2.5" style={{ borderColor: 'var(--border)' }}>
      <div className="flex justify-between gap-2 mb-1.5">
        <span className="font-semibold">{title}</span>
        <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
          {at ? `${at.label}: ${format(at.value)}` : points.length > 1 ? L('en yüksek {0}', format(peak)) : ''}
        </span>
      </div>
      {points.length < 2 ? (
        <div className="flex items-center justify-center text-center" style={{ height: H, color: 'var(--text-dim)' }}>{empty}</div>
      ) : (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="w-full block"
          style={{ height: H }}
          role="img"
          aria-label={`${title}: ${format(points[points.length - 1].value)}`}
          onMouseMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            setHover(Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - box.x) / box.width) * (points.length - 1)))))
          }}
          onMouseLeave={() => setHover(null)}
        >
          {[0, 0.5, 1].map((f) => (
            <line key={f} x1={0} x2={W} y1={y(top * f)} y2={y(top * f)} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
          ))}
          <path d={`${line}L${W} ${H}L0 ${H}Z`} fill="var(--accent)" opacity={0.12} />
          <path d={line} fill="none" stroke="var(--accent)" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          {hover !== null && at && <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} stroke="var(--text-muted)" vectorEffect="non-scaling-stroke" />}
        </svg>
      )}
    </div>
  )
}

const Tile = ({ label, value, warn, title }: { label: string; value: string; warn?: boolean; title?: string }) => (
  <div className="flex-1 min-w-[120px] rounded-lg border px-3 py-2" style={{ borderColor: 'var(--border)' }} title={title}>
    <div style={{ color: 'var(--text-muted)' }}>{label}</div>
    <div className="text-[19px] font-semibold tabular-nums" style={{ color: warn ? 'var(--warn)' : 'var(--text)' }}>{value}</div>
  </div>
)

const ErrorText = ({ text }: { text: string }) =>
  text ? <div className="rounded-lg p-2 break-words whitespace-pre-line" style={{ background: 'var(--err-soft)', color: 'var(--err)' }}>{text}</div> : null

export function PerformancePanel({ conn, onOpenQuery }: { conn: ConnectionProfile; onOpenQuery: (database: string, sql: string) => void }) {
  const { id, database, engine } = conn
  const [samples, setSamples] = useState<Sample[]>([])
  const [cpu, setCpu] = useState<CpuPoint[]>([])
  const [error, setError] = useState('')
  const [order, setOrder] = useState<TopOrder>('cpu')
  const [top, setTop] = useState<TopQuery[] | null>(null)
  const [topError, setTopError] = useState('')

  useEffect(() => {
    let timer = 0
    let alive = true
    let cpuAt = 0
    // sıradaki ölçüm bir önceki bitince başlar: yavaş sunucuda istekler birikmez
    const tick = async () => {
      try {
        const sample = await readSample(id, database, engine)
        if (!alive) return
        setSamples((prev) => [...prev.slice(1 - KEEP), sample])
        setError('')
        if (engine === 'mssql' && Date.now() - cpuAt > 60000) {
          cpuAt = Date.now()
          const history = await readCpu(id, database)
          if (alive) setCpu(history)
        }
      } catch (e) {
        if (alive) setError(explainMonitorError((e as Error).message))
      }
      if (alive) timer = window.setTimeout(() => void tick(), EVERY)
    }
    void tick()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [id, database, engine])

  const [round, setRound] = useState(0)
  useEffect(() => {
    let alive = true
    setTop(null)
    setTopError('')
    readTop(id, database, engine, order).then(
      (list) => alive && setTop(list),
      (e) => alive && setTopError(explainMonitorError((e as Error).message))
    )
    return () => {
      alive = false
    }
  }, [id, database, engine, order, round])

  const now = samples[samples.length - 1]
  const rates = samples.flatMap((s, i) => {
    const value = perSecond(samples[i - 1], s)
    return value === null ? [] : [{ value, label: new Date(s.at).toLocaleTimeString(locale) }]
  })
  const rate = rates[rates.length - 1]
  const lastCpu = cpu[cpu.length - 1]
  const rateLabel = engine === 'postgres' ? L('Saniyedeki işlem') : L('Saniyedeki sorgu')
  const noCounter = now?.total === null
  const openable = useCallback((q: TopQuery) => onOpenQuery(q.database || database, q.sql), [onOpenQuery, database])

  const heads: [string, string?][] = [
    [L('Veritabanı')],
    [L('Çalışma'), L('Kaç kez çalıştı')],
    [engine === 'mssql' ? L('Toplam işlemci') : L('Toplam süre')],
    [L('Ortalama süre')],
    [L('Ortalama okuma'), engine === 'mysql' ? L('İncelenen satır') : L('Bellekten ve diskten okunan sayfa (8 KB)')],
    ...(engine === 'postgres' ? [] : [[L('Son çalışma')] as [string]]),
    [L('Sorgu')],
  ]

  return (
    <>
      <ErrorText text={error === topError ? '' : error} />
      <div className="flex gap-2 flex-wrap">
        <Tile label={rateLabel} value={rate ? fmt(rate.value) : '—'} title={L('Son 3 saniyenin ortalaması')} />
        {engine === 'mssql' && <Tile label={L('İşlemci (SQL Server)')} value={lastCpu ? percent(lastCpu.value) : '—'} warn={Boolean(lastCpu && lastCpu.value >= 80)} title={L('SQL Server bu değeri dakikada bir kaydeder')} />}
        <Tile label={L('Şu an çalışan')} value={now ? fmt(now.running, 0) : '—'} />
        {now?.blocked !== null && <Tile label={L('Kilit bekleyen')} value={now ? fmt(now.blocked ?? 0, 0) : '—'} warn={Boolean(now?.blocked)} />}
        <Tile label={L('Bağlı oturum')} value={now ? fmt(now.sessions, 0) : '—'} />
      </div>
      <div className="flex gap-2 flex-wrap">
        <Trend title={L('{0} (son 5 dakika)', rateLabel)} points={rates} empty={noCounter ? L('Bu sunucu sorgu sayacını vermiyor') : L('Ölçülüyor…')} />
        {engine === 'mssql' && (
          <Trend title={L('İşlemci (son 1 saat)')} points={cpu.map((c) => ({ value: c.value, label: L('{0} dk önce', Math.round(c.minutesAgo)) }))} max={100} format={percent} empty={L('Henüz kayıt yok')} />
        )}
      </div>
      <div className="flex items-center gap-2">
        <span className="font-semibold">{L('En çok yoran sorgular')}</span>
        <select aria-label={L('Sıralama')} value={order} onChange={(e) => setOrder(e.target.value as TopOrder)} className="px-2 py-1 rounded-lg border outline-none" style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}>
          <option value="cpu">{engine === 'mssql' ? L('Toplam işlemciye göre') : L('Toplam süreye göre')}</option>
          <option value="average">{L('Ortalama süreye göre')}</option>
          <option value="count">{L('Çalışma sayısına göre')}</option>
          <option value="reads">{L('Toplam okumaya göre')}</option>
        </select>
        <button type="button" onClick={() => setRound((r) => r + 1)} title={L('Yenile')} className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]"><RefreshCw size={13} /></button>
        <span className="truncate" style={{ color: 'var(--text-dim)' }}>{L('Sunucunun belleğinde duran sorgular; sunucu yeniden başlayınca sıfırlanır')}</span>
      </div>
      <ErrorText text={topError} />
      {!topError && (
        <div className="flex-1 min-h-[150px] overflow-auto rounded-lg border" style={{ borderColor: 'var(--border)' }}>
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0" style={{ background: 'var(--bg-sidebar)' }}>
              <tr>
                {heads.map(([h, title], i) => (
                  <th key={h} title={title} className={`px-2 py-1.5 whitespace-nowrap ${i > 0 && i < 5 ? 'text-right' : ''}`}>{h}</th>
                ))}
                <th />
              </tr>
            </thead>
            <tbody>
              {top?.map((q, i) => (
                <tr key={i} className="border-t" style={{ borderColor: 'var(--border)' }}>
                  <td className="px-2 py-1 max-w-[110px] truncate" title={q.database}>{q.database}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{fmt(q.count, 0)}</td>
                  <td className="px-2 py-1 text-right tabular-nums whitespace-nowrap">{ms(q.totalMs)}</td>
                  <td className="px-2 py-1 text-right tabular-nums whitespace-nowrap">{ms(q.averageMs)}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{fmt(q.reads, 0)}</td>
                  {engine !== 'postgres' && <td className="px-2 py-1 whitespace-nowrap tabular-nums">{q.last}</td>}
                  <td className="px-2 py-1 font-mono-sql max-w-[260px] truncate" title={q.sql.slice(0, 2000)}>{q.sql.replace(/\s+/g, ' ').slice(0, 300)}</td>
                  <td className="px-2 py-1">
                    {q.sql && <button type="button" onClick={() => openable(q)} title={L('Sorguyu yeni sekmede aç (çalıştırmaz)')} className="p-1 rounded hover:bg-[var(--bg-hover)]" style={{ color: 'var(--accent)' }}><ExternalLink size={13} /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!top?.length && <div className="p-4 text-center" style={{ color: 'var(--text-muted)' }}>{top ? L('Kayıtlı sorgu istatistiği yok') : L('Okunuyor…')}</div>}
        </div>
      )}
    </>
  )
}
