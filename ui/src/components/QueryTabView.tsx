import { BarChart3 } from 'lucide-react'
import { ResultChart } from './ResultChart'
import type { DbEngine } from '../types/db'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { format as formatSql } from 'sql-formatter'
import {
  Bookmark,
  FileDown,
  FolderOpen,
  CheckCircle2,
  CheckSquare,
  Download,
  Loader2,
  Play,
  ListOrdered,
  Search,
  Sparkles,
  Square,
  AlertTriangle,
  Clock,
  Terminal,
  Table2,
  Braces,
  Zap,
  X,
  Code2,
  LayoutGrid,
  ChevronDown,
  FileText,
} from 'lucide-react'
import {
  CompletionItem,
  ConnectionProfile,
  DatabaseInfo,
  QueryResult,
} from '../types/db'
import { rpc } from '../lib/rpc'
import { splitSqlStatements } from '../lib/sqlStatements'
import { planRequest } from '../lib/plan'
import { parsePlan } from '../lib/planTree'
import { applyParams, findParams, QueryParam } from '../lib/params'
import { deleteSnippet, loadSnippets, saveSnippet } from '../lib/snippets'
import { PlanView } from './PlanView'
import { openSqlFile, saveSqlFile, SqlHandle, sqlHandles } from '../lib/sqlFile'
import { transactionAfter, unguardedStatements } from '../lib/safety'
import { ParamsDialog } from './ParamsDialog'
import { RunRoutineDialog } from './RunRoutineDialog'
import { bareCall, definedRoutine, ObjectRef, ParamValue, signature } from '../lib/routines'
import { dbQuery } from '../lib/dbQuery'
import { formatSeconds, fullTools, toCsv, toInsertSql, toJson } from '../lib/utils'
import { SqlEditor, EditorSelectionMeta } from './SqlEditor'
import { QueryBuilder } from './QueryBuilder'
import { DataGrid } from './DataGrid'
import { ResultEditor, findEditTarget, emptyPending, pendingCount, Pending, TargetState } from './ResultEditor'
import { ExcelExportModal } from './ExcelExportModal'
import { EngineBadge } from './EngineBadge'
import { L, lang, locale, sample } from '../i18n'

interface QueryTabViewProps {
  tabId: string
  connection: ConnectionProfile
  database: string
  sql: string
  theme: 'dark' | 'light'
  databases: DatabaseInfo[]
  completions?: CompletionItem[]
  onSqlChange: (sql: string) => void
  onDatabaseChange: (db: string) => void
  onSaveQuery: (sql: string) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
  onHistoryUpdated: () => void
  title: string
  onFileOpened: (handle: SqlHandle, text: string) => void
  onFileSaved: (name: string, text: string) => void
}

/** "Limitsiz"de bile bundan fazlası istenmez: 1,2 milyon satır ölçümde 2,6 GB bellek tuttu. */
const SAFE_ROWS = 1_000_000

interface NamedResult {
  id: string
  label: string
  sqlSnippet: string
  result: QueryResult
  /** yeniden çalıştırmak için */
  sql: string
  database: string
  connectionId: string
  /** yürütme planı sonucu */
  plan?: boolean
  /** satır düzenlemenin hedefi; "USE" ile sekmenin veritabanından ayrılmış olabilir */
  editDatabase?: string
  /** arama yolu değiştirildiyse tablo adı güvenle bulunamaz */
  moved?: boolean
}

const getTemplates = (engine: DbEngine) => templateList(engine).map((t) => ({ ...t, sql: sample(t.sql) }))

function templateList(engine: DbEngine) {
  const isMs = engine === 'mssql'
  const list = [
    {
      label: L('SELECT (İlk 100)'),
      sql: isMs
        ? `SELECT TOP (100) *\nFROM [dbo].[${L('tablo_adi')}]\nORDER BY 1 DESC;`
        : 'SELECT *\nFROM "public"."tablo_adi"\nORDER BY 1 DESC\nLIMIT 100;',
    },
    {
      label: 'SELECT + INNER JOIN',
      sql: isMs
        ? 'SELECT a.*, b.ad\nFROM [dbo].[tablo_a] a\nINNER JOIN [dbo].[tablo_b] b ON b.a_id = a.id\nWHERE a.id > 0;'
        : 'SELECT a.*, b.ad\nFROM "public"."tablo_a" a\nINNER JOIN "public"."tablo_b" b ON b.a_id = a.id\nWHERE a.id > 0;',
    },
    {
      label: 'GROUP BY + COUNT',
      sql: `SELECT ${L('kategori')}, COUNT(*) AS ${L('toplam')}\nFROM ${L('tablo_adi')}\nGROUP BY ${L('kategori')}\nORDER BY ${L('toplam')} DESC;`,
    },
    {
      label: 'INSERT INTO',
      sql: "INSERT INTO tablo_adi (sutun1, sutun2)\nVALUES ('deger1', 'deger2');",
    },
    {
      label: 'UPDATE',
      sql: "UPDATE tablo_adi\nSET sutun1 = 'yeni_deger'\nWHERE id = 1;",
    },
    {
      label: 'DELETE',
      sql: 'DELETE FROM tablo_adi\nWHERE id = 1;',
    },
    {
      label: L('CTE (WITH Sorgusu)'),
      sql: isMs
        ? 'WITH ozet AS (\n  SELECT TOP (100) *\n  FROM [dbo].[tablo_adi]\n)\nSELECT * FROM ozet;'
        : 'WITH ozet AS (\n  SELECT *\n  FROM "public"."tablo_adi"\n  LIMIT 100\n)\nSELECT * FROM ozet;',
    },
  ]
  if (engine === 'mongodb')
    return [
      { label: L('Belgeleri getir'), sql: L('db.koleksiyon.find({}).sort({ _id: -1 }).limit(100);') },
      { label: L('Filtreli arama'), sql: L('db.koleksiyon.find({ alan: "deger", sayi: { $gt: 10 } });') },
      { label: L('Gruplama (aggregate)'), sql: L('db.koleksiyon.aggregate([\n  { $group: { _id: "$alan", adet: { $sum: 1 } } },\n  { $sort: { adet: -1 } }\n]);') },
      { label: L('Belge ekle'), sql: L('db.koleksiyon.insertOne({ alan: "deger" });') },
      { label: L('Güncelle'), sql: L('db.koleksiyon.updateMany({ alan: "deger" }, { $set: { alan: "yeni" } });') },
      { label: L('Sil'), sql: L('db.koleksiyon.deleteOne({ alan: "deger" });') },
    ]
  if (engine === 'oracle')
    return [
      { label: 'SELECT', sql: 'SELECT *\nFROM tablo_adi\nFETCH FIRST 100 ROWS ONLY;' },
      { label: 'INSERT INTO', sql: "INSERT INTO tablo_adi (sutun1, sutun2)\nVALUES ('deger1', 'deger2');" },
      { label: 'UPDATE', sql: "UPDATE tablo_adi\nSET sutun1 = 'yeni_deger'\nWHERE id = 1;" },
      { label: 'DELETE', sql: 'DELETE FROM tablo_adi\nWHERE id = 1;' },
      { label: L('PL/SQL bloğu'), sql: "BEGIN\n  DBMS_OUTPUT.PUT_LINE('merhaba');\nEND;\n/" },
    ]
  // MySQL: şema ön eki yok, adlar ters tırnakla
  if (engine === 'sqlite') return list.map((t) => ({ ...t, sql: t.sql.replace(/"public"\./g, '') }))
  return engine === 'mysql' ? list.map((t) => ({ ...t, sql: t.sql.replace(/"public"\./g, '').replace(/"/g, '`') })) : list
}

export function QueryTabView({
  tabId,
  connection,
  database,
  sql,
  theme,
  databases,
  completions,
  onSqlChange,
  onDatabaseChange,
  onSaveQuery,
  onToast,
  onHistoryUpdated,
  title,
  onFileOpened,
  onFileSaved,
}: QueryTabViewProps) {
  const [mode, setMode] = useState<'editor' | 'builder'>('editor')
  const [running, setRunning] = useState(false)
  const [results, setResults] = useState<NamedResult[]>([])
  const [activeResultIdx, setActiveResultIdx] = useState(0)
  const [resultView, setResultView] = useState<'grid' | 'messages' | 'json' | 'chart' | 'plan'>('grid')
  const [maxRows, setMaxRows] = useState(0)
  const [searchQuery, setSearchQuery] = useState('')
  const [splitPct, setSplitPct] = useState(40)
  // sonuç başına: düzenlenebilirlik ve kaydedilmemiş değişiklikler
  const [targets, setTargets] = useState<Record<string, TargetState>>({})
  const [pending, setPending] = useState<Record<string, Pending>>({})
  const [dragging, setDragging] = useState(false)
  const [showExport, setShowExport] = useState(false)
  const [showExcel, setShowExcel] = useState(false)
  const [showTemplates, setShowTemplates] = useState(false)
  const [snippets, setSnippets] = useState(loadSnippets)
  // parçacık adı yazılırken dolu
  const [snippetName, setSnippetName] = useState<string | null>(null)
  const [asking, setAsking] = useState<{ names: string[]; statements: string[]; label: string; method: 'query.execute' | 'query.plan' } | null>(null)
  const paramValues = useRef<Record<string, QueryParam>>({})
  // parametreleri sorulan prosedür / fonksiyon
  const [routine, setRoutine] = useState<{ ref: ObjectRef; database: string; saved: boolean } | null>(null)
  const routineValues = useRef<Record<string, Record<string, ParamValue>>>({})
  // sekmenin kendi bağlantısında açık işlem var mı
  const [inTransaction, setInTransaction] = useState(false)
  const transactionRef = useRef(false)
  const setTransaction = (open: boolean) => {
    transactionRef.current = open
    setInTransaction(open)
  }
  // sekmenin bağlantısında "USE" ya da şema değiştiren komut çalıştıysa
  const usedDatabase = useRef<string | null>(null)
  const movedSchema = useRef(false)
  // WHERE'siz komut onay bekliyor
  const [risky, setRisky] = useState<{ found: string[]; go: () => void } | null>(null)

  const forgetSession = () => {
    setTransaction(false)
    usedDatabase.current = null
    movedSchema.current = false
  }

  // bağlantı kapatılınca sunucu işlemi geri alır
  useEffect(() => {
    const closed = (e: Event) => (e as CustomEvent<string>).detail === connection.id && forgetSession()
    window.addEventListener('dbz-sessions-closed', closed)
    return () => window.removeEventListener('dbz-sessions-closed', closed)
  }, [connection.id])
  // veritabanı ya da bağlantı değişince sunucudaki oturum da yenilenir
  useEffect(() => forgetSession(), [connection.id, database])
  const [selMeta, setSelMeta] = useState<EditorSelectionMeta>({
    selectedText: '',
    selectionLength: 0,
    cursorLine: 1,
    cursorCol: 1,
    activeStatement: null,
    totalStatements: 0,
  })

  const activeReqRef = useRef<string | null>(null)
  const cancelBatchRef = useRef(false)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const close = () => {
      setShowExport(false)
      setShowTemplates(false)
    }
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [])

  const activeNamed = results[activeResultIdx] ?? results[0] ?? null
  const fetched = activeNamed?.result ?? null
  const editing = activeNamed ? pendingCount(pending[activeNamed.id] ?? emptyPending()) > 0 : false
  // Satır sınırı düşürülünce gelen satırlardan ilkleri gösterilir; bekleyen düzenleme varken satır gizlenmez
  const result = useMemo<QueryResult | null>(
    () => (fetched && maxRows > 0 && fetched.rows.length > maxRows && !editing ? { ...fetched, rows: fetched.rows.slice(0, maxRows), rowCount: maxRows, truncated: true } : fetched),
    [fetched, maxRows, editing]
  )
  // sınır yükseltildi ama sunucudan o kadar satır istenmemişti
  const more = Boolean(fetched?.ok && fetched.truncated && !activeNamed?.plan && (maxRows || SAFE_ROWS) > fetched.rows.length)

  const unsaved = Object.values(pending).some((p) => pendingCount(p) > 0)

  useEffect(() => {
    const named = activeNamed
    if (!named || !named.result.ok || !named.result.columns.length || targets[named.id]) return
    if (named.connectionId !== connection.id) return
    // işlem açıkken başka bağlantıdan bakmak kilitte bekleyebilir
    if (inTransaction) return
    if (named.moved) {
      setTargets((prev) => ({ ...prev, [named.id]: { reason: L('Salt okunur: arama yolu değiştirildi') } }))
      return
    }
    findEditTarget(connection, named.editDatabase ?? named.database, named.sql, named.result)
      .catch((e): TargetState => ({ reason: L('Salt okunur: tablo bilgisi alınamadı ({0})', (e as Error).message) }))
      .then((state) => setTargets((prev) => ({ ...prev, [named.id]: state })))
  }, [activeNamed, connection, targets, inTransaction])

  // kayıttan sonra aynı sorgu yeniden okunur
  const reload = async (named: NamedResult) => {
    const res = await rpc<QueryResult>('query.execute', {
      connectionId: named.connectionId,
      database: named.database,
      sql: named.sql,
      // başka veritabanına geçildiyse sekmenin oturumuna dokunulmaz
      sessionId: named.database === database ? tabId : undefined,
      maxRows: maxRows || SAFE_ROWS,
      noHistory: true,
      requestId: `q_${Date.now()}_r`,
    })
    setPending((prev) => ({ ...prev, [named.id]: emptyPending() }))
    if (res.ok) setResults((prev) => prev.map((r) => (r.id === named.id ? { ...r, result: res } : r)))
    else onToast('error', L('Kaydedildi ama sonuç yenilenemedi'), res.error ?? undefined)
  }

  /** Aynı komutu yeni satır sınırıyla yeniden çalıştırır; diğer sonuçlar ve düzenleyicideki metin değişmez. */
  const fetchMore = async (named: NamedResult) => {
    if (running) return
    if (editing) return onToast('error', L('Önce değişiklikleri kaydedin ya da geri alın'), L('Sonuçlarda kaydedilmemiş değişiklik var.'))
    const requestId = `q_${Date.now()}_m`
    activeReqRef.current = requestId
    setRunning(true)
    try {
      const res = await rpc<QueryResult>('query.execute', {
        connectionId: named.connectionId,
        database: named.database,
        sql: named.sql,
        sessionId: named.connectionId === connection.id && named.database === database ? tabId : undefined,
        maxRows: maxRows || SAFE_ROWS,
        noHistory: true,
        requestId,
      })
      if (res.ok) setResults((prev) => prev.map((r) => (r.id === named.id ? { ...r, result: res } : r)))
      else if (!res.cancelled) onToast('error', L('Satırlar getirilemedi'), res.error ?? undefined)
    } catch (e) {
      onToast('error', L('Satırlar getirilemedi'), (e as Error).message)
    } finally {
      activeReqRef.current = null
      setRunning(false)
    }
  }

  const databaseRef = useRef<HTMLSelectElement>(null)
  const unchosen = database === '' && connection.engine !== 'sqlite' && connection.engine !== 'oracle'

  // ":ad" parametresi olan sorguda önce değerler sorulur
  const runStatements = (statements: string[], labelPrefix: string, method: 'query.execute' | 'query.plan' = 'query.execute') => {
    if (unchosen) {
      onToast('error', L('Veritabanı seçiniz'), L('Sorgunun hangi veritabanında çalışacağını kırmızı çerçeveli listeden seçin.'))
      databaseRef.current?.focus()
      return
    }
    const go = () => {
      const names = findParams(statements, connection.engine)
      if (names.length) setAsking({ names, statements, label: labelPrefix, method })
      else void execute(statements, labelPrefix, method)
    }
    const found = labelPrefix === 'Plan' ? [] : unguardedStatements(statements, connection.engine)
    if (found.length) setRisky({ found, go })
    else go()
  }

  const execute = async (statements: string[], labelPrefix: string, method: 'query.execute' | 'query.plan') => {
    const cleaned = statements.map((s) => s.trim()).filter(Boolean)
    if (cleaned.length === 0 || running) return
    // yeni sonuç eskisinin yerini alır; kaydedilmemiş değişiklik sessizce kaybolmasın
    if (unsaved) {
      onToast('error', L('Önce değişiklikleri kaydedin ya da geri alın'), L('Sonuçlarda kaydedilmemiş değişiklik var.'))
      return
    }
    setTargets({})
    setPending({})
    const context = { database, connectionId: connection.id }

    cancelBatchRef.current = false
    setRunning(true)
    const collected: NamedResult[] = []

    try {
      for (let i = 0; i < cleaned.length; i++) {
        if (cancelBatchRef.current) break
        const stmt = cleaned[i]
        const reqId = `q_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`
        activeReqRef.current = reqId

        try {
          const res = await rpc<QueryResult>(method, {
            connectionId: connection.id,
            database,
            sql: stmt,
            maxRows: maxRows || SAFE_ROWS,
            requestId: reqId,
            sessionId: tabId,
          })
          if (method === 'query.execute') {
            if (res.messages.some((m) => m.startsWith(L('Bağlantı yenilendi')))) forgetSession()
            setTransaction(transactionAfter(transactionRef.current, stmt, connection.engine, res.ok))
            const used = connection.engine === 'mssql' || connection.engine === 'mysql' ? /(?:^|\n)\s*use\s+[[`"]?([^\]`"\s;]+)/i.exec(stmt)?.[1] : undefined
            if (res.ok && used) usedDatabase.current = used
            if (res.ok && /\bsearch_path\b|\bcurrent_schema\b|^\s*set\s+schema\b/i.test(stmt)) movedSchema.current = true
          }
          collected.push({
            ...context,
            sql: method === 'query.plan' ? `SHOWPLAN ${stmt}` : stmt,
            plan: labelPrefix === 'Plan',
            editDatabase: usedDatabase.current ?? database,
            moved: movedSchema.current,
            id: reqId,
            label: cleaned.length === 1 ? labelPrefix : L('Sonuç {0}', i + 1),
            sqlSnippet: stmt.replace(/\s+/g, ' ').slice(0, 120),
            result: res,
          })
          setResults([...collected])
          if (i === 0) {
            setActiveResultIdx(0)
            if (!res.ok) setResultView('messages')
            else if (res.columns.length > 0) setResultView(labelPrefix === 'Plan' ? 'plan' : 'grid')
            else setResultView('messages')
          }
          if (!res.ok && res.cancelled) break
        } catch (e) {
          collected.push({
            ...context,
            sql: stmt,
            id: reqId,
            label: cleaned.length === 1 ? labelPrefix : L('Hata {0}', i + 1),
            sqlSnippet: stmt.replace(/\s+/g, ' ').slice(0, 120),
            result: {
              requestId: reqId,
              ok: false,
              columns: [],
              rows: [],
              rowCount: 0,
              affectedRows: -1,
              elapsedMs: 0,
              truncated: false,
              cancelled: false,
              messages: [],
              error: (e as Error).message,
            },
          })
          setResults([...collected])
          setActiveResultIdx(collected.length - 1)
          setResultView('messages')
        }
      }

      // If multiple results and first failed or has no columns, jump to first grid result
      if (collected.length > 1) {
        const firstGrid = collected.findIndex((r) => r.result.ok && r.result.columns.length > 0)
        if (firstGrid >= 0) {
          setActiveResultIdx(firstGrid)
          setResultView('grid')
        }
      }
      onHistoryUpdated()
    } finally {
      activeReqRef.current = null
      setRunning(false)
    }
    if (method === 'query.execute' && labelPrefix !== 'Plan') await offerRoutine(cleaned, collected)
  }

  const defaultSchema =
    connection.engine === 'mssql' ? 'dbo'
    : connection.engine === 'postgres' ? 'public'
    : connection.engine === 'oracle' ? connection.username.toUpperCase()
    : database

  // Kod kaydedildiyse ya da prosedür parametresiz çağrılıp hata verdiyse parametreleri sor
  const offerRoutine = async (statements: string[], done: NamedResult[]) => {
    // açık işlemde nesne kilitlidir: başka bağlantıdan parametre okumak beklerdi
    if (transactionRef.current || movedSchema.current || done.length !== statements.length) return
    const target = usedDatabase.current ?? database
    const schema = connection.engine === 'mysql' ? target : defaultSchema
    if (done.every((r) => r.result.ok)) {
      const defined = statements.map((s) => definedRoutine(connection.engine, s, schema)).filter((r) => r !== null)
      if (defined.length === 1) setRoutine({ ref: defined[0], database: target, saved: true })
      return
    }
    const call = statements.length === 1 && !done[0].result.cancelled ? bareCall(connection.engine, statements[0], schema) : null
    if (!call) return
    try {
      const { params } = await signature((q) => dbQuery(connection.id, target, q), call)
      if (params.length) setRoutine({ ref: call, database: target, saved: false })
    } catch {
      // parametreler okunamadı: sunucunun hatası zaten ekranda
    }
  }

  const handleEditorExecute = (sqlText: string, execMode: 'selected' | 'current' | 'all') => {
    // parametre penceresi açıkken F5 kodu yeniden kaydetmesin
    if (routine) return
    if (execMode === 'all') {
      const list = splitSqlStatements(sqlText, connection.engine).map((s) => s.text)
      runStatements(list.length > 0 ? list : [sqlText], L('Sonuç'))
    } else if (execMode === 'selected') {
      const list = splitSqlStatements(sqlText, connection.engine).map((s) => s.text)
      runStatements(list.length > 0 ? list : [sqlText], L('Seçili Sonuç'))
    } else {
      runStatements([sqlText], L('Sonuç'))
    }
  }

  const handlePrimaryRun = () => {
    if (selMeta.selectionLength > 0) {
      handleEditorExecute(selMeta.selectedText, 'selected')
    } else if (selMeta.activeStatement) {
      handleEditorExecute(selMeta.activeStatement.text, 'current')
    } else {
      handleEditorExecute(sql, 'all')
    }
  }

  // Odak editör dışındayken de (sonuç tablosu vb.) Ctrl+R / F5 görünen sekmenin sorgusunu çalıştırır
  const primaryRunRef = useRef(handlePrimaryRun)
  primaryRunRef.current = handlePrimaryRun

  const openFile = async () => {
    try {
      const file = await openSqlFile()
      if (file) onFileOpened(file.handle, file.text)
    } catch (e) {
      onToast('error', L('Dosya açılamadı'), (e as Error).message)
    }
  }

  const saveFile = async (asNew: boolean) => {
    try {
      const handle = await saveSqlFile(sql, asNew ? undefined : sqlHandles.get(tabId), title)
      if (!handle) return
      sqlHandles.set(tabId, handle)
      onFileSaved(handle.name, sql)
      onToast('success', L('Dosya kaydedildi'), handle.name)
    } catch (e) {
      onToast('error', L('Dosya kaydedilemedi'), (e as Error).message)
    }
  }

  // dosyadan açılan sekmede Ctrl+S dosyaya, diğerlerinde kayıtlı sorgulara kaydeder
  const save = () => (sqlHandles.has(tabId) ? void saveFile(false) : onSaveQuery(sql))
  const saveRef = useRef(save)
  saveRef.current = save
  const fileRef = useRef({ openFile, saveFile })
  fileRef.current = { openFile, saveFile }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const save = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's'
      // sonuçlarda bekleyen değişiklik varsa Ctrl+S onları kaydeder (ResultEditor)
      const editing = containerRef.current?.querySelector('[data-pending-changes]')
      if (save && !editing && !e.repeat && containerRef.current?.offsetParent && !(e.target as HTMLElement).closest?.('.cm-content')) {
        saveRef.current()
        return
      }
      const mod = (e.ctrlKey || e.metaKey) && !e.altKey
      const open = mod && !e.shiftKey && e.key.toLowerCase() === 'o'
      const saveAs = mod && e.shiftKey && e.key.toLowerCase() === 's'
      if ((open || saveAs) && containerRef.current?.offsetParent) {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) void (open ? fileRef.current.openFile() : fileRef.current.saveFile(true))
        return
      }
      const run = e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r')
      if (!run || !containerRef.current?.offsetParent) return
      if ((e.target as HTMLElement).closest?.('.cm-content')) return
      primaryRunRef.current()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const handleRunAll = () => {
    handleEditorExecute(sql, 'all')
  }

  const cancel = async () => {
    cancelBatchRef.current = true
    if (!activeReqRef.current) return
    try {
      await rpc('query.cancel', { requestId: activeReqRef.current })
    } catch {
      // ignore
    }
  }

  const handleFormat = () => {
    try {
      const formatted = formatSql(sql, {
        language: connection.engine === 'oracle' ? 'plsql' : connection.engine === 'mssql' ? 'tsql' : connection.engine === 'mysql' ? 'mysql' : connection.engine === 'sqlite' ? 'sqlite' : 'postgresql',
        tabWidth: 2,
        keywordCase: 'upper',
      })
      onSqlChange(formatted)
      onToast('success', L('SQL formatlandı'))
    } catch (e) {
      onToast('error', L('Formatlama başarısız'), (e as Error).message)
    }
  }

  // Yürütme planı: sorgu çalıştırılmaz
  const handleExplain = () => {
    const target = selMeta.selectionLength > 0
      ? selMeta.selectedText.trim()
      : selMeta.activeStatement?.text.trim() || sql.trim()
    if (!target) return
    const plan = planRequest(connection.engine, target)
    if ('error' in plan) {
      onToast('error', L('Plan alınamadı'), plan.error)
      return
    }
    runStatements([plan.sql], 'Plan', connection.engine === 'mssql' ? 'query.plan' : 'query.execute')
  }

  const handleExport = async (kind: 'csv' | 'json' | 'sql') => {
    if (!result || result.columns.length === 0) return
    setShowExport(false)
    const content =
      kind === 'csv'
        ? toCsv(result.columns, result.rows)
        : kind === 'json'
        ? toJson(result.columns, result.rows)
        : toInsertSql(connection.engine, 'public', 'query_result', result.columns, result.rows)
    const filter =
      kind === 'csv'
        ? L('CSV Dosyası (*.csv)|*.csv')
        : kind === 'json'
        ? L('JSON Dosyası (*.json)|*.json')
        : L('SQL Dosyası (*.sql)|*.sql')
    try {
      const res = await rpc<{ ok: boolean }>('file.save', {
        filename: `dbz_result.${kind}`,
        content,
        filter,
      })
      if (res.ok) onToast('success', L('Dışa aktarıldı ({0})', kind.toUpperCase()))
    } catch (e) {
      onToast('error', L('Dışa aktarma hatası'), (e as Error).message)
    }
  }

  const planTree = useMemo(
    () => (activeNamed?.plan && result?.ok ? parsePlan(connection.engine, result.columns.map((c) => c.name), result.rows) : null),
    [activeNamed, result, connection.engine]
  )

  const storeSnippet = () => {
    const name = snippetName?.trim()
    const body = (selMeta.selectionLength > 0 ? selMeta.selectedText : sql).trim()
    if (!name) return
    if (!body) return onToast('error', L('Kaydedilecek kod yok'))
    setSnippets(saveSnippet({ name, sql: body }))
    setSnippetName(null)
    onToast('success', L('Parçacık kaydedildi'), name)
  }

  const insertTemplate = (tplSql: string) => {
    setShowTemplates(false)
    const next = sql.trim().length === 0 ? tplSql : `${sql.trimEnd()}\n\n${tplSql}`
    onSqlChange(next)
  }

  const startDrag = (e: React.MouseEvent) => {
    e.preventDefault()
    setDragging(true)
    const onMove = (ev: MouseEvent) => {
      if (!containerRef.current) return
      const rect = containerRef.current.getBoundingClientRect()
      const pct = ((ev.clientY - rect.top) / rect.height) * 100
      setSplitPct(Math.max(20, Math.min(82, pct)))
    }
    const onUp = () => {
      setDragging(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const saved =
    activeNamed && result?.ok && !activeNamed.plan && !activeNamed.moved && activeNamed.connectionId === connection.id
      ? definedRoutine(connection.engine, activeNamed.sql, connection.engine === 'mysql' ? activeNamed.editDatabase ?? database : defaultSchema)
      : null

  const hasSelection = selMeta.selectionLength > 0
  const templates = getTemplates(connection.engine)

  // Çoklu sorguda "Tümünü Çalıştır" yer kapladığı için yazılar daha erken gizlenir
  const roomy = selMeta.totalStatements > 1 || hasSelection ? '@max-[1300px]:hidden' : '@max-[1140px]:hidden'
  const tight = '@max-[1000px]:hidden'

  return (
    <div ref={containerRef} className="flex flex-col w-full h-full overflow-hidden">
      {/* Query Toolbar */}
      <div
        className="@container flex items-center justify-between gap-2 px-3 py-1.5 border-b shrink-0 flex-wrap"
        style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-1.5 flex-wrap">
          {/* Mode Switcher: SQL Editor | Visual Query Builder */}
          <div className="flex items-center p-0.5 rounded-lg border mr-1" style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)' }}>
            <button
              type="button"
              title={L('SQL Editörü')}
              onClick={() => setMode('editor')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors"
              style={{
                background: mode === 'editor' ? 'var(--bg-active)' : 'transparent',
                color: mode === 'editor' ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              <Code2 size={12.5} /> <span className={roomy}>{L('SQL Editörü')}</span>
            </button>
            {fullTools(connection.engine) && <button
              type="button"
              title={L('Sorgu Oluşturucu')}
              onClick={() => setMode('builder')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors"
              style={{
                background: mode === 'builder' ? 'var(--bg-active)' : 'transparent',
                color: mode === 'builder' ? 'var(--accent)' : 'var(--text-muted)',
              }}
            >
              <LayoutGrid size={12.5} /> <span className={roomy}>{L('Sorgu Oluşturucu')}</span>
            </button>}
          </div>

          {mode === 'editor' && (
            <>
              {running ? (
                <button
                  type="button"
                  onClick={cancel}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold text-white transition-all hover:brightness-110"
                  style={{ background: 'var(--err)' }}
                >
                  <Square size={12} fill="currentColor" /> {L('İptal')}
                </button>
              ) : (
                <>
                  {/* Navicat Signature Smart Run Button */}
                  <button
                    type="button"
                    onClick={handlePrimaryRun}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold text-white transition-all hover:brightness-110 shadow-sm"
                    style={{
                      background: hasSelection
                        ? 'linear-gradient(135deg, #0284c7 0%, #6366f1 100%)'
                        : 'var(--accent-solid)',
                    }}
                    title={
                      hasSelection
                        ? L('Sadece seçili SQL metnini çalıştır (Ctrl+Enter / F5)')
                        : L('İmlecin bulunduğu sorguyu çalıştır (Ctrl+Enter / F5)')
                    }
                  >
                    {hasSelection ? (
                      <CheckSquare size={13} />
                    ) : (
                      <Play size={12} fill="currentColor" />
                    )}
                    {hasSelection
                      ? L('Seçileni Çalıştır')
                      : selMeta.totalStatements > 1 && selMeta.activeStatement
                      ? L('Sorgu #{0}\'i Çalıştır', selMeta.activeStatement.index)
                      : L('Çalıştır')}
                    <span className="text-[10px] opacity-80 font-mono-sql ml-0.5">F5</span>
                  </button>

                  {selMeta.totalStatements > 1 && (
                    <button
                      type="button"
                      onClick={handleRunAll}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[12px] font-medium border transition-colors hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                      title={L('Tüm sorguları sırayla çalıştır ve ayrı sonuç sekmelerinde göster (Ctrl+Shift+Enter)')}
                    >
                      <ListOrdered size={13} style={{ color: 'var(--accent)' }} />
                      {L('Tümünü Çalıştır (')}{selMeta.totalStatements})
                    </button>
                  )}
                </>
              )}

              {/* Quick SQL Templates */}
              <div className="relative">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    setShowTemplates(!showTemplates)
                  }}
                  title={L('Şablonlar')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-medium hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <FileText size={13} /> <span className={tight}>{L('Şablonlar')}</span> <ChevronDown size={11} />
                </button>
                {showTemplates && (
                  <div
                    className="absolute left-0 top-full mt-1 w-64 max-h-[60vh] overflow-auto rounded-xl p-1 z-40 animate-pop"
                    style={{ background: 'var(--bg-elevated)', boxShadow: 'var(--shadow-md)' }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {templates.map((tpl) => (
                      <button
                        key={tpl.label}
                        type="button"
                        onClick={() => insertTemplate(tpl.sql)}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)]"
                      >
                        {tpl.label}
                      </button>
                    ))}
                    <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
                    <div className="px-2.5 py-1 text-[10.5px] font-semibold uppercase" style={{ color: 'var(--text-dim)' }}>{L('Parçacıklarım')}</div>
                    {snippets.map((s) => (
                      <div key={s.name} className="flex items-center rounded-lg hover:bg-[var(--bg-hover)]">
                        <button type="button" onClick={() => insertTemplate(s.sql)} title={s.sql} className="flex-1 min-w-0 truncate text-left px-2.5 py-1.5 text-[12px]">
                          {s.name}
                        </button>
                        <button type="button" title={L('{0} parçacığını sil', s.name)} onClick={() => setSnippets(deleteSnippet(s.name))} className="px-2 py-1.5 opacity-50 hover:opacity-100">
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                    {snippetName === null ? (
                      <button type="button" onClick={() => setSnippetName('')} className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)]" style={{ color: 'var(--accent)' }}>
                        + {hasSelection ? L('Seçimi') : L('Sorguyu')} {L('parçacık olarak kaydet…')}
                      </button>
                    ) : (
                      <input
                        autoFocus
                        aria-label={L('Parçacık adı')}
                        placeholder={L('Ad yazıp Enter')}
                        className="w-full px-2.5 py-1.5 rounded-lg text-[12px] outline-none border"
                        style={{ background: 'var(--bg-editor)', borderColor: 'var(--accent)' }}
                        value={snippetName}
                        onChange={(e) => setSnippetName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') storeSnippet()
                          else if (e.key === 'Escape') setSnippetName(null)
                        }}
                      />
                    )}
                  </div>
                )}
              </div>

              {fullTools(connection.engine) && (
                <button
                type="button"
                onClick={handleExplain}
                disabled={running}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50"
                style={{ color: 'var(--text-secondary)' }}
                title={L('Yürütme planını göster (sorgu çalıştırılmaz)')}
              >
                <Zap size={13} /> <span className={roomy}>Plan</span>
              </button>)}

              {connection.engine !== 'mongodb' && (
                <button
                type="button"
                onClick={handleFormat}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-secondary)' }}
                title={L('SQL Formatla (Ctrl+Shift+F)')}
              >
                <Sparkles size={13} /> <span className={roomy}>{L('Formatla')}</span>
              </button>)}

              <button
                type="button"
                onClick={() => void openFile()}
                aria-label={L('SQL dosyası aç')}
                title={L('SQL dosyası aç (Ctrl+O)')}
                className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <FolderOpen size={14} />
              </button>
              <button
                type="button"
                onClick={() => void saveFile(!sqlHandles.has(tabId))}
                aria-label={L('SQL dosyasına kaydet')}
                title={L('SQL dosyasına kaydet (Ctrl+Shift+S: farklı kaydet)')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-medium whitespace-nowrap hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-secondary)' }}
              >
                <FileDown size={13} /> <span className={tight}>{L('Dosyaya Kaydet')}</span>
              </button>

              <button
                type="button"
                onClick={() => onSaveQuery(sql)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-medium hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--text-secondary)' }}
                title={L('Sorguyu Kaydet (Ctrl+S)')}
              >
                <Bookmark size={13} /> <span className={tight}>{L('Kaydet')}</span>
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5">
            <EngineBadge engine={connection.engine} compact />
            <span className="text-[11.5px] font-medium max-w-[130px] truncate hidden xl:inline" style={{ color: 'var(--text-secondary)' }}>
              {connection.name}
            </span>
          </div>

          {inTransaction && (
            <div data-open-transaction className="flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-lg text-[11.5px] font-semibold" style={{ color: 'var(--warn)', border: '1px solid var(--warn)' }}>
              <span className="whitespace-nowrap mr-1">{L('İşlem açık')}</span>
              <button type="button" disabled={running} onClick={() => runStatements(['COMMIT'], L('Sonuç'))} className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40" style={{ color: 'var(--ok)' }}>COMMIT</button>
              <button type="button" disabled={running} onClick={() => runStatements(['ROLLBACK'], L('Sonuç'))} className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] disabled:opacity-40" style={{ color: 'var(--err)' }}>ROLLBACK</button>
            </div>
          )}

          <select
            ref={databaseRef}
            aria-label={L('Veritabanı')}
            value={database}
            onChange={(e) => {
              // veritabanı değişince sekmenin bağlantısı yenilenir, açık işlem geri alınır
              if (inTransaction) onToast('error', L('Önce işlemi bitirin'), L('COMMIT ya da ROLLBACK çalıştırın.'))
              else onDatabaseChange(e.target.value)
            }}
            className="px-2 py-1 rounded-lg text-[11.5px] font-mono-sql outline-none border"
            style={{
              background: 'var(--bg-editor)',
              borderColor: unchosen ? 'var(--err)' : 'var(--border-strong)',
              color: unchosen ? 'var(--err)' : 'var(--text)',
            }}
          >
            {unchosen && <option value="" disabled>{L('Veritabanı seçiniz')}</option>}
            {databases.length === 0 ? (
              !unchosen && <option value={database}>{database}</option>
            ) : (
              databases.map((d) => (
                <option key={d.name} value={d.name}>
                  {d.name}
                </option>
              ))
            )}
          </select>

          <select
            value={maxRows}
            onChange={(e) => setMaxRows(Number(e.target.value))}
            title={L('Maksimum satır limiti')}
            className="px-2 py-1 rounded-lg text-[11.5px] outline-none border tabular-nums"
            style={{
              background: 'var(--bg-editor)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-secondary)',
            }}
          >
            <option value={100}>{L('100 satır')}</option>
            <option value={500}>{L('500 satır')}</option>
            <option value={1000}>{L('1.000 satır')}</option>
            <option value={5000}>{L('5.000 satır')}</option>
            <option value={0}>{L('Limitsiz')}</option>
          </select>
        </div>
      </div>

      {/* Top Pane: SQL Editor OR Visual Query Builder */}
      <div style={{ height: `${splitPct}%` }} className="w-full min-h-[120px] relative flex flex-col overflow-hidden">
        <div className="flex-1 overflow-hidden relative">
          {mode === 'editor' ? (
            <SqlEditor
              value={sql}
              onChange={onSqlChange}
              onExecute={handleEditorExecute}
              onSave={save}
              onFormat={handleFormat}
              onSelectionMeta={setSelMeta}
              engine={connection.engine}
              theme={theme}
              completions={completions}
              showContextMenu
            />
          ) : (
            <QueryBuilder
              engine={connection.engine}
              completions={completions}
              onRunSql={(generated) => {
                runStatements([generated], L('Oluşturucu'))
              }}
              onSendToEditor={(generated) => {
                onSqlChange(sql.trim() ? `${sql.trimEnd()}\n\n${generated}` : generated)
                setMode('editor')
                onToast('success', L('SQL editöre aktarıldı'))
              }}
            />
          )}
          {running && <div className="absolute bottom-0 left-0 right-0 h-[2px] loading-bar" />}
        </div>

        {/* Navicat-style compact editor status strip */}
        {mode === 'editor' && (
          <div
            className="flex items-center justify-between px-3 py-0.5 border-t text-[10.5px] tabular-nums shrink-0"
            style={{ background: 'var(--bg-chrome)', borderColor: 'var(--border)', color: 'var(--text-dim)' }}
          >
            <div className="flex items-center gap-3">
              <span>{lang === 'en' ? 'Line' : 'Satır'} {selMeta.cursorLine}{L(', Sütun')} {selMeta.cursorCol}</span>
              {selMeta.totalStatements > 0 && (
                <span>
                  {selMeta.totalStatements} {L('sorgu')}
                  {selMeta.activeStatement && selMeta.totalStatements > 1 && L(' • Aktif: #{0}', selMeta.activeStatement.index)}
                </span>
              )}
              {hasSelection && (
                <span className="font-semibold" style={{ color: 'var(--accent)' }}>
                  ● {selMeta.selectionLength.toLocaleString(locale)} {L('karakter seçili (F5 ile sadece seçili çalışır)')}
                </span>
              )}
            </div>
            <span className="hidden sm:inline">{L('Sağ tık: Seçili / Aktif / Tümünü Çalıştır')}</span>
          </div>
        )}
      </div>

      {/* Horizontal Split Handle */}
      <div
        className={`resize-handle-y border-y ${dragging ? 'dragging' : ''}`}
        style={{ borderColor: 'var(--border)', background: 'var(--bg-chrome)' }}
        onMouseDown={startDrag}
      />

      {/* Bottom Pane: Multi-Tab Results */}
      <div className="flex-1 flex flex-col min-h-[130px] overflow-hidden" style={{ background: 'var(--bg-surface)' }}>
        {/* Multi-Result Selector Bar (only when 2+ statements executed) */}
        {results.length > 1 && (
          <div
            className="flex items-center gap-1 px-3 py-1 border-b overflow-x-auto shrink-0"
            style={{ background: 'var(--bg-chrome)', borderColor: 'var(--border)' }}
          >
            {results.map((nr, idx) => (
              <button
                key={nr.id}
                type="button"
                onClick={() => {
                  setActiveResultIdx(idx)
                  setResultView(nr.result.ok && nr.result.columns.length > 0 ? 'grid' : 'messages')
                }}
                title={nr.sqlSnippet}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-medium shrink-0 transition-colors"
                style={{
                  background: idx === activeResultIdx ? 'var(--bg-surface)' : 'transparent',
                  color: !nr.result.ok ? 'var(--err)' : idx === activeResultIdx ? 'var(--accent)' : 'var(--text-muted)',
                  boxShadow: idx === activeResultIdx ? 'inset 0 0 0 1px var(--border-strong)' : undefined,
                }}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: nr.result.ok ? 'var(--ok)' : 'var(--err)' }} />
                {nr.label}
                {nr.result.columns.length > 0 && (
                  <span className="text-[10px] opacity-70 tabular-nums">({nr.result.rowCount})</span>
                )}
              </button>
            ))}
          </div>
        )}

        {/* Result Sub-Toolbar */}
        <div
          className="flex items-center justify-between gap-2 px-3 py-1.5 border-b shrink-0"
          style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-1">
            <SubTabBtn
              active={resultView === 'grid'}
              onClick={() => setResultView('grid')}
              icon={<Table2 size={12.5} />}
              label={L('Sonuçlar')}
              badge={result?.columns.length ? result.rowCount.toLocaleString(locale) : undefined}
            />
            <SubTabBtn
              active={resultView === 'messages'}
              onClick={() => setResultView('messages')}
              icon={<Terminal size={12.5} />}
              label={L('Mesajlar')}
              errorDot={Boolean(result && !result.ok)}
            />
            {planTree ? (
              <SubTabBtn active={resultView === 'plan'} onClick={() => setResultView('plan')} icon={<Zap size={12.5} />} label={L('Görsel plan')} />
            ) : null}
            {result?.columns.length ? (
              <SubTabBtn
                active={resultView === 'chart'}
                onClick={() => setResultView('chart')}
                icon={<BarChart3 size={12.5} />}
                label={L('Grafik')}
              />
            ) : null}
            {result?.columns.length ? (
              <SubTabBtn
                active={resultView === 'json'}
                onClick={() => setResultView('json')}
                icon={<Braces size={12.5} />}
                label="JSON"
              />
            ) : null}

            {result && (
              <div className="flex items-center gap-2 ml-3 text-[11px] tabular-nums">
                {running ? (
                  <span className="inline-flex items-center gap-1" style={{ color: 'var(--accent)' }}>
                    <Loader2 size={12} className="animate-spin" /> {L('Çalışıyor…')}
                  </span>
                ) : result.ok ? (
                  <span className="inline-flex items-center gap-1" style={{ color: 'var(--ok)' }}>
                    <CheckCircle2 size={12} /> {result.statementType ?? 'OK'}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1" style={{ color: 'var(--err)' }}>
                    <AlertTriangle size={12} /> {result.cancelled ? L('İptal') : L('Hata')}
                  </span>
                )}
                <span className="inline-flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                  <Clock size={11} /> {formatSeconds(result.elapsedMs)}
                </span>
                {result.truncated && (
                  <span
                    className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                    style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}
                  >
                    {L('Limit uygulandı')}
                  </span>
                )}
              </div>
            )}
          </div>

          {result && result.columns.length > 0 && resultView === 'grid' && (
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search
                  size={12}
                  className="absolute left-2 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-dim)' }}
                />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={L('Sonuçlarda ara...')}
                  className="pl-6 pr-2 py-1 w-[160px] rounded-lg text-[11.5px] outline-none border"
                  style={{
                    background: 'var(--bg-editor)',
                    borderColor: 'var(--border)',
                    color: 'var(--text)',
                  }}
                />
              </div>

              <div className="relative">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    setShowExport(!showExport)
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium border hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}
                >
                  <Download size={12} /> {L('Dışa Aktar')}
                </button>
                {showExport && (
                  <div
                    className="absolute right-0 top-full mt-1 w-40 rounded-xl p-1 z-40 animate-pop"
                    style={{ background: 'var(--bg-elevated)', boxShadow: 'var(--shadow-md)' }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setShowExport(false)
                        setShowExcel(true)
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)]"
                    >
                      {L('Excel\'e aktar…')}
                    </button>
                    {(['csv', 'json', 'sql'] as const).map((k) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => handleExport(k)}
                        className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)]"
                      >
                        {k === 'csv' ? L('CSV olarak kaydet') : k === 'json' ? L('JSON olarak kaydet') : L('INSERT SQL kaydet')}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {more && activeNamed && (
          <div className="flex items-center gap-3 px-3 py-1.5 border-b text-[12px] shrink-0" style={{ background: 'var(--warn-soft)', borderColor: 'var(--border)' }}>
            <span>{L('İlk {0} satır getirildi, devamı var.', fetched!.rows.length.toLocaleString(locale))}</span>
            <button
              type="button"
              disabled={running}
              onClick={() => void fetchMore(activeNamed)}
              title={L('Komut sunucuda yeniden çalışır; ilk çalıştırma {0} sürdü', formatSeconds(fetched!.elapsedMs))}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-semibold text-white disabled:opacity-40"
              style={{ background: 'var(--accent-solid)' }}
            >
              {running ? <Loader2 size={12} className="animate-spin" /> : <Play size={11} fill="currentColor" />}
              {maxRows === 0 ? L('Yeniden çalıştır, tümünü getir') : L('Yeniden çalıştır, {0} satır getir', maxRows.toLocaleString(locale))}
            </button>
            <span style={{ color: 'var(--text-muted)' }}>{L('İlk çalıştırma {0} sürdü', formatSeconds(fetched!.elapsedMs))}</span>
          </div>
        )}

        {fetched?.truncated && fetched.rows.length >= SAFE_ROWS && (
          <div className="px-3 py-1.5 border-b text-[12px] shrink-0" style={{ background: 'var(--warn-soft)', borderColor: 'var(--border)' }}>
            {L('Bellek dolmasın diye ilk {0} satır getirildi, devamı var. Sorguyu WHERE ile daraltın.', SAFE_ROWS.toLocaleString(locale))}
          </div>
        )}

        {/* Result Body */}
        <div className="flex-1 overflow-hidden">
          {!result && !running ? (
            <div className="flex flex-col items-center justify-center h-full gap-2 text-center px-4" style={{ color: 'var(--text-muted)' }}>
              <Play size={22} className="opacity-30" />
              <div className="text-[12.5px]">
                {L('Bir bölümü seçip')} <strong style={{ color: 'var(--accent)' }}>{L('Seçileni Çalıştır')}</strong> {L('diyebilir, ya da imlecin olduğu sorguyu')} <kbd className="px-1.5 py-0.5 rounded text-[11px] font-mono-sql" style={{ background: 'var(--bg-elevated)' }}>F5</kbd> {L('ile çalıştırabilirsiniz.')}
              </div>
              <div className="text-[11.5px] opacity-75">
                {L('Kod yazmadan sorgu hazırlamak için üstteki')} <strong>{L('Sorgu Oluşturucu')}</strong> {L('sekmesine geçin.')}
              </div>
            </div>
          ) : resultView === 'plan' && planTree ? (
            <PlanView plan={planTree} />
          ) : result && (resultView === 'grid' || resultView === 'plan') && result.columns.length > 0 ? (
            (() => {
              const named = activeNamed!
              const state = targets[named.id]
              if (state && 'target' in state && !inTransaction) {
                return (
                  <ResultEditor
                    key={named.id}
                    connection={connection}
                    target={state.target}
                    result={result}
                    pending={pending[named.id] ?? emptyPending()}
                    onChange={(update) => setPending((prev) => ({ ...prev, [named.id]: update(prev[named.id] ?? emptyPending()) }))}
                    onSaved={() => reload(named)}
                    searchQuery={searchQuery}
                    onToast={onToast}
                  />
                )
              }
              return (
                <div className="flex flex-col h-full overflow-hidden">
                  {state && (
                    <div className="px-3 py-1 text-[11.5px] border-b shrink-0" style={{ color: 'var(--text-dim)', borderColor: 'var(--border)', background: 'var(--bg-chrome)' }}>
                      {'reason' in state ? state.reason : L('Salt okunur: açık işlem var')}
                    </div>
                  )}
                  <div className="flex-1 min-h-0">
                    <DataGrid
                      key={activeNamed?.id}
                      columns={result.columns}
                      rows={result.rows}
                      engine={connection.engine}
                      searchQuery={searchQuery}
                      onCopyToast={(m) => onToast('success', m)}
                    />
                  </div>
                </div>
              )
            })()
          ) : result && resultView === 'chart' && result.columns.length > 0 ? (
            <ResultChart key={result.columns.map((c) => c.name).join('|')} result={result} dark={theme === 'dark'} />
          ) : result && resultView === 'json' && result.columns.length > 0 ? (
            <pre
              className="w-full h-full overflow-auto p-4 text-[12px] font-mono-sql m-0 select-text"
              style={{ background: 'var(--bg-editor)', color: 'var(--text-secondary)' }}
            >
              {toJson(result.columns, result.rows.slice(0, 200))}
              {result.rows.length > 200 ? L('\n\n/* İlk 200 / {0} satır gösteriliyor */', result.rows.length) : ''}
            </pre>
          ) : result ? (
            <div className="p-4 h-full overflow-auto space-y-3 select-text">
              {activeNamed?.sqlSnippet && (
                <div className="text-[11px] font-mono-sql px-3 py-1.5 rounded-lg" style={{ background: 'var(--bg-chrome)', color: 'var(--text-dim)' }}>
                  {activeNamed.sqlSnippet}
                </div>
              )}
              {result.error && (
                <div
                  className="p-3.5 rounded-xl border text-[12.5px] font-mono-sql whitespace-pre-wrap"
                  style={{
                    background: 'var(--err-soft)',
                    borderColor: 'rgba(239,68,68,0.3)',
                    color: 'var(--err)',
                  }}
                >
                  <div className="font-sans font-semibold mb-1 flex items-center gap-1.5">
                    <AlertTriangle size={14} /> {L('Sorgu Hatası')}
                    {result.errorLine ? L(' (Satır {0})', result.errorLine) : ''}
                    {result.errorPosition ? L(' (Konum {0})', result.errorPosition) : ''}
                  </div>
                  {result.error}
                </div>
              )}
              {result.messages.map((m, i) => (
                <div
                  key={i}
                  className="px-3.5 py-2.5 rounded-xl text-[12px] font-mono-sql"
                  style={{ background: 'var(--bg-editor)', color: 'var(--text-secondary)' }}
                >
                  {m}
                </div>
              ))}
              {saved && !inTransaction && (
                <div className="flex items-center gap-3 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  <span>{L('Kod kaydedildi, henüz çalıştırılmadı.')}</span>
                  <button
                    type="button"
                    onClick={() => setRoutine({ ref: saved, database: activeNamed!.editDatabase ?? database, saved: false })}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold text-white"
                    style={{ background: 'var(--accent-solid)' }}
                  >
                    <Play size={12} fill="currentColor" /> {L('Çalıştır…')}
                  </button>
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>
      {risky && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(3,6,12,0.65)' }}>
          <div role="alertdialog" className="w-full max-w-[560px] rounded-2xl p-4 space-y-3 text-[12px]" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}>
            <h3 className="text-[14px] font-semibold">{L('WHERE koşulu yok')}</h3>
            <div style={{ color: 'var(--err)' }}>
              {L('Emin misin? Bu komut tablodaki')} <strong>{L('tüm satırları')}</strong> {L('etkiler (')}{connection.name} › {database}).
            </div>
            <pre className="max-h-[160px] overflow-auto select-text whitespace-pre-wrap font-mono-sql text-[11.5px]">{risky.found.join(';\n\n')}</pre>
            <div className="flex justify-end gap-2">
              <button type="button" autoFocus onClick={() => setRisky(null)} className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)]">{L('Vazgeç')}</button>
              <button
                type="button"
                onClick={() => {
                  setRisky(null)
                  risky.go()
                }}
                className="px-3 py-1.5 rounded-lg font-semibold text-white"
                style={{ background: 'var(--err)' }}
              >
                {L('Yine de çalıştır')}
              </button>
            </div>
          </div>
        </div>
      )}
      {routine && (
        <RunRoutineDialog
          connection={connection}
          database={routine.database}
          obj={routine.ref}
          saved={routine.saved}
          initial={routineValues.current[`${routine.ref.schema}.${routine.ref.name}`]}
          onOpenQuery={(text) => {
            const end = connection.engine === 'mssql' ? '\nGO' : /[;/]\s*$/.test(sql) ? '' : connection.engine === 'oracle' ? '\n/' : ';'
            onSqlChange(`${sql.trimEnd()}${end}\n\n${text}`)
          }}
          onClose={() => setRoutine(null)}
          onRun={(text, values) => {
            routineValues.current[`${routine.ref.schema}.${routine.ref.name}`] = values
            setRoutine(null)
            void execute([text], L('Sonuç'), 'query.execute')
          }}
        />
      )}
      {asking && (
        <ParamsDialog
          names={asking.names}
          initial={paramValues.current}
          onClose={() => setAsking(null)}
          onRun={(values) => {
            Object.assign(paramValues.current, values)
            setAsking(null)
            void execute(asking.statements.map((s) => applyParams(s, connection.engine, values)), asking.label, asking.method)
          }}
        />
      )}
      {showExcel && result && (
        <ExcelExportModal name={L('sorgu_sonucu')} page={result} onClose={() => setShowExcel(false)} onToast={onToast} />
      )}
    </div>
  )
}

function SubTabBtn({
  active,
  onClick,
  icon,
  label,
  badge,
  errorDot,
}: {
  active: boolean
  onClick: () => void
  icon: React.ReactNode
  label: string
  badge?: string
  errorDot?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-medium transition-colors"
      style={{
        background: active ? 'var(--bg-active)' : 'transparent',
        color: active ? 'var(--accent)' : 'var(--text-secondary)',
      }}
    >
      {icon}
      <span>{label}</span>
      {badge !== undefined && (
        <span
          className="px-1.5 py-0.2 rounded-full text-[10px] tabular-nums"
          style={{ background: 'var(--bg-hover)', color: 'var(--text-muted)' }}
        >
          {badge}
        </span>
      )}
      {errorDot && <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--err)' }} />}
    </button>
  )
}
