// CSV / TSV / TXT okuma: Excel içe aktarmasıyla aynı Sheet yapısını üretir.
import type { Sheet } from './sheetRows'
import { L } from '../i18n'

export type Delimiter = ',' | ';' | '\t' | '|'

/** UTF-8 (BOM'lu / BOM'suz), UTF-16; UTF-8 değilse Türkçe Excel'in kaydettiği windows-1254. */
export function decodeText(data: ArrayBuffer): string {
  const b = new Uint8Array(data)
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(data)
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(data)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data)
  } catch {
    return new TextDecoder('windows-1254').decode(data)
  }
}

/** İlk satırda tırnak dışında en çok geçen ayraç. */
export function detectDelimiter(text: string): Delimiter {
  const counts: Record<Delimiter, number> = { ';': 0, ',': 0, '\t': 0, '|': 0 }
  let quoted = false
  for (const ch of text) {
    if (ch === '"') quoted = !quoted
    else if (!quoted && (ch === '\n' || ch === '\r')) break
    else if (!quoted && ch in counts) counts[ch as Delimiter]++
  }
  return (Object.keys(counts) as Delimiter[]).reduce((best, d) => (counts[d] > counts[best] ? d : best), ',' as Delimiter)
}

/** Tırnaklı alanlarda ayraç, satır sonu ve "" kaçışı korunur. */
export function parseDelimited(text: string, delimiter: Delimiter): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let value = ''
  let quoted = false
  let started = false // satırda okunacak bir şey var mı
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch !== '"') value += ch
      else if (text[i + 1] === '"') value += text[++i]
      else quoted = false
    } else if (ch === '"' && value === '') {
      quoted = started = true
    } else if (ch === delimiter) {
      row.push(value)
      value = ''
      started = true
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(value)
      rows.push(row)
      row = []
      value = ''
      started = false
    } else {
      value += ch
      started = true
    }
  }
  if (quoted) throw new Error(L('Kapanmamış tırnak var; dosya bozuk ya da ayraç yanlış.'))
  if (started) rows.push([...row, value])
  return rows
}

export function readDelimited(data: ArrayBuffer, name: string, delimiter?: Delimiter): Sheet {
  const text = decodeText(data)
  return { name, rows: parseDelimited(text, delimiter ?? detectDelimiter(text)) }
}
