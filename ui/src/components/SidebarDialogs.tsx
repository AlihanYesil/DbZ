import React, { useState } from 'react'
import { FileCode2, Loader2, X } from 'lucide-react'
import { ConnectionProfile, DatabaseInfo, QueryResult } from '../types/db'
import { rpc } from '../lib/rpc'
import { decodeSqlFile, splitBatches } from '../lib/sqlScript'
import { FileInput } from './FileInput'
import { L } from '../i18n'

/** Tek satırlık soru (ad girişi) ya da onay penceresi. */
export function AskDialog({
  title,
  message,
  inputLabel,
  confirmLabel,
  danger = false,
  mustType,
  initialValue = '',
  onConfirm,
  onClose,
}: {
  title: string
  message?: string
  inputLabel?: string
  confirmLabel: string
  danger?: boolean
  /** Geri alınamaz işlemlerde onay için aynen yazılması gereken ad */
  mustType?: string
  initialValue?: string
  onConfirm: (value: string) => void | Promise<void>
  onClose: () => void
}) {
  const [value, setValue] = useState(initialValue)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ready = !busy && (!inputLabel || (mustType ? value.trim() === mustType : value.trim() !== ''))

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!ready) return
    setBusy(true)
    setError('')
    try {
      await onConfirm(value.trim())
      onClose()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <Overlay onClose={busy ? undefined : onClose}>
      <form onSubmit={submit} className="w-full max-w-[400px] rounded-2xl p-5 space-y-3.5 animate-pop" style={SURFACE}>
        <h3 className="text-[15px] font-semibold">{title}</h3>
        {message && <p className="text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>{message}</p>}
        {inputLabel && (
          <input
            autoFocus
            aria-label={inputLabel}
            placeholder={inputLabel}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="w-full px-3 py-2 rounded-xl text-[13px] outline-none border focus:border-[var(--accent)]"
            style={INPUT_STYLE}
          />
        )}
        {error && <div className="text-[12px] break-words select-text" style={{ color: 'var(--err)' }}>{error}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" autoFocus={!inputLabel} disabled={busy} onClick={onClose} className="px-3.5 py-1.5 rounded-xl text-[12px] hover:bg-[var(--bg-hover)]">
            {L('Vazgeç')}
          </button>
          <button
            type="submit"
            disabled={!ready}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-[12px] font-semibold text-white disabled:opacity-40"
            style={{ background: danger ? 'var(--err)' : 'var(--accent-solid)' }}
          >
            {busy && <Loader2 size={13} className="animate-spin" />} {confirmLabel}
          </button>
        </div>
      </form>
    </Overlay>
  )
}

/** Bir .sql dosyasını seçili veritabanında çalıştırır. */
export function SqlFileDialog({
  connection,
  databases,
  initialDatabase,
  onClose,
}: {
  connection: ConnectionProfile
  databases: DatabaseInfo[]
  initialDatabase: string
  onClose: () => void
}) {
  const [database, setDatabase] = useState(initialDatabase)
  const [file, setFile] = useState<{ name: string; batches: string[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(0)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  const pick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0]
    if (!picked) return
    setResult(null)
    const sql = decodeSqlFile(new Uint8Array(await picked.arrayBuffer()))
    setFile({ name: picked.name, batches: splitBatches(sql, connection.engine) })
  }

  const run = async () => {
    if (!file) return
    setBusy(true)
    setResult(null)
    setDone(0)
    try {
      for (let i = 0; i < file.batches.length; i++) {
        const res = await rpc<QueryResult>('query.execute', { connectionId: connection.id, database, sql: file.batches[i], maxRows: 1, noHistory: true })
        if (!res.ok) {
          const where = file.batches.length > 1 ? L('{0}. parçada ({1} parça çalıştı): ', i + 1, i) : ''
          throw new Error(where + (res.error || L('Sorgu başarısız')))
        }
        setDone(i + 1)
      }
      setResult({ ok: true, text: L('{0} çalıştırıldı', file.name) })
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Overlay onClose={busy ? undefined : onClose}>
      <div className="w-full max-w-[480px] rounded-2xl p-5 space-y-3.5 animate-pop" style={SURFACE}>
        <div className="flex items-center gap-2">
          <FileCode2 size={17} style={{ color: 'var(--accent)' }} />
          <h3 className="text-[15px] font-semibold">{L('SQL dosyası çalıştır:')} {connection.name}</h3>
          <button type="button" disabled={busy} onClick={onClose} className="ml-auto p-1 rounded-md hover:bg-[var(--bg-hover)]">
            <X size={15} />
          </button>
        </div>
        {databases.length > 0 && (
          <select aria-label={L('Veritabanı')} value={database} disabled={busy} onChange={(e) => {
            setDatabase(e.target.value)
            setResult(null)
          }} className="w-full px-3 py-2 rounded-xl text-[13px] outline-none border" style={INPUT_STYLE}>
            {databases.map((d) => (
              <option key={d.name}>{d.name}</option>
            ))}
          </select>
        )}
        <FileInput accept=".sql,.txt" disabled={busy} onChange={pick} />
        {file && (
          <div className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
            {busy ? L('{0} / {1} parça çalıştı…', done, file.batches.length) : L('Dosya "{0}" veritabanında çalıştırılacak. Yapılan değişiklikler geri alınmaz.', database)}
          </div>
        )}
        {result && (
          <div className="rounded-xl px-3 py-2 text-[12px] break-words select-text max-h-[160px] overflow-y-auto" style={{ background: result.ok ? 'var(--ok-soft)' : 'var(--err-soft)', color: result.ok ? 'var(--ok)' : 'var(--err)' }}>
            {result.text}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onClose} className="px-3.5 py-1.5 rounded-xl text-[12px] hover:bg-[var(--bg-hover)]">
            {L('Kapat')}
          </button>
          <button
            type="button"
            disabled={busy || !file || file.batches.length === 0 || !!result?.ok}
            onClick={() => void run()}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-[12px] font-semibold text-white disabled:opacity-40"
            style={{ background: 'var(--accent-solid)' }}
          >
            {busy && <Loader2 size={13} className="animate-spin" />} {L('Çalıştır')}
          </button>
        </div>
      </div>
    </Overlay>
  )
}

const SURFACE = { background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }
const INPUT_STYLE = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }

function Overlay({ children, onClose }: { children: React.ReactNode; onClose?: () => void }) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade"
      style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}
      onKeyDown={(e) => e.key === 'Escape' && onClose?.()}
    >
      {children}
    </div>
  )
}
