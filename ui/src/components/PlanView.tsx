// Yürütme planının ağaç görünümü: her adımın maliyet payı ve tahmini satır sayısı.
import React from 'react'
import { ownShare, PlanNode } from '../lib/planTree'
import { L, locale } from '../i18n'

function Step({ node, total }: { node: PlanNode; total: number }) {
  const share = ownShare(node, total)
  const hot = share >= 0.3
  return (
    <li className="relative">
      <div
        data-plan-step
        className="inline-block min-w-[230px] max-w-[620px] rounded-lg border px-3 py-1.5 mb-2"
        style={{ background: 'var(--bg-elevated)', borderColor: hot ? 'var(--err)' : node.scan ? 'var(--warn)' : 'var(--border-strong)' }}
      >
        <div className="flex items-center justify-between gap-4">
          <span className="font-semibold">{node.title}</span>
          {node.scan && <span className="text-[10px] px-1.5 rounded-full whitespace-nowrap" style={{ color: 'var(--warn)', background: 'var(--bg-hover)' }}>{L('tam tarama')}</span>}
        </div>
        {(node.rows !== null || node.cost !== null) && (
          <div className="flex gap-3 text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {node.rows !== null && <span>~{Math.round(node.rows).toLocaleString(locale)} {L('satır')}</span>}
            {node.cost !== null && <span>{L('maliyet')} {node.cost.toLocaleString(locale, { maximumFractionDigits: 4 })}</span>}
            {node.cost !== null && total > 0 && <span style={{ color: hot ? 'var(--err)' : undefined }}>%{Math.round(share * 100)}</span>}
          </div>
        )}
        {node.cost !== null && total > 0 && (
          <div className="h-1 rounded-full mt-1" style={{ background: 'var(--bg-hover)' }}>
            <div className="h-full rounded-full" style={{ width: `${share * 100}%`, background: hot ? 'var(--err)' : 'var(--accent-solid)' }} />
          </div>
        )}
        {node.details.map((d, i) => (
          <div key={i} className="text-[10.5px] font-mono-sql break-words" style={{ color: 'var(--text-dim)' }}>{d}</div>
        ))}
      </div>
      {node.children.length > 0 && (
        <ul className="ml-4 pl-4 border-l" style={{ borderColor: 'var(--border-strong)' }}>
          {node.children.map((c, i) => (
            <Step key={i} node={c} total={total} />
          ))}
        </ul>
      )}
    </li>
  )
}

export function PlanView({ plan }: { plan: PlanNode }) {
  // MySQL'de kök maliyetsiz olabilir: en büyük maliyet toplam sayılır
  const max = (n: PlanNode): number => Math.max(n.cost ?? 0, ...n.children.map(max))
  return (
    <div className="w-full h-full overflow-auto p-3 text-[12px] select-text">
      <ul>
        <Step node={plan} total={plan.cost ?? max(plan)} />
      </ul>
    </div>
  )
}
