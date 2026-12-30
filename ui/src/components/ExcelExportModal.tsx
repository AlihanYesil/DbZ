import { useState } from 'react'
import { FileSpreadsheet, Loader2, X } from 'lucide-react'
import { CellValue, ResultColumn } from '../types/db'
import { saveBinary } from '../lib/saveFile'
import { buildXlsxAsync } from '../lib/excelAsync'
import { L, locale } from '../i18n'

interface Data {
  columns: ResultColumn[]
  rows: CellValue[][]
}

interface Props {
  name: string // dosya ve sayfa adı
  page: Data // ekrandaki satırlar
  loadAll?: () => Promise<Data> // tablo sekmesinde: filtre/sıralamaya uyan tüm kayıtlar
  allOnly?: boolean // ekranda satır yokken (ağaçtan açılınca) sayfa seçeneği gösterilmez
  onClose: () => void
  onToast: (type: 'success' | 'error', title: string, detail?: string) => void
}

export function ExcelExportModal({ name, page, loadAll, allOnly, onClose, onToast }: Props) {
  const [all, setAll] = useState(Boolean(loadAll))
  const [headers, setHeaders] = useState(true)
  const [blankZero, setBlankZero] = useState(false)
  const [picked, setPicked] = useState(() => new Set(page.columns.map((_, i) => i)))
  const [busy, setBusy] = useState(false)

  const save = async () => {
    setBusy(true)
    try {
      let count = 0
      const saved = await saveBinary(`${name}.xlsx`, L('Excel Çalışma Kitabı'), '.xlsx', async () => {
        const data = all && loadAll ? await loadAll() : page
        count = data.rows.length
        const keep = page.columns.filter((_, i) => picked.has(i)).map((c) => data.columns.findIndex((d) => d.name === c.name))
        return buildXlsxAsync(
          keep.map((i) => data.columns[i]),
          data.rows.map((r) => keep.map((i) => r[i])),
          { headers, blankZero, sheetName: name }
        )
      })
      if (saved) {
        onToast('success', L('{0} kaydedildi', saved), L('{0} satır', count.toLocaleString(locale)))
        onClose()
      }
    } catch (e) {
      onToast('error', L('Excel dışa aktarılamadı'), (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const check = (label: string, checked: boolean, onChange: (v: boolean) => void) => (
    <label className="flex items-center gap-2 cursor-pointer">
      <input type="checkbox" checked={checked} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}>
      <div className="w-full max-w-[440px] max-h-full flex flex-col rounded-2xl animate-pop overflow-hidden text-[12px]" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}>
        <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <span className="inline-flex items-center gap-2 text-[14px] font-semibold">
            <FileSpreadsheet size={16} style={{ color: 'var(--ok)' }} /> {L('Excel\'e Aktar')}
          </span>
          <button type="button" onClick={onClose} disabled={busy} title={L('Kapat')} className="p-1 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-35">
            <X size={15} />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto">
          {loadAll && !allOnly && (
            <div className="space-y-1">
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="radio" checked={all} disabled={busy} onChange={() => setAll(true)} /> {L('Tüm tablo (filtre ve sıralama uygulanır)')}
              </label>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="radio" checked={!all} disabled={busy} onChange={() => setAll(false)} /> {L('Yalnızca ekrandaki sayfa (')}{page.rows.length} {L('satır)')}
              </label>
            </div>
          )}
          <div className="space-y-1">
            {check(L('Sütun başlıklarını ekle (field adları)'), headers, setHeaders)}
            {check(L('Sıfırsa boş bırak'), blankZero, setBlankZero)}
          </div>
          <div className="rounded-xl border" style={{ borderColor: 'var(--border)' }}>
            <div className="px-2.5 py-1.5 border-b font-semibold" style={{ borderColor: 'var(--border)' }}>
              {check(L('Tüm sütunlar ({0}/{1})', picked.size, page.columns.length), picked.size === page.columns.length, (v) =>
                setPicked(new Set(v ? page.columns.map((_, i) => i) : []))
              )}
            </div>
            <div className="max-h-[200px] overflow-y-auto px-2.5 py-1.5 space-y-0.5">
              {page.columns.map((c, i) => (
                <div key={i}>
                  {check(c.name, picked.has(i), (v) =>
                    setPicked((prev) => {
                      const next = new Set(prev)
                      if (v) next.add(i)
                      else next.delete(i)
                      return next
                    })
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 px-4 py-3 border-t" style={{ borderColor: 'var(--border)' }}>
          <button type="button" onClick={onClose} disabled={busy} className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-35">
            {L('Vazgeç')}
          </button>
          <button type="button" onClick={save} disabled={busy || picked.size === 0} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold disabled:opacity-40" style={{ background: 'var(--accent-solid)', color: '#fff' }}>
            {busy && <Loader2 size={13} className="animate-spin" />} {L('Kaydet')}
          </button>
        </div>
      </div>
    </div>
  )
}
