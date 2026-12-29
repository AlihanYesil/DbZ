// Yapı eşitlemede view, fonksiyon, prosedür ve trigger'lar. Gövdeler metin olarak karşılaştırılır.
import { DbEngine } from '../types/db'
import { definitions, dropSql, mask, ObjectRef, renameDefinition, splitSignature } from './routines'
import { listSql } from './otherObjects'
import { quoteIdent } from './utils.ts'
import { L } from '../i18n'

export interface ObjectSide {
  engine: DbEngine
  schema: string
  /** sorguyu bu tarafta çalıştırır */
  query: (sql: string) => Promise<(string | number | boolean | null)[][]>
  objects: () => Promise<{ kind: string; schema: string; name: string }[]>
}

export interface ObjectDiff {
  /** hedefte fazla olanların silinmesi: tablo değişikliklerinden önce */
  drops: string[]
  /** eksik ve farklı olanlar: tablo değişikliklerinden sonra */
  creates: string[]
  notes: string[]
}

export interface Item {
  ref: ObjectRef
  /** ortak anahtar: tür + ad (+ tablo) */
  key: string
  defs: string[]
}

const LABEL: Record<string, string> = { view: 'view', matview: 'materialized view', function: L('fonksiyon'), procedure: L('prosedür'), trigger: 'trigger' }

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Koddaki "kaynak." önekini hedef şemayla değiştirir; string ve yorumlara dokunmaz. */
export function requalify(engine: DbEngine, sql: string, from: string, to: string): string {
  if (from === to) return sql
  const name = escape(from)
  const pattern = new RegExp(`(?<![\\w$."\`\\]])(?:"${name}"|\\[${name}\\]|\`${name}\`|${name})\\s*\\.`, 'gi')
  const hits = [...mask(sql).matchAll(pattern)].reverse()
  let out = sql
  for (const hit of hits) out = out.slice(0, hit.index!) + `${quoteIdent(to, engine)}.` + out.slice(hit.index! + hit[0].length)
  return out
}

const clean = (sql: string) => sql.replace(/\s+DEFINER\s*=\s*`(?:[^`]|``)*`@`(?:[^`]|``)*`/i, '').replace(/[;\s]+$/, '')

/** Karşılaştırma biçimi: şema öneki, ad tırnakları, OR REPLACE/ALTER, boşluk ve sondaki ';' fark sayılmaz. */
export function normalize(ref: ObjectRef, sql: string): string {
  let text = requalify(ref.engine, clean(sql), ref.schema, '~')
  try {
    // başlıktaki ad iki tarafta aynı biçimde yazılır; yoksa eşitlenen nesne hep "farklı" görünür
    text = renameDefinition({ ...ref, schema: '~' }, text, splitSignature(ref.engine, ref.name).bare)
  } catch {
    // başlık tanınmadı: metin olduğu gibi karşılaştırılır
  }
  return text
    .replace(/(?:"~"|\[~\]|`~`)\./g, '')
    .replace(/\bALGORITHM=\w+\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Hedefte çalıştırılacak oluşturma komutları; `replace` ise var olanın yerine geçer. */
export function createStatements(item: Item, from: string, to: string, replace: boolean): string[] {
  const { engine, kind } = item.ref
  const target: ObjectRef = { ...item.ref, schema: to }
  const bare = splitSignature(engine, item.ref.name).bare
  return item.defs.flatMap((def) => {
    let sql = requalify(engine, renameDefinition(target, clean(def), bare), from, to)
    if (engine === 'mssql') return [replace ? sql.replace(/\bCREATE\b/i, 'CREATE OR ALTER') : sql]
    if (engine === 'postgres' && (kind === 'view' || kind === 'function' || kind === 'procedure')) {
      sql = sql.replace(/\bCREATE\b/i, 'CREATE OR REPLACE')
      return [sql]
    }
    return replace ? [dropSql(target), sql] : [sql]
  })
}

/** Adı başka bir nesnenin kodunda geçen nesne ondan önce oluşturulur. */
export function sortByUse(items: Item[]): Item[] {
  const bare = (i: Item) => splitSignature(i.ref.engine, i.ref.name).bare
  const out: Item[] = []
  const seen = new Set<Item>()
  const visit = (item: Item) => {
    if (seen.has(item)) return
    seen.add(item)
    const body = item.defs.join('\n')
    for (const other of items) {
      if (other === item || other.ref.kind === 'trigger' || bare(other) === bare(item)) continue
      if (new RegExp(`(?<![\\w$])${escape(bare(other))}(?![\\w$])`, 'i').test(body)) visit(other)
    }
    out.push(item)
  }
  // önce fonksiyonlar, sonra view, prosedür, en son trigger
  const order = ['function', 'view', 'matview', 'procedure', 'trigger']
  for (const item of [...items].sort((a, b) => order.indexOf(a.ref.kind) - order.indexOf(b.ref.kind))) visit(item)
  return out
}

async function read(side: ObjectSide, notes: string[], label: string): Promise<Map<string, Item>> {
  const { engine, schema, query } = side
  const out = new Map<string, Item>()
  const add = (ref: ObjectRef, defs: string[]) => {
    const key = `${ref.kind}\n${ref.name.toLowerCase()}\n${(ref.table ?? '').toLowerCase()}`
    const found = out.get(key)
    if (found) found.defs.push(...defs)
    else out.set(key, { ref, key, defs })
  }
  for (const o of await side.objects()) {
    if (o.schema !== schema || !['view', 'matview', 'function', 'procedure'].includes(o.kind)) continue
    const ref = { engine, kind: o.kind, schema, name: o.name } as ObjectRef
    try {
      add(ref, await definitions(query, ref))
    } catch (e) {
      notes.push(`${label} ${o.name}: ${(e as Error).message}`)
    }
  }
  for (const row of await query(listSql(engine, 'trigger', schema))) {
    const [name, table, code] = [String(row[0]), String(row[1]), String(row[3] ?? '')]
    if (code.trim()) add({ engine, kind: 'trigger', schema, name, table }, [code.trim()])
    else notes.push(L('{0} trigger {1}: kod okunamadı', label, name))
  }
  return out
}

export async function objectDiff(source: ObjectSide, target: ObjectSide, dropExtras: boolean, newTables: string[]): Promise<ObjectDiff> {
  const engine = source.engine
  const notes: string[] = []
  const from = await read(source, notes, L('Kaynak'))
  const to = await read(target, notes, L('Hedef'))
  const changed: { item: Item; replace: boolean }[] = []
  const fresh = new Set(newTables.map((t) => t.toLowerCase()))

  for (const [key, item] of from) {
    const old = to.get(key)
    to.delete(key)
    // SQLite'ta yeni tablonun trigger'ları tablo betiğiyle birlikte gelir
    if (engine === 'sqlite' && item.ref.kind === 'trigger' && fresh.has((item.ref.table ?? '').toLowerCase())) continue
    const same = old && item.defs.map((d) => normalize(item.ref, d)).join('\n') === old.defs.map((d) => normalize(old.ref, d)).join('\n')
    if (!same) changed.push({ item, replace: Boolean(old) })
  }

  const replaceFlag = new Map(changed.map((c) => [c.item, c.replace]))
  const creates: string[] = []
  let added = 0
  let updated = 0
  for (const item of sortByUse(changed.map((c) => c.item))) {
    const replace = replaceFlag.get(item)!
    try {
      creates.push(...createStatements(item, source.schema, target.schema, replace))
      if (replace) updated++
      else added++
    } catch (e) {
      notes.push(`${LABEL[item.ref.kind]} ${item.ref.name}: ${(e as Error).message}`)
    }
  }

  const drops: string[] = []
  const extras = sortByUse([...to.values()]).reverse()
  for (const item of extras) {
    if (dropExtras) drops.push(dropSql(item.ref))
    else notes.push(L('Yalnızca hedefte: {0} {1}', LABEL[item.ref.kind], item.ref.name))
  }
  if (added || updated || drops.length) notes.push(L('View / fonksiyon / trigger: {0} eklenecek, {1} değiştirilecek, {2} silinecek.', added, updated, drops.length))
  return { drops, creates, notes }
}
