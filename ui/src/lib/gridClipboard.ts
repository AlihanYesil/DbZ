// Grid kopyala / yapıştır. Uygulama içinden kopyalanan hücreler ham değerleriyle saklanır
// (NULL, virgül, satır sonu kaybolmasın); dışarıdan gelen metin Excel biçimi (sekme / satır) sayılır.
import { CellValue } from '../types/db'

export interface GridClip {
  columns: string[]
  rows: CellValue[][]
}

let last: (GridClip & { text: string }) | null = null

const normalize = (s: string) => s.replace(/\r\n/g, '\n')

export function rememberCopy(text: string, clip: GridClip) {
  last = { text: normalize(text), ...clip }
}

export function readClipboard(text: string): GridClip {
  if (last && last.text === normalize(text)) return last
  return { columns: [], rows: parseTsv(text).map((r) => r.map((v) => (v === 'NULL' ? null : v))) }
}

// Excel, sekme veya satır sonu içeren hücreleri "..." içine alır
function parseTsv(input: string): string[][] {
  const s = normalize(input).replace(/\n$/, '')
  if (!s) return []
  const rows: string[][] = [[]]
  const cell = /("(?:[^"]|"")*"(?=\t|\n|$)|[^\t\n]*)(\t|\n|$)/g
  let m: RegExpExecArray | null
  while ((m = cell.exec(s))) {
    const raw = m[1]
    const quoted = raw.length > 1 && raw.startsWith('"') && raw.endsWith('"')
    rows[rows.length - 1].push(quoted ? raw.slice(1, -1).replace(/""/g, '"') : raw)
    if (m[2] === '\n') rows.push([])
    else if (m[2] === '') break
  }
  return rows
}
