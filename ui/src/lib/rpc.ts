import { QueryResult } from '../types/db'
import { normalizeResult } from './values'
import { L } from '../i18n'
import { loopbackCall, loopbackKey } from './nativeHost'

declare global {
  interface Window {
    chrome?: {
      webview?: {
        postMessage: (msg: string) => void
        addEventListener: (event: string, cb: (e: { data: string; additionalObjects?: ArrayLike<unknown> }) => void) => void
        removeEventListener: (event: string, cb: (e: { data: string }) => void) => void
      }
    }
  }
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
}

const pending = new Map<string, PendingRequest>()
let counter = 0
let initialized = false

function ensureListener() {
  if (initialized) return
  initialized = true
  window.chrome?.webview?.addEventListener('message', (event) => {
    try {
      const payload = typeof event.data === 'string' ? JSON.parse(event.data) : event.data
      if (payload.event) return void window.dispatchEvent(new Event(`dbz-${payload.event}`))
      const req = pending.get(payload.id)
      if (!req) return
      pending.delete(payload.id)
      if (payload.ok && event.additionalObjects?.length) {
        // dosyalar: hatasız her kayda sırasıyla bir dosya düşer
        let at = 0
        for (const file of payload.data) if (!file.error) file.handle = event.additionalObjects[at++]
      }
      if (payload.ok) req.resolve(payload.data)
      else req.reject(new Error(payload.error || L('Bilinmeyen hata')))
    } catch {
      // ignore malformed frames
    }
  })
}

export const isNativeHost = () => Boolean(window.chrome?.webview?.postMessage) || loopbackKey !== null

export async function rpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
  if (!isNativeHost()) {
    return browserFallback<T>(method, params)
  }
  if (loopbackKey !== null) {
    const data = await loopbackCall(method, params)
    return (method === 'query.execute' || method === 'table.data' ? normalizeResult(data as QueryResult) : data) as T
  }
  ensureListener()
  const id = `r_${Date.now()}_${++counter}`
  return new Promise<T>((resolve, reject) => {
    pending.set(id, {
      resolve: (v) =>
        resolve(
          (method === 'query.execute' || method === 'table.data' ? normalizeResult(v as QueryResult) : v) as T
        ),
      reject,
    })
    window.chrome!.webview!.postMessage(JSON.stringify({ id, method, params: params ?? {} }))
  })
}

// Clean fallback only when previewed outside WebView2 (e.g. Vite browser preview)
function browserFallback<T>(method: string, params?: Record<string, unknown>): Promise<T> {
  const key = 'dbz_browser_connections'
  const load = () => JSON.parse(localStorage.getItem(key) || '[]')
  const save = (v: unknown) => localStorage.setItem(key, JSON.stringify(v))

  switch (method) {
    case 'connections.list':
      return Promise.resolve(load() as T)
    case 'connections.save': {
      const list = load() as Array<Record<string, unknown>>
      const incoming = { ...(params ?? {}) }
      if (!incoming.id) incoming.id = `demo_${Date.now()}`
      const idx = list.findIndex((c) => c.id === incoming.id)
      if (idx >= 0) list[idx] = { ...list[idx], ...incoming }
      else list.push(incoming)
      save(list)
      return Promise.resolve(incoming as T)
    }
    case 'connections.delete': {
      const list = (load() as Array<Record<string, unknown>>).filter((c) => c.id !== params?.id)
      save(list)
      return Promise.resolve({ ok: true } as T)
    }
    case 'history.list':
      return Promise.resolve(JSON.parse(localStorage.getItem('dbz_history') || '[]') as T)
    case 'saved.list':
      return Promise.resolve(JSON.parse(localStorage.getItem('dbz_saved') || '[]') as T)
    case 'app.setTheme':
      return Promise.resolve({ ok: true } as T)
    default:
      return Promise.reject(
        new Error(L('Veritabanı bağlantısı için dbZ masaüstü uygulamasını (.exe) çalıştırın.'))
      )
  }
}
