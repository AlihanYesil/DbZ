// Excel / CSV'den içe aktarma sihirbazı (Navicat Import Wizard adımları).
import { useEffect, useMemo, useRef, useState } from 'react'
import { FileSpreadsheet, Loader2, Play, Square, X } from 'lucide-react'
import { ConnectionProfile, ConnectionTestResult, DatabaseInfo, QueryResult, SchemaInfo, DbObjectInfo, TableStructure } from '../types/db'
import { rpc } from '../lib/rpc'
import { engineLabel } from '../lib/utils'
import { RowRange, Sheet, sliceSheet } from '../lib/sheetRows'
import { readXlsxAsync } from '../lib/excelAsync'
import { decodeText, Delimiter, readDelimited } from '../lib/delimited'
import { readJson, readXml } from '../lib/records'
import {
  ConvertOptions,
  ImportMode,
  ImportRow,
  MODES,
  Target,
  TargetColumn,
  convert,
  inferType,
  runImport,
} from '../lib/importData'
import { FileInput } from './FileInput'
import { L, locale } from '../i18n'

export interface ImportPreset {
  connectionId: string
  database: string
  schema: string
  table: string
}

interface MapRow {
  source: number // Excel sütunu; -1: eşleştirilmedi
  target: string
  dataType: string
  key: boolean
  identity: boolean
  position?: number // tablodaki sırası; sırayla eşleştirme için
}

interface Job {
  sheet: string
  include: boolean
  schema: string
  table: string
  isNew: boolean
  mapping: MapRow[]
}

const STEPS = [L('Dosya'), L('Seçenekler'), L('Hedef'), L('Alan eşleştirme'), L('Mod'), L('Aktar')]
const fieldStyle = { background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }
const fieldClass = 'w-full px-2 py-1 rounded-lg border text-[12px] outline-none focus:border-[var(--accent)] disabled:opacity-50'
const bare = (s: string) => s.toLocaleLowerCase('tr').replace(/[\s_]/g, '')

export function ImportModal({
  connections,
  preset,
  onClose,
}: {
  connections: ConnectionProfile[]
  preset: ImportPreset | null
  onClose: () => void
}) {
  const [step, setStep] = useState(0)
  const [fileName, setFileName] = useState('')
  const [textFile, setTextFile] = useState<File | null>(null) // CSV / TXT ise ayraç değiştirilebilir
  const [delimiter, setDelimiter] = useState<Delimiter | ''>('')
  const [sheets, setSheets] = useState<Sheet[]>([])
  const [jobs, setJobs] = useState<Job[]>([])
  const [active, setActive] = useState(0)
  const [range, setRange] = useState<RowRange>({ fieldRow: 1, firstRow: 2, lastRow: 0 })
  const [format, setFormat] = useState<ConvertOptions>({ dateOrder: 'DMY', decimalSymbol: ',', emptyAsNull: true })
  const [connectionId, setConnectionId] = useState('')
  const [database, setDatabase] = useState('')
  const [databases, setDatabases] = useState<DatabaseInfo[]>([])
  const [schemas, setSchemas] = useState<string[]>([])
  const [tables, setTables] = useState<DbObjectInfo[]>([])
  const [mode, setMode] = useState<ImportMode>('append')
  const [continueOnError, setContinueOnError] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [running, setRunning] = useState(false)
  const [finished, setFinished] = useState(false)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [log, setLog] = useState<{ level: string; message: string }[]>([])
  const cancelRef = useRef(false)
  const logRef = useRef<HTMLDivElement>(null)

  const engine = connections.find((c) => c.id === connectionId)?.engine ?? 'mssql'
  const chosen = jobs.filter((j) => j.include)
  const job = chosen[Math.min(active, chosen.length - 1)]
  const sheetOf = (name: string) => sheets.find((s) => s.name === name)!
  // Sayfa başına bir kez hesaplanır; her ekran çiziminde binlerce satır yeniden işlenmesin
  const sliced = useMemo(() => {
    const cache = new Map<string, ReturnType<typeof sliceSheet>>()
    return (name: string) => {
      let found = cache.get(name)
      if (!found) cache.set(name, (found = sliceSheet(sheets.find((s) => s.name === name)!.rows, range)))
      return found
    }
  }, [sheets, range])
  const patch = (sheet: string, next: Partial<Job>) =>
    setJobs((list) => list.map((j) => (j.sheet === sheet ? { ...j, ...next } : j)))
  const addLog = (level: string, message: string) => setLog((list) => [...list, { level, message }])

  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight)
  }, [log])

  const guard = async (work: () => Promise<void>) => {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const pickFile = (file?: File, separator: Delimiter | '' = '') =>
    file &&
    guard(async () => {
      const text = /\.(csv|tsv|txt)$/i.test(file.name)
      setTextFile(text ? file : null)
      setDelimiter(separator)
      setSheets([])
      setJobs([])
      const data = await file.arrayBuffer()
      const base = file.name.replace(/\.[^.]+$/, '')
      const list = (
        text
          ? [readDelimited(data, base, separator || undefined)]
          : /\.json$/i.test(file.name)
            ? [readJson(decodeText(data), base)]
            : /\.xml$/i.test(file.name)
              ? [readXml(decodeText(data), base)]
              : await readXlsxAsync(data)
      ).filter((s) => s.rows.length > 0)
      if (list.length === 0) throw new Error(L('Dosyada veri yok.'))
      setFileName(file.name)
      setSheets(list)
      setJobs(
        list.map((s, i) => ({
          sheet: s.name,
          include: preset ? i === 0 : true,
          schema: preset?.schema ?? '',
          table: preset?.table ?? s.name,
          isNew: !preset,
          mapping: [],
        }))
      )
    })

  const pickConnection = (id: string) => {
    setConnectionId(id)
    setDatabase('')
    setDatabases([])
    if (id)
      void guard(async () => {
        const res = await rpc<ConnectionTestResult>('connections.connect', { connectionId: id })
        if (!res.ok) throw new Error(res.error || L('Bağlantı kurulamadı'))
        setDatabases(await rpc<DatabaseInfo[]>('schema.databases', { connectionId: id }))
        if (preset?.connectionId === id) setDatabase(preset.database)
      })
  }

  useEffect(() => {
    if (preset) pickConnection(preset.connectionId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    setSchemas([])
    setTables([])
    if (!database) return
    let stale = false
    void guard(async () => {
      const base = { connectionId, database }
      const list = (await rpc<SchemaInfo[]>('schema.schemas', base)).map((s) => s.name)
      const objects = (await Promise.all(list.map((schema) => rpc<DbObjectInfo[]>('schema.objects', { ...base, schema })))).flat()
      if (stale) return
      const found = objects.filter((o) => o.kind === 'table')
      setSchemas(list)
      setTables(found)
      const fallback = list.includes(engine === 'mssql' ? 'dbo' : 'public') ? (engine === 'mssql' ? 'dbo' : 'public') : list[0]
      // Sayfa adıyla aynı tablo varsa onu seç, yoksa yeni tablo olarak öner
      setJobs((all) =>
        all.map((j) => {
          const match = found.find((t) => bare(t.name) === bare(j.table) && (!j.schema || t.schema === j.schema))
          return match
            ? { ...j, schema: match.schema, table: match.name, isNew: false, mapping: [] }
            : { ...j, schema: list.includes(j.schema) ? j.schema : fallback, isNew: true, mapping: [] }
        })
      )
    })
    return () => {
      stale = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId, database])

  /** Hedef adımından çıkarken her sayfa için eşleştirmeyi hazırlar. */
  const buildMappings = async () => {
    const next: Job[] = []
    for (const j of jobs) {
      if (!j.include) {
        next.push(j)
        continue
      }
      const { fields, cells } = sliced(j.sheet)
      let mapping: MapRow[]
      if (j.isNew) {
        if (!j.table.trim()) throw new Error(L('Yeni tablo için ad yazın.'))
        mapping = fields.map((f, i) => ({
          source: i,
          target: f,
          dataType: inferType(cells.map((c) => c.cells[i]), engine),
          key: false,
          identity: false,
        }))
      } else {
        const structure = await rpc<TableStructure>('schema.tableStructure', { connectionId, database, schema: j.schema, table: j.table })
        mapping = structure.columns.flatMap((c, i) => {
          // hesaplanan ve rowversion sütunlarına değer yazılamaz; sıra numarası korunur
          if (c.isComputed || /^(rowversion|timestamp)$/i.test(c.dataType)) return []
          const byName = fields.findIndex((f) => bare(f) === bare(c.name))
          const source = range.fieldRow > 0 ? byName : i < fields.length ? i : -1
          return {
            position: i,
            source,
            target: c.name,
            dataType: c.dataType,
            // Excel'de karşılığı olmayan anahtar (ör. otomatik Id) işaretli gelmesin
            key: c.isPrimaryKey && source >= 0,
            identity: c.isIdentity,
          }
        })
      }
      next.push({ ...j, mapping })
    }
    setJobs(next)
  }

  /** Excel satırlarını sütun tiplerine çevirir; hatalı hücreler satır ve sütunuyla listelenir. */
  const prepare = (j: Job) => {
    const needsKey = MODES.find((m) => m.id === mode)!.needsKey
    const used = j.mapping.filter((m) => m.source >= 0 && (mode !== 'delete' || m.key))
    if (used.length === 0) throw new Error(L('{0}: hiçbir sütun eşleştirilmedi.', j.table))
    if (needsKey && !used.some((m) => m.key)) throw new Error(L('{0}: bu mod için eşleştirilmiş en az bir anahtar sütun seçin.', j.table))
    if (needsKey && j.mapping.some((m) => m.key && m.source < 0)) throw new Error(L('{0}: anahtar sütunların tümü eşleştirilmeli.', j.table))

    const columns: TargetColumn[] = used.map((m) => ({ name: m.target, dataType: m.dataType, key: m.key, identity: m.identity }))
    const rows: ImportRow[] = []
    const problems: string[] = []
    for (const source of sliced(j.sheet).rows) {
      let ok = true
      const values = used.map((m) => {
        try {
          const v = convert(source.values[m.source], m.dataType, { ...format, sqlite: engine === 'sqlite' })
          if (v === null && needsKey && m.key) throw new Error(L('anahtar boş olamaz'))
          return v
        } catch (e) {
          ok = false
          problems.push(L('Excel satır {0}, {1} ({2}): {3}', source.row, m.target, m.dataType, (e as Error).message))
          return null
        }
      })
      if (ok) rows.push({ row: source.row, values })
    }
    const target: Target = { engine, schema: j.schema, table: j.table.trim(), columns }
    return { job: j, target, rows, problems }
  }

  const start = async () => {
    cancelRef.current = false
    setRunning(true)
    setFinished(false)
    setLog([])
    setProgress(null)
    try {
      const plans = chosen.map(prepare)
      const bad = plans.flatMap((p) => p.problems.map((m) => (plans.length > 1 ? `${p.job.sheet} — ${m}` : m)))
      bad.slice(0, 50).forEach((m) => addLog('error', m))
      if (bad.length > 50) addLog('error', L('… ve {0} hata daha', bad.length - 50))
      if (bad.length && !continueOnError) {
        addLog('warn', L('Hiçbir şey yazılmadı. Hataları düzeltin ya da "Hata olursa devam et" seçeneğini açın.'))
        return
      }
      for (const { job: j, target, rows } of plans) {
        if (cancelRef.current) break
        const started = Date.now()
        addLog('info', L('{0} → {1}.{2}: {3} satır', j.sheet, target.schema, target.table, rows.length))
        if (rows.length === 0) {
          addLog('warn', L('Aktarılacak satır yok; atlandı.'))
          continue
        }
        const counts = await runImport(
          mode,
          target,
          rows,
          { create: j.isNew, continueOnError },
          {
            execute: (sql) =>
              rpc<QueryResult>('query.execute', {
                connectionId,
                database,
                sql,
                maxRows: 10,
                requestId: `im_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              }),
            log: addLog,
            progress: (done, total) => setProgress({ done, total }),
            cancelled: () => cancelRef.current,
          }
        )
        addLog(
          counts.failed ? 'warn' : 'ok',
          L('Eklenen {0}, güncellenen {1}, silinen {2}, hatalı {3} ({4} sn)', counts.inserted, counts.updated, counts.deleted, counts.failed, ((Date.now() - started) / 1000).toFixed(1))
        )
        // Yeni tablo oluşturulduysa tekrar çalıştırmada yeniden oluşturulmasın
        if (j.isNew) patch(j.sheet, { isNew: false })
        window.dispatchEvent(new CustomEvent('dbz:imported', { detail: { connectionId, database, schema: target.schema, table: target.table } }))
      }
      addLog('info', L('Bitti.'))
    } catch (e) {
      addLog('error', (e as Error).message)
      addLog('warn', continueOnError ? L('Aktarım durdu.') : L('Hiçbir değişiklik yazılmadı.'))
    } finally {
      setRunning(false)
      setFinished(true)
      setConfirmed(false)
    }
  }

  const destructive = mode === 'delete' || mode === 'copy'
  const canNext = [
    chosen.length > 0,
    chosen.every((j) => sliced(j.sheet).rows.length > 0),
    Boolean(database) && schemas.length > 0 && chosen.every((j) => j.table.trim()),
    chosen.every((j) => j.mapping.some((m) => m.source >= 0)),
    !(mode !== 'append' && mode !== 'copy' && chosen.some((j) => !j.mapping.some((m) => m.key && m.source >= 0))),
    false,
  ][step]

  const next = () =>
    guard(async () => {
      if (step === 2) await buildMappings()
      setActive(0)
      setStep(step + 1)
    })

  const numberInput = (label: string, value: number, onChange: (v: number) => void) => (
    <label className="block">
      <span className="block mb-1" style={{ color: 'var(--text-muted)' }}>{label}</span>
      <input type="number" min={0} value={value} onChange={(e) => onChange(Math.max(0, Math.floor(Number(e.target.value) || 0)))} className={fieldClass} style={fieldStyle} />
    </label>
  )

  const tabs = chosen.length > 1 && (
    <div className="flex flex-wrap gap-1">
      {chosen.map((j, i) => (
        <button key={j.sheet} type="button" onClick={() => setActive(i)} className="px-2 py-1 rounded-lg border" style={{ borderColor: i === active ? 'var(--accent)' : 'var(--border)' }}>
          {j.sheet}
        </button>
      ))}
    </div>
  )

  const preview = () => {
    if (!job) return null
    const { fields, rows } = sliced(job.sheet)
    return (
      <div className="space-y-1">
        <div style={{ color: 'var(--text-muted)' }}>{rows.length.toLocaleString(locale)} {L('veri satırı')}</div>
        <div className="overflow-auto rounded-xl border max-h-[200px]" style={{ borderColor: 'var(--border)' }}>
          <table className="text-[11.5px] font-mono-sql whitespace-nowrap">
            <thead>
              <tr>{fields.map((f) => <th key={f} className="px-2 py-1 text-left border-b" style={{ borderColor: 'var(--border)' }}>{f}</th>)}</tr>
            </thead>
            <tbody>
              {rows.slice(0, 8).map((r) => (
                <tr key={r.row}>
                  {r.values.map((v, i) => <td key={i} className="px-2 py-0.5" style={{ color: v === null ? 'var(--text-dim)' : undefined }}>{v === null ? 'NULL' : String(v).slice(0, 60)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    )
  }

  const mapTo = (target: string, next: Partial<MapRow>) =>
    patch(job.sheet, { mapping: job.mapping.map((m) => (m.target === target ? { ...m, ...next } : m)) })

  const bulkMap = (kind: 'smart' | 'direct' | 'none') => {
    const { fields } = sliced(job.sheet)
    patch(job.sheet, {
      mapping: job.mapping.map((m, i) => ({
        ...m,
        source: kind === 'none' ? -1 : kind === 'direct' ? ((m.position ?? i) < fields.length ? (m.position ?? i) : -1) : fields.findIndex((f) => bare(f) === bare(m.target)),
      })),
    })
  }

  const levelColor: Record<string, string> = { ok: 'var(--ok)', warn: 'var(--warn)', error: 'var(--err)', info: 'var(--text-secondary)' }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}>
      <div className="w-full max-w-[760px] h-[600px] max-h-full flex flex-col rounded-2xl animate-pop overflow-hidden text-[12px]" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}>
        <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <span className="inline-flex items-center gap-2 text-[14px] font-semibold">
            <FileSpreadsheet size={16} style={{ color: 'var(--ok)' }} /> {L('İçe Aktar (Excel / CSV / JSON / XML)')}
          </span>
          <button type="button" onClick={onClose} disabled={running} title={running ? L('Önce aktarımın bitmesini bekleyin') : L('Kapat')} className="p-1 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-35">
            <X size={15} />
          </button>
        </div>

        <div className="flex gap-3 px-4 py-2 border-b text-[11.5px]" style={{ borderColor: 'var(--border)' }}>
          {STEPS.map((s, i) => (
            <span key={s} className={i === step ? 'font-semibold' : ''} style={{ color: i === step ? 'var(--accent)' : 'var(--text-dim)' }}>
              {i + 1}. {s}
            </span>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {step === 0 && (
            <>
              {busy && (
                <div className="flex items-center gap-2" style={{ color: 'var(--text-muted)' }}>
                  <Loader2 size={13} className="animate-spin" /> {L('Dosya okunuyor…')}
                </div>
              )}
              <FileInput accept=".xlsx,.xls,.xlsm,.csv,.tsv,.txt,.json,.xml" onChange={(e) => pickFile(e.target.files?.[0])} className={fieldClass} style={fieldStyle} />
              {textFile && (
                <label className="block">
                  <span className="block mb-1" style={{ color: 'var(--text-muted)' }}>{L('Alan ayracı')}</span>
                  <select aria-label={L('Alan ayracı')} value={delimiter} onChange={(e) => pickFile(textFile, e.target.value as Delimiter | '')} className={fieldClass} style={fieldStyle}>
                    <option value="">{L('Otomatik algıla')}</option>
                    <option value=";">{L('Noktalı virgül (;)')}</option>
                    <option value=",">{L('Virgül (,)')}</option>
                    <option value={'\t'}>{L('Sekme')}</option>
                    <option value="|">{L('Dikey çizgi (|)')}</option>
                  </select>
                </label>
              )}
              {fileName && <div style={{ color: 'var(--text-muted)' }}>{fileName} {L('— aktarılacak sayfalar:')}</div>}
              {jobs.map((j) => (
                <label key={j.sheet} className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={j.include} onChange={(e) => patch(j.sheet, { include: e.target.checked })} />
                  {j.sheet}
                  <span style={{ color: 'var(--text-dim)' }}>({sheetOf(j.sheet).rows.length} {L('satır)')}</span>
                </label>
              ))}
            </>
          )}

          {step === 1 && (
            <>
              <div className="grid grid-cols-3 gap-2">
                {numberInput(L('Alan adı satırı (0: yok)'), range.fieldRow, (v) => setRange({ ...range, fieldRow: v }))}
                {numberInput(L('İlk veri satırı'), range.firstRow, (v) => setRange({ ...range, firstRow: v }))}
                {numberInput(L('Son veri satırı (0: sona kadar)'), range.lastRow, (v) => setRange({ ...range, lastRow: v }))}
                <label className="block">
                  <span className="block mb-1" style={{ color: 'var(--text-muted)' }}>{L('Tarih sırası (metin hücreler)')}</span>
                  <select value={format.dateOrder} onChange={(e) => setFormat({ ...format, dateOrder: e.target.value as ConvertOptions['dateOrder'] })} className={fieldClass} style={fieldStyle}>
                    <option value="DMY">{L('Gün.Ay.Yıl')}</option>
                    <option value="MDY">{L('Ay/Gün/Yıl')}</option>
                    <option value="YMD">{L('Yıl-Ay-Gün')}</option>
                  </select>
                </label>
                <label className="block">
                  <span className="block mb-1" style={{ color: 'var(--text-muted)' }}>{L('Ondalık işareti (metin hücreler)')}</span>
                  <select value={format.decimalSymbol} onChange={(e) => setFormat({ ...format, decimalSymbol: e.target.value as '.' | ',' })} className={fieldClass} style={fieldStyle}>
                    <option value=",">{L('Virgül (1.234,50)')}</option>
                    <option value=".">{L('Nokta (1,234.50)')}</option>
                  </select>
                </label>
              </div>
              {tabs}
              {preview()}
            </>
          )}

          {step === 2 && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <select value={connectionId} onChange={(e) => pickConnection(e.target.value)} className={fieldClass} style={fieldStyle}>
                  <option value="">{L('Bağlantı seçin…')}</option>
                  {connections.map((c) => (
                    <option key={c.id} value={c.id}>{c.name} ({engineLabel(c.engine)})</option>
                  ))}
                </select>
                <select value={database} onChange={(e) => setDatabase(e.target.value)} disabled={!databases.length} className={fieldClass} style={fieldStyle}>
                  <option value="">{L('Veritabanı seçin…')}</option>
                  {databases.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
                </select>
              </div>
              {schemas.length > 0 && chosen.map((j) => (
                <div key={j.sheet} className="grid grid-cols-[1fr_130px_1fr] gap-2 items-center">
                  <span className="truncate">{L('Sayfa:')} <b>{j.sheet}</b></span>
                  <select value={j.schema} onChange={(e) => patch(j.sheet, { schema: e.target.value, isNew: !tables.some((t) => t.schema === e.target.value && t.name === j.table), mapping: [] })} className={fieldClass} style={fieldStyle}>
                    {schemas.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                  <div>
                    <input
                      list={`tables-${j.sheet}`}
                      value={j.table}
                      onChange={(e) => patch(j.sheet, { table: e.target.value, isNew: !tables.some((t) => t.schema === j.schema && t.name === e.target.value), mapping: [] })}
                      placeholder={L('Tablo seçin veya yeni ad yazın')}
                      className={fieldClass}
                      style={fieldStyle}
                    />
                    <datalist id={`tables-${j.sheet}`}>
                      {tables.filter((t) => t.schema === j.schema).map((t) => <option key={t.name} value={t.name} />)}
                    </datalist>
                    <span className="text-[11px]" style={{ color: j.isNew ? 'var(--warn)' : 'var(--text-dim)' }}>
                      {j.isNew ? L('Yeni tablo oluşturulacak') : L('Var olan tablo')}
                    </span>
                  </div>
                </div>
              ))}
            </>
          )}

          {step === 3 && job && (
            <>
              {tabs}
              {!job.isNew && (
                <div className="flex gap-2">
                  {(['smart', 'direct', 'none'] as const).map((k) => (
                    <button key={k} type="button" onClick={() => bulkMap(k)} className="px-2 py-1 rounded-lg border" style={{ borderColor: 'var(--border)' }}>
                      {k === 'smart' ? L('Ada göre eşleştir') : k === 'direct' ? L('Sırayla eşleştir') : L('Tümünü kaldır')}
                    </button>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-[1fr_1fr_150px_50px] gap-x-2 gap-y-1 items-center">
                <b>{L('Hedef alan')}</b><b>{L('Excel sütunu')}</b><b>{L('Tip')}</b><b>{L('Anahtar')}</b>
                {job.mapping.map((m, i) => (
                  <div key={i} className="contents">
                    {job.isNew ? (
                      <input value={m.target} onChange={(e) => patch(job.sheet, { mapping: job.mapping.map((x, k) => (k === i ? { ...x, target: e.target.value } : x)) })} className={fieldClass} style={fieldStyle} />
                    ) : (
                      <span className="truncate font-mono-sql">{m.target}{m.identity ? L(' (otomatik)') : ''}</span>
                    )}
                    <select
                      value={m.source}
                      onChange={(e) => patch(job.sheet, { mapping: job.mapping.map((x, k) => (k === i ? { ...x, source: Number(e.target.value) } : x)) })}
                      className={fieldClass}
                      style={fieldStyle}
                    >
                      <option value={-1}>{L('— aktarma —')}</option>
                      {sliced(job.sheet).fields.map((f, k) => <option key={f} value={k}>{f}</option>)}
                    </select>
                    {job.isNew ? (
                      <input value={m.dataType} onChange={(e) => patch(job.sheet, { mapping: job.mapping.map((x, k) => (k === i ? { ...x, dataType: e.target.value } : x)) })} className={fieldClass} style={fieldStyle} />
                    ) : (
                      <span className="truncate" style={{ color: 'var(--text-muted)' }}>{m.dataType}</span>
                    )}
                    <input type="checkbox" checked={m.key} onChange={(e) => mapTo(m.target, { key: e.target.checked })} />
                  </div>
                ))}
              </div>
            </>
          )}

          {step === 4 && (
            <>
              {MODES.map((m) => (
                <label key={m.id} className="flex items-start gap-2 cursor-pointer">
                  <input type="radio" checked={mode === m.id} onChange={() => setMode(m.id)} className="mt-0.5" />
                  <span><b>{m.label}</b> — <span style={{ color: 'var(--text-muted)' }}>{m.help}</span></span>
                </label>
              ))}
              {mode !== 'append' && mode !== 'copy' && chosen.some((j) => !j.mapping.some((m) => m.key && m.source >= 0)) && (
                <div style={{ color: 'var(--warn)' }}>{L('Bu mod için "Alan eşleştirme" adımında anahtar sütun işaretleyin.')}</div>
              )}
              <div className="pt-2 border-t space-y-1" style={{ borderColor: 'var(--border)' }}>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={format.emptyAsNull} onChange={(e) => setFormat({ ...format, emptyAsNull: e.target.checked })} /> {L('Boş metni NULL yap')}
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={continueOnError} onChange={(e) => setContinueOnError(e.target.checked)} /> {L('Hata olursa devam et')}
                </label>
                <div style={{ color: 'var(--text-dim)' }}>
                  {continueOnError ? L('Hatalı satırlar atlanır, kalanlar yazılır.') : L('Tek bir hata olursa hiçbir şey yazılmaz.')}
                </div>
              </div>
            </>
          )}

          {step === 5 && (
            <>
              <div>
                {L('Mod:')} <b>{MODES.find((m) => m.id === mode)!.label}</b> · {database} ·{' '}
                {chosen.map((j) => `${j.sheet} → ${j.schema}.${j.table}`).join(', ')}
              </div>
              {destructive && !running && (
                <label className="flex items-start gap-2 p-2 rounded-lg cursor-pointer" style={{ background: 'var(--err-soft)', color: 'var(--err)' }}>
                  <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
                  <span>
                    {mode === 'copy'
                      ? L('Şu tablolardaki TÜM kayıtlar silinip Excel\'deki veriler yazılacak: {0}.', chosen.map((j) => `${j.schema}.${j.table}`).join(', '))
                      : L('Excel\'deki anahtarlarla eşleşen kayıtlar şu tablolardan silinecek: {0}.', chosen.map((j) => `${j.schema}.${j.table}`).join(', '))}{' '}
                    {L('Geri alınamaz; onaylıyorum.')}
                  </span>
                </label>
              )}
              {running && (
                <div className="flex items-center gap-2">
                  <Loader2 size={14} className="animate-spin" />
                  {progress && continueOnError ? L('{0} / {1} satır', progress.done, progress.total) : L('Aktarılıyor…')}
                </div>
              )}
              <div ref={logRef} className="rounded-xl border p-2 h-[280px] overflow-y-auto font-mono-sql text-[11.5px] select-text" style={{ borderColor: 'var(--border)' }}>
                {log.map((l, i) => <div key={i} style={{ color: levelColor[l.level] }}>{l.message}</div>)}
              </div>
            </>
          )}

          {error && <div style={{ color: 'var(--err)' }}>{error}</div>}
        </div>

        <div className="flex items-center justify-between px-4 py-3 border-t" style={{ borderColor: 'var(--border)' }}>
          <button
            type="button"
            onClick={() => {
              setError('')
              setActive(0)
              setFinished(false)
              setStep(step - 1)
            }}
            disabled={step === 0 || running || busy}
            className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] disabled:opacity-35"
          >
            {L('Geri')}
          </button>
          {step < 5 ? (
            <button type="button" onClick={next} disabled={!canNext || busy} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold disabled:opacity-40" style={{ background: 'var(--accent-solid)', color: '#fff' }}>
              {busy && <Loader2 size={13} className="animate-spin" />} {L('İleri')}
            </button>
          ) : running ? (
            <button type="button" onClick={() => (cancelRef.current = true)} disabled={!continueOnError} title={continueOnError ? '' : L('Tek transaction iptal edilemez')} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border disabled:opacity-35" style={{ borderColor: 'var(--border)' }}>
              <Square size={12} /> {L('İptal')}
            </button>
          ) : (
            <div className="flex gap-2">
              {finished && (
                <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)]">{L('Kapat')}</button>
              )}
              <button type="button" onClick={start} disabled={destructive && !confirmed} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold disabled:opacity-40" style={{ background: 'var(--accent-solid)', color: '#fff' }}>
                <Play size={12} /> {finished ? L('Tekrar başlat') : L('Başlat')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
