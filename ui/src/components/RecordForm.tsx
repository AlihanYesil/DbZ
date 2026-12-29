import { CellValue, ColumnInfo, ResultColumn } from '../types/db'
import { coerceDraft } from '../lib/values'
import { L } from '../i18n'

interface RecordFormProps {
  columns: ResultColumn[]
  meta?: ColumnInfo[]
  // Gösterilen kayıt: sütun adı -> değer (bekleyen değişiklikler uygulanmış)
  record: Record<string, CellValue> | null
  recordKey: string
  changed: (column: string) => boolean
  readOnly: boolean
  deleted: boolean
  onChange: (column: string, value: CellValue) => void
}

// Form görünümü: tek kaydı alan alan gösterir ve düzenletir
export function RecordForm({ columns, meta, record, recordKey, changed, readOnly, deleted, onChange }: RecordFormProps) {
  if (!record) {
    return (
      <div className="flex items-center justify-center h-full text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
        {L('Gösterilecek kayıt yok')}
      </div>
    )
  }
  return (
    <div className="h-full overflow-auto p-4">
      {deleted && (
        <div className="mb-3 px-3 py-1.5 rounded-lg text-[12px]" style={{ background: 'var(--err-soft)', color: 'var(--err)' }}>
          {L('Bu kayıt silinmek üzere işaretli. Kaydedince silinir.')}
        </div>
      )}
      <div className="grid gap-x-3 gap-y-1.5 max-w-[860px]" style={{ gridTemplateColumns: 'minmax(120px, 220px) 1fr auto' }}>
        {columns.map((col) => {
          const info = meta?.find((m) => m.name === col.name)
          const value = record[col.name] ?? null
          const locked = readOnly || deleted || Boolean(info?.isIdentity) || col.dataType === 'timestamp'
          const text = value === null ? '' : String(value)
          const long = text.length > 80 || text.includes('\n')
          const props = {
            key: `${recordKey}:${col.name}:${value === null ? 'null' : text}`,
            defaultValue: text,
            readOnly: locked,
            placeholder: value === null ? 'NULL' : '',
            'aria-label': col.name,
            onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
              if (!locked && e.target.value !== text.replace(/\r\n/g, '\n')) onChange(col.name, coerceDraft(col, e.target.value, false))
            },
            className: 'w-full min-w-0 px-2 py-1 rounded-md text-[12px] font-mono-sql outline-none border focus:border-[var(--accent)]',
            style: {
              background: 'var(--bg-editor)',
              borderColor: changed(col.name) ? 'var(--warn)' : 'var(--border)',
              color: locked ? 'var(--text-muted)' : 'var(--text)',
            },
          }
          return (
            <div key={col.name} className="contents">
              <label className="self-center truncate text-[12px]" title={`${col.name} (${info?.dataType ?? col.dataType})`} style={{ color: 'var(--text-secondary)' }}>
                {col.name}
                {info?.isPrimaryKey && <span style={{ color: 'var(--warn)' }}> (PK)</span>}
              </label>
              {long ? (
                <textarea {...props} rows={4} />
              ) : (
                <input {...props} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
              )}
              <button
                type="button"
                disabled={locked || value === null || info?.isNullable === false}
                onClick={() => onChange(col.name, null)}
                title={L('Alanı NULL yap')}
                className="self-center px-1.5 py-0.5 rounded-md text-[10px] font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-25"
                style={{ color: 'var(--text-muted)' }}
              >
                NULL
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
