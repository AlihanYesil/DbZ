// Tablonun hücre düzenleyici ekleri (tarih seçici, yabancı anahtar listesi) ve bul / değiştir kutusu.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { CellValue, ColumnInfo } from '../types/db'
import { LookupItem } from '../lib/lookup'
import { FindOptions } from '../lib/findReplace'
import { L } from '../i18n'

export type Lookup = (column: ColumnInfo, search: string) => Promise<LookupItem[]>

export const isDateType = (type: string) => /date|^timestamp(tz|\s+with)/i.test(type) || /^timestamp(\(\d\))?( without time zone)?$/i.test(type)

/** Takvimden gün seçer; metindeki saat kısmı korunur. SQL Server'ın "timestamp" türü tarih değildir. */
export function DatePick({ draft, onPick, onDone }: { draft: string; onPick: (value: string) => void; onDone: (keep: boolean) => void }) {
  return (
    <input
      type="date"
      aria-label={L('Takvimden seç')}
      title={L('Takvimden seç')}
      className="shrink-0 h-[21px] w-[22px] rounded cursor-pointer outline-none"
      style={{ background: 'var(--bg-hover)', color: 'transparent', colorScheme: 'dark light' }}
      value={/^\d{4}-\d{2}-\d{2}/.test(draft) ? draft.slice(0, 10) : ''}
      onClick={(e) => {
        try {
          e.currentTarget.showPicker()
        } catch {
          // seçici açılamazsa alan klavyeyle kullanılır
        }
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key !== 'Enter' && e.key !== 'Escape') return
        e.preventDefault()
        onDone(e.key === 'Enter')
      }}
      onChange={(e) => e.target.value && onPick(e.target.value + draft.slice(10))}
    />
  )
}

/** Başvurulan tablonun değerleri; hücreye yazdıkça daralır. */
export function LookupList({
  anchor,
  column,
  search,
  lookup,
  onPick,
}: {
  anchor: DOMRect
  column: ColumnInfo
  search: string
  lookup: Lookup
  onPick: (value: CellValue) => void
}) {
  const [state, setState] = useState<{ items: LookupItem[]; error?: string } | null>(null)
  const load = useRef(lookup)
  load.current = lookup
  useEffect(() => {
    let live = true
    const timer = setTimeout(
      () =>
        load
          .current(column, search)
          .then((items) => live && setState({ items }))
          .catch((e) => live && setState({ items: [], error: (e as Error).message })),
      search ? 250 : 0,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [column, search])

  const below = window.innerHeight - anchor.bottom > 250
  // sabit sütun kendi katmanını açar; liste gövdeye çizilmezse alttaki hücrelerin arkasında kalır
  return createPortal(
    <div
      data-lookup
      className="fixed z-50 w-[300px] max-h-[240px] overflow-auto rounded-lg p-1 text-[12px] font-mono-sql"
      style={{
        left: Math.min(anchor.left, window.innerWidth - 310),
        ...(below ? { top: anchor.bottom + 2 } : { bottom: window.innerHeight - anchor.top + 2 }),
        background: 'var(--bg-elevated)',
        boxShadow: 'var(--shadow-md)',
      }}
      // liste tıklanınca hücre düzenleyici odağı kaybetmesin
      onMouseDown={(e) => e.preventDefault()}
    >
      <div className="px-2 py-1 text-[10.5px] font-sans" style={{ color: 'var(--text-dim)' }}>
        {column.foreignTable}.{column.foreignColumn}
        {state && state.items.length >= 200 ? L(' · ilk 200 kayıt, aramak için yazın') : ''}
      </div>
      {!state && <div className="px-2 py-1">{L('Yükleniyor…')}</div>}
      {state?.error && <div className="px-2 py-1" style={{ color: 'var(--err)' }}>{state.error}</div>}
      {state && !state.error && !state.items.length && <div className="px-2 py-1">{L('Kayıt yok')}</div>}
      {state?.items.map((item, i) => (
        <button
          key={i}
          type="button"
          onClick={() => onPick(item.value)}
          className="w-full flex gap-2 px-2 py-1 rounded text-left hover:bg-[var(--bg-hover)]"
        >
          <span className="font-semibold shrink-0">{String(item.value)}</span>
          <span className="truncate" style={{ color: 'var(--text-muted)' }}>{item.label}</span>
        </button>
      ))}
    </div>,
    document.body,
  )
}

export interface FindState extends FindOptions {
  find: string
  by: string
  column: string
}

export function FindBar({
  state,
  columns,
  count,
  editable,
  onChange,
  onNext,
  onReplace,
  onReplaceAll,
  onClose,
}: {
  state: FindState
  columns: string[]
  count: number
  editable: boolean
  onChange: (next: FindState) => void
  onNext: (back: boolean) => void
  onReplace: () => void
  onReplaceAll: () => void
  onClose: () => void
}) {
  const field = 'h-[26px] w-[170px] px-2 rounded-md outline-none font-mono-sql select-text'
  const style = { background: 'var(--bg-app)', color: 'var(--text)', border: '1px solid var(--border-strong)' }
  const button = 'px-2 py-1 rounded-md font-medium hover:bg-[var(--bg-hover)] disabled:opacity-40'
  return (
    <div
      data-find
      className="absolute top-10 right-4 z-40 flex flex-col gap-1.5 p-2 rounded-xl text-[12px]"
      style={{ background: 'var(--bg-elevated)', boxShadow: 'var(--shadow-md)', color: 'var(--text)' }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="flex items-center gap-1">
        <input
          autoFocus
          aria-label={L('Bul')}
          placeholder={L('Bul')}
          className={field}
          style={style}
          value={state.find}
          onChange={(e) => onChange({ ...state, find: e.target.value })}
          onKeyDown={(e) => e.key === 'Enter' && onNext(e.shiftKey)}
        />
        <button type="button" className={button} disabled={!count} onClick={() => onNext(false)}>{L('Sonraki')}</button>
        <span className="w-[76px] text-right tabular-nums" style={{ color: 'var(--text-muted)' }}>{state.find ? L('{0} hücre', count) : ''}</span>
        <button type="button" title={L('Kapat (Esc)')} className="p-1 rounded-md hover:bg-[var(--bg-hover)]" onClick={onClose}>
          <X size={13} />
        </button>
      </div>
      {editable && (
        <div className="flex items-center gap-1">
          <input
            aria-label={L('Yeni değer')}
            placeholder={L('Şununla değiştir')}
            className={field}
            style={style}
            value={state.by}
            onChange={(e) => onChange({ ...state, by: e.target.value })}
          />
          <button type="button" className={button} disabled={!count} onClick={onReplace}>{L('Değiştir')}</button>
          <button type="button" className={button} disabled={!count} onClick={onReplaceAll}>{L('Tümünü değiştir')}</button>
        </div>
      )}
      <div className="flex items-center gap-3" style={{ color: 'var(--text-muted)' }}>
        <select aria-label={L('Aranacak sütun')} className="h-[24px] max-w-[130px] rounded-md" style={style} value={state.column} onChange={(e) => onChange({ ...state, column: e.target.value })}>
          <option value="">{L('Tüm sütunlar')}</option>
          {columns.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <label className="flex items-center gap-1"><input type="checkbox" checked={state.matchCase} onChange={(e) => onChange({ ...state, matchCase: e.target.checked })} />{L('Büyük/küçük harf')}</label>
        <label className="flex items-center gap-1"><input type="checkbox" checked={state.wholeCell} onChange={(e) => onChange({ ...state, wholeCell: e.target.checked })} />{L('Tüm hücre')}</label>
      </div>
      <div className="text-[10.5px]" style={{ color: 'var(--text-dim)' }}>
        {L('Yalnızca yüklenen satırlarda arar')}{editable ? L('; değişiklikler kaydedilene kadar bekler') : ''}.
      </div>
    </div>
  )
}
