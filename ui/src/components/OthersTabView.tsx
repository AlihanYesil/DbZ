import { editableCode, template } from '../lib/tools'
import { Kind, listSql } from '../lib/otherObjects'
import { quoteIdent } from '../lib/utils'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ListTree, Loader2, RefreshCw, Zap } from 'lucide-react'
import { CellValue, ConnectionProfile, DbEngine, DbObjectInfo } from '../types/db'
import { dbQuery } from '../lib/dbQuery'
import { L, sample } from '../i18n'

// "Diğer": seçili şemanın trigger ve index'leri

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
            {k === 'trigger' ? <Zap size={13} /> : <ListTree size={13} />} {k === 'trigger' ? L("Trigger'lar") : L("Index'ler")}
          </button>
        ))}
        {kind === 'trigger' && (
          <button
            type="button"
            onClick={() => onOpenCode(sample('yeni_trigger'), template(connection.engine, 'trigger', schema))}
            className="px-2.5 py-1.5 rounded-lg text-[12px] font-medium hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--accent)' }}
          >
            {L('+ Yeni Trigger')}
          </button>
        )}
        <button type="button" title={L('Yenile')} onClick={() => void load()} className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]">
          <RefreshCw size={13} />
        </button>
        <span className="ml-2 text-[11.5px] font-mono-sql" style={{ color: 'var(--text-dim)' }}>
          {database === schema ? schema : `${database}.${schema}`}
          {rows ? ` • ${rows.length}` : ''}
        </span>
        <span className="ml-auto text-[11px]" style={{ color: 'var(--text-dim)' }}>
          {L('Çift tıkla:')} {kind === 'trigger' ? L('kodunu aç • sağ tık: menü') : L('tablonun yapısını aç')}
        </span>
      </div>

      <div className="flex-1 overflow-auto">
        <table className="w-full text-[12px] border-collapse">
          <thead className="sticky top-0" style={{ background: 'var(--bg-elevated)' }}>
            <tr className="text-left">
              <th className="px-3 py-2 w-[300px]">{L('Ad')}</th>
              <th className="px-3 py-2 w-[220px]">{L('Tablo')}</th>
              <th className="px-3 py-2">{kind === 'trigger' ? L('Durum') : L('Sütunlar')}</th>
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
            {L('Bu şemada')} {kind === 'trigger' ? 'trigger' : 'index'} {L('yok')}
          </div>
        )}
      </div>
    </div>
  )
}
