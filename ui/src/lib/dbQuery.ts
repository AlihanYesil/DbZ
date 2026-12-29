// Arayüzün kendi sorguları (liste, yönetim, yedek): sorgu geçmişine yazılmaz.
import { CellValue, DbEngine, QueryResult } from '../types/db'
import { rpc } from './rpc'
import { quoteIdent, sqlString } from './utils'
import { editableCode } from './tools'
import { L } from '../i18n'

export async function dbQuery(connectionId: string, database: string, sql: string, maxRows = 5000): Promise<CellValue[][]> {
  const res = await rpc<QueryResult>('query.execute', {
    connectionId,
    database,
    sql,
    maxRows,
    noHistory: true,
    requestId: `ui_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
  })
  if (!res.ok) throw new Error(res.error || L('Sorgu başarısız'))
  return res.rows
}

/** Fonksiyon / prosedür kaynak kodu. */
export async function routineDefinition(
  connectionId: string,
  database: string,
  engine: DbEngine,
  schema: string,
  name: string,
  kind: 'function' | 'procedure'
): Promise<string> {
  const lit = (s: string) => sqlString(s, engine)
  const full = `${quoteIdent(schema, engine)}.${quoteIdent(name, engine)}`
  let rows: CellValue[][]
  let column = 0
  if (engine === 'mssql') {
    rows = await dbQuery(connectionId, database, `SELECT OBJECT_DEFINITION(OBJECT_ID(${lit(full)}))`)
  } else if (engine === 'mysql') {
    rows = await dbQuery(connectionId, database, `SHOW CREATE ${kind === 'procedure' ? 'PROCEDURE' : 'FUNCTION'} ${full}`)
    column = 2
  } else if (engine === 'oracle') {
    const source = await dbQuery(connectionId, database, `SELECT text FROM all_source WHERE owner = ${lit(schema)} AND name = ${lit(name)} AND type IN ('FUNCTION', 'PROCEDURE') ORDER BY line`)
    const body = source.map((r) => String(r[0] ?? '')).join('').trimEnd()
    if (!body) throw new Error(L('Kod okunamadı (yetki yok olabilir)'))
    // all_source şema adını içermez
    return `CREATE OR REPLACE ${body.replace(/^(FUNCTION|PROCEDURE)\s+(?:"[^"]+"|[\w$#]+)/i, (_, type) => `${type} ${full}`)}\n/`
  } else {
    // aynı adlı birden çok imza olabilir
    rows = await dbQuery(
      connectionId,
      database,
      `SELECT pg_get_functiondef(p.oid) || ';' FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = ${lit(schema)} AND (p.proname = ${lit(name)} OR p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' = ${lit(name)}) AND p.prokind IN ('f', 'p') ORDER BY p.oid`
    )
  }
  const text = rows.map((r) => r[column]).filter(Boolean).join('\n\n')
  if (!text) throw new Error(L('Kod okunamadı (şifrelenmiş olabilir ya da yetki yok)'))
  // Açılan kod olduğu gibi çalıştırılınca güncellesin
  return editableCode(engine, text, `DROP ${kind === 'procedure' ? 'PROCEDURE' : 'FUNCTION'} IF EXISTS ${full}`)
}
