// Sunucu izleme, veritabanında arama ve yeni kod şablonları.
import { CellValue, DbEngine } from '../types/db'
import { quoteIdent, sqlString } from './utils'
import { L, sample } from '../i18n'

/** Sütunlar: oturum no, kullanıcı, veritabanı, durum, istemci, sorgu */
export function sessionsSql(engine: DbEngine): string {
  if (engine === 'mssql')
    return `SELECT s.session_id, s.login_name, DB_NAME(s.database_id), COALESCE(r.status, s.status), CONCAT(s.host_name, ' ', s.program_name), t.text
FROM sys.dm_exec_sessions s
LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
WHERE s.is_user_process = 1 ORDER BY s.session_id`
  if (engine === 'postgres')
    return `SELECT pid, usename, datname, state, concat(client_addr::text, ' ', application_name), query
FROM pg_stat_activity WHERE backend_type = 'client backend' ORDER BY pid`
  return `SELECT ID, USER, DB, CONCAT(COMMAND, ' ', COALESCE(STATE, ''), ' (', TIME, ' sn)'), HOST, INFO FROM information_schema.PROCESSLIST ORDER BY ID`
}

export function killSql(engine: DbEngine, id: CellValue): string {
  const n = Number(id)
  if (!Number.isInteger(n)) throw new Error(L('Geçersiz oturum numarası'))
  return engine === 'postgres' ? `SELECT pg_terminate_backend(${n})` : `KILL ${n}`
}

export interface SearchColumn {
  name: string
  type: string
}

const TEXT_TYPE = /char|text|clob|enum|set\b|json|xml|uuid|uniqueidentifier|^$/i

/** Aramaya girecek sütunlar: varsayılan yalnızca metin; allTypes ile ikili olmayan hepsi. */
export const searchable = (columns: SearchColumn[], allTypes: boolean) =>
  columns.filter((c) => !/binary|blob|bytea|image|rowversion|geography|geometry/i.test(c.type) && (allTypes || TEXT_TYPE.test(c.type)))

export function searchWhere(engine: DbEngine, columns: SearchColumn[], term: string): string {
  // ! kaçış karakteri: aranan metindeki % _ [ harfi harfine aranır
  const pattern = sqlString(`%${term.replace(/[!%_[]/g, '!$&')}%`, engine, engine === 'mssql')
  const cast = (name: string) => {
    const q = quoteIdent(name, engine)
    if (engine === 'mssql') return `CONVERT(nvarchar(max), ${q})`
    if (engine === 'mysql') return `CAST(${q} AS CHAR)`
    return `CAST(${q} AS TEXT)`
  }
  const like = engine === 'postgres' ? 'ILIKE' : 'LIKE'
  return columns.map((c) => `${cast(c.name)} ${like} ${pattern} ESCAPE '!'`).join(' OR ')
}

export type RoutineKind = 'function' | 'procedure' | 'trigger' | 'view'

export const template = (engine: DbEngine, kind: RoutineKind, schema: string): string => sample(templateText(engine, kind, schema))

function templateText(engine: DbEngine, kind: RoutineKind, schema: string): string {
  const s = quoteIdent(schema, engine)
  if (engine === 'oracle') {
    if (kind === 'view') return `CREATE OR REPLACE VIEW ${s}."YENI_VIEW" AS\nSELECT 1 AS deger FROM dual;`
    if (kind === 'procedure') return `CREATE OR REPLACE PROCEDURE ${s}."YENI_PROSEDUR"(p_id IN NUMBER) AS\nBEGIN\n  DBMS_OUTPUT.PUT_LINE('id: ' || p_id);\nEND;\n/`
    return `CREATE OR REPLACE FUNCTION ${s}."YENI_FONKSIYON"(x IN NUMBER) RETURN NUMBER AS\nBEGIN\n  RETURN x * 2;\nEND;\n/`
  }
  if (kind === 'view') return `CREATE VIEW ${s}.${quoteIdent('yeni_view', engine)} AS\nSELECT 1 AS deger;`
  if (engine === 'mssql') {
    if (kind === 'procedure') return `CREATE OR ALTER PROCEDURE ${s}.[yeni_prosedur]\n  @id int\nAS\nBEGIN\n  SET NOCOUNT ON;\n  SELECT @id AS id;\nEND;`
    if (kind === 'function') return `CREATE OR ALTER FUNCTION ${s}.[yeni_fonksiyon] (@x int)\nRETURNS int\nAS\nBEGIN\n  RETURN @x * 2;\nEND;`
    return L('CREATE OR ALTER TRIGGER {0}.[yeni_trigger] ON {1}.[tablo_adi]\nAFTER INSERT, UPDATE\nAS\nBEGIN\n  SET NOCOUNT ON;\n  -- inserted / deleted tabloları\nEND;', s, s)
  }
  if (engine === 'postgres') {
    if (kind === 'procedure') return `CREATE OR REPLACE PROCEDURE ${s}.yeni_prosedur(p_id integer)\nLANGUAGE plpgsql AS $$\nBEGIN\n  RAISE NOTICE 'id: %', p_id;\nEND;\n$$;`
    if (kind === 'function') return `CREATE OR REPLACE FUNCTION ${s}.yeni_fonksiyon(x integer)\nRETURNS integer\nLANGUAGE plpgsql AS $$\nBEGIN\n  RETURN x * 2;\nEND;\n$$;`
    return `CREATE OR REPLACE FUNCTION ${s}.yeni_trigger_fn() RETURNS trigger\nLANGUAGE plpgsql AS $$\nBEGIN\n  RETURN NEW;\nEND;\n$$;\n\nCREATE TRIGGER yeni_trigger BEFORE INSERT OR UPDATE ON ${s}.tablo_adi\nFOR EACH ROW EXECUTE FUNCTION ${s}.yeni_trigger_fn();`
  }
  if (engine === 'mysql') {
    if (kind === 'procedure') return `CREATE PROCEDURE ${s}.\`yeni_prosedur\`(IN p_id int)\nBEGIN\n  SELECT p_id;\nEND;`
    if (kind === 'function') return `CREATE FUNCTION ${s}.\`yeni_fonksiyon\`(x int) RETURNS int DETERMINISTIC\nRETURN x * 2;`
    return `CREATE TRIGGER ${s}.\`yeni_trigger\` BEFORE INSERT ON ${s}.\`tablo_adi\`\nFOR EACH ROW\nBEGIN\n  SET NEW.sutun = NEW.sutun;\nEND;`
  }
  return `CREATE TRIGGER yeni_trigger AFTER INSERT ON tablo_adi\nBEGIN\n  SELECT 1;\nEND;`
}

/** Var olan kodu, olduğu gibi çalıştırıldığında güncelleyecek hale getirir. */
export function editableCode(engine: DbEngine, code: string, dropHeader?: string): string {
  if (engine === 'mssql') return code.replace(/\bCREATE\s+(OR\s+ALTER\s+)?(?=(PROC|PROCEDURE|FUNCTION|TRIGGER|VIEW)\b)/i, 'CREATE OR ALTER ')
  if (engine === 'postgres') return code.replace(/\bCREATE\s+(?=TRIGGER\b)/i, 'CREATE OR REPLACE ')
  return dropHeader ? `${dropHeader};\n\n${code}` : code
}
