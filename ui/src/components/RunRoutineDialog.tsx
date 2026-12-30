import { useEffect, useState } from 'react'
import { FileCode2, Loader2, Play, X } from 'lucide-react'
import { ConnectionProfile, DbObjectInfo, QueryResult } from '../types/db'
import { rpc } from '../lib/rpc'
import { dbQuery } from '../lib/dbQuery'
import { callSql, missingParam, ObjectRef, ParamValue, Signature, signature } from '../lib/routines'
import { L } from '../i18n'

/** Fonksiyon / prosedürü parametrelerini sorarak çalıştırır. */
export function RunRoutineDialog({
  connection,
  database,
  obj,
  onOpenQuery,
  onClose,
  initial,
  saved,
  onRun,
}: {
  connection: ConnectionProfile
  database: string
  obj: DbObjectInfo
  onOpenQuery: (sql: string) => void
  onClose: () => void
  /** önceki çalıştırmada girilenler, parametre adına göre */
  initial?: Record<string, ParamValue>
  /** kod az önce kaydedildiyse belirtilir */
  saved?: boolean
  /** verilirse sonuç bu pencerede değil çağıran ekranda gösterilir */
  onRun?: (sql: string, values: Record<string, ParamValue>) => void
}) {
  const ref: ObjectRef = { engine: connection.engine, kind: obj.kind, schema: obj.schema, name: obj.name }
  const [sig, setSig] = useState<Signature | null>(null)
  const [values, setValues] = useState<ParamValue[]>([])
  const [result, setResult] = useState<QueryResult | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    signature((sql) => dbQuery(connection.id, database, sql), ref)
      .then((s) => {
        setSig(s)
        setValues(s.params.map((p) => initial?.[p.name] ?? { value: '', state: p.hasDefault ? 'default' : 'value' }))
      })
      .catch((e: Error) => setError(e.message))
  }, [])

  const sql = sig && values.length === sig.params.length ? callSql(ref, sig, values) : ''
  const set = (i: number, next: Partial<ParamValue>) => setValues((prev) => prev.map((v, j) => (j === i ? { ...v, ...next } : v)))

  const run = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!sql || busy || !sig) return
    const missing = missingParam(sig, values)
    if (missing) return setError(L('{0} için değer girin ya da sağdan NULL seçin.', missing.name || missing.type))
    if (onRun) return onRun(sql, Object.fromEntries(sig.params.map((p, i) => [p.name, values[i]])))
    setBusy(true)
    setError('')
    setResult(null)
    try {
      const res = await rpc<QueryResult>('query.execute', { connectionId: connection.id, database, sql, maxRows: 500, requestId: `run_${Date.now()}` })
      if (res.ok) setResult(res)
      else setError(res.error || L('Sorgu başarısız'))
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const field = 'px-2.5 py-1.5 rounded-lg border text-[12.5px] outline-none disabled:opacity-50'
  const fieldStyle = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)' }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(5, 7, 12, 0.6)' }}>
      <form
        onSubmit={run}
        className="w-full max-w-[720px] max-h-[90vh] flex flex-col rounded-2xl border shadow-2xl animate-pop"
        style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
      >
        <div className="flex items-center gap-2 px-5 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <h3 className="text-[15px] font-semibold truncate">{L('Çalıştır:')} {obj.name.split('(')[0]}</h3>
          <button type="button" title={L('Kapat')} onClick={onClose} className="ml-auto p-1.5 rounded-lg hover:bg-[var(--bg-hover)]">
            <X size={15} />
          </button>
        </div>

        <div className="px-5 py-3 space-y-3 overflow-auto">
          {saved && (
            <div className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
              {L('Kod kaydedildi. Sonuçları listelemek için değerleri girip çalıştırın.')}
            </div>
          )}
          {!sig && !error && <Loader2 size={16} className="animate-spin" />}
          {sig?.params.length === 0 && <div className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>{L('Parametresi yok.')}</div>}
          {sig?.params.map((p, i) => (
            <div key={i} className="grid grid-cols-[220px_1fr_auto] items-center gap-2 text-[12px]">
              <div className="min-w-0">
                <div className="font-mono-sql truncate">{p.name || `$${i + 1}`}</div>
                <div className="text-[11px] truncate" style={{ color: 'var(--text-dim)' }}>
                  {p.type}
                  {p.mode !== 'in' && ` • ${p.mode === 'out' ? L('çıktı') : L('giriş / çıktı')}`}
                </div>
              </div>
              <input
                autoFocus={i === 0}
                aria-label={p.name || L('parametre {0}', i + 1)}
                value={values[i]?.state === 'value' ? values[i].value : ''}
                placeholder={p.mode === 'out' ? L('sonuçta gösterilir') : values[i]?.state === 'null' ? 'NULL' : values[i]?.state === 'default' ? L('varsayılan') : ''}
                disabled={p.mode === 'out'}
                onChange={(e) => set(i, { value: e.target.value, state: 'value' })}
                className={`${field} font-mono-sql min-w-0`}
                style={fieldStyle}
              />
              <select
                aria-label={L('{0} türü', p.name || i + 1)}
                value={values[i]?.state ?? 'value'}
                disabled={p.mode === 'out'}
                onChange={(e) => set(i, { state: e.target.value as ParamValue['state'] })}
                className={field}
                style={fieldStyle}
              >
                <option value="value">{L('Değer')}</option>
                <option value="null">NULL</option>
                {p.mode === 'in' && connection.engine !== 'mysql' && <option value="default">{L('Varsayılan')}</option>}
              </select>
            </div>
          ))}

          {sql && (
            <pre className="rounded-lg border px-3 py-2 text-[12px] font-mono-sql whitespace-pre-wrap select-text" style={{ borderColor: 'var(--border)' }}>
              {sql}
            </pre>
          )}
          {error && <div className="text-[12px] whitespace-pre-wrap select-text" style={{ color: 'var(--err)' }}>{error}</div>}

          {result && (
            <div className="space-y-1.5">
              {result.messages.map((m, i) => (
                <div key={i} className="text-[12px] font-mono-sql whitespace-pre-wrap select-text">{m}</div>
              ))}
              {result.columns.length > 0 && (
                <div className="max-h-[240px] overflow-auto rounded-lg border" style={{ borderColor: 'var(--border)' }}>
                  <table className="w-full text-left text-[12px] font-mono-sql select-text">
                    <thead className="sticky top-0" style={{ background: 'var(--bg-sidebar)' }}>
                      <tr>{result.columns.map((c, i) => <th key={i} className="px-3 py-1.5">{c.name}</th>)}</tr>
                    </thead>
                    <tbody>
                      {result.rows.map((row, i) => (
                        <tr key={i} className="border-t" style={{ borderColor: 'var(--border)' }}>
                          {row.map((cell, j) => (
                            <td key={j} className="px-3 py-1" style={{ color: cell === null ? 'var(--text-dim)' : undefined }}>{cell === null ? 'NULL' : String(cell)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t" style={{ borderColor: 'var(--border)' }}>
          <button
            type="button"
            disabled={!sql}
            onClick={() => {
              onOpenQuery(sql)
              onClose()
            }}
            className="mr-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            <FileCode2 size={13} /> {L('Sorgu olarak aç')}
          </button>
          <button type="button" onClick={onClose} className="px-3.5 py-1.5 rounded-xl text-[12px] hover:bg-[var(--bg-hover)]">
            {L('Kapat')}
          </button>
          <button
            type="submit"
            key={String(sig?.params.length === 0)}
            autoFocus={sig?.params.length === 0}
            disabled={!sql || busy}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-[12px] font-semibold text-white disabled:opacity-40"
            style={{ background: 'var(--accent-solid)' }}
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} {L('Çalıştır')}
          </button>
        </div>
      </form>
    </div>
  )
}
