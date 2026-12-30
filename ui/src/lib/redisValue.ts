// Redis metin değerlerini okunabilir hale getirir: JSON ve PHP serialize() (Laravel önbelleği, oturum, kuyruk).
// Çıktı yalnızca gösterim içindir. Metin elle yazılır; JS nesnesine çevirmek büyük sayıları yuvarlar, sayısal anahtarların sırasını bozar.

import type { RedisBlob } from './redisTree'

export interface Readable {
  format: 'JSON' | 'PHP'
  text: string
}

/** Değerin metni. Gizli \0 karakteri içeren PHP nesneleri ikili gelir; UTF-8 değilse boş döner. */
export function blobText(value: RedisBlob): string {
  if (!value.b) return value.t
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(value.b), (c) => c.charCodeAt(0)))
  } catch {
    return ''
  }
}

const block = (open: string, close: string, items: string[], pad: string) =>
  items.length === 0 ? open + close : `${open}\n${items.map((x) => `${pad}  ${x}`).join(',\n')}\n${pad}${close}`

/** JSON metnini girintiler; geçerli JSON değilse null. */
export function prettyJson(source: string): string | null {
  try {
    JSON.parse(source)
  } catch {
    return null
  }
  const tokens = source.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? []
  const out: string[] = []
  let depth = 0
  tokens.forEach((token, i) => {
    if (token === '{' || token === '[') {
      out.push(token)
      if (tokens[i + 1] !== '}' && tokens[i + 1] !== ']') out.push(`\n${'  '.repeat(++depth)}`)
    } else if (token === '}' || token === ']') {
      if (tokens[i - 1] !== '{' && tokens[i - 1] !== '[') out.push(`\n${'  '.repeat(--depth)}`)
      out.push(token)
    } else if (token === ',') out.push(`,\n${'  '.repeat(depth)}`)
    else if (token === ':') out.push(': ')
    else out.push(token[0] === '"' ? JSON.stringify(JSON.parse(token)) : token)
  })
  return out.join('')
}

/** PHP serialize() çıktısını JSON benzeri metne çevirir; biçim tutmuyorsa null. */
function phpToText(source: string): string | null {
  // uzunluklar karakter değil bayt sayısıdır (Türkçe harfler 2 bayt)
  const bytes = new TextEncoder().encode(source)
  const decoder = new TextDecoder()
  let at = 0

  const fail = (): never => {
    throw new Error('PHP serialize değil')
  }
  const expect = (text: string) => {
    for (let i = 0; i < text.length; i++) if (bytes[at++] !== text.charCodeAt(i)) fail()
  }
  const until = (end: string) => {
    const stop = bytes.indexOf(end.charCodeAt(0), at)
    if (stop < 0) fail()
    const text = decoder.decode(bytes.subarray(at, stop))
    at = stop + 1
    return text
  }
  const count = () => {
    const text = until(':')
    return /^\d+$/.test(text) ? Number(text) : fail()
  }
  const quoted = () => {
    const length = count()
    expect('"')
    if (at + length > bytes.length) fail()
    const text = decoder.decode(bytes.subarray(at, at + length))
    at += length
    expect('"')
    return text
  }
  const integer = () => {
    const text = until(';')
    return /^[+-]?\d+$/.test(text) ? text : fail()
  }

  // Dizi ve nesne üyeleri: "sayı:{anahtar değer ...}"
  const members = (pad: string) => {
    const size = count()
    expect('{')
    const list: Array<{ key: string; value: string }> = []
    for (let i = 0; i < size; i++) {
      const type = String.fromCharCode(bytes[at])
      at++
      expect(':')
      let key: string
      if (type === 'i') key = integer()
      else if (type === 's') {
        key = quoted()
        expect(';')
      } else key = fail()
      list.push({ key, value: value(`${pad}  `) })
    }
    expect('}')
    return list
  }
  // korumalı / özel alan adları "\0*\0ad" ve "\0Sınıf\0ad" olarak yazılır
  const pair = (m: { key: string; value: string }) => `${JSON.stringify(m.key.replace(/^\0[^\0]*\0/, ''))}: ${m.value}`

  const value = (pad: string): string => {
    const type = String.fromCharCode(bytes[at++])
    if (type === 'N') {
      expect(';')
      return 'null'
    }
    expect(':')
    switch (type) {
      case 'b': {
        const flag = until(';')
        return flag === '1' ? 'true' : flag === '0' ? 'false' : fail()
      }
      case 'i':
        return integer()
      case 'd': {
        const text = until(';')
        return /^([+-]?(\d+\.?\d*|\.\d+)(E[+-]?\d+)?|-?INF|NAN)$/i.test(text) ? text : fail()
      }
      case 's': {
        const text = quoted()
        expect(';')
        return JSON.stringify(text)
      }
      case 'a': {
        const list = members(pad)
        return list.every((m, i) => m.key === String(i))
          ? block('[', ']', list.map((m) => m.value), pad)
          : block('{', '}', list.map(pair), pad)
      }
      case 'O': {
        const name = quoted()
        expect(':')
        return block('{', '}', [`"@class": ${JSON.stringify(name)}`, ...members(pad).map(pair)], pad)
      }
      case 'E': {
        const name = quoted()
        expect(';')
        return JSON.stringify(name)
      }
      case 'r':
      case 'R':
        return JSON.stringify(`@ref ${integer()}`)
      default:
        return fail()
    }
  }

  try {
    const text = value('')
    return at === bytes.length ? text : null
  } catch {
    return null
  }
}

/** Değer JSON ya da PHP verisiyse girintili hali; düz metin ve sayılarda null. */
export function readableValue(source: string): Readable | null {
  const text = source.trim()
  if (/^[{[]/.test(text)) {
    const json = prettyJson(text)
    return json === null ? null : { format: 'JSON', text: json }
  }
  if (!/^(N;|[bidsaOErR]:)/.test(text)) return null
  const php = phpToText(text)
  if (php === null) return null
  // Laravel oturumu: PHP metninin içinde yine PHP ya da JSON verisi
  const inner = php[0] === '"' ? readableValue(JSON.parse(php) as string) : null
  return { format: 'PHP', text: inner?.text ?? php }
}
