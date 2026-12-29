import { useEffect, useState } from 'react'
import { DatabaseBackup, Loader2, X } from 'lucide-react'
import { ConnectionProfile } from '../types/db'
import { backupDatabase, joinServerPath, restoreDatabase, serverFolders, userDatabases } from '../lib/backup'
import { L } from '../i18n'

const stamp = () => {
  const d = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}`
}

export function BackupModal({
  connections,
  initialConnectionId,
  initialDatabase,
  onClose,
}: {
  connections: ConnectionProfile[]
  initialConnectionId?: string
  initialDatabase?: string
  onClose: () => void
}) {
  const [connectionId, setConnectionId] = useState(
    connections.find((c) => c.id === initialConnectionId)?.id ?? connections[0]?.id ?? ''
  )
  const [mode, setMode] = useState<'backup' | 'restore'>('backup')
  const [databases, setDatabases] = useState<string[]>([])
  const [folder, setFolder] = useState('')
  const [database, setDatabase] = useState('')
  const [path, setPath] = useState('')
  const [restoreName, setRestoreName] = useState('')
  const [confirmText, setConfirmText] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    if (!connectionId) return
    let current = true
    setDatabases([])
    setResult(null)
    void (async () => {
      try {
        const [list, folders] = await Promise.all([userDatabases(connectionId), serverFolders(connectionId)])
        if (!current) return
        setDatabases(list)
        setFolder(folders.backup)
        setDatabase(list.find((d) => d === initialDatabase) ?? list[0] ?? '')
      } catch (e) {
        if (current) setResult({ ok: false, text: (e as Error).message })
      }
    })()
    return () => {
      current = false
    }
  }, [connectionId, initialDatabase])

  // yedek alırken dosya adı veritabanı ve saate göre önerilir
  useEffect(() => {
    if (mode === 'backup') setPath(database ? joinServerPath(folder, `${database}_${stamp()}.bak`) : '')
    else setPath('')
    setConfirmText('')
    setResult(null)
  }, [mode, database, folder])

  // başarılı yüklemeden sonra veritabanı artık listededir; uyarı ve düğme geri gelmesin
  const restored = mode === 'restore' && !!result?.ok
  const overwrite = mode === 'restore' && !restored && databases.some((d) => d.toLowerCase() === restoreName.trim().toLowerCase())
  const ready =
    !busy &&
    !restored &&
    path.trim() !== '' &&
    (mode === 'backup' ? database !== '' : restoreName.trim() !== '' && (!overwrite || confirmText === restoreName.trim()))

  const start = async () => {
    setBusy(true)
    setResult(null)
    try {
      if (mode === 'backup') {
        await backupDatabase(connectionId, database, path.trim())
        setResult({ ok: true, text: L('Yedek alındı: {0}', path.trim()) })
      } else {
        await restoreDatabase(connectionId, path.trim(), restoreName.trim(), overwrite)
        setResult({ ok: true, text: L('"{0}" geri yüklendi', restoreName.trim()) })
        setConfirmText('')
        setDatabases(await userDatabases(connectionId))
      }
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}>
      <div className="w-full max-w-[560px] rounded-2xl animate-pop" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}>
        <div className="flex items-center gap-2.5 px-5 py-3.5 border-b" style={{ borderColor: 'var(--border)' }}>
          <DatabaseBackup size={18} style={{ color: 'var(--accent)' }} />
          <h3 className="text-[14.5px] font-semibold">{L('SQL Server Yedek')}</h3>
          <button type="button" disabled={busy} onClick={onClose} className="ml-auto p-1 rounded-md hover:bg-[var(--bg-hover)] disabled:opacity-30">
            <X size={15} />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          <div className="flex gap-1.5">
            {(['backup', 'restore'] as const).map((m) => (
              <button
                key={m}
                type="button"
                disabled={busy}
                onClick={() => setMode(m)}
                className={`px-3 py-1.5 rounded-lg text-[12px] font-semibold ${mode === m ? '' : 'hover:bg-[var(--bg-hover)]'}`}
                style={{ background: mode === m ? 'var(--accent-soft)' : undefined }}
              >
                {m === 'backup' ? L('Yedek al') : L('Geri yükle')}
              </button>
            ))}
          </div>

          <Label text={L('Bağlantı')}>
            <select value={connectionId} disabled={busy} onChange={(e) => setConnectionId(e.target.value)} className={INPUT} style={INPUT_STYLE}>
              {connections.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </Label>

          {mode === 'backup' && (
            <Label text={L('Veritabanı')}>
              <select value={database} disabled={busy} onChange={(e) => setDatabase(e.target.value)} className={INPUT} style={INPUT_STYLE}>
                {databases.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </Label>
          )}

          <Label text={L('Yedek dosyası (SQL Server\'ın çalıştığı makinedeki yol)')}>
            <input
              aria-label={L('Yedek dosyası')}
              value={path}
              disabled={busy}
              onChange={(e) => {
                setPath(e.target.value)
                setResult(null)
              }}
              placeholder={joinServerPath(folder || L('C:\\Yedek'), L('veritabani.bak'))}
              className={`${INPUT} font-mono-sql`}
              style={INPUT_STYLE}
            />
          </Label>

          {mode === 'restore' && (
            <Label text={L('Geri yüklenecek veritabanının adı')}>
              <input aria-label={L('Veritabanı adı')} value={restoreName} disabled={busy} onChange={(e) => {
                setRestoreName(e.target.value)
                setResult(null)
              }} className={INPUT} style={INPUT_STYLE} />
            </Label>
          )}

          {overwrite && (
            <div className="rounded-xl p-3 space-y-2" style={{ background: 'var(--err-soft)' }}>
              <div className="text-[12px]" style={{ color: 'var(--err)' }}>
                "{restoreName.trim()}{L('" veritabanı var. Geri yükleme içindeki tüm verileri yedektekiyle değiştirir, açık bağlantıları keser ve geri alınamaz. Onaylamak için veritabanı adını yaz.')}
              </div>
              <input aria-label={L('Onay')} value={confirmText} disabled={busy} onChange={(e) => setConfirmText(e.target.value)} className={INPUT} style={INPUT_STYLE} />
            </div>
          )}

          {result && (
            <div className="rounded-xl px-3 py-2 text-[12px] break-words select-text" style={{ background: result.ok ? 'var(--ok-soft)' : 'var(--err-soft)', color: result.ok ? 'var(--ok)' : 'var(--err)' }}>
              {result.text}
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 px-5 py-3.5 border-t" style={{ borderColor: 'var(--border)' }}>
          <button type="button" disabled={busy} onClick={onClose} className="px-3.5 py-1.5 rounded-xl text-[12px] hover:bg-[var(--bg-hover)] disabled:opacity-30">
            {L('Kapat')}
          </button>
          <button
            type="button"
            disabled={!ready}
            onClick={() => void start()}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-[12px] font-semibold text-white disabled:opacity-40"
            style={{ background: overwrite ? 'var(--err)' : 'var(--accent-solid)' }}
          >
            {busy && <Loader2 size={13} className="animate-spin" />}
            {mode === 'backup' ? L('Yedeği al') : overwrite ? L('Üstüne yükle') : L('Geri yükle')}
          </button>
        </div>
      </div>
    </div>
  )
}

const INPUT = 'w-full px-3 py-1.5 rounded-lg text-[12.5px] outline-none border focus:border-[var(--accent)]'
const INPUT_STYLE = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }

function Label({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{text}</span>
      {children}
    </label>
  )
}
