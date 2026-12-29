// Sunucunun plan çıktısını ağaca çevirir (PostgreSQL JSON, MySQL JSON, SQL Server SHOWPLAN, SQLite).
import { CellValue, DbEngine } from '../types/db'
import { L } from '../i18n'

export interface PlanNode {
  title: string
  details: string[]
  rows: number | null
  /** Alt düğümler dahil tahmini maliyet */
  cost: number | null
  /** Tablonun tamamını okuyan adım */
  scan: boolean
  children: PlanNode[]
}

type Json = Record<string, unknown>

const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const node = (title: string, extra: Partial<PlanNode> = {}): PlanNode => ({ title, details: [], rows: null, cost: null, scan: false, children: [], ...extra })

function postgres(p: Json): PlanNode {
  const type = String(p['Node Type'] ?? '?')
  const on = [p['Relation Name'], p['Alias'] !== p['Relation Name'] ? p['Alias'] : null].filter(Boolean).join(' ')
  const keys = ['Join Type', 'Index Name', 'Index Cond', 'Hash Cond', 'Merge Cond', 'Join Filter', 'Filter', 'Sort Key', 'Group Key', 'Subplan Name']
  return node(on ? `${type} · ${on}` : type, {
    details: keys.filter((k) => p[k] !== undefined).map((k) => `${k}: ${([] as unknown[]).concat(p[k]).join(', ')}`),
    rows: num(p['Plan Rows']),
    cost: num(p['Total Cost']),
    scan: type === 'Seq Scan',
    children: ((p['Plans'] as Json[] | undefined) ?? []).map(postgres),
  })
}

const MYSQL_STEPS: Record<string, string> = {
  query_block: L('Sorgu'),
  ordering_operation: L('Sıralama'),
  grouping_operation: L('Gruplama'),
  duplicates_removal: L('Tekrarları ayıkla'),
  nested_loop: 'Nested Loop',
  union_result: 'UNION',
  buffer_result: L('Ara bellek'),
}

function mysqlTable(t: Json): PlanNode {
  const access = String(t.access_type ?? '')
  const info = (t.cost_info ?? {}) as Json
  const details = [
    t.key ? L('İndeks: {0}', t.key) : '',
    t.possible_keys && !t.key ? L('Kullanılabilir indeksler: {0}', ([] as unknown[]).concat(t.possible_keys).join(', ')) : '',
    t.attached_condition ? L('Koşul: {0}', t.attached_condition) : '',
  ].filter(Boolean)
  return node(`${access || L('okuma')} · ${t.table_name ?? '?'}`, {
    details,
    rows: num(t.rows_examined_per_scan ?? t.rows),
    cost: num(info.prefix_cost),
    scan: access === 'ALL',
    children: mysqlChildren(t),
  })
}

function mysqlChildren(o: Json): PlanNode[] {
  const out: PlanNode[] = []
  for (const [key, value] of Object.entries(o)) {
    if (key === 'table') out.push(mysqlTable(value as Json))
    else if (value && typeof value === 'object' && key !== 'cost_info') {
      const inner = Array.isArray(value) ? value.flatMap((v) => (v && typeof v === 'object' ? mysqlChildren(v as Json) : [])) : mysqlChildren(value as Json)
      const info = ((value as Json).cost_info ?? {}) as Json
      if (MYSQL_STEPS[key]) out.push(node(MYSQL_STEPS[key], { cost: num(info.query_cost), children: inner }))
      else out.push(...inner)
    }
  }
  return out
}

/** Girinti derinliğine göre sıralı satırlardan ağaç kurar. */
function byDepth(items: { depth: number; node: PlanNode }[]): PlanNode | null {
  const root = node('Plan')
  const stack: { depth: number; node: PlanNode }[] = [{ depth: -1, node: root }]
  for (const item of items) {
    while (stack[stack.length - 1].depth >= item.depth) stack.pop()
    stack[stack.length - 1].node.children.push(item.node)
    stack.push(item)
  }
  return root.children.length > 1 ? root : root.children[0] ?? null
}

export function parsePlan(engine: DbEngine, columns: string[], rows: CellValue[][]): PlanNode | null {
  if (!rows.length) return null
  const at = (name: string) => columns.indexOf(name)
  try {
    if (engine === 'postgres') {
      const data = JSON.parse(rows.map((r) => String(r[0])).join('\n')) as { Plan: Json }[]
      return postgres(data[0].Plan)
    }
    if (engine === 'mysql') {
      const data = JSON.parse(String(rows[0][0])) as Json
      const top = mysqlChildren(data)
      return top.length === 1 ? top[0] : top.length ? node('Plan', { children: top }) : null
    }
    if (engine === 'sqlite') {
      const [id, parent, detail] = [at('id'), at('parent'), at('detail')]
      if (id < 0 || parent < 0 || detail < 0) return null
      const depth = new Map<number, number>([[0, 0]])
      return byDepth(
        rows.map((r) => {
          const d = (depth.get(Number(r[parent])) ?? 0) + 1
          depth.set(Number(r[id]), d)
          const text = String(r[detail])
          return { depth: d, node: node(text, { scan: /^SCAN\b(?!.*USING (COVERING )?INDEX)/i.test(text) }) }
        })
      )
    }
    if (engine === 'mssql') {
      // sunucu ilk sütunu "Plan" adıyla döndürür
      const text = at('Plan')
      if (text < 0) return null
      return byDepth(
        rows.map((r) => {
          const raw = String(r[text] ?? '').replace(/\u00a0/g, ' ')
          const marker = raw.indexOf('|--')
          const physical = String(r[at('PhysicalOp')] ?? '')
          const body = raw.slice(marker < 0 ? 0 : marker + 3).trim()
          const object = body.match(/OBJECT:\(([^)]*)\)/)?.[1]?.split('].[').slice(-2).join('].[')
          return {
            depth: marker < 0 ? 0 : marker + 1,
            node: node(physical ? (object ? `${physical} · ${object.replace(/[[\]]/g, '')}` : physical) : body.slice(0, 120), {
              details: physical ? [body, String(r[at('Warnings')] ?? '')].filter(Boolean) : [],
              rows: num(r[at('EstimateRows')]),
              cost: num(r[at('TotalSubtreeCost')]),
              scan: /Table Scan|Clustered Index Scan/.test(physical),
            }),
          }
        })
      )
    }
  } catch {
    return null
  }
  return null
}

/** Düğümün kendi maliyeti (alt düğümler çıkarılmış), toplam içindeki payıyla. */
export function ownShare(n: PlanNode, total: number): number {
  if (n.cost === null || !total) return 0
  const below = n.children.reduce((sum, c) => sum + (c.cost ?? 0), 0)
  return Math.max(0, Math.min(1, (n.cost - below) / total))
}
