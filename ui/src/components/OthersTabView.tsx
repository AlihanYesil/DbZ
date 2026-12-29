import { editableCode, template } from '../lib/tools'
import { quoteIdent } from '../lib/utils'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ListTree, Loader2, RefreshCw, Zap } from 'lucide-react'
import { CellValue, ConnectionProfile, DbEngine, DbObjectInfo } from '../types/db'
import { dbQuery } from '../lib/dbQuery'
import { sqlString } from '../lib/utils'

// "Diğer": seçili şemanın trigger ve index'leri

type Kind = 'trigger' | 'index'

/** Sütunlar: ad, tablo, ayrıntı, (yalnızca trigger) kod */
function listSql(engine: DbEngine, kind: Kind, schema: string): string {
  const s = sqlString(schema, engine, engine === 'mssql')
  if (engine === 'mssql')
    return kind === 'trigger'
      ? `SELECT tr.name, o.name, CASE WHEN tr.is_disabled = 1 THEN N'Devre dışı' ELSE N'Etkin' END, OBJECT_DEFINITION(tr.object_id)
         FROM sys.triggers tr JOIN sys.objects o ON o.object_id = tr.parent_id
         WHERE o.schema_id = SCHEMA_ID(${s}) ORDER BY o.name, tr.name`
      : `SELECT i.name, t.name,
           CONCAT(STUFF((SELECT ', ' + c.name FROM sys.index_columns ic
             JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
             WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
             ORDER BY ic.key_ordinal FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 2, ''),
             CASE WHEN i.is_primary_key = 1 THEN N' • birincil anahtar' WHEN i.is_unique = 1 THEN N' • benzersiz' ELSE '' END)
         FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id
         WHERE i.name IS NOT NULL AND t.schema_id = SCHEMA_ID(${s}) ORDER BY t.name, i.name`
  if (engine === 'postgres')
    return kind === 'trigger'
      ? `SELECT tg.tgname, c.relname, CASE tg.tgenabled WHEN 'D' THEN 'Devre dışı' ELSE 'Etkin' END, pg_get_triggerdef(tg.oid) || ';'
         FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE NOT tg.tgisinternal AND n.nspname = ${s} ORDER BY c.relname, tg.tgname`
      : `SELECT indexname, tablename, regexp_replace(indexdef, '^.* USING ', '') || CASE WHEN indexdef LIKE 'CREATE UNIQUE%' THEN ' • benzersiz' ELSE '' END
         FROM pg_indexes WHERE schemaname = ${s} ORDER BY tablename, indexname`
  if (engine === 'mysql')
    return kind === 'trigger'
      ? `SELECT TRIGGER_NAME, EVENT_OBJECT_TABLE, CONCAT(ACTION_TIMING, ' ', EVENT_MANIPULATION),
           CONCAT('CREATE TRIGGER \`', TRIGGER_NAME, '\` ', ACTION_TIMING, ' ', EVENT_MANIPULATION, ' ON \`', EVENT_OBJECT_TABLE, '\` FOR EACH ROW ', ACTION_STATEMENT)
         FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ${s} ORDER BY EVENT_OBJECT_TABLE, TRIGGER_NAME`
      : `SELECT INDEX_NAME, TABLE_NAME, CONCAT(GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX SEPARATOR ', '), IF(MIN(NON_UNIQUE) = 0, ' • benzersiz', ''))
         FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ${s} GROUP BY TABLE_NAME, INDEX_NAME ORDER BY TABLE_NAME, INDEX_NAME`
  return kind === 'trigger'
    ? `SELECT name, tbl_name, '', sql FROM sqlite_master WHERE type = 'trigger' ORDER BY tbl_name, name`
    : `SELECT name, tbl_name, coalesce(sql, 'otomatik') FROM sqlite_master WHERE type = 'index' ORDER BY tbl_name, name`
}

export function OthersTabView({
  connection,
  database,
  schema,
  onOpenCode,
  onOpenTable,
  onMenu,
  version,
}: {
  connection: ConnectionProfile
  database: string
  schema: string
  onOpenCode: (name: string, code: string) => void
  onOpenTable: (table: string) => void
  onMenu: (obj: DbObjectInfo, x: number, y: number) => void
  version: number
}) {
  const [kind, setKind] = useState<Kind>('trigger')
  const [rows, setRows] = useState<CellValue[][] | null>(null)
  const [error, setError] = useState('')
  const requestRef = useRef(0)

  const load = useCallback(async () => {
    const request = ++requestRef.current
    setRows(null)
    setError('')
    try {
      const result = await dbQuery(connection.id, database, listSql(connection.engine, kind, schema))
      if (request === requestRef.current) setRows(result)
    } catch (e) {
      if (request === requestRef.current) setError((e as Error).message)
    }
  }, [connection.id, connection.engine, database, schema, kind])

  useEffect(() => {
    void load()
  }, [load, version])

  return (
    <div className="flex flex-col h-full w-full overflow-hidden" style={{ background: 'var(--bg-surface)' }}>
      <div className="flex items-center gap-1.5 px-3 py-2 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
        {(['trigger', 'index'] as Kind[]).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[12px] font-medium ${kind === k ? '' : 'hover:bg-[var(--bg-hover)]'}`}
            style={{ background: kind === k ? 'var(--accent-soft)' : undefined }}
          >
            {k === 'trigger' ? <Zap size={13} /> : <ListTree size={13} />} {k === 'trigger' ? "Trigger'lar" : "Index'ler"}
          </button>
        ))}
        {kind === 'trigger' && (
          <button
            type="button"
            onClick={() => onOpenCode('yeni_trigger', template(connection.engine, 'trigger', schema))}
            className="px-2.5 py-1.5 rounded-lg text-[12px] font-medium hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--accent)' }}
          >
            + Yeni Trigger
          </button>
        )}
        <button type="button" title="Yenile" onClick={() => void load()} className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]">
          <RefreshCw size={13} />
        </button>
        <span className="ml-2 text-[11.5px] font-mono-sql" style={{ color: 'var(--text-dim)' }}>
          {database === schema ? schema : `${database}.${schema}`}
          {rows ? ` • ${rows.length}` : ''}
        </span>
        <span className="ml-auto text-[11px]" style={{ color: 'var(--text-dim)' }}>
          Çift tıkla: {kind === 'trigger' ? 'kodunu aç • sağ tık: menü' : 'tablonun yapısını aç'}
        </span>
      </div>

      <div className="flex-1 overflow-auto">
        <table className="w-full text-[12px] border-collapse">
          <thead className="sticky top-0" style={{ background: 'var(--bg-elevated)' }}>
            <tr className="text-left">
              <th className="px-3 py-2 w-[300px]">Ad</th>
              <th className="px-3 py-2 w-[220px]">Tablo</th>
              <th className="px-3 py-2">{kind === 'trigger' ? 'Durum' : 'Sütunlar'}</th>
            </tr>
          </thead>
          <tbody>
            {rows?.map((r, i) => (
              <tr
                key={i}
                data-name={String(r[0])}
                onContextMenu={(e) => {
                  if (kind !== 'trigger') return
                  e.preventDefault()
                  onMenu({ kind: 'trigger', schema, name: String(r[0]), table: String(r[1]) }, e.clientX, e.clientY)
                }}
                className="cursor-default select-none hover:bg-[var(--bg-hover)]"
                onDoubleClick={() => (kind === 'trigger' ? onOpenCode(String(r[0]), editableCode(connection.engine, String(r[3] ?? ''), `DROP TRIGGER IF EXISTS ${quoteIdent(schema, connection.engine)}.${quoteIdent(String(r[0]), connection.engine)}`)) : onOpenTable(String(r[1])))}
              >
                <td className="px-3 py-1 font-mono-sql">{r[0]}</td>
                <td className="px-3 py-1 font-mono-sql" style={{ color: 'var(--text-muted)' }}>{r[1]}</td>
                <td className="px-3 py-1" style={{ color: 'var(--text-muted)' }}>{r[2]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!rows && !error && (
          <div className="flex justify-center py-10">
            <Loader2 size={18} className="animate-spin" style={{ color: 'var(--accent)' }} />
          </div>
        )}
        {error && <div className="px-4 py-6 text-[12px]" style={{ color: 'var(--err)' }}>{error}</div>}
        {rows?.length === 0 && (
          <div className="px-4 py-6 text-[12px]" style={{ color: 'var(--text-dim)' }}>
            Bu şemada {kind === 'trigger' ? 'trigger' : 'index'} yok
          </div>
        )}
      </div>
    </div>
  )
}
