import { InputHTMLAttributes, useState } from 'react'
import { L } from '../i18n'

// Yerleşik dosya düğmesi Windows'un dilinde yazar; bu, uygulamanın dilinde gösterir
export function FileInput({ onChange, className = '', style, disabled, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  const [name, setName] = useState('')
  return (
    <label
      className={`flex items-center gap-2 focus-within:border-[var(--accent)] ${disabled ? 'opacity-50' : 'cursor-pointer'} ${className}`}
      style={style}
    >
      <span className="shrink-0 px-2.5 py-0.5 rounded-md border text-[12px] font-medium" style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-elevated)' }}>
        {L('Dosya Seç')}
      </span>
      <span className="truncate text-[12px]" style={{ color: 'var(--text-muted)' }}>{name || L('Dosya seçilmedi')}</span>
      <input
        {...props}
        type="file"
        disabled={disabled}
        className="sr-only"
        onChange={(e) => {
          setName(e.target.files?.[0]?.name ?? '')
          onChange?.(e)
        }}
      />
    </label>
  )
}
