// Fonksiyon, prosedür, view, trigger (Oracle'da ayrıca package ve sequence) işlemleri:
// kodu oku, düzenlenecek betiği hazırla, sil, yeniden adlandır, çoğalt, parametreyle çağır.
import { CellValue, DbEngine, DbObjectInfo } from '../types/db'
import { quoteIdent, sqlString } from './utils.ts'
import { L } from '../i18n'

export type ObjectRef = Pick<DbObjectInfo, 'kind' | 'schema' | 'name' | 'table'> & { engine: DbEngine }
export type Query = (sql: string) => Promise<CellValue[][]>

const KEYWORD: Record<string, string> = {
  function: 'FUNCTION',
  procedure: 'PROCEDURE',
  view: 'VIEW',
  matview: 'MATERIALIZED VIEW',
  trigger: 'TRIGGER',
  package: 'PACKAGE',
  sequence: 'SEQUENCE',
}

/** PostgreSQL fonksiyon adı imzasıyla gelir: "topla(n integer)". */
export function splitSignature(engine: DbEngine, name: string): { bare: string; args: string } {
  const m = engine === 'postgres' ? name.match(/^([^(]*)\((.*)\)$/s) : null
  return m ? { bare: m[1], args: m[2] } : { bare: name, args: '' }
}

const qualified = (engine: DbEngine, schema: string, name: string) => `${quoteIdent(schema, engine)}.${quoteIdent(name, engine)}`
const fullName = (ref: ObjectRef) => qualified(ref.engine, ref.schema, splitSignature(ref.engine, ref.name).bare)

/** Oracle'da tırnaksız yazılan adlar büyük harflidir; küçük harfle yazılan yeni ad da öyle olsun. */
export const newObjectName = (engine: DbEngine, name: string) => (engine === 'oracle' && /^[a-z][a-z0-9_$#]*$/.test(name) ? name.toUpperCase() : name)

// ───────── kod okuma ─────────

/** Nesneyi yeniden oluşturan komutlar (package için gövdesiyle birlikte iki tane). Sonlandırıcı içermez. */
export async function definitions(query: Query, ref: ObjectRef): Promise<string[]> {
  const { engine, kind, schema, name } = ref
  const lit = (s: string) => sqlString(s, engine, engine === 'mssql')
  const full = fullName(ref)
  const join = (rows: CellValue[][], column = 0) => rows.map((r) => String(r[column] ?? '')).join('')
  let found: string[] = []

  if (engine === 'mssql') {
    found = [join(await query(`SELECT OBJECT_DEFINITION(OBJECT_ID(${lit(full)}))`))]
  } else if (engine === 'mysql') {
    const rows = await query(`SHOW CREATE ${KEYWORD[kind]} ${full}`)
    found = [String(rows[0]?.[kind === 'view' ? 1 : 2] ?? '')]
  } else if (engine === 'sqlite') {
    found = [join(await query(`SELECT sql FROM sqlite_master WHERE type = ${lit(kind)} AND name = ${lit(name)}`))]
  } else if (engine === 'postgres') {
    if (kind === 'view' || kind === 'matview') {
      const body = join(await query(`SELECT pg_get_viewdef(${lit(full)}::regclass, true)`))
      found = body ? [`${kind === 'view' ? 'CREATE OR REPLACE VIEW' : 'CREATE MATERIALIZED VIEW'} ${full} AS\n${body.trim()}`] : []
    } else if (kind === 'trigger') {
      found = [join(await query(
        `SELECT pg_get_triggerdef(t.oid, true) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = ${lit(schema)} AND t.tgname = ${lit(name)} AND c.relname = ${lit(ref.table ?? '')}`
      ))]
    } else {
      const rows = await query(
        `SELECT pg_get_functiondef(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE ${pgRoutine(ref)} AND p.prokind IN ('f', 'p') ORDER BY p.oid`
      )
      found = rows.map((r) => String(r[0] ?? ''))
    }
  } else if (engine === 'oracle') {
    const owner = `owner = ${lit(schema)}`
    const source = async (type: string) =>
      join(await query(`SELECT text FROM all_source WHERE ${owner} AND name = ${lit(name)} AND type = '${type}' ORDER BY line`)).trimEnd()
    // all_source şema adını içermez
    const create = (body: string) =>
      body ? `CREATE OR REPLACE ${body.replace(/^(PACKAGE\s+BODY|PACKAGE|FUNCTION|PROCEDURE|TRIGGER)\s+(?:"[^"]+"\.)?(?:"[^"]+"|[\w$#]+)/i, (_, type) => `${type} ${full}`)}` : ''
    if (kind === 'view') {
      const body = join(await query(`SELECT text FROM all_views WHERE ${owner} AND view_name = ${lit(name)}`))
      found = body ? [`CREATE OR REPLACE VIEW ${full} AS\n${body.trim()}`] : []
    } else if (kind === 'sequence') {
      const [row] = await query(`SELECT last_number, increment_by, min_value, max_value, cache_size, cycle_flag FROM all_sequences WHERE sequence_owner = ${lit(schema)} AND sequence_name = ${lit(name)}`)
      if (row)
        found = [`CREATE SEQUENCE ${full} START WITH ${row[0]} INCREMENT BY ${row[1]} MINVALUE ${row[2]} MAXVALUE ${row[3]} ${Number(row[4]) > 0 ? `CACHE ${row[4]}` : 'NOCACHE'} ${row[5] === 'Y' ? 'CYCLE' : 'NOCYCLE'}`]
    } else if (kind === 'package') {
      found = [create(await source('PACKAGE')), create(await source('PACKAGE BODY'))]
    } else {
      found = [create(await source(KEYWORD[kind]))]
    }
  }

  const list = found.map((s) => s.trim()).filter(Boolean)
  if (list.length === 0) throw new Error(L('Kod okunamadı (şifrelenmiş olabilir ya da yetki yok)'))
  return list
}

function pgRoutine(ref: ObjectRef): string {
  const lit = (s: string) => sqlString(s, 'postgres')
  return `n.nspname = ${lit(ref.schema)} AND (p.proname = ${lit(ref.name)} OR p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' = ${lit(ref.name)})`
}

/** Sorgu sekmesinde açılıp olduğu gibi çalıştırılınca nesneyi güncelleyen betik. */
export function editScript(ref: ObjectRef, defs: string[]): string {
  const { engine, kind } = ref
  const trimmed = defs.map((d) => d.replace(/[;\s]+$/, ''))
  if (engine === 'mssql') return defs.map((d) => d.replace(/\bCREATE\s+(OR\s+ALTER\s+)?(?=(PROC|PROCEDURE|FUNCTION|TRIGGER|VIEW)\b)/i, 'CREATE OR ALTER ')).join('\nGO\n')
  if (engine === 'oracle') {
    if (kind === 'sequence') return `${trimmed[0].replace(/^CREATE SEQUENCE/, 'ALTER SEQUENCE').replace(/ START WITH \S+/, '')};`
    // tanımdaki sondaki ';' PL/SQL'de gereklidir
    return kind === 'view' ? `${trimmed[0]};` : defs.map((d) => `${d}\n/`).join('\n\n')
  }
  if (engine === 'postgres') {
    if (kind === 'matview') return `DROP MATERIALIZED VIEW IF EXISTS ${fullName(ref)};\n\n${trimmed[0]};`
    return trimmed.map((d) => `${d.replace(/^CREATE\s+(?=TRIGGER\b)/i, 'CREATE OR REPLACE ')};`).join('\n\n')
  }
  return `DROP ${KEYWORD[kind]} IF EXISTS ${fullName(ref)};\n\n${trimmed[0]};`
}

// ───────── sil, yeniden adlandır, çoğalt ─────────

export function dropSql(ref: ObjectRef): string {
  const { engine, kind, schema, name } = ref
  if (engine === 'postgres') {
    if (kind === 'trigger') return `DROP TRIGGER ${quoteIdent(name, engine)} ON ${qualified(engine, schema, ref.table ?? '')}`
    if (kind === 'function' || kind === 'procedure') return `DROP ${KEYWORD[kind]} ${fullName(ref)}(${splitSignature(engine, name).args})`
  }
  return `DROP ${KEYWORD[kind]} ${fullName(ref)}`
}

/** Metindeki yorum ve string'leri boşlukla kapatır (uzunluk değişmez), arama koda bakar. */
export const mask = (sql: string) => sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'/g, (m) => m.replace(/[^\n]/g, ' '))

const PART = '(?:"(?:[^"]|"")*"|\\[(?:[^\\]]|\\]\\])*\\]|`(?:[^`]|``)*`|[^\\s(."`\\[;]+)'
const HEADER = new RegExp(`\\b(FUNCTION|PROCEDURE|PROC|VIEW|TRIGGER|PACKAGE\\s+BODY|PACKAGE|SEQUENCE)(\\s+)(${PART}(?:\\s*\\.\\s*${PART})*)`, 'i')

/** Tanımdaki nesne adını değiştirir. "OR REPLACE / OR ALTER" kaldırılır: var olan bir ad ezilmesin. */
export function renameDefinition(ref: ObjectRef, definition: string, newName: string): string {
  const { engine, kind, schema } = ref
  let sql = definition
  const replaced = mask(sql).match(/\bCREATE(\s+OR\s+(?:REPLACE|ALTER))\b/i)
  if (replaced) sql = sql.slice(0, replaced.index! + 6) + sql.slice(replaced.index! + replaced[0].length)
  const masked = mask(sql)
  const start = masked.search(/\bCREATE\b/i)
  const header = start < 0 ? null : HEADER.exec(masked.slice(start))
  if (!header) throw new Error(L('Tanımda nesne adı bulunamadı'))
  const at = start + header.index + header[1].length + header[2].length
  // PostgreSQL trigger adı şema almaz
  const target = engine === 'postgres' && kind === 'trigger' ? quoteIdent(newName, engine) : qualified(engine, schema, newName)
  sql = sql.slice(0, at) + target + sql.slice(at + header[3].length)

  if (engine === 'oracle') {
    // "END eski_ad;" etiketi yeni adla eşleşmezse derlenmez
    const old = splitSignature(engine, ref.name).bare.replace(/[$]/g, '\\$&')
    const label = new RegExp(`(\\bEND\\s+)("?${old}"?)(?=\\s*;)`, 'gi')
    const hits = [...mask(sql).matchAll(label)].reverse()
    for (const hit of hits) {
      const from = hit.index! + hit[1].length
      sql = sql.slice(0, from) + quoteIdent(newName, engine) + sql.slice(from + hit[2].length)
    }
  }
  return sql
}

/** Aynı kodla, yeni adla bir kopya oluşturan komutlar. */
export function duplicateSql(ref: ObjectRef, defs: string[], newName: string): string[] {
  return defs.map((d) => renameDefinition(ref, d, newName))
}

/**
 * Yeniden adlandıran komutlar, sırayla çalıştırılır. Sunucunun kendi komutu yoksa (ya da koddaki adı
 * değiştirmiyorsa) önce yeni adla oluşturulur, ancak o başarılıysa eskisi silinir.
 */
export function renameSql(ref: ObjectRef, defs: string[], newName: string): { sql: string[]; recreates: boolean } {
  const { engine, kind, schema, name } = ref
  const native = (sql: string) => ({ sql: [sql], recreates: false })
  const quoted = quoteIdent(newName, engine)
  if (engine === 'postgres') {
    if (kind === 'trigger') return native(`ALTER TRIGGER ${quoteIdent(name, engine)} ON ${qualified(engine, schema, ref.table ?? '')} RENAME TO ${quoted}`)
    const args = kind === 'function' || kind === 'procedure' ? `(${splitSignature(engine, name).args})` : ''
    return native(`ALTER ${KEYWORD[kind]} ${fullName(ref)}${args} RENAME TO ${quoted}`)
  }
  if (engine === 'mysql' && kind === 'view') return native(`RENAME TABLE ${fullName(ref)} TO ${qualified(engine, schema, newName)}`)
  if (engine === 'oracle' && kind === 'trigger') return native(`ALTER TRIGGER ${fullName(ref)} RENAME TO ${quoted}`)
  return { sql: [...duplicateSql(ref, defs, newName), dropSql(ref)], recreates: true }
}

// ───────── parametreyle çalıştırma ─────────

export interface Param {
  name: string
  type: string
  mode: 'in' | 'out' | 'inout'
  hasDefault: boolean
}

export interface Signature {
  params: Param[]
  /** mssql/pg/oracle: satır kümesi döndüren fonksiyon */
  table: boolean
}

export interface ParamValue {
  value: string
  state: 'value' | 'null' | 'default'
}

export async function signature(query: Query, ref: ObjectRef): Promise<Signature> {
  const { engine, schema, name, kind } = ref
  const lit = (s: string) => sqlString(s, engine, engine === 'mssql')
  const text = (v: CellValue) => String(v ?? '')

  if (engine === 'mssql') {
    const rows = await query(
      `SELECT p.name,
         TYPE_NAME(p.user_type_id) + CASE
           WHEN TYPE_NAME(p.user_type_id) IN ('nvarchar', 'nchar') THEN '(' + IIF(p.max_length = -1, 'max', CAST(p.max_length / 2 AS varchar(10))) + ')'
           WHEN TYPE_NAME(p.user_type_id) IN ('varchar', 'char', 'varbinary', 'binary') THEN '(' + IIF(p.max_length = -1, 'max', CAST(p.max_length AS varchar(10))) + ')'
           WHEN TYPE_NAME(p.user_type_id) IN ('decimal', 'numeric') THEN CONCAT('(', p.precision, ',', p.scale, ')')
           ELSE '' END,
         CAST(p.is_output AS int), RTRIM(o.type)
       FROM sys.objects o LEFT JOIN sys.parameters p ON p.object_id = o.object_id AND p.parameter_id > 0
       WHERE o.object_id = OBJECT_ID(${lit(fullName(ref))}) ORDER BY p.parameter_id`
    )
    return {
      table: ['IF', 'TF', 'FT'].includes(text(rows[0]?.[3])),
      params: rows.filter((r) => r[0] !== null).map((r) => ({ name: text(r[0]), type: text(r[1]), mode: Number(r[2]) ? 'inout' : 'in', hasDefault: false })),
    }
  }

  if (engine === 'postgres') {
    const rows = await query(
      `SELECT coalesce(p.proargnames[a.i], ''), format_type(a.type, NULL), coalesce(p.proargmodes[a.i]::text, 'i'), p.pronargdefaults, p.oid::text
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       LEFT JOIN LATERAL unnest(coalesce(p.proallargtypes, string_to_array(nullif(p.proargtypes::text, ''), ' ')::oid[])) WITH ORDINALITY a(type, i) ON true
       WHERE ${pgRoutine(ref)} ORDER BY p.oid, a.i`
    )
    // aynı adlı birden çok imza varsa ilki
    const own = rows.filter((r) => r[4] === rows[0]?.[4] && r[1] !== null && !['t', ...(kind === 'function' ? ['o'] : [])].includes(text(r[2])))
    const params: Param[] = own.map((r) => ({ name: text(r[0]), type: text(r[1]), mode: r[2] === 'o' ? 'out' : r[2] === 'b' ? 'inout' : 'in', hasDefault: false }))
    const defaults = Number(rows[0]?.[3] ?? 0)
    params.filter((p) => p.mode !== 'out').slice(-defaults || Infinity).forEach((p) => (p.hasDefault = true))
    return { table: true, params }
  }

  if (engine === 'mysql') {
    const rows = await query(
      `SELECT PARAMETER_NAME, DTD_IDENTIFIER, PARAMETER_MODE FROM information_schema.PARAMETERS
       WHERE SPECIFIC_SCHEMA = ${lit(schema)} AND SPECIFIC_NAME = ${lit(name)} AND ROUTINE_TYPE = '${KEYWORD[kind]}' AND ORDINAL_POSITION > 0 ORDER BY ORDINAL_POSITION`
    )
    return {
      table: false,
      params: rows.map((r) => ({ name: text(r[0]), type: text(r[1]), mode: r[2] === 'OUT' ? 'out' : r[2] === 'INOUT' ? 'inout' : 'in', hasDefault: false })),
    }
  }

  const rows = await query(
    `SELECT argument_name, data_type, in_out, defaulted FROM all_arguments
     WHERE owner = ${lit(schema)} AND object_name = ${lit(name)} AND package_name IS NULL AND data_level = 0 AND argument_name IS NOT NULL ORDER BY position`
  )
  return {
    table: false,
    params: rows.map((r) => ({ name: text(r[0]), type: text(r[1]), mode: r[2] === 'OUT' ? 'out' : r[2] === 'IN/OUT' ? 'inout' : 'in', hasDefault: r[3] === 'Y' })),
  }
}

function literal(engine: DbEngine, type: string, v: ParamValue): string {
  if (v.state === 'null') return 'NULL'
  const t = type.toLowerCase()
  const value = v.value
  if (/^(bool|boolean)$/.test(t) && /^(true|false|1|0)$/i.test(value)) return /^(true|1)$/i.test(value) ? 'TRUE' : 'FALSE'
  if (engine === 'mssql' && t === 'bit' && /^(true|false)$/i.test(value)) return /^true$/i.test(value) ? '1' : '0'
  if (/int|numeric|decimal|number|float|double|real|money|serial|^bit/.test(t) && !t.includes('[') && !t.includes('interval') && /^-?\d+(\.\d+)?(e-?\d+)?$/i.test(value))
    return value
  if (engine === 'oracle' && /^(date|timestamp)/.test(t)) {
    if (/^\d{4}-\d\d-\d\d$/.test(value)) return `DATE '${value}'`
    if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(value)) return `TIMESTAMP '${value.replace('T', ' ').replace(/^(.{16})$/, '$1:00')}'`
  }
  return sqlString(value, engine, engine === 'mssql')
}

/** Girilen değerlerle çalıştırılacak komut; OUT parametrelerin değerleri de gösterilir. */
export function callSql(ref: ObjectRef, sig: Signature, values: ParamValue[]): string {
  const { engine, kind } = ref
  const full = fullName(ref)
  const items = sig.params.map((p, i) => ({ ...p, v: values[i] }))
  const given = items.filter((p) => p.v.state !== 'default')
  const lit = (p: (typeof items)[number]) => literal(engine, p.type, p.v)
  const bare = (name: string) => name.replace(/^@/, '')

  if (engine === 'mssql') {
    if (kind === 'function') {
      const args = items.map((p) => (p.v.state === 'default' ? 'DEFAULT' : lit(p))).join(', ')
      return sig.table ? `SELECT * FROM ${full}(${args})` : `SELECT ${full}(${args}) AS sonuc`
    }
    // ';' yok: düzenleyicide yeniden çalıştırılınca DECLARE ile EXEC ayrılmasın
    const outs = items.filter((p) => p.mode !== 'in' && p.v.state !== 'default')
    const declare = outs.map((p) => `DECLARE @dbz_${bare(p.name)} ${p.type} = ${p.v.state === 'value' && p.v.value === '' ? 'NULL' : lit(p)}\n`).join('')
    const args = given.map((p) => (p.mode === 'in' ? `${p.name} = ${lit(p)}` : `${p.name} = @dbz_${bare(p.name)} OUTPUT`)).join(', ')
    const select = outs.length ? `\nSELECT ${outs.map((p) => `@dbz_${bare(p.name)} AS [${bare(p.name)}]`).join(', ')}` : ''
    return `${declare}EXEC ${full}${args ? ` ${args}` : ''}${select}`
  }

  if (engine === 'postgres') {
    // ortadaki bir parametre varsayılana bırakılırsa sonrakiler adıyla verilir
    let skipped = false
    const args: string[] = []
    for (const p of items) {
      if (p.v.state === 'default') skipped = true
      else {
        const value = p.mode === 'out' ? 'NULL' : lit(p)
        args.push(skipped && p.name ? `${quoteIdent(p.name, engine)} => ${value}` : value)
      }
    }
    return kind === 'procedure' ? `CALL ${full}(${args.join(', ')});` : `SELECT * FROM ${full}(${args.join(', ')});`
  }

  if (engine === 'mysql') {
    if (kind === 'function') return `SELECT ${full}(${items.map(lit).join(', ')}) AS sonuc;`
    const outs = items.filter((p) => p.mode !== 'in')
    const set = outs.map((p) => `SET @dbz_${p.name} = ${p.mode === 'out' || (p.v.state === 'value' && p.v.value === '') ? 'NULL' : lit(p)};\n`).join('')
    const args = items.map((p) => (p.mode === 'in' ? lit(p) : `@dbz_${p.name}`)).join(', ')
    const select = outs.length ? `\nSELECT ${outs.map((p) => `@dbz_${p.name} AS ${quoteIdent(p.name, engine)}`).join(', ')};` : ''
    return `${set}CALL ${full}(${args});${select}`
  }

  // Oracle
  const outs = items.filter((p) => p.mode !== 'in')
  const varType = (type: string) => (/^(NUMBER|DATE|TIMESTAMP|CLOB)$/.test(type) ? type : 'VARCHAR2(32767)')
  const declare = outs
    .map((p) => `  "v_${p.name}" ${varType(p.type)}${p.mode === 'inout' && !(p.v.state === 'value' && p.v.value === '') ? ` := ${lit(p)}` : ''};\n`)
    .join('')
  const args = items
    .filter((p) => p.mode !== 'in' || p.v.state !== 'default')
    .map((p) => `${quoteIdent(p.name, engine)} => ${p.mode === 'in' ? lit(p) : `"v_${p.name}"`}`)
    .join(', ')
  const invoke = `${full}${args ? `(${args})` : ''}`
  const body = kind === 'function' ? L('  DBMS_OUTPUT.PUT_LINE(\'sonuç = \' || {0});\n', invoke) : `  ${invoke};\n`
  const print = outs.map((p) => `  DBMS_OUTPUT.PUT_LINE(${sqlString(`${p.name} = `, engine)} || "v_${p.name}");\n`).join('')
  return `${declare ? `DECLARE\n${declare}` : ''}BEGIN\n${body}${print}END;`
}

// ───────── sorgu ekranında çalıştırma ─────────

const NAME = `(${PART}(?:\\s*\\.\\s*${PART})*)`
const DEFINES = new RegExp(
  `^\\s*(?:CREATE(?:\\s+OR\\s+(?:ALTER|REPLACE))?|ALTER)\\s+(?:DEFINER\\s*=\\s*\\S+\\s+)?(?:(?:NON)?EDITIONABLE\\s+)?(PROCEDURE|PROC|FUNCTION)\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${NAME}`, 'i')
const BARE_CALL = new RegExp(`^\\s*(?:EXECUTE|EXEC|CALL)\\s+${NAME}\\s*(?:\\(\\s*\\))?[\\s;]*$`, 'i')

function named(engine: DbEngine, text: string, kind: 'function' | 'procedure', defaultSchema: string): ObjectRef | null {
  const parts = [...text.matchAll(new RegExp(PART, 'g'))].map(([part]) => {
    const close = part[0] === '[' ? ']' : part[0]
    if (/["[`]/.test(part[0])) return part.slice(1, -1).split(close + close).join(close)
    return engine === 'oracle' ? part.toUpperCase() : engine === 'postgres' ? part.toLowerCase() : part
  })
  // başka veritabanındaki nesnenin parametreleri buradan okunamaz
  if (parts.length === 0 || parts.length > 2) return null
  return { engine, kind, schema: parts.length === 2 ? parts[0] : defaultSchema, name: parts[parts.length - 1] }
}

/** Komut bir prosedür ya da fonksiyonu oluşturuyor / değiştiriyorsa o nesne. */
export function definedRoutine(engine: DbEngine, sql: string, defaultSchema: string): ObjectRef | null {
  const masked = mask(sql)
  const m = DEFINES.exec(masked)
  // PostgreSQL trigger fonksiyonu elle çağrılamaz; "ALTER FUNCTION … OWNER TO" kod kaydetmez
  if (!m || (engine === 'postgres' && (/\bRETURNS\s+(EVENT_)?TRIGGER\b/i.test(masked) || /^\s*ALTER\b/i.test(masked)))) return null
  return named(engine, m[2], /^f/i.test(m[1]) ? 'function' : 'procedure', defaultSchema)
}

/** Parametre verilmeden yazılmış prosedür çağrısı: "EXEC dbo.rapor", "CALL rapor()". */
export function bareCall(engine: DbEngine, sql: string, defaultSchema: string): ObjectRef | null {
  const m = BARE_CALL.exec(mask(sql))
  return m ? named(engine, m[1], 'procedure', defaultSchema) : null
}

/** Boş bırakılmış sayı / tarih parametresi: sunucuya '' gidince sessizce 0 ya da 1900 olabilir. */
export const missingParam = (sig: Signature, values: ParamValue[]) =>
  sig.params.find((p, i) => p.mode === 'in' && values[i]?.state === 'value' && values[i].value.trim() === '' && !/char|text|clob|json|xml|string|variant|\[\]/i.test(p.type))
