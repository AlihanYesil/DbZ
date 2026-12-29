// Bağlantı ayarlarını dosyaya aktarma / dosyadan alma. Şifreler dosyaya yazılmaz.
import { useRef } from 'react'
import { ConnectionProfile } from '../types/db'
import { rpc } from '../lib/rpc'
import { L } from '../i18n'

export function ConnectionFiles({
  connections,
  onImported,
  onToast,
}: {
  connections: ConnectionProfile[]
  onImported: () => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)

  const exportAll = async () => {
    // Windows şifrelemesi başka bilgisayarda açılamaz; şifre ve kimlik alanları hiç yazılmaz
    const items = connections.map(({ id: _id, hasPassword: _p, hasSshPassword: _s, password: _pw, sshPassword: _sp, ...rest }) => rest)
    const res = await rpc<{ ok: boolean }>('file.save', {
      filename: 'dbz-baglantilar.json',
      content: JSON.stringify({ app: 'dbZ', connections: items }, null, 2),
      filter: 'JSON (*.json)|*.json',
    })
    if (res.ok) onToast('success', L('{0} bağlantı dışa aktarıldı', items.length), L('Şifreler dosyaya yazılmadı.'))
  }

  const importFile = async (file: File) => {
    try {
      const data = JSON.parse((await file.text()).replace(/^\uFEFF/, ''))
      if (data?.app !== 'dbZ' || !Array.isArray(data.connections)) throw new Error(L('Bu bir dbZ bağlantı dosyası değil.'))
      for (const c of data.connections) await rpc('connections.save', { ...c, id: '', password: '' })
      onImported()
      onToast('success', L('{0} bağlantı eklendi', data.connections.length), L('Şifreleri bağlantıyı düzenleyerek girin.'))
    } catch (e) {
      onToast('error', L('Bağlantılar içe aktarılamadı'), (e as Error).message)
    }
  }

  const button = 'text-[11.5px] px-2.5 py-1 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-40'
  return (
    <div className="flex items-center gap-1" style={{ color: 'var(--accent)' }}>
      <button type="button" className={button} disabled={!connections.length} onClick={() => void exportAll()}>{L('Bağlantıları dışa aktar')}</button>
      <button type="button" className={button} onClick={() => input.current?.click()}>{L('Bağlantı dosyası al')}</button>
      <input
        ref={input}
        type="file"
        accept=".json"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void importFile(file)
        }}
      />
    </div>
  )
}
