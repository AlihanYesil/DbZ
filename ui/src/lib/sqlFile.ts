// .sql dosyası açma ve aynı dosyaya geri kaydetme (WebView2'nin dosya pencereleri).
import { decodeText } from './delimited.ts'
import { L } from '../i18n'

type Writable = { write: (data: Blob) => Promise<void>; close: () => Promise<void> }
export type SqlHandle = { name: string; getFile: () => Promise<File>; createWritable: () => Promise<Writable> }

/** Sekme kimliği → açık dosya. Uygulama kapanınca unutulur; sonraki kayıtta yeniden sorulur. */
export const sqlHandles = new Map<string, SqlHandle>()

const TYPES = [{ description: L('SQL dosyası'), accept: { 'text/plain': ['.sql', '.txt'] } }]
type Pickers = {
  showOpenFilePicker: (o: object) => Promise<SqlHandle[]>
  showSaveFilePicker: (o: object) => Promise<SqlHandle>
}

const cancelled = (e: unknown) => (e as Error).name === 'AbortError'

export async function openSqlFile(): Promise<{ handle: SqlHandle; text: string } | null> {
  try {
    const [handle] = await (window as unknown as Pickers).showOpenFilePicker({ types: TYPES })
    const text = decodeText(await (await handle.getFile()).arrayBuffer())
    return { handle, text: text.replace(/\r\n/g, '\n') }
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
