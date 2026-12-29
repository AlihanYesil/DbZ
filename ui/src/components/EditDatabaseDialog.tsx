import React, { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { ConnectionProfile } from '../types/db'
import { DatabaseSettings, readDatabaseSettings, saveDatabaseSettings } from '../lib/dbAdmin'
import { L } from '../i18n'

const OPTION_LABEL: Record<string, string> = { mssql: L('Kurtarma modeli'), postgres: L('Sahibi'), mysql: L('Karakter kümesi') }

export function EditDatabaseDialog({
  connection,
  database,
  onSaved,
  onClose,
}: {
  connection: ConnectionProfile
  database: string
  onSaved: (newName: string) => void | Promise<void>
  onClose: () => void
}) {
  const [before, setBefore] = useState<DatabaseSettings | null>(null)
  const [form, setForm] = useState<DatabaseSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // ad değişikliği ikinci bir onay ister; formda bir şey değişirse onay sıfırlanır
  const [asking, setAsking] = useState(false)
  useEffect(() => setAsking(false), [form])
  const mysql = connection.engine === 'mysql'

  useEffect(() => {
    let current = true
    readDatabaseSettings(connection, database)
      .then((settings) => {
        if (!current) return
        setBefore(settings)
        setForm(settings)
      })
      .catch((e) => current && setError((e as Error).message))
    return () => {
      current = false
    }
  }, [connection, database])

  const name = form?.name.trim() ?? ''
  const renamed = before !== null && name !== before.name
  const changed = before !== null && form !== null && (renamed || form.option !== before.option)

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!before || !form || !changed || !name) return
    if (renamed && !asking) return setAsking(true)
    setBusy(true)
    setError('')
    try {
      await saveDatabaseSettings(connection, before, { ...form, name })
      await onSaved(name)
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}>
      <form onSubmit={save} className="w-full max-w-[420px] rounded-2xl p-5 space-y-3.5 animate-pop" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}>
        <h3 className="text-[15px] font-semibold">{L('Veritabanını düzenle:')} {database}</h3>
        {!form && !error && <Loader2 size={18} className="animate-spin" style={{ color: 'var(--accent)' }} />}
        {form && (
          <>
            {!mysql && (
              <label className="block">
                <span className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{L('Adı')}</span>
                <input aria-label={L('Yeni ad')} value={form.name} disabled={busy} onChange={(e) => setForm({ ...form, name: e.target.value })} className={INPUT} style={INPUT_STYLE} />
              </label>
            )}
            <label className="block">
              <span className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{OPTION_LABEL[connection.engine]}</span>
              <select aria-label={L('Seçenek')} value={form.option} disabled={busy} onChange={(e) => setForm({ ...form, option: e.target.value })} className={INPUT} style={INPUT_STYLE}>
                {form.choices.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
            {renamed && (
              <div
                className={`text-[12px] ${asking ? 'rounded-xl p-3' : ''}`}
                style={{ color: asking ? 'var(--err)' : 'var(--warn)', background: asking ? 'var(--err-soft)' : undefined }}
              >
                {asking && <div className="font-semibold mb-1">{L('Emin misin? "')}{database}{L('" adı "')}{name}{L('" olacak.')}</div>}
                {connection.engine === 'mssql'
                  ? L('Yeniden adlandırınca bu veritabanına açık tüm bağlantılar kesilir; eski adı kullanan uygulamalar bağlanamaz.')
                  : L('Başka bağlantı açıksa adlandırma yapılamaz; eski adı kullanan uygulamalar bağlanamaz.')}
              </div>
            )}
          </>
        )}
        {error && <div className="text-[12px] break-words select-text" style={{ color: 'var(--err)' }}>{error}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onClose} className="px-3.5 py-1.5 rounded-xl text-[12px] hover:bg-[var(--bg-hover)]">
            {L('Vazgeç')}
          </button>
          <button type="submit" disabled={busy || !changed || !name} className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-[12px] font-semibold text-white disabled:opacity-40" style={{ background: asking ? 'var(--err)' : 'var(--accent-solid)' }}>
            {busy && <Loader2 size={13} className="animate-spin" />} {asking ? L('Evet, adını değiştir') : L('Kaydet')}
          </button>
        </div>
      </form>
    </div>
  )
}

const INPUT = 'w-full px-3 py-2 rounded-xl text-[13px] outline-none border focus:border-[var(--accent)]'
const INPUT_STYLE = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }
