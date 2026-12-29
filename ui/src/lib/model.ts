// Model (ER diyagramı): ilişki ekleme / silme komutları, resim ve SQL olarak dışa aktarma.
import { ConnectionProfile, DbEngine, SchemaDiagram } from '../types/db'
import { dbQuery } from './dbQuery'
import { describeTable } from './tableDesign'
import { createTableSql, indexSql } from './transfer'
import { quoteIdent, sqlString } from './utils'
import { L } from '../i18n'

export const CARD_W = 240
export const HEADER_H = 34
export const ROW_H = 22
export const MAX_ROWS = 14

export type Positions = Record<string, { x: number; y: number }>
export interface Link {
  fromTable: string
  fromColumn: string
  toTable: string
  toColumn: string
}

const full = (engine: DbEngine, schema: string, table: string) => `${quoteIdent(schema, engine)}.${quoteIdent(table, engine)}`

export function addForeignKeySql(engine: DbEngine, schema: string, link: Link): string {
  const q = (s: string) => quoteIdent(s, engine)
  // ad sınırı en kısa olan PostgreSQL'de 63 karakter
  const name = `fk_${link.fromTable}_${link.fromColumn}`.slice(0, 60)
  return `ALTER TABLE ${full(engine, schema, link.fromTable)} ADD CONSTRAINT ${q(name)} FOREIGN KEY (${q(link.fromColumn)}) REFERENCES ${full(engine, schema, link.toTable)} (${q(link.toColumn)})`
}

export function dropForeignKeySql(engine: DbEngine, schema: string, table: string, name: string): string {
  return `ALTER TABLE ${full(engine, schema, table)} DROP ${engine === 'mysql' ? 'FOREIGN KEY' : 'CONSTRAINT'} ${quoteIdent(name, engine)}`
}

/** Modeldeki tabloları oluşturan betik; ilişkiler tüm tablolardan sonra gelir. */
export async function modelSql(conn: ConnectionProfile, database: string, schema: string, tables: string[]): Promise<string> {
  const e = conn.engine
  const statements: string[] = []
  const later: string[] = []
  for (const name of tables) {
    if (e === 'sqlite') {
      const rows = await dbQuery(conn.id, database, `SELECT sql FROM sqlite_master WHERE tbl_name = ${sqlString(name, e)} AND sql IS NOT NULL ORDER BY type <> 'table'`)
      statements.push(...rows.map((r) => String(r[0])))
      continue
    }
    const t = await describeTable({ conn, database, schema, name })
    statements.push(createTableSql(t, e, e, schema, name))
    for (const k of t.keys.filter((k) => k.kind === 'index' || k.definition === 'index')) {
      const sql = indexSql(k, e, e, schema, name)
      if (sql) statements.push(sql)
    }
    later.push(
      ...t.foreignKeys.map(
        (f) =>
          `ALTER TABLE ${full(e, schema, name)} ADD CONSTRAINT ${quoteIdent(f.name, e)} FOREIGN KEY (${f.columns.map((c) => quoteIdent(c, e)).join(', ')}) REFERENCES ${full(e, f.refSchema, f.refTable)} (${f.refColumns.map((c) => quoteIdent(c, e)).join(', ')})`
      )
    )
  }
  return [...statements, ...later].map((s) => `${s.replace(/;\s*$/, '')};`).join('\n\n') + '\n'
}

const cardHeight = (columns: number) => HEADER_H + Math.min(columns, MAX_ROWS) * ROW_H + (columns > MAX_ROWS ? ROW_H : 0) + 14

/** İlişki çizgisinin yolu (ekranda ve dışa aktarmada aynı). */
export function linkPath(diagram: SchemaDiagram, positions: Positions, link: Link) {
  const from = positions[link.fromTable]
  const to = positions[link.toTable]
  const fromTable = diagram.tables.find((t) => t.name === link.fromTable)
  const toTable = diagram.tables.find((t) => t.name === link.toTable)
  if (!from || !to || !fromTable || !toTable) return null
  const row = (columns: { name: string }[], name: string) => Math.min(MAX_ROWS - 1, Math.max(0, columns.findIndex((c) => c.name === name)))
  const y1 = from.y + HEADER_H + row(fromTable.columns, link.fromColumn) * ROW_H + ROW_H / 2 + 4
  const y2 = to.y + HEADER_H + row(toTable.columns, link.toColumn) * ROW_H + ROW_H / 2 + 4
  const reversed = from.x > to.x
  const x1 = reversed ? from.x : from.x + CARD_W
  const x2 = reversed ? to.x + CARD_W : to.x
  const dx = Math.max(50, Math.abs(x2 - x1) * 0.45)
  const d = `M ${x1} ${y1} C ${reversed ? x1 - dx : x1 + dx} ${y1}, ${reversed ? x2 + dx : x2 - dx} ${y2}, ${x2} ${y2}`
  return { d, x1, y1, x2, y2 }
}

const xml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** Ekrandaki yerleşimle, açık zeminli (yazdırılabilir) SVG. */
export function diagramSvg(diagram: SchemaDiagram, positions: Positions): { svg: string; width: number; height: number } {
  const boxes = diagram.tables.map((t) => ({ t, ...(positions[t.name] ?? { x: 40, y: 40 }), h: cardHeight(t.columns.length) }))
  const width = Math.ceil(Math.max(320, ...boxes.map((b) => b.x + CARD_W + 48)))
  const height = Math.ceil(Math.max(200, ...boxes.map((b) => b.y + b.h + 48)))
  const lines = diagram.relations.map((r) => {
    const p = linkPath(diagram, positions, r)
    return p ? `<path d="${p.d}" fill="none" stroke="#64748b" stroke-width="1.4"/><circle cx="${p.x1}" cy="${p.y1}" r="3" fill="#2563eb"/><circle cx="${p.x2}" cy="${p.y2}" r="3" fill="#d97706"/>` : ''
  })
  const cards = boxes.map(({ t, x, y, h }) => {
    const columns = t.columns.slice(0, MAX_ROWS).map((c, i) => {
      const ty = y + HEADER_H + 4 + i * ROW_H + 15
      const mark = c.isPrimaryKey ? 'PK' : c.isForeignKey ? 'FK' : ''
      return `<text x="${x + 10}" y="${ty}" font-size="9" fill="${c.isPrimaryKey ? '#d97706' : '#2563eb'}">${mark}</text><text x="${x + 30}" y="${ty}" font-weight="${c.isPrimaryKey ? 700 : 400}">${xml(cut(c.name, 20))}</text><text x="${x + CARD_W - 10}" y="${ty}" text-anchor="end" font-size="10" fill="#64748b">${xml(cut(c.dataType, 14))}</text>`
    })
    const more = t.columns.length > MAX_ROWS ? L('<text x="{0}" y="{1}" font-size="10" fill="#64748b">+{2} sütun daha</text>', x + 30, y + HEADER_H + 4 + MAX_ROWS * ROW_H + 15, t.columns.length - MAX_ROWS) : ''
    return `<g><rect x="${x}" y="${y}" width="${CARD_W}" height="${h}" rx="10" fill="#ffffff" stroke="#cbd5e1"/><line x1="${x}" y1="${y + HEADER_H}" x2="${x + CARD_W}" y2="${y + HEADER_H}" stroke="#cbd5e1"/><text x="${x + 10}" y="${y + 22}" font-weight="700" font-size="12.5">${xml(cut(t.name, 28))}</text>${columns.join('')}${more}</g>`
  })
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Segoe UI, sans-serif" font-size="11" fill="#0f172a"><rect width="100%" height="100%" fill="#f8fafc"/>${lines.join('')}${cards.join('')}</svg>`
  return { svg, width, height }
}

export async function svgToPng(svg: string, width: number, height: number): Promise<Uint8Array> {
  const image = new Image()
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  await image.decode()
  // çok büyük modellerde tuval sınırı aşılmasın
  const scale = Math.min(2, 12000 / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext('2d')!
  ctx.scale(scale, scale)
  ctx.drawImage(image, 0, 0)
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
  if (!blob) throw new Error(L('Resim oluşturulamadı (model çok büyük olabilir)'))
  return new Uint8Array(await blob.arrayBuffer())
}
