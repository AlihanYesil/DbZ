// Sorgudaki ":ad" parametrelerinin değerlerini sorar.
import React, { useState } from 'react'
import { Play, X } from 'lucide-react'
import { QueryParam } from '../lib/params'
import { L } from '../i18n'

const FIELD = 'px-2 py-1 rounded-lg outline-none border focus:border-[var(--accent)] disabled:opacity-40'
const STYLE = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }

export function ParamsDialog({ names, initial, onRun, onClose }: {
  names: string[]
  initial: Record<string, QueryParam>
  onRun: (values: Record<string, QueryParam>) => void
  onClose: () => void
}) {
  const [values, setValues] = useState<Record<string, QueryParam>>(() =>
    Object.fromEntries(names.map((n) => [n, initial[n] ?? { value: '', kind: 'auto' }]))
  )
  const set = (name: string, patch: Partial<QueryParam>) => setValues((prev) => ({ ...prev, [name]: { ...prev[name], ...patch } }))

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}>
      <form
        className="w-full max-w-[560px] max-h-full flex flex-col rounded-2xl overflow-hidden text-[12px] animate-pop"
        style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}
        onSubmit={(e) => {
          e.preventDefault()
          onRun(values)
        }}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <h3 className="text-[14px] font-semibold">{L('Sorgu parametreleri')}</h3>
          <button type="button" onClick={onClose} title={L('Kapat')} className="p-1 rounded-lg hover:bg-[var(--bg-hover)]">
            <X size={15} />
          </button>
        </div>
        <div className="p-4 space-y-2 overflow-auto">
          {names.map((name, i) => (
            <div key={name} className="flex items-center gap-2">
              <label className="w-[130px] truncate font-mono-sql font-semibold" title={name}>:{name}</label>
              <input
                aria-label={name}
                autoFocus={i === 0}
                className={`${FIELD} flex-1 font-mono-sql`}
                style={STYLE}
                disabled={values[name].kind === 'null'}
                value={values[name].value}
                onChange={(e) => set(name, { value: e.target.value })}
              />
              <select aria-label={L('{0} türü', name)} className={FIELD} style={STYLE} value={values[name].kind} onChange={(e) => set(name, { kind: e.target.value as QueryParam['kind'] })}>
                <option value="auto">{L('Otomatik')}</option>
                <option value="text">{L('Metin')}</option>
                <option value="raw">{L('SQL ifadesi')}</option>
                <option value="null">NULL</option>
              </select>
            </div>
          ))}
          <div style={{ color: 'var(--text-dim)' }}>{L('Otomatik: sayılar olduğu gibi, diğer değerler tırnak içinde yazılır.')}</div>
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t" style={{ borderColor: 'var(--border)' }}>
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)]">{L('Vazgeç')}</button>
          <button type="submit" className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold text-white" style={{ background: 'var(--accent-solid)' }}>
            <Play size={13} /> {L('Çalıştır')}
          </button>
        </div>
      </form>
    </div>
  )
}
