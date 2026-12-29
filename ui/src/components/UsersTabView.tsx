import React, { useCallback, useEffect, useState } from 'react'
import { KeyRound, Loader2, RefreshCw, Trash2, UserPlus, UserRound } from 'lucide-react'
import { ConnectionProfile, ToastItem } from '../types/db'
import { createUser, DbUser, dropUser, listRoles, listUsers, setPassword, setRole, UserRole, userKey, UserTarget } from '../lib/users'
import { L } from '../i18n'

export function UsersTabView({
  connection,
  database,
  onToast,
}: {
  connection: ConnectionProfile
  database: string
  onToast: (type: ToastItem['type'], title: string, detail?: string) => void
}) {
  const [users, setUsers] = useState<DbUser[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [roles, setRoles] = useState<UserRole[]>([])
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [form, setForm] = useState({ name: '', password: '', host: '%' })
  const [newPassword, setNewPassword] = useState('')
  const [confirmDrop, setConfirmDrop] = useState(false)

  const target: UserTarget = { connectionId: connection.id, database, engine: connection.engine }
  const mysql = connection.engine === 'mysql'
  const user = users.find((u) => userKey(u) === selected)

  const load = useCallback(async () => {
    setError('')
    try {
      setUsers(await listUsers({ connectionId: connection.id, database, engine: connection.engine }))
    } catch (e) {
      setUsers([])
      setError((e as Error).message)
    }
  }, [connection.id, connection.engine, database])

  useEffect(() => {
    setSelected(null)
    setRoles([])
    void load()
  }, [load])

  const select = async (u: DbUser) => {
    setSelected(userKey(u))
    setCreating(false)
    setConfirmDrop(false)
    setNewPassword('')
    setRoles([])
    try {
      setRoles(await listRoles(target, u))
    } catch (e) {
      onToast('error', L('Roller okunamadı'), (e as Error).message)
    }
  }

  // İşlem sırasında ikinci tıklama olmasın; sonuç bildirilir
  const run = async (done: string, action: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    try {
      await action()
      onToast('success', done)
      return true
    } catch (e) {
      onToast('error', L('İşlem yapılamadı'), (e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }

  const toggleRole = async (role: UserRole) => {
    if (!user) return
    await run(role.member ? L('{0} geri alındı', role.label) : L('{0} verildi', role.label), () => setRole(target, user, role.id, !role.member))
    try {
      setRoles(await listRoles(target, user))
      await load()
    } catch (e) {
      onToast('error', L('Roller okunamadı'), (e as Error).message)
    }
  }

  const submitCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    const name = form.name.trim()
    if (!name || !form.password) return
    if (await run(L('{0} oluşturuldu', name), () => createUser(target, name, form.password, form.host.trim() || '%'))) {
      setForm({ name: '', password: '', host: '%' })
      setCreating(false)
    }
    await load()
  }

  const groups = [...new Set(roles.map((r) => r.group))]

  return (
    <div className="flex h-full w-full overflow-hidden" style={{ background: 'var(--bg-surface)' }}>
      {/* Kullanıcı listesi */}
      <div className="w-[300px] shrink-0 flex flex-col border-r" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-1 px-2 py-2 border-b" style={{ borderColor: 'var(--border)' }}>
          <button
            type="button"
            onClick={() => {
              setCreating(true)
              setSelected(null)
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[12px] font-medium hover:bg-[var(--bg-hover)]"
          >
            <UserPlus size={13} style={{ color: 'var(--ok)' }} /> {L('Yeni kullanıcı')}
          </button>
          <button type="button" title={L('Yenile')} onClick={() => void load()} className="ml-auto p-1.5 rounded-lg hover:bg-[var(--bg-hover)]">
            <RefreshCw size={13} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-1.5">
          {error && <div className="p-2 text-[12px]" style={{ color: 'var(--err)' }}>{error}</div>}
          {users.map((u) => (
            <button
              key={userKey(u)}
              type="button"
              onClick={() => void select(u)}
              className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left ${selected === userKey(u) ? '' : 'hover:bg-[var(--bg-hover)]'}`}
              style={{ background: selected === userKey(u) ? 'var(--accent-soft)' : undefined }}
            >
              <UserRound size={14} className="shrink-0" style={{ color: 'var(--accent)' }} />
              <span className="min-w-0">
                <span className="block truncate text-[12.5px] font-medium">{u.name || L('(adsız)')}</span>
                <span className="block truncate text-[10.5px]" style={{ color: 'var(--text-dim)' }}>{u.info}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Ayrıntı */}
      <div className="flex-1 overflow-y-auto p-5">
        {creating ? (
          <form onSubmit={submitCreate} className="max-w-[360px] space-y-3">
            <h3 className="text-[14px] font-semibold">{L('Yeni kullanıcı')}</h3>
            <Field label={L('Kullanıcı adı')}>
              <input autoFocus aria-label={L('Kullanıcı adı')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={INPUT} style={INPUT_STYLE} />
            </Field>
            <Field label={L('Şifre')}>
              <input type="password" autoComplete="new-password" aria-label={L('Şifre')} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} className={INPUT} style={INPUT_STYLE} />
            </Field>
            {mysql && (
              <Field label={L('Bağlanabileceği makine (% = her yer)')}>
                <input aria-label={L('Makine')} value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} className={INPUT} style={INPUT_STYLE} />
              </Field>
            )}
            <div className="flex gap-2">
              <button type="submit" disabled={busy || !form.name.trim() || !form.password} className={PRIMARY} style={{ background: 'var(--accent-solid)' }}>
                {L('Oluştur')}
              </button>
              <button type="button" onClick={() => setCreating(false)} className="px-3 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)]">
                {L('Vazgeç')}
              </button>
            </div>
          </form>
        ) : user ? (
          <div className="max-w-[760px] space-y-5">
            <div className="flex items-center gap-3">
              <h3 className="text-[15px] font-semibold">{user.name}</h3>
              <span className="text-[11.5px]" style={{ color: 'var(--text-dim)' }}>{user.info}</span>
              {busy && <Loader2 size={14} className="animate-spin" style={{ color: 'var(--accent)' }} />}
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  if (!confirmDrop) return setConfirmDrop(true)
                  setConfirmDrop(false)
                  if (await run(L('{0} silindi', user.name), () => dropUser(target, user))) setSelected(null)
                  await load()
                }}
                onBlur={() => setConfirmDrop(false)}
                className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold"
                style={{ color: confirmDrop ? '#fff' : 'var(--err)', background: confirmDrop ? 'var(--err)' : 'var(--err-soft)' }}
              >
                <Trash2 size={13} /> {confirmDrop ? L('Silmek için tekrar tıkla') : L('Kullanıcıyı sil')}
              </button>
            </div>

            {!user.dbOnly && !user.info.startsWith('Windows') && (
              <form
                className="flex items-end gap-2"
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (newPassword && (await run(L('Şifre değiştirildi'), () => setPassword(target, user, newPassword)))) setNewPassword('')
                }}
              >
                <Field label={L('Yeni şifre')}>
                  <input type="password" autoComplete="new-password" aria-label={L('Yeni şifre')} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className={`${INPUT} w-[260px]`} style={INPUT_STYLE} />
                </Field>
                <button type="submit" disabled={busy || !newPassword} className={PRIMARY} style={{ background: 'var(--accent-solid)' }}>
                  <KeyRound size={13} /> {L('Değiştir')}
                </button>
              </form>
            )}

            {groups.map((group) => (
              <div key={group}>
                <div className="text-[11px] font-bold mb-1.5" style={{ color: 'var(--text-muted)' }}>{group}</div>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-x-4">
                  {roles.filter((r) => r.group === group).map((r) => (
                    <label key={r.id} className="flex items-center gap-2 py-1 text-[12px] cursor-pointer">
                      <input type="checkbox" checked={r.member} disabled={busy} onChange={() => void toggleRole(r)} />
                      <span className="truncate" title={r.label}>{r.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-[12.5px]" style={{ color: 'var(--text-dim)' }}>
            {L('Soldan bir kullanıcı seç ya da yeni kullanıcı ekle.')}
          </div>
        )}
      </div>
    </div>
  )
}

const INPUT = 'w-full px-3 py-1.5 rounded-lg text-[12.5px] outline-none border focus:border-[var(--accent)]'
const INPUT_STYLE = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }
const PRIMARY = 'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12px] font-semibold text-white disabled:opacity-40'

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{label}</span>
      {children}
    </label>
  )
}
