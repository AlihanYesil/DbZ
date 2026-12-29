// Linux ve macOS penceresi (src/dbZ.Unix): RPC, 127.0.0.1 üzerinden HTTP ile gider.
// Windows'ta bu dosya hiçbir şey yapmaz; orada WebView2'nin mesaj köprüsü kullanılır.
import { L } from '../i18n'

const KEY = 'dbz_key'

function readKey(): string | null {
  if (typeof window === 'undefined' || window.chrome?.webview) return null
  const given = /^#k=([0-9A-F]+)$/.exec(location.hash)?.[1]
  if (given) {
    // anahtar adreste kalmasın; yenilemede oturum deposundan okunur
    sessionStorage.setItem(KEY, given)
    history.replaceState(null, '', '/')
  }
  return sessionStorage.getItem(KEY)
}

export const loopbackKey = readKey()

const ready = new Set<string>()
const waiting = new Map<string, () => void>()
let counter = 0

const request = (path: string, init?: RequestInit) => fetch(path, { ...init, headers: { 'X-dbZ-Key': loopbackKey! } })

export async function loopbackCall(method: string, params?: Record<string, unknown>): Promise<unknown> {
  const id = `r_${Date.now()}_${++counter}`
  let response = await request('/rpc', { method: 'POST', body: JSON.stringify({ id, method, params: params ?? {} }) })
  if (response.status === 202) {
    // uzun iş: bağlantı bırakıldı, bitince pencere haber verir
    if (!ready.delete(id)) await new Promise<void>((resolve) => waiting.set(id, resolve))
    response = await request(`/late/${id}`)
  }
  if (!response.ok) throw new Error((await response.text()) || L('Bilinmeyen hata'))
  const payload = (await response.json()) as { ok: boolean; data?: unknown; error?: string }
  if (!payload.ok) throw new Error(payload.error || L('Bilinmeyen hata'))
  return payload.data
}

function onMessage(message: string) {
  if (message.startsWith('ready:')) {
    const id = message.slice(6)
    const resolve = waiting.get(id)
    waiting.delete(id)
    if (resolve) resolve()
    else ready.add(id)
  } else if (message === 'closing') {
    const pending = document.querySelector('[data-pending-changes],[data-open-transaction]') !== null
    void loopbackCall('app.close', { pending })
  }
}

/** Pencereden gelen haberler: istek bir haber olana kadar açık kalır, sonra yenisi gönderilir. */
async function listen() {
  for (;;) {
    try {
      const response = await request('/events')
      if (!response.ok) throw new Error(String(response.status))
      for (const message of (await response.json()) as string[]) onMessage(message)
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}

/** WebKit'te dosya pencereleri yok: aynı arayüz, uygulamanın yerel penceresiyle sağlanır. */
function fileHandle({ id, name }: { id: string; name: string }) {
  return {
    name,
    getFile: async () => new File([await (await request(`/file/${id}`)).blob()], name),
    createWritable: async () => {
      const parts: Blob[] = []
      return {
        write: async (data: Blob) => void parts.push(data),
        close: async () => {
          const saved = await request(`/file/${id}`, { method: 'POST', body: new Blob(parts) })
          if (!saved.ok) throw new Error(await saved.text())
        },
      }
    },
  }
}

type PickerOptions = { suggestedName?: string; types: { description: string; accept: Record<string, string[]> }[] }

async function pick(method: string, options: PickerOptions) {
  const [type] = options.types
  const picked = (await loopbackCall(method, {
    name: options.suggestedName ?? '',
    description: type.description,
    extensions: Object.values(type.accept).flat(),
  })) as { id: string; name: string } | null
  if (!picked) throw new DOMException('', 'AbortError')
  return fileHandle(picked)
}

if (loopbackKey !== null) {
  document.documentElement.dataset.platform = /Mac/.test(navigator.platform) ? 'mac' : 'linux'
  void listen()
  Object.assign(window, {
    showSaveFilePicker: (options: PickerOptions) => pick('file.savePath', options),
    showOpenFilePicker: async (options: PickerOptions) => [await pick('file.openPath', options)],
  })
}
