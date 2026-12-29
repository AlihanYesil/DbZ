import { useEffect, useState } from 'react'
import { ArrowDownCircle, Loader2 } from 'lucide-react'
import { isNativeHost, rpc } from '../lib/rpc'
import { loopbackKey } from '../lib/nativeHost'
import { L } from '../i18n'

interface UpdateInfo {
  current: string
  latest: string | null
  available: boolean
  notes: string
  installable: boolean
}

const EVERY = 6 * 60 * 60 * 1000
const SEEN = 'dbz_update_seen'

/** Üst çubuktaki güncelleme düğmesi; yeni sürüm ilk görüldüğünde kart kendiliğinden açılır. */
export function UpdateNotice({ onToast }: { onToast: (type: 'error', title: string, detail?: string) => void }) {
  const [info, setInfo] = useState<UpdateInfo | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!isNativeHost()) return
    // internet yoksa ya da GitHub yanıt vermezse sessizce sonraki denetim beklenir
    const check = () =>
      rpc<UpdateInfo>('update.check')
        .then((found) => {
          if (!found.available) return
          setInfo(found)
          if (localStorage.getItem(SEEN) !== found.latest) setOpen(true)
        })
        .catch(() => {})
    void check()
    const timer = setInterval(check, EVERY)
    return () => clearInterval(timer)
  }, [])

  if (!info) return null

  const later = () => {
    localStorage.setItem(SEEN, info.latest ?? '')
    setOpen(false)
  }

  const update = async () => {
    setBusy(true)
    try {
      await rpc(info.installable ? 'update.install' : 'update.openPage')
      if (!info.installable) later()
    } catch (e) {
      onToast('error', L('Güncellenemedi'), (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="relative mr-1">
      <button
        type="button"
        data-update
        onClick={() => (open ? later() : setOpen(true))}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-semibold text-white"
        style={{ background: 'var(--accent-solid)' }}
      >
        <ArrowDownCircle size={13} /> {L('Yeni sürüm {0}', info.latest ?? '')}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={L('Güncelleme hazır')}
          className="absolute right-0 top-full mt-2 z-40 w-[320px] rounded-xl border p-3.5 space-y-2.5 animate-pop"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)', boxShadow: 'var(--shadow-lg)' }}
        >
          <div className="text-[13px] font-semibold">{L('Güncelleme hazır')}</div>
          <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
            {L('dbZ {0} yayımlandı. Kullandığınız sürüm {1}.', info.latest ?? '', info.current)}
          </div>
          {info.notes && (
            <div className="max-h-[140px] overflow-y-auto whitespace-pre-wrap break-words select-text text-[11.5px] rounded-lg p-2" style={{ background: 'var(--bg-editor)' }}>
              {info.notes}
            </div>
          )}
          <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
            {info.installable
              ? L('Güncelleme indirilip kurulacak; uygulama kapanır ve yeniden açılır.')
              : loopbackKey !== null
              ? L('Yeni sürümü indirme sayfasından alın.')
              : L('Bu kopya kurulum sihirbazıyla kurulmamış. Yeni sürümü indirme sayfasından alın.')}
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" disabled={busy} onClick={later} className="px-3 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)] disabled:opacity-40">
              {L('Sonra')}
            </button>
            <button type="button" disabled={busy} onClick={() => void update()} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold text-white disabled:opacity-40" style={{ background: 'var(--accent-solid)' }}>
              {busy && <Loader2 size={13} className="animate-spin" />}
              {busy ? L('İndiriliyor…') : info.installable ? L('Güncelle') : L('İndirme sayfasını aç')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
