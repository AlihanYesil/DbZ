import { useState } from 'react'
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  PlugZap,
  ShieldCheck,
  Sparkles,
  X,
  AlertCircle,
} from 'lucide-react'
import { ConnectionProfile, ConnectionTestResult, DbEngine } from '../types/db'
import { CONNECTION_COLORS, ENGINES, parseConnectionString, splitMongoUri } from '../lib/utils'
import { rpc } from '../lib/rpc'
import { L } from '../i18n'

interface ConnectionModalProps {
  initial?: ConnectionProfile | null
  onClose: () => void
  onSaved: (profile: ConnectionProfile) => void
}

export function ConnectionModal({ initial, onClose, onSaved }: ConnectionModalProps) {
  const [engine, setEngine] = useState<DbEngine>(initial?.engine ?? 'postgres')
  const [name, setName] = useState(initial?.name ?? '')
  const [group, setGroup] = useState(initial?.group ?? '')
  const [color, setColor] = useState(initial?.color ?? '#38bdf8')
  const [host, setHost] = useState(initial?.host ?? 'localhost')
  const [port, setPort] = useState(initial?.port ?? ENGINES[initial?.engine ?? 'postgres'].port)
  const [database, setDatabase] = useState(
    initial?.database ?? ENGINES[initial?.engine ?? 'postgres'].database
  )
  const [username, setUsername] = useState(
    initial?.username ?? ENGINES[initial?.engine ?? 'postgres'].user
  )
  const [password, setPassword] = useState('')
  const [showPwd, setShowPwd] = useState(false)
  const [useWindowsAuth, setUseWindowsAuth] = useState(initial?.useWindowsAuth ?? false)
  const [sslMode, setSslMode] = useState<ConnectionProfile['sslMode']>(initial?.sslMode ?? 'Prefer')
  const [encrypt, setEncrypt] = useState(initial?.encrypt ?? true)
  const [trustCert, setTrustCert] = useState(initial?.trustServerCertificate ?? true)
  const [useSsh, setUseSsh] = useState(initial?.useSsh ?? false)
  const [sshHost, setSshHost] = useState(initial?.sshHost ?? '')
  const [sshPort, setSshPort] = useState(initial?.sshPort ?? 22)
  const [sshUser, setSshUser] = useState(initial?.sshUser ?? '')
  const [sshByKey, setSshByKey] = useState(Boolean(initial?.sshKeyPath))
  const [sshKeyPath, setSshKeyPath] = useState(initial?.sshKeyPath ?? '')
  const [sshPassword, setSshPassword] = useState('')
  const [forgetKey, setForgetKey] = useState(false)
  const [connStr, setConnStr] = useState('')
  const [showUriPaste, setShowUriPaste] = useState(false)

  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  const switchEngine = (next: DbEngine) => {
    if (next === engine) return
    setEngine(next)
    setTestResult(null)
    // düzenlenen bağlantının kendi türüne dönülürse kayıtlı bilgileri, başka türde o türün varsayılanları gelir
    const saved = initial?.engine === next ? initial : null
    const d = ENGINES[next]
    setPort(saved?.port ?? d.port)
    setDatabase(saved?.database ?? d.database)
    setUsername(saved?.username ?? d.user)
    setUseWindowsAuth(saved?.useWindowsAuth ?? false)
    setEncrypt(saved?.encrypt ?? (next !== 'redis' && next !== 'mongodb')) // yerel Redis / MongoDB çoğunlukla TLS kullanmaz
    if (!initial) setColor(d.color)
    // sunucu adresi türe bağlı değildir, yazılan korunur; SQLite'ta aynı alan dosya yoludur
    if (saved) setHost(saved.host)
    else if (next === 'sqlite') setHost('')
    else if (engine === 'sqlite') setHost('localhost')
  }

  const applyConnectionString = () => {
    const parsed = parseConnectionString(connStr)
    if (!parsed) {
      setFormError(L('Bağlantı metni ayrıştırılamadı. postgres://... veya Server=...;Database=...; formatını deneyin.'))
      return
    }
    setFormError(null)
    if (parsed.engine) switchEngine(parsed.engine) // metinde yazmayan alanlar o türün varsayılanı olur
    if (parsed.host) setHost(parsed.host)
    if (parsed.port) setPort(parsed.port)
    if (parsed.database) setDatabase(parsed.database)
    if (parsed.username !== undefined) setUsername(parsed.username)
    if (parsed.password !== undefined) setPassword(parsed.password)
    if (parsed.useWindowsAuth !== undefined) setUseWindowsAuth(parsed.useWindowsAuth)
    if (parsed.sslMode) setSslMode(parsed.sslMode)
    if (parsed.encrypt !== undefined) setEncrypt(parsed.encrypt)
    if (parsed.trustServerCertificate !== undefined) setTrustCert(parsed.trustServerCertificate)
    if (!name && parsed.database) setName(`${parsed.database} (${parsed.host ?? 'localhost'})`)
    setShowUriPaste(false)
  }

  const buildPayload = (): ConnectionProfile => {
    const uri = splitMongoUri(host.trim())
    const embedded = engine === 'mongodb' && uri.username !== ''
    const payload: ConnectionProfile = {
    id: initial?.id ?? '',
    name: name.trim() || (engine === 'sqlite' ? host.split(/[\\/]/).pop()! : `${database || engine} @ ${host}`),
    group: group.trim(),
    starred: initial?.starred,
    color,
    engine,
    host: host.trim() || (engine === 'sqlite' ? '' : 'localhost'),
    port: Number(port) || ENGINES[engine].port,
    database: database.trim() || ENGINES[engine].database,
    username: username.trim(),
    password: password !== '' ? password : initial?.id ? undefined : '',
    useWindowsAuth: engine === 'mssql' ? useWindowsAuth : false,
    sslMode,
    encrypt,
    trustServerCertificate: trustCert,
    useSsh: engine !== 'sqlite' && useSsh,
    sshHost: sshHost.trim(),
    sshPort: Number(sshPort) || 22,
    sshUser: sshUser.trim(),
    sshKeyPath: sshByKey ? sshKeyPath.trim() : '',
    sshPassword: sshPassword !== '' ? sshPassword : initial?.id ? undefined : '',
    forgetSshHostKey: forgetKey,
    }
    if (!embedded) return payload
    // adrese yazılan parola şifreli alana taşınır
    return {
      ...payload,
      name: name.trim() || `${payload.database} @ MongoDB`,
      host: uri.host,
      username: uri.username,
      password: uri.password,
    }
  }

  const pickKeyFile = async () => {
    try {
      const res = await rpc<{ path: string | null }>('file.pick')
      if (res.path) setSshKeyPath(res.path)
    } catch (e) {
      setFormError((e as Error).message)
    }
  }

  const pickFile = async () => {
    try {
      const res = await rpc<{ path: string | null }>('file.pick')
      if (res.path) {
        setHost(res.path)
        setTestResult(null)
      }
    } catch (e) {
      setFormError((e as Error).message)
    }
  }

  const handleTest = async () => {
    setTesting(true)
    setTestResult(null)
    setFormError(null)
    try {
      const res = await rpc<ConnectionTestResult>('connections.test', buildPayload() as unknown as Record<string, unknown>)
      setTestResult(res)
    } catch (e) {
      setTestResult({ ok: false, latencyMs: 0, error: (e as Error).message })
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    setFormError(null)
    try {
      const saved = await rpc<ConnectionProfile>('connections.save', buildPayload() as unknown as Record<string, unknown>)
      onSaved(saved)
    } catch (e) {
      setFormError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade"
      style={{ background: 'rgba(3, 6, 12, 0.72)', backdropFilter: 'blur(8px)' }}
    >
      <div
        className="w-full max-w-[600px] rounded-2xl overflow-hidden animate-pop"
        style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-5 py-4 border-b"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-3">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center"
              style={{
                background: `var(--${ENGINES[engine].css}-soft)`,
                color: `var(--${ENGINES[engine].css})`,
              }}
            >
              <PlugZap size={18} />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold">
                {initial ? L('Bağlantıyı Düzenle') : L('Yeni Veritabanı Bağlantısı')}
              </h2>
              <p className="text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                {L('Şifreler bu bilgisayarda şifrelenerek saklanır')}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setShowUriPaste(!showUriPaste)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium transition-colors hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--accent)' }}
            >
              <Sparkles size={13} /> {L('URL Yapıştır')}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[72vh] overflow-y-auto">
          {showUriPaste && (
            <div
              className="p-3 rounded-xl border space-y-2 animate-pop"
              style={{ background: 'var(--bg-editor)', borderColor: 'var(--accent-ring)' }}
            >
              <label className="text-[11px] font-semibold" style={{ color: 'var(--accent)' }}>
                {L('Connection String / URI Yapıştır')}
              </label>
              <div className="flex gap-2">
                <input
                  value={connStr}
                  onChange={(e) => setConnStr(e.target.value)}
                  placeholder={L('postgres:// veya mysql://user:pass@localhost/db  veya  Server=localhost;Database=app;...')}
                  className="flex-1 px-3 py-1.5 rounded-lg text-[12px] font-mono-sql outline-none border"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                />
                <button
                  type="button"
                  onClick={applyConnectionString}
                  className="px-3 py-1.5 rounded-lg text-[12px] font-semibold text-white shrink-0"
                  style={{ background: 'var(--accent-solid)' }}
                >
                  {L('Doldur')}
                </button>
              </div>
            </div>
          )}

          {/* Engine Picker Cards */}
          <div className="grid grid-cols-3 gap-2">
            <EngineCard
              active={engine === 'postgres'}
              title="PostgreSQL"
              subtitle="Port 5432"
              accent="var(--pg)"
              soft="var(--pg-soft)"
              onClick={() => switchEngine('postgres')}
            />
            <EngineCard
              active={engine === 'mssql'}
              title="SQL Server"
              subtitle="Port 1433"
              accent="var(--mssql)"
              soft="var(--mssql-soft)"
              onClick={() => switchEngine('mssql')}
            />
            <EngineCard
              active={engine === 'mysql'}
              title="MySQL / MariaDB"
              subtitle="Port 3306"
              accent="var(--mysql)"
              soft="var(--mysql-soft)"
              onClick={() => switchEngine('mysql')}
            />
            <EngineCard
              active={engine === 'redis'}
              title="Redis"
              subtitle="Port 6379"
              accent="var(--redis)"
              soft="var(--redis-soft)"
              onClick={() => switchEngine('redis')}
            />
            <EngineCard
              active={engine === 'sqlite'}
              title="SQLite"
              subtitle={L('Yerel dosya')}
              accent="var(--sqlite)"
              soft="var(--sqlite-soft)"
              onClick={() => switchEngine('sqlite')}
            />
            <EngineCard
              active={engine === 'oracle'}
              title="Oracle"
              subtitle="Port 1521"
              accent="var(--oracle)"
              soft="var(--oracle-soft)"
              onClick={() => switchEngine('oracle')}
            />
            <EngineCard
              active={engine === 'mongodb'}
              title="MongoDB"
              subtitle="Port 27017"
              accent="var(--mongo)"
              soft="var(--mongo-soft)"
              onClick={() => switchEngine('mongodb')}
            />
          </div>

          {/* Name & Group */}
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <FieldLabel>{L('Bağlantı Adı')}</FieldLabel>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={L('Örn: Yerel {0}', ENGINES[engine].label)}
                className="w-full px-3 py-2 rounded-xl text-[12.5px] outline-none border focus:border-[var(--accent)] transition-colors"
                style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
              />
            </div>
            <div>
              <FieldLabel>{L('Grup / Klasör')}</FieldLabel>
              <input
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                placeholder={L('Örn: Prod, Test')}
                className="w-full px-3 py-2 rounded-xl text-[12.5px] outline-none border focus:border-[var(--accent)] transition-colors"
                style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
              />
            </div>
          </div>

          {engine === 'sqlite' && (
            <div>
              <FieldLabel>{L('Veritabanı dosyası')}</FieldLabel>
              <div className="flex gap-2">
                <input
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder={L('C:\\veriler\\okul.db')}
                  className="flex-1 px-3 py-2 rounded-xl text-[12.5px] font-mono-sql outline-none border focus:border-[var(--accent)]"
                  style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                />
                <button
                  type="button"
                  onClick={pickFile}
                  className="px-3.5 py-2 rounded-xl text-[12.5px] font-medium border hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                >
                  {L('Gözat…')}
                </button>
              </div>
            </div>
          )}

          {/* Host, Port, Database */}
          <div className={engine === 'sqlite' ? 'hidden' : 'grid grid-cols-12 gap-3'}>
            <div className="col-span-6">
              <FieldLabel>{engine === 'mssql' ? L('Sunucu / Instance') : 'Host'}</FieldLabel>
              <input
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder={engine === 'mssql' ? L('localhost veya .\\SQLEXPRESS') : 'localhost'}
                className="w-full px-3 py-2 rounded-xl text-[12.5px] font-mono-sql outline-none border focus:border-[var(--accent)]"
                style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
              />
            </div>
            <div className="col-span-2">
              <FieldLabel>Port</FieldLabel>
              <input
                type="number"
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="w-full px-2.5 py-2 rounded-xl text-[12.5px] font-mono-sql outline-none border focus:border-[var(--accent)] tabular-nums"
                style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
              />
            </div>
            <div className="col-span-4">
              <FieldLabel>{engine === 'redis' ? L('DB numarası') : engine === 'oracle' ? L('Servis adı') : L('Veritabanı')}</FieldLabel>
              <input
                placeholder={engine === 'mysql' ? L('(isteğe bağlı)') : ''}
                value={database}
                onChange={(e) => setDatabase(e.target.value)}
                className="w-full px-3 py-2 rounded-xl text-[12.5px] font-mono-sql outline-none border focus:border-[var(--accent)]"
                style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
              />
            </div>
          </div>

          {/* Auth Section */}
          {engine === 'mssql' && (
            <div className="flex items-center gap-2 p-1 rounded-xl w-fit" style={{ background: 'var(--bg-editor)' }}>
              <button
                type="button"
                onClick={() => setUseWindowsAuth(false)}
                className="px-3 py-1.5 rounded-lg text-[12px] font-medium transition-all"
                style={{
                  background: !useWindowsAuth ? 'var(--bg-elevated)' : 'transparent',
                  color: !useWindowsAuth ? 'var(--text)' : 'var(--text-muted)',
                }}
              >
                {L('SQL Kimlik Doğrulama')}
              </button>
              <button
                type="button"
                onClick={() => setUseWindowsAuth(true)}
                className="px-3 py-1.5 rounded-lg text-[12px] font-medium transition-all"
                style={{
                  background: useWindowsAuth ? 'var(--bg-elevated)' : 'transparent',
                  color: useWindowsAuth ? 'var(--text)' : 'var(--text-muted)',
                }}
              >
                Windows Auth (Integrated)
              </button>
            </div>
          )}

          {engine !== 'sqlite' && !(engine === 'mssql' && useWindowsAuth) && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <FieldLabel>{engine === 'redis' || engine === 'mongodb' ? L('Kullanıcı (isteğe bağlı)') : L('Kullanıcı Adı')}</FieldLabel>
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl text-[12.5px] font-mono-sql outline-none border focus:border-[var(--accent)]"
                  style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                />
              </div>
              <div>
                <FieldLabel>
                  {L('Şifre')} {initial?.hasPassword ? L('(Değiştirmek için yazın)') : ''}
                </FieldLabel>
                <div className="relative">
                  <input
                    type={showPwd ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={initial?.hasPassword ? '••••••••' : L('Şifre')}
                    className="w-full px-3 py-2 pr-9 rounded-xl text-[12.5px] font-mono-sql outline-none border focus:border-[var(--accent)]"
                    style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPwd(!showPwd)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {showPwd ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>
            </div>
          )}

          {engine !== 'sqlite' && (
            <div className="space-y-3 rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
              <label className="flex items-center gap-2 text-[12.5px] font-semibold cursor-pointer">
                <input type="checkbox" checked={useSsh} onChange={(e) => setUseSsh(e.target.checked)} className="accent-sky-500" />
                {L('SSH tüneli kullan')}
              </label>
              {useSsh && (
                <>
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {L('Yukarıdaki Host ve Port, SSH sunucusundan bakıldığı gibi yazılır (veritabanı aynı makinedeyse localhost).')}
                  </p>
                  <div className="grid grid-cols-12 gap-3">
                    <div className="col-span-6">
                      <FieldLabel>{L('SSH sunucusu')}</FieldLabel>
                      <input aria-label={L('SSH sunucusu')} value={sshHost} onChange={(e) => setSshHost(e.target.value)} className={SSH_INPUT} style={SSH_STYLE} />
                    </div>
                    <div className="col-span-2">
                      <FieldLabel>{L('SSH portu')}</FieldLabel>
                      <input aria-label={L('SSH portu')} type="number" value={sshPort} onChange={(e) => setSshPort(Number(e.target.value))} className={SSH_INPUT} style={SSH_STYLE} />
                    </div>
                    <div className="col-span-4">
                      <FieldLabel>{L('SSH kullanıcısı')}</FieldLabel>
                      <input aria-label={L('SSH kullanıcısı')} value={sshUser} onChange={(e) => setSshUser(e.target.value)} className={SSH_INPUT} style={SSH_STYLE} />
                    </div>
                  </div>
                  <div className="flex gap-4 text-[12px]">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input type="radio" checked={!sshByKey} onChange={() => setSshByKey(false)} /> {L('Parola ile')}
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input type="radio" checked={sshByKey} onChange={() => setSshByKey(true)} /> {L('Özel anahtar dosyası ile')}
                    </label>
                  </div>
                  {sshByKey && (
                    <div className="flex gap-2">
                      <input aria-label={L('Anahtar dosyası')} value={sshKeyPath} onChange={(e) => setSshKeyPath(e.target.value)} placeholder="C:\Users\…\.ssh\id_ed25519" className={SSH_INPUT} style={SSH_STYLE} />
                      <button type="button" onClick={pickKeyFile} className="px-3.5 py-2 rounded-xl text-[12.5px] font-medium border hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border-strong)' }}>
                        {L('Gözat…')}
                      </button>
                    </div>
                  )}
                  <div>
                    <FieldLabel>
                      {sshByKey ? L('Anahtar parolası (yoksa boş)') : L('SSH parolası')} {initial?.hasSshPassword ? L('(Değiştirmek için yazın)') : ''}
                    </FieldLabel>
                    <input aria-label={L('SSH parolası')} type="password" value={sshPassword} onChange={(e) => setSshPassword(e.target.value)} placeholder={initial?.hasSshPassword ? '••••••••' : ''} className={SSH_INPUT} style={SSH_STYLE} />
                  </div>
                  {initial?.id && (
                    <label className="flex items-center gap-2 text-[11.5px] cursor-pointer" style={{ color: 'var(--text-muted)' }}>
                      <input type="checkbox" checked={forgetKey} onChange={(e) => setForgetKey(e.target.checked)} />
                      {L('Kayıtlı sunucu anahtarını unut (sunucu yeniden kurulduysa)')}
                    </label>
                  )}
                </>
              )}
            </div>
          )}

          {/* Security & Color */}
          <div className="grid grid-cols-2 gap-4 pt-1">
            <div className={engine === 'sqlite' || engine === 'oracle' ? 'hidden' : ''}>
              <FieldLabel>
                <span className="inline-flex items-center gap-1">
                  <ShieldCheck size={12} /> {L('Güvenlik / TLS')}
                </span>
              </FieldLabel>
              {engine !== 'mssql' && engine !== 'redis' && engine !== 'oracle' ? (
                <select
                  value={sslMode}
                  onChange={(e) => setSslMode(e.target.value as ConnectionProfile['sslMode'])}
                  className="w-full px-3 py-2 rounded-xl text-[12.5px] outline-none border"
                  style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                >
                  <option value="Disable">{L('Disable (SSL Kapalı)')}</option>
                  <option value="Prefer">{L('Prefer (Önerilen)')}</option>
                  <option value="Require">{L('Require (Zorunlu)')}</option>
                  <option value="VerifyFull">{L('VerifyFull (Tam Doğrulama)')}</option>
                </select>
              ) : (
                <div className="flex flex-col gap-2 pt-1">
                  <label className="inline-flex items-center gap-2 text-[12px] cursor-pointer">
                    <input type="checkbox" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} className="accent-sky-500" />
                    {engine === 'redis' ? L('TLS kullan') : L('Şifreli Bağlantı (Encrypt)')}
                  </label>
                  <label className="inline-flex items-center gap-2 text-[12px] cursor-pointer">
                    <input type="checkbox" checked={trustCert} onChange={(e) => setTrustCert(e.target.checked)} className="accent-sky-500" />
                    {L('Sunucu Sertifikasına Güven (TrustServerCertificate)')}
                  </label>
                </div>
              )}
            </div>
            <div>
              <FieldLabel>{L('Renk Etiketi')}</FieldLabel>
              <div className="flex items-center gap-2 pt-1.5 flex-wrap">
                {CONNECTION_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    title={c.label}
                    onClick={() => setColor(c.value)}
                    className="w-6 h-6 rounded-full transition-transform hover:scale-110"
                    style={{
                      background: c.value,
                      boxShadow:
                        color === c.value ? `0 0 0 2px var(--bg-surface), 0 0 0 4px ${c.value}` : undefined,
                    }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Feedback messages */}
          {testResult && (
            <div
              className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl text-[12px] animate-pop"
              style={{
                background: testResult.ok ? 'var(--ok-soft)' : 'var(--err-soft)',
                color: testResult.ok ? 'var(--ok)' : 'var(--err)',
              }}
            >
              {testResult.ok ? (
                <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
              ) : (
                <AlertCircle size={16} className="shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                {testResult.ok ? (
                  <>
                    <div className="font-semibold">
                      {L('Bağlantı başarılı! (')}{testResult.latencyMs} ms)
                    </div>
                    <div className="text-[11px] opacity-85 truncate mt-0.5">
                      {testResult.serverVersion} • {testResult.currentDatabase} ({testResult.currentUser})
                    </div>
                  </>
                ) : (
                  <div className="break-words">{testResult.error}</div>
                )}
              </div>
            </div>
          )}

          {formError && (
            <div
              className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-[12px]"
              style={{ background: 'var(--err-soft)', color: 'var(--err)' }}
            >
              <AlertCircle size={15} /> {formError}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-between px-5 py-3.5 border-t"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-sidebar)' }}
        >
          <button
            type="button"
            disabled={testing}
            onClick={handleTest}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-[12.5px] font-medium border transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-60"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
          >
            {testing ? <Loader2 size={14} className="animate-spin" /> : <PlugZap size={14} />}
            {L('Bağlantıyı Test Et')}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-[12.5px] font-medium hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              {L('Vazgeç')}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-xl text-[12.5px] font-semibold text-white transition-all hover:brightness-110 disabled:opacity-60"
              style={{ background: 'var(--accent-solid)' }}
            >
              {saving && <Loader2 size={14} className="animate-spin" />}
              {initial ? L('Güncelle') : L('Kaydet')}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

const SSH_INPUT = 'w-full px-3 py-2 rounded-xl text-[12.5px] font-mono-sql outline-none border focus:border-[var(--accent)]'
const SSH_STYLE = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <label className="block text-[11px] font-semibold mb-1.5" style={{ color: 'var(--text-muted)' }}>
      {children}
    </label>
  )
}

function EngineCard({
  active,
  title,
  subtitle,
  accent,
  soft,
  onClick,
}: {
  active: boolean
  title: string
  subtitle: string
  accent: string
  soft: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-2 p-2.5 rounded-xl border text-left transition-all min-w-0"
      style={{
        background: active ? soft : 'var(--bg-editor)',
        borderColor: active ? accent : 'var(--border)',
      }}
    >
      <div
        className="w-8 h-8 rounded-lg flex items-center justify-center font-bold text-[11px] shrink-0"
        style={{ background: active ? accent : 'var(--bg-hover)', color: active ? '#0b0d14' : 'var(--text-muted)' }}
      >
        {title.startsWith('Postgre') ? 'PG' : title.startsWith('My') ? 'MY' : title === 'Redis' ? 'RD' : title === 'SQLite' ? 'SL' : title === 'Oracle' ? 'OR' : title === 'MongoDB' ? 'MG' : 'MS'}
      </div>
      <div className="min-w-0">
        <div className="text-[13px] font-semibold truncate">{title}</div>
        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {subtitle}
        </div>
      </div>
    </button>
  )
}
