import { useEffect, useState } from 'react'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Grid3x3,
  Minus,
  Plus,
  RefreshCw,
  Rows3,
  Settings,
  Square,
  X,
} from 'lucide-react'
import { L, locale } from '../i18n'

const PAGE_SIZES = [100, 250, 500, 1000, 5000]

export interface NavButton {
  disabled: boolean
  title: string
  run: () => void
}

interface RecordBarProps {
  editable: boolean
  loading: boolean
  dirty: boolean
  canDelete: boolean
  onAdd: () => void
  onDelete: () => void
  onSave: () => void
  onDiscard: () => void
  onRefresh: () => void
  onStop: () => void
  first: NavButton
  prev: NavButton
  next: NavButton
  last: NavButton
  page: number
  totalPages: number | null
  onPage: (page: number) => void
  pageSize: number
  onPageSize: (size: number) => void
  view: 'grid' | 'form'
  onView: (view: 'grid' | 'form') => void
  sql: string
  recordText: string
  countText: string
  refreshedText: string
}

// Tablonun altındaki kayıt araç çubuğu ve durum satırı
export function RecordBar(p: RecordBarProps) {
  const [pageDraft, setPageDraft] = useState(String(p.page))
  const [settings, setSettings] = useState(false)
  useEffect(() => setPageDraft(String(p.page)), [p.page])

  useEffect(() => {
    if (!settings) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setSettings(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [settings])

  const commitPage = () => {
    let n = Math.floor(Number(pageDraft))
    if (!Number.isFinite(n) || n < 1) n = p.page
    if (p.totalPages) n = Math.min(n, p.totalPages)
    setPageDraft(String(p.page))
    if (n !== p.page) p.onPage(n)
  }

  return (
    <div className="shrink-0 border-t text-[11.5px] tabular-nums" style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
      <div className="flex items-center justify-between gap-2 px-2 py-1">
        <div className="flex items-center gap-0.5">
          {p.editable && (
            <>
              <IconBtn title={L('Yeni satır ekle')} onClick={p.onAdd}><Plus size={15} /></IconBtn>
              <IconBtn title={L('Seçili satırı sil (tekrar basınca silme işareti kalkar)')} disabled={!p.canDelete} onClick={p.onDelete}><Minus size={15} /></IconBtn>
              {/* Kapatılmıyor: açık hücre düzenlemesi, tıklayınca önce tamamlanır */}
              <IconBtn title={L('Değişiklikleri kaydet (Ctrl+S)')} dim={!p.dirty} color="var(--ok)" onClick={p.onSave}><Check size={15} /></IconBtn>
              <IconBtn title={L('Değişiklikleri geri al (Esc)')} dim={!p.dirty} color="var(--err)" onClick={p.onDiscard}><X size={15} /></IconBtn>
            </>
          )}
          <IconBtn title={L('Yenile (F5)')} onClick={p.onRefresh}><RefreshCw size={14} className={p.loading ? 'animate-spin' : ''} /></IconBtn>
          <IconBtn title={L('Çalışan sorguyu durdur')} disabled={!p.loading} color="var(--err)" onClick={p.onStop}><Square size={12} fill="currentColor" /></IconBtn>
        </div>

        <div className="flex items-center gap-0.5">
          <IconBtn title={p.first.title} disabled={p.first.disabled} onClick={p.first.run}><ChevronsLeft size={15} /></IconBtn>
          <IconBtn title={p.prev.title} disabled={p.prev.disabled} onClick={p.prev.run}><ChevronLeft size={15} /></IconBtn>
          <input
            value={pageDraft}
            onChange={(e) => setPageDraft(e.target.value.replace(/\D/g, ''))}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            onBlur={commitPage}
            title={p.totalPages ? L('Sayfa numarası (toplam {0})', p.totalPages) : L('Sayfa numarası')}
            aria-label={L('Sayfa numarası')}
            className="w-11 text-center py-0.5 rounded-md outline-none border focus:border-[var(--accent)]"
            style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
          />
          <IconBtn title={p.next.title} disabled={p.next.disabled} onClick={p.next.run}><ChevronRight size={15} /></IconBtn>
          <IconBtn title={p.last.title} disabled={p.last.disabled} onClick={p.last.run}><ChevronsRight size={15} /></IconBtn>

          <div className="relative">
            <IconBtn title={L('Sayfa başına kayıt sayısı')} onClick={() => setSettings((v) => !v)}><Settings size={14} /></IconBtn>
            {settings && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setSettings(false)} />
                <div className="absolute right-0 bottom-full mb-1 w-44 rounded-xl p-1 z-50 animate-pop" style={{ background: 'var(--bg-elevated)', boxShadow: 'var(--shadow-md)' }}>
                  <div className="px-2.5 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>{L('Sayfa başına kayıt')}</div>
                  {PAGE_SIZES.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => {
                        setSettings(false)
                        if (n !== p.pageSize) p.onPageSize(n)
                      }}
                      className="flex w-full items-center justify-between px-2.5 py-1 rounded-lg text-[12px] hover:bg-[var(--bg-hover)]"
                      style={{ color: 'var(--text)' }}
                    >
                      {n.toLocaleString(locale)}
                      {n === p.pageSize && <Check size={13} />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="h-4 w-px mx-1" style={{ background: 'var(--border)' }} />
          <IconBtn title={L('Tablo görünümü')} active={p.view === 'grid'} onClick={() => p.onView('grid')}><Grid3x3 size={14} /></IconBtn>
          <IconBtn title={L('Form görünümü (tek kayıt)')} active={p.view === 'form'} onClick={() => p.onView('form')}><Rows3 size={14} /></IconBtn>
        </div>
      </div>

      <div className="flex items-center gap-3 px-3 py-0.5 border-t" style={{ borderColor: 'var(--border)' }}>
        <span className="truncate flex-1 min-w-0 font-mono-sql select-text" title={p.sql}>{p.sql}</span>
        <span className="shrink-0">{p.recordText}</span>
        <span className="shrink-0 hidden md:inline">{p.countText}</span>
        <span className="shrink-0 hidden sm:inline">{p.refreshedText}</span>
      </div>
    </div>
  )
}

function IconBtn({ title, disabled, dim, active, color, onClick, children }: { title: string; disabled?: boolean; dim?: boolean; active?: boolean; color?: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={`inline-flex items-center justify-center w-7 h-6 rounded-md hover:bg-[var(--bg-hover)] disabled:opacity-30 transition-colors ${dim ? 'opacity-30' : ''}`}
      style={{ color: color ?? 'var(--text-secondary)', background: active ? 'var(--bg-active)' : undefined }}
    >
      {children}
    </button>
  )
}
