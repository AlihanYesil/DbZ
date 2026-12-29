import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, Bug, CornerDownRight, Loader2, Play, Square } from 'lucide-react'
import { ConnectionProfile } from '../types/db'
import { rpc } from '../lib/rpc'
import { L } from '../i18n'

interface DebugState {
  debugId: string
  done: boolean
  error: string | null
  output: string | null
  routine: string
  line: number
  source: string
  variables: Array<{ name: string; kind: string; value: string | null }>
  stack: Array<{ level: number; name: string; line: number }>
  breakpoints: number[]
}

interface Props {
  connection: ConnectionProfile
  database: string
  schema: string
  name: string
  hidden: boolean
}

export function DebugTabView({ connection, database, schema, name, hidden }: Props) {
  const [call, setCall] = useState('')
  const [state, setState] = useState<DebugState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const running = useRef('') // açık oturum; sekme kapanınca durdurulur
  const currentLine = useRef<HTMLDivElement>(null)
  const target = { connectionId: connection.id, database, schema, name }
  const paused = Boolean(state && !state.done)

  useEffect(() => {
    rpc<{ call: string }>('debug.prepare', target)
      .then((r) => setCall(r.call))
      .catch((e: Error) => setError(e.message))
    return () => {
      if (running.current) void rpc('debug.stop', { debugId: running.current })
    }
  }, [])

  useEffect(() => {
    currentLine.current?.scrollIntoView({ block: 'nearest' })
  }, [state?.line, state?.routine])

  const request = useCallback(async (debugId: string, method: string, params: Record<string, unknown>) => {
    setBusy(true)
    setError('')
    try {
      const next = await rpc<DebugState>(method, { ...params, debugId })
      // durdurulduktan sonra gelen geç yanıt yok sayılır
      if (running.current !== debugId) return
      if (next.done) {
        running.current = ''
        // bitince kaynak ekranda kalsın, sonuç altta görünsün
        setState((prev) => ({ ...(prev ?? next), done: true, output: next.output, error: next.error, line: 0 }))
      } else setState(next)
    } catch (e) {
      running.current = ''
      setState(null)
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }, [])

  const start = () => {
    const debugId = crypto.randomUUID().replace(/-/g, '')
    running.current = debugId
    setState(null)
    void request(debugId, 'debug.start', { ...target, call })
  }

  const step = (action: 'into' | 'over' | 'continue') => {
    if (paused && !busy) void request(running.current, 'debug.step', { action })
  }

  const stop = async () => {
    const debugId = running.current
    if (!debugId) return
    running.current = ''
    setBusy(true)
    await rpc('debug.stop', { debugId }).catch(() => {})
    setBusy(false)
    setState((prev) => (prev ? { ...prev, done: true, line: 0, output: null, error: L('Durduruldu; yapılan değişiklikler geri alındı.') } : null))
  }

  const toggleBreakpoint = (line: number) => {
    if (paused && !busy) void request(running.current, 'debug.breakpoint', { line, on: !state!.breakpoints.includes(line) })
  }

  // Visual Studio tuşları: F5 başlat/devam, F10 üstünden geç, F11 içine gir, Shift+F5 durdur
  useEffect(() => {
    if (hidden) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F5' && e.key !== 'F10' && e.key !== 'F11') return
      e.preventDefault()
      if (e.key === 'F5' && e.shiftKey) void stop()
      else if (e.key === 'F5') paused ? step('continue') : !busy && call && start()
      else step(e.key === 'F10' ? 'over' : 'into')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const button = (label: string, title: string, icon: React.ReactNode, onClick: () => void, disabled: boolean) => (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[12px] font-medium disabled:opacity-40 hover:bg-[var(--bg-hover)]"
      style={{ borderColor: 'var(--border)' }}
    >
      {icon} {label}
    </button>
  )

  const heading = 'px-3 py-1.5 text-[10.5px] font-semibold uppercase tracking-wider border-b'
  const lines = state?.source ? state.source.split('\n') : []

  return (
    <div className="flex flex-col h-full w-full overflow-hidden" style={{ background: 'var(--bg-surface)', color: 'var(--text-main)' }}>
      <div className="flex items-center gap-1.5 px-3 py-2 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
        {button(paused ? L('Devam') : L('Başlat'), 'F5', <Play size={13} style={{ color: 'var(--ok)' }} />, () => (paused ? step('continue') : start()), busy || !call)}
        {button(L('Üstünden Geç'), 'F10', <CornerDownRight size={13} />, () => step('over'), busy || !paused)}
        {button(L('İçine Gir'), 'F11', <ArrowDownToLine size={13} />, () => step('into'), busy || !paused)}
        {button(L('Durdur'), 'Shift+F5', <Square size={12} style={{ color: 'var(--err)' }} />, () => void stop(), !paused && !busy)}
        {busy && <Loader2 size={14} className="animate-spin" />}
        <span className="ml-auto text-[11.5px]" style={{ color: 'var(--text-dim)' }}>
          {L('Fonksiyon gerçekten çalışır: sonuna kadar giderse değişiklikleri kalıcı olur.')}
          {connection.engine === 'oracle' && L(' Başlatınca nesne hata ayıklama kipinde yeniden derlenir.')}
        </span>
      </div>

      <div className="px-3 py-2 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
        <label className="block mb-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
          {L('Çalıştırılacak çağrı (parametre değerlerini yazın)')}
        </label>
        <textarea
          value={call}
          onChange={(e) => setCall(e.target.value)}
          disabled={paused || busy}
          spellCheck={false}
          rows={Math.min(5, Math.max(1, call.split('\n').length))}
          className="w-full rounded-lg border px-2.5 py-1.5 text-[12.5px] font-mono-sql outline-none resize-y disabled:opacity-60"
          style={{ background: 'var(--bg-app)', borderColor: 'var(--border)' }}
        />
        {error && <div className="mt-1 text-[12px] whitespace-pre-wrap" style={{ color: 'var(--err)' }}>{error}</div>}
      </div>

      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 overflow-auto py-1 font-mono-sql text-[12.5px]">
          {lines.length === 0 && (
            <div className="px-4 py-6 text-[12px]" style={{ color: 'var(--text-dim)' }}>
              <Bug size={16} className="inline mr-1.5" />
              {L('Başlat\'a basınca kod burada açılır ve ilk satırda durur. Kesme noktası için satır numarasına tıklayın.')}
            </div>
          )}
          {lines.map((text, i) => {
            const line = i + 1
            const active = paused && line === state!.line
            const marked = state!.breakpoints.includes(line)
            return (
              <div key={line} ref={active ? currentLine : undefined} className="flex leading-5" style={{ background: active ? 'var(--bg-active)' : undefined }}>
                <button
                  type="button"
                  onClick={() => toggleBreakpoint(line)}
                  disabled={!paused}
                  title={L('Kesme noktası')}
                  className="w-14 shrink-0 flex items-center justify-end gap-1.5 pr-2 select-none"
                  style={{ color: active ? 'var(--accent)' : 'var(--text-dim)' }}
                >
                  {marked && <span className="w-2 h-2 rounded-full" style={{ background: 'var(--err)' }} />}
                  {line}
                </button>
                <span className="w-4 shrink-0" style={{ color: 'var(--warn)' }}>{active ? '▶' : ''}</span>
                <span className="whitespace-pre pr-4">{text.replace(/\r$/, '')}</span>
              </div>
            )
          })}
        </div>

        <div className="w-[320px] shrink-0 border-l overflow-auto" style={{ borderColor: 'var(--border)' }}>
          <div className={heading} style={{ borderColor: 'var(--border)', color: 'var(--text-dim)' }}>{L('Değişkenler')}</div>
          <table className="w-full text-left text-[12px] font-mono-sql">
            <tbody>
              {state?.variables.map((v) => (
                <tr key={v.name} className="border-b" style={{ borderColor: 'var(--border)' }}>
                  <td className="px-3 py-1 align-top" title={v.kind}>{v.name}</td>
                  <td className="px-3 py-1 break-all" style={{ color: v.value === null ? 'var(--text-dim)' : 'var(--accent)' }}>
                    {v.value === null ? 'NULL' : v.value}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className={heading} style={{ borderColor: 'var(--border)', color: 'var(--text-dim)' }}>{L('Çağrı yığını')}</div>
          {state?.stack.map((f) => (
            <div key={f.level} className="px-3 py-1 text-[12px] font-mono-sql">{f.name} : {f.line}</div>
          ))}
          {state?.done && (
            <>
              <div className={heading} style={{ borderColor: 'var(--border)', color: 'var(--text-dim)' }}>{L('Sonuç')}</div>
              <pre className="px-3 py-2 text-[12px] font-mono-sql whitespace-pre-wrap" style={{ color: state.error ? 'var(--err)' : undefined }}>
                {state.error || state.output || L('Tamamlandı.')}
              </pre>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
