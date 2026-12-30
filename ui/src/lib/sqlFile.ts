// .sql dosyası açma ve aynı dosyaya geri kaydetme (WebView2'nin dosya pencereleri).
import { decodeText } from './delimited.ts'
import { isNativeHost, rpc } from './rpc'
import { loopbackKey } from './nativeHost'
import { L } from '../i18n'

type Writable = { write: (data: Blob) => Promise<void>; close: () => Promise<void> }
export type SqlHandle = { /** Windows'tan açıldıysa tam yolu */ path?: string; name: string; getFile: () => Promise<File>; createWritable: () => Promise<Writable> }

/** Sekme kimliği → açık dosya. Uygulama kapanınca unutulur; sonraki kayıtta yeniden sorulur. */
export const sqlHandles = new Map<string, SqlHandle>()

const TYPES = [{ description: L('SQL dosyası'), accept: { 'text/plain': ['.sql', '.txt'] } }]
type Pickers = {
  showOpenFilePicker: (o: object) => Promise<SqlHandle[]>
  showSaveFilePicker: (o: object) => Promise<SqlHandle>
}

const cancelled = (e: unknown) => (e as Error).name === 'AbortError'

const readText = async (handle: SqlHandle) => decodeText(await (await handle.getFile()).arrayBuffer()).replace(/\r\n/g, '\n')

export interface SqlFile {
  path: string
  name: string
  text: string
  handle: SqlHandle
}

const MAX_SIZE = 20 * 1024 * 1024

/** Windows'ta "dbZ ile aç" denen, henüz alınmamış dosyalar. */
export async function takeOpenedFiles(onError: (name: string, error: string) => void): Promise<SqlFile[]> {
  if (!isNativeHost() || loopbackKey !== null) return []
  const files = await rpc<{ path: string; name: string; error?: string | null; handle?: SqlHandle }[]>('app.openFiles')
  const read: SqlFile[] = []
  for (const { path, name, error, handle } of files) {
    try {
      if (error || !handle) throw new Error(error ?? L('Dosya okunamadı'))
      if ((await handle.getFile()).size > MAX_SIZE) throw new Error(L('Dosya düzenleyici için çok büyük. Veritabanına sağ tıklayıp SQL dosyası çalıştırmayı kullanın.'))
      const text = await readText(handle)
      if (text.includes('\0')) throw new Error(L('Metin dosyası değil.'))
      handle.path = path
      read.push({ path, name, text, handle })
    } catch (e) {
      onError(name, (e as Error).message)
    }
  }
  return read
}

export async function openSqlFile(): Promise<{ handle: SqlHandle; text: string } | null> {
  try {
    const [handle] = await (window as unknown as Pickers).showOpenFilePicker({ types: TYPES })
    return { handle, text: await readText(handle) }
  } catch (e) {
    if (cancelled(e)) return null
    throw e
  }
}

export async function saveSqlFile(sql: string, current: SqlHandle | undefined, suggested: string): Promise<SqlHandle | null> {
  try {
    const handle = current ?? (await (window as unknown as Pickers).showSaveFilePicker({ suggestedName: /\.sql$/i.test(suggested) ? suggested : `${suggested}.sql`, types: TYPES }))
    const out = await handle.createWritable()
    await out.write(new Blob([sql.replace(/\r?\n/g, '\r\n')], { type: 'text/plain' }))
    await out.close()
    return handle
  } catch (e) {
    if (cancelled(e)) return null
    throw e
  }
}
