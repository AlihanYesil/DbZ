import { L } from '../i18n'
// Redis anahtarlarını ':' ile ağaç yapısına çevirir.
export interface RedisBlob {
  t: string
  b?: string | null // ikili değerse base64
}

export interface RedisKey {
  key: RedisBlob
  type: string
}

export const blobId = (b: RedisBlob) => (b.b ? `b:${b.b}` : `t:${b.t}`)

export interface TreeRow {
  id: string
  depth: number
  label: string
  count?: number // klasörse altındaki anahtar sayısı
  item?: RedisKey
}

interface Node {
  folders: Map<string, Node>
  keys: { label: string; item: RedisKey }[]
  count: number
}

const node = (): Node => ({ folders: new Map(), keys: [], count: 0 })

/** Açık klasörlere göre düz satır listesi (sanal listeleme için). */
export function treeRows(keys: RedisKey[], open: Set<string>, expandAll = false): TreeRow[] {
  const root = node()
  for (const item of keys) {
    const parts = item.key.b ? [item.key.t] : item.key.t.split(':')
    let at = root
    for (const part of parts.slice(0, -1)) {
      let next = at.folders.get(part)
      if (!next) at.folders.set(part, (next = node()))
      next.count++
      at = next
    }
    at.keys.push({ label: parts[parts.length - 1], item })
  }

  const rows: TreeRow[] = []
  const walk = (n: Node, depth: number, prefix: string) => {
    for (const [name, child] of [...n.folders].sort((a, b) => a[0].localeCompare(b[0]))) {
      const id = `${prefix}${name}:`
      rows.push({ id, depth, label: name || L('(boş)'), count: child.count })
      if (expandAll || open.has(id)) walk(child, depth + 1, id)
    }
    for (const k of n.keys.sort((a, b) => a.label.localeCompare(b.label))) {
      rows.push({ id: blobId(k.item.key), depth, label: k.label || L('(boş)'), item: k.item })
    }
  }
  walk(root, 0, '')
  return rows
}

/** Arama kutusundaki metni SCAN MATCH desenine çevirir. */
export function scanPattern(search: string): string {
  const s = search.trim()
  if (!s) return '*'
  return /[*?[]/.test(s) ? s : `*${s.replace(/\\/g, '\\\\')}*`
}
