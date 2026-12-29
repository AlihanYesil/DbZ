// "Veri Profili" penceresi: sütunlar sırayla hesaplanır, pencere kapanınca durur.
import React, { useEffect, useState } from 'react'
import { Copy, Loader2, X } from 'lucide-react'
import { CellValue } from '../types/db'
import { ColumnProfile, profileColumn, profileColumns, ProfileTarget } from '../lib/profile'
import { L, locale } from '../i18n'

const show = (v: CellValue) => (v === null || v === undefined ? '—' : String(v))
const number = (v: number) => v.toLocaleString(locale)
const percent = (part: number, total: number) => (total ? `%${((part / total) * 100).toLocaleString(locale, { maximumFractionDigits: 1 })}` : '—')
const average = (v: CellValue) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? '—' : Number(v).toLocaleString(locale, { maximumFractionDigits: 2 }))

export function ProfileDialog({ target, onClose, onToast }: { target: ProfileTarget; onClose: () => void; onToast: (message: string) => void }) {
  const [rows, setRows] = useState<ColumnProfile[]>([])
  const [count, setCount] = useState(0)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  useEffect(() => {
    let stale = false
    setRows([])
    setDone(false)
    setError('')
    void (async () => {
      try {
        const columns = await profileColumns(target)
        if (stale) return
        setCount(columns.length)
        for (const column of columns) {
          const profile = await profileColumn(target, column)
          if (stale) return
          setRows((prev) => [...prev, profile])
        }
      } catch (e) {
        if (!stale) setError((e as Error).message)
      }
      if (!stale) setDone(true)
    })()
    return () => {
      stale = true
    }
  }, [target])

  const copy = () => {
    const head = [L('Sütun'), L('Tür'), L('Satır'), L('Dolu'), 'NULL', L('Farklı'), L('En küçük'), L('En büyük'), L('Ortalama'), L('En sık')]
    const body = rows.map((r) => [r.name, r.type, r.total, r.filled, r.total - r.filled, r.distinct ?? '', show(r.min), show(r.max), r.avg ?? '', (r.top ?? []).map((t) => `${show(t.value)} (${t.count})`).join(', ')])
    void navigator.clipboard?.writeText([head, ...body].map((r) => r.map((v) => String(v).replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n'))
    onToast(L('Profil kopyalandı'))
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}>
      <div className="w-full max-w-[1200px] max-h-full flex flex-col rounded-2xl overflow-hidden text-[12px] animate-pop" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}>
        <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <h3 className="text-[14px] font-semibold">
            {L('Veri Profili:')} {target.schema}.{target.name}
            {rows[0] && <span className="ml-2 font-normal" style={{ color: 'var(--text-muted)' }}>{number(rows[0].total)} {L('satır')}</span>}
          </h3>
          <div className="flex items-center gap-2">
            {!done && (
              <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                <Loader2 size={13} className="animate-spin" /> {rows.length} / {count || '…'}
              </span>
            )}
            <button type="button" onClick={copy} disabled={!rows.length} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-40">
              <Copy size={13} /> {L('Kopyala')}
            </button>
            <button type="button" onClick={onClose} title={L('Kapat')} className="p-1 rounded-lg hover:bg-[var(--bg-hover)]">
              <X size={15} />
            </button>
          </div>
        </div>
        {error && <div className="px-4 py-3 select-text" style={{ color: 'var(--err)' }}>{error}</div>}
        <div className="overflow-auto">
          <table className="w-full border-collapse select-text">
            <thead className="sticky top-0" style={{ background: 'var(--bg-elevated)' }}>
              <tr>
                {[L('Sütun'), L('Doluluk'), 'NULL', L('Farklı değer'), L('En küçük'), L('En büyük'), L('Ortalama'), L('En sık değerler')].map((h) => (
                  <th key={h} className="px-3 py-2 text-left font-semibold whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name} data-column={r.name} className="border-t align-top" style={{ borderColor: 'var(--border)' }}>
                  <td className="px-3 py-2">
                    <div className="font-semibold font-mono-sql">{r.name}</div>
                    <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>{r.type}</div>
                  </td>
                  {r.error ? (
                    <td colSpan={7} className="px-3 py-2" style={{ color: 'var(--err)' }}>{r.error}</td>
                  ) : (
                    <>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="w-[90px] h-1.5 rounded-full mb-1" style={{ background: 'var(--bg-hover)' }}>
                          <div className="h-full rounded-full" style={{ width: `${r.total ? (r.filled / r.total) * 100 : 0}%`, background: 'var(--accent-solid)' }} />
                        </div>
                        {percent(r.filled, r.total)}
                      </td>
                      <td className="px-3 py-2 tabular-nums">{number(r.total - r.filled)}</td>
                      <td className="px-3 py-2 tabular-nums whitespace-nowrap">
                        {r.distinct === null ? '—' : number(r.distinct)}
                        {r.distinct !== null && r.total > 0 && r.distinct === r.total && (
                          <span className="ml-1.5 text-[10px] px-1.5 rounded-full" style={{ background: 'var(--bg-hover)', color: 'var(--accent)' }}>{L('benzersiz')}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 max-w-[140px] truncate font-mono-sql" title={show(r.min)}>{show(r.min)}</td>
                      <td className="px-3 py-2 max-w-[140px] truncate font-mono-sql" title={show(r.max)}>{show(r.max)}</td>
                      <td className="px-3 py-2 tabular-nums">{average(r.avg)}</td>
                      <td className="px-3 py-2 min-w-[220px]">
                        {r.distinct !== null && r.distinct === r.total && r.total > 5 ? (
                          <span style={{ color: 'var(--text-dim)' }}>{L('her değer bir kez')}</span>
                        ) : (
                          (r.top ?? []).map((t, i) => (
                            <div key={i} className="flex justify-between gap-3 font-mono-sql">
                              <span className="truncate max-w-[200px]" title={show(t.value)}>{show(t.value)}</span>
                              <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>{number(t.count)}</span>
                            </div>
                          ))
                        )}
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
