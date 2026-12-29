// Şemanın trigger ve index listesini veren sorgular ("Diğer" ekranı ve eşitleme).
import { DbEngine } from '../types/db'
import { L } from '../i18n'
import { sqlString } from './utils.ts'

export type Kind = 'trigger' | 'index'

/** Sütunlar: ad, tablo, ayrıntı, (yalnızca trigger) kod */
export function listSql(engine: DbEngine, kind: Kind, schema: string): string {
  const s = sqlString(schema, engine, engine === 'mssql')
  if (engine === 'mssql')
    return kind === 'trigger'
      ? `SELECT tr.name, o.name, CASE WHEN tr.is_disabled = 1 THEN N'${L('Devre dışı')}' ELSE N'${L('Etkin')}' END, OBJECT_DEFINITION(tr.object_id)
         FROM sys.triggers tr JOIN sys.objects o ON o.object_id = tr.parent_id
         WHERE o.schema_id = SCHEMA_ID(${s}) ORDER BY o.name, tr.name`
      : `SELECT i.name, t.name,
           CONCAT(STUFF((SELECT ', ' + c.name FROM sys.index_columns ic
             JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
             WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
             ORDER BY ic.key_ordinal FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, ''),
             CASE WHEN i.is_primary_key = 1 THEN N' • ${L('birincil anahtar')}' WHEN i.is_unique = 1 THEN N' • ${L('benzersiz')}' ELSE '' END)
         FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id
         WHERE i.name IS NOT NULL AND t.schema_id = SCHEMA_ID(${s}) ORDER BY t.name, i.name`
  if (engine === 'postgres')
    return kind === 'trigger'
      ? `SELECT tg.tgname, c.relname, CASE tg.tgenabled WHEN 'D' THEN '${L('Devre dışı')}' ELSE '${L('Etkin')}' END, pg_get_triggerdef(tg.oid) || ';'
         FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE NOT tg.tgisinternal AND n.nspname = ${s} ORDER BY c.relname, tg.tgname`
      : `SELECT indexname, tablename, regexp_replace(indexdef, '^.* USING ', '') || CASE WHEN indexdef LIKE 'CREATE UNIQUE%' THEN ' • ${L('benzersiz')}' ELSE '' END
         FROM pg_indexes WHERE schemaname = ${s} ORDER BY tablename, indexname`
  if (engine === 'mysql')
    return kind === 'trigger'
      ? `SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, CONCAT(ACTION_TIMING, ' ', EVENT_MANIPULATION),
           CONCAT('CREATE TRIGGER \`', TRIGGER_NAME, '\` ', ACTION_TIMING, ' ', EVENT_MANIPULATION, ' ON \`', EVENT_OBJECT_TABLE, '\` FOR EACH ROW ', ACTION_STATEMENT)
         FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ${s} ORDER BY EVENT_OBJECT_TABLE, TRIGGER_NAME`
      : `SELECT INDEX_NAME, TABLE_NAME, CONCAT(GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ', '), IF(MIN(NON_UNIQUE) = 0, ' • ${L('benzersiz')}', ''))
         FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ${s} GROUP BY TABLE_NAME, INDEX_NAME ORDER BY TABLE_NAME, INDEX_NAME`
  return kind === 'trigger'
    ? `SELECT name, tbl_name, '', sql FROM sqlite_master WHERE type = 'trigger' ORDER BY tbl_name, name`
    : `SELECT name, tbl_name, coalesce(sql, 'otomatik') FROM sqlite_master WHERE type = 'index' ORDER BY tbl_name, name`
}
