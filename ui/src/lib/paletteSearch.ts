// Ctrl+K: açık veritabanlarındaki tabloların listesi ve arama sıralaması
import { rpc } from './rpc'
import { fold } from './findReplace'
import type { DbObjectInfo, SchemaInfo } from '../types/db'

export interface OpenDatabase {
  connectionId: string
  database: string
}

export const databaseKey = (d: OpenDatabase) => `${d.connectionId}:${d.database}`

// Pencere her açıldığında tazelenir; o sırada eldeki liste gösterilir
const cache = new Map<string, DbObjectInfo[]>()
export const cachedTables = (d: OpenDatabase) => cache.get(databaseKey(d))

const loading = new Map<string, Promise<DbObjectInfo[]>>()

export function loadTables(d: OpenDatabase): Promise<DbObjectInfo[]> {
  const key = databaseKey(d)
  const running = loading.get(key)
  if (running) return running
  const work = (async () => {
    const schemas = await rpc<SchemaInfo[]>('schema.schemas', { ...d })
    const queue = schemas.filter((s) => s.tableCount + s.viewCount > 0)
    const found: DbObjectInfo[][] = []
    // çok şemalı sunucuya aynı anda en çok 4 istek gider
    const worker = async () => {
      for (let s = queue.shift(); s; s = queue.shift()) {
        const objects = await rpc<DbObjectInfo[]>('schema.objects', { ...d, schema: s.name })
        found.push(objects.filter((o) => o.kind === 'table' || o.kind === 'view' || o.kind === 'matview'))
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker))
    const tables = found.flat().sort((a, b) => a.name.localeCompare(b.name) || a.schema.localeCompare(b.schema))
    cache.set(key, tables)
    return tables
  })().finally(() => loading.delete(key))
  loading.set(key, work)
  return work
}

/**
 * Yazılan her kelime adda ya da ayrıntıda geçmeli. Küçük puan üstte: tam ad, adın başı, adın içi, yalnızca ayrıntı.
 * Eşleşmiyorsa -1.
 */
export function matchScore(query: string, label: string, detail: string): number {
  const q = fold(query.trim())
  const name = fold(label)
  if (name === q) return 0
  if (name.startsWith(q)) return 1
  if (name.includes(q)) return 2
  const all = `${name} ${fold(detail)}`
  if (!q.split(/\s+/).every((word) => all.includes(word))) return -1
  return q.split(/\s+/).some((word) => name.includes(word)) ? 3 : 4
}

export function rank<T extends { label: string; detail: string }>(items: T[], query: string): T[] {
  const buckets: T[][] = [[], [], [], [], []]
  for (const item of items) {
    const score = matchScore(query, item.label, item.detail)
    if (score >= 0) buckets[score].push(item)
  }
  return buckets.flat()
}
