import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createLookup } from '../lib/lookup'
import {
  Code2,
  Copy,
  Download,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Table2,
  X,
  AlertTriangle,
} from 'lucide-react'
import {
  CellValue,
  ResultColumn,
  ConnectionProfile,
  DataChangesResult,
  QueryResult,
  TableStructure,
} from '../types/db'
import { rpc } from '../lib/rpc'
import { fullTools, formatBytes, formatSeconds, formatNumber, quoteIdent, toCsv, toInsertSql, toJson } from '../lib/utils'
import { DataGrid, deleteRows, RowRef } from './DataGrid'
import { SqlEditor } from './SqlEditor'
import {
  FilterSortPanel,
  FilterRule,
  SortRule,
  FilterColumnMeta,
  buildWhereFromRules,
} from './FilterSortPanel'
import { parseWhere } from '../lib/whereParse'
import { valueProblem } from '../lib/values'
import { ExcelExportModal } from './ExcelExportModal'
import { KeyEditor } from './KeyEditor'
import { RecordBar } from './RecordBar'
import { RecordForm } from './RecordForm'
import { L, locale } from '../i18n'

interface TableTabViewProps {
  connection: ConnectionProfile
  database: string
  schema: string
  table: string
  objectKind: 'table' | 'view' | 'matview'
  initialSubTab?: 'data' | 'structure' | 'ddl'
  theme: 'dark' | 'light'
  onOpenQueryWithSql: (sql: string, title?: string) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

function mongoFind(table: string, filter: string, sorts: Array<{ column: string; dir: string }>, skip: number, limit: number) {
  const sort = sorts.map((s) => `${JSON.stringify(s.column)}: ${s.dir === 'DESC' ? -1 : 1}`).join(', ')
  return `db.getCollection(${JSON.stringify(table)}).find(${filter || '{}'})${sort ? `.sort({ ${sort} })` : ''}${skip ? `.skip(${skip})` : ''}.limit(${limit})`
}

export function TableTabView({
  connection,
  database,
  schema,
  table,
  objectKind,
  initialSubTab = 'data',
  theme,
  onOpenQueryWithSql,
  onToast,
}: TableTabViewProps) {
  const [subTab, setSubTab] = useState<'data' | 'structure' | 'ddl'>(initialSubTab)
  const [structure, setStructure] = useState<TableStructure | null>(null)
  const [data, setData] = useState<QueryResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadingStruct, setLoadingStruct] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  // Filter & Sort Builder state
  const [filterPanelOpen, setFilterPanelOpen] = useState(true)
  const [rawFilterMode, setRawFilterMode] = useState(false)
  const [filterRules, setFilterRules] = useState<FilterRule[]>([])
  const [sortRules, setSortRules] = useState<SortRule[]>([])
  const [appliedSorts, setAppliedSorts] = useState<Array<{ column: string; dir: 'ASC' | 'DESC' }>>([])

  // Query state
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(250)
  const [orderBy, setOrderBy] = useState<string | null>(null)
  const [orderDir, setOrderDir] = useState<'ASC' | 'DESC'>('ASC')
  const [filterDraft, setFilterDraft] = useState('')
  const [appliedFilter, setAppliedFilter] = useState('')
  const [quickSearch, setQuickSearch] = useState('')

  // Staged edits
  const [pendingUpdates, setPendingUpdates] = useState<Record<number, Record<string, CellValue>>>({})
  const [pendingDeletes, setPendingDeletes] = useState<Set<number>>(new Set())
  const [pendingInserts, setPendingInserts] = useState<Array<Record<string, CellValue>>>([])
  const [selectedRow, setSelectedRow] = useState<{ row: number; isInsert: boolean } | null>(null)
  const [selectedRows, setSelectedRows] = useState<RowRef[]>([])
  const [focusNewRowTrigger, setFocusNewRowTrigger] = useState(0)
  const [previewSql, setPreviewSql] = useState<string | null>(null)
  const [showExport, setShowExport] = useState(false)
  const [showExcel, setShowExcel] = useState(false)

  const [view, setView] = useState<'grid' | 'form'>('grid')
  const [formIndex, setFormIndex] = useState(0)
  // Ekrandaki verinin geldiği sorgu (durum satırı için)
  const [loaded, setLoaded] = useState<{ page: number; size: number; sql: string; time: string } | null>(null)
  const requestRef = useRef<string | null>(null)
  // Kaydedilmemiş değişiklikleri silecek işlem, onay bekliyor
  const [confirmAction, setConfirmAction] = useState<{ run: () => void } | null>(null)

  const lookup = useMemo(() => createLookup(connection, database), [connection, database])
  const [findTrigger, setFindTrigger] = useState(0)

  const addNewRow = () => {
    setPendingInserts((prev) => [...prev, {}])
    setFocusNewRowTrigger((n) => n + 1)
  }

  const editable = objectKind === 'table'

  const loadStructure = useCallback(async () => {
    setLoadingStruct(true)
    try {
      const s = await rpc<TableStructure>('schema.tableStructure', {
        connectionId: connection.id,
        database,
        schema,
        table,
      })
      setStructure(s)
    } catch (e) {
      onToast('error', L('Tablo yapısı alınamadı'), (e as Error).message)
    } finally {
      setLoadingStruct(false)
    }
  }, [connection.id, database, schema, table, onToast])

  const loadData = useCallback(async () => {
    const requestId = `tbl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    requestRef.current = requestId
    setLoading(true)
    try {
      const res = await rpc<QueryResult>('table.data', {
        connectionId: connection.id,
        database,
        schema,
        table,
        page,
        pageSize,
        orderBy,
        orderDir,
        sorts: appliedSorts.length > 0 ? appliedSorts : undefined,
        filter: appliedFilter || undefined,
        requestId,
      })
      // Durdurulan ya da yerine yenisi başlayan isteğin cevabı ekrana yazılmaz
      if (requestRef.current !== requestId) return
      const q = (name: string) => quoteIdent(name, connection.engine)
      const sorts = appliedSorts.length > 0 ? appliedSorts : orderBy ? [{ column: orderBy, dir: orderDir }] : []
      const order = sorts.map((s) => `${q(s.column)} ${s.dir}`).join(', ')
      const skip = (page - 1) * pageSize
      const top = connection.engine === 'mssql' && skip === 0
      const limit =
        connection.engine === 'oracle'
          ? ` OFFSET ${skip} ROWS FETCH NEXT ${pageSize} ROWS ONLY`
          : connection.engine !== 'mssql'
          ? ` LIMIT ${pageSize}${skip ? ` OFFSET ${skip}` : ''}`
          : skip
          ? `${order ? '' : ' ORDER BY (SELECT NULL)'} OFFSET ${skip} ROWS FETCH NEXT ${pageSize} ROWS ONLY`
          : ''
      setLoaded({
        page,
        size: pageSize,
        time: new Date().toLocaleTimeString(locale),
        sql:
          connection.engine === 'mongodb' ? mongoFind(table, appliedFilter, sorts, skip, pageSize) :
          `SELECT ${top ? `TOP ${pageSize} ` : ''}* FROM ${q(schema)}.${q(table)}` +
          (appliedFilter ? ` WHERE ${appliedFilter}` : '') +
          (order ? ` ORDER BY ${order}` : '') +
          limit,
      })
      setData(res)
      setPendingUpdates({})
      setPendingDeletes(new Set())
      setPendingInserts([])
    } catch (e) {
      if (requestRef.current === requestId) onToast('error', L('Veri alınamadı'), (e as Error).message)
    } finally {
      if (requestRef.current === requestId) setLoading(false)
    }
  }, [connection.id, database, schema, table, page, pageSize, orderBy, orderDir, appliedSorts, appliedFilter, onToast])

  useEffect(() => {
    loadStructure()
  }, [loadStructure])

  useEffect(() => {
    loadData()
  }, [loadData])

  useEffect(() => {
    const close = () => setShowExport(false)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [])

  const pkCols = useMemo(
    () => (structure?.columns ?? []).filter((c) => c.isPrimaryKey).map((c) => c.name),
    [structure]
  )

  const buildRowKeys = (rowIdx: number): Record<string, CellValue> => {
    const keys: Record<string, CellValue> = {}
    if (!data) return keys
    const row = data.rows[rowIdx]
    const colsToUse = pkCols.length > 0 ? pkCols : data.columns.map((c) => c.name)
    colsToUse.forEach((cn) => {
      const ci = data.columns.findIndex((c) => c.name === cn)
      if (ci >= 0) keys[cn] = row[ci] ?? null
    })
    return keys
  }

  const changeCount =
    Object.values(pendingUpdates).reduce((s, o) => s + Object.keys(o).length, 0) +
    pendingDeletes.size +
    pendingInserts.length

  const buildChangesPayload = () => {
    const updates = Object.entries(pendingUpdates)
      .filter(([idx]) => !pendingDeletes.has(Number(idx)))
      .map(([idx, values]) => ({
        keys: buildRowKeys(Number(idx)),
        values,
      }))
    const deletes = Array.from(pendingDeletes).map((idx) => buildRowKeys(idx))
    return {
      connectionId: connection.id,
      database,
      schema,
      table,
      inserts: pendingInserts,
      updates,
      deletes,
    }
  }

  // Kaydetmeden önce: hangi satır, hangi sütun yazılamaz
  const findProblems = () => {
    const rows = [
      ...Object.entries(pendingUpdates)
        .filter(([idx]) => !pendingDeletes.has(Number(idx)))
        .map(([idx, values]) => ({ label: L('Satır {0}', (page - 1) * pageSize + Number(idx) + 1), values })),
      ...pendingInserts.map((values, i) => ({ label: L('Yeni satır {0}', i + 1), values })),
    ]
    return rows.flatMap(({ label, values }) =>
      Object.entries(values).flatMap(([name, v]) => {
        const col = structure?.columns.find((c) => c.name === name)
        const problem = col && valueProblem(col, v)
        return problem ? [`${label}, ${name} (${col.dataType}): ${problem}`] : []
      })
    )
  }

  const handleSaveChanges = async (previewOnly = false) => {
    if (changeCount === 0) return
    const problems = findProblems()
    if (problems.length > 0) {
      const text = problems.slice(0, 5).join('\n') + (problems.length > 5 ? L('\n… ve {0} hata daha', problems.length - 5) : '')
      setSaveError(text)
      onToast('error', L('Değişiklikler kaydedilemedi'), problems[0])
      return
    }
    setSaveError(null)
    setSaving(true)
    try {
      const payload = buildChangesPayload()
      const res = await rpc<DataChangesResult>('table.applyChanges', {
        ...payload,
        previewOnly,
      })
      if (previewOnly) {
        setPreviewSql(res.previewSql ?? '')
        return
      }
      if (!res.ok) {
        setSaveError(res.error ?? L('Bilinmeyen hata'))
        onToast('error', L('Değişiklikler kaydedilemedi'), res.error ?? undefined)
      } else {
        onToast(
          'success',
          L('Değişiklikler kaydedildi'),
          // res.inserted vb. trigger'ların yazdığı satırları da sayar; kullanıcıya gönderilen satır sayısı gösterilir
          L('{0} eklendi, {1} güncellendi, {2} silindi ({3})', payload.inserts.length, payload.updates.length, payload.deletes.length, formatSeconds(res.elapsedMs))
        )
        await loadData()
      }
    } catch (e) {
      setSaveError((e as Error).message)
      onToast('error', L('Kayıt hatası'), (e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const stopLoading = () => {
    const requestId = requestRef.current
    if (!requestId) return
    requestRef.current = null
    setLoading(false)
    void rpc('query.cancel', { requestId }).catch(() => {})
    onToast('info', L('Sorgu durduruldu'))
  }

  // Ctrl+S: görünen tablo sekmesindeki bekleyen değişiklikleri kaydet
  const rootRef = useRef<HTMLDivElement>(null)
  const saveRef = useRef(() => {})
  saveRef.current = () => {
    if (!saving) void handleSaveChanges(false)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const save = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's'
      if (!save || e.repeat || !rootRef.current?.offsetParent) return
      e.preventDefault()
      // Açık hücre düzenlemesi varsa önce onu tamamla
      ;(document.activeElement as HTMLElement | null)?.blur()
      setTimeout(() => saveRef.current(), 0)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const discardChanges = () => {
    setPendingUpdates({})
    setPendingDeletes(new Set())
    setPendingInserts([])
  }

  // Esc: "Geri Al". Önce açık pencere / menü / seçim / hücre düzenlemesi Esc'i kullanır.
  const escRef = useRef({ changeCount, previewSql, showExport })
  escRef.current = { changeCount, previewSql, showExport }

  useEffect(() => {
    let blocked = false
    // Yakalama aşaması: pencereler kapanmadan önce ne açık olduğuna bak
    const before = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const { previewSql, showExport } = escRef.current
      const target = e.target as HTMLElement
      blocked =
        e.repeat ||
        previewSql !== null ||
        showExport ||
        Boolean(target.closest?.('input, textarea, select, .cm-content')) ||
        Boolean(document.querySelector('.fixed.inset-0'))
      if (rootRef.current?.offsetParent) {
        setConfirmAction(null)
        setPreviewSql(null)
        setShowExport(false)
      }
    }
    const after = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || blocked || e.defaultPrevented) return
      if (!rootRef.current?.offsetParent || escRef.current.changeCount === 0) return
      discardChanges()
      onToast('info', L('Bekleyen değişiklikler geri alındı'))
    }
    window.addEventListener('keydown', before, true)
    window.addEventListener('keydown', after)
    return () => {
      window.removeEventListener('keydown', before, true)
      window.removeEventListener('keydown', after)
    }
  }, [onToast])

  const filterColumns = useMemo<FilterColumnMeta[]>(() => {
    if (structure?.columns?.length) {
      return structure.columns.map((c) => ({ name: c.name, dataType: c.dataType }))
    }
    return (data?.columns ?? []).map((c) => ({
      name: c.name,
      dataType: c.dataType,
      isNumeric: c.isNumeric,
      isBoolean: c.isBoolean,
    }))
  }, [structure, data])

  const applyFilterAndSort = () => {
    const nextWhere = rawFilterMode
      ? filterDraft.trim()
      : buildWhereFromRules(filterRules, filterColumns, connection.engine)
    const nextSorts = sortRules
      .filter((s) => s.enabled && s.column)
      .map((s) => ({ column: s.column, dir: s.dir }))

    setAppliedFilter(nextWhere)
    setAppliedSorts(nextSorts)
    if (nextSorts.length > 0) {
      setOrderBy(nextSorts[0].column)
      setOrderDir(nextSorts[0].dir)
    } else {
      setOrderBy(null)
      setOrderDir('ASC')
    }
    setPage(1)
  }

  const clearFilterAndSort = () => {
    setFilterRules([])
    setSortRules([])
    setFilterDraft('')
    setRawFilterMode(false)
    setAppliedFilter('')
    setAppliedSorts([])
    setOrderBy(null)
    setOrderDir('ASC')
    setPage(1)
  }

  const handleSort = (colName: string) => {
    let nextDir: 'ASC' | 'DESC' | null = 'ASC'
    if (orderBy === colName) {
      if (orderDir === 'ASC') nextDir = 'DESC'
      else nextDir = null
    }
    if (nextDir === null) {
      setOrderBy(null)
      setOrderDir('ASC')
      setSortRules([])
      setAppliedSorts([])
    } else {
      setOrderBy(colName)
      setOrderDir(nextDir)
      const single: SortRule = { id: `hdr_${colName}`, enabled: true, column: colName, dir: nextDir }
      setSortRules([single])
      setAppliedSorts([{ column: colName, dir: nextDir }])
    }
    setPage(1)
  }

  // Hücre menüsündeki filtre mevcut koşulların üstüne eklenir ve hemen uygulanır
  const filterByValue = (column: ResultColumn, value: CellValue, exclude: boolean) => {
    const rule: FilterRule = {
      id: `cell_${Date.now()}`,
      enabled: true,
      logic: 'AND',
      column: column.name,
      op: value === null ? (exclude ? 'is_not_null' : 'is_null') : exclude ? '!=' : '=',
      value: value === null ? '' : String(value),
      value2: '',
    }
    // VEYA'lı kurallara eklemek anlamı değiştirirdi: o durumda koşul metin olarak parantezlenir
    const simple = (!rawFilterMode || parseWhere(filterDraft, filterColumns, connection.engine) !== null) && !filterRules.some((r) => r.enabled && r.logic === 'OR')
    if (simple) {
      const next = [...filterRules, rule]
      setFilterRules(next)
      setRawFilterMode(false)
      setAppliedFilter(buildWhereFromRules(next, filterColumns, connection.engine))
    } else {
      const condition = buildWhereFromRules([rule], filterColumns, connection.engine)
      const current = (rawFilterMode ? filterDraft : buildWhereFromRules(filterRules, filterColumns, connection.engine)).trim()
      const combined = !current ? condition : connection.engine === 'mongodb' ? `{"$and":[${current},${condition}]}` : `(${current}) AND ${condition}`
      setRawFilterMode(true)
      setFilterDraft(combined)
      setAppliedFilter(combined)
    }
    setFilterPanelOpen(true)
    setPage(1)
  }

  const handleRevertCell = (rowIdx: number, colName: string) => {
    setPendingUpdates((prev) => {
      const rowObj = prev[rowIdx]
      if (!rowObj || !(colName in rowObj)) return prev
      const copy = { ...prev }
      const nextRow = { ...rowObj }
      delete nextRow[colName]
      if (Object.keys(nextRow).length === 0) delete copy[rowIdx]
      else copy[rowIdx] = nextRow
      return copy
    })
    onToast('info', L('Hücre eski değerine geri alındı'))
  }

  const handleRevertInsertCell = (insertIdx: number, colName: string) => {
    setPendingInserts((prev) =>
      prev.map((row, i) => {
        if (i !== insertIdx || !(colName in row)) return row
        const next = { ...row }
        delete next[colName]
        return next
      })
    )
  }

  const handleEditCell = (rowIdx: number, colName: string, value: CellValue) => {
    if (!data) return
    const ci = data.columns.findIndex((c) => c.name === colName)
    const orig = ci >= 0 ? data.rows[rowIdx]?.[ci] ?? null : null
    setPendingUpdates((prev) => {
      const copy = { ...prev }
      const rowObj = { ...(copy[rowIdx] ?? {}) }
      if (orig === value) delete rowObj[colName]
      else rowObj[colName] = value
      if (Object.keys(rowObj).length === 0) delete copy[rowIdx]
      else copy[rowIdx] = rowObj
      return copy
    })
  }

  // Excel'e "tüm tablo": ekrandaki filtre ve sıralamayla tek sorgu
  const loadAllRows = async () => {
    const q = (name: string) => quoteIdent(name, connection.engine)
    const sorts = appliedSorts.length > 0 ? appliedSorts : orderBy ? [{ column: orderBy, dir: orderDir }] : []
    const sql = connection.engine === 'mongodb' ? mongoFind(table, appliedFilter, sorts, 0, 1_048_575) :
      `SELECT * FROM ${q(schema)}.${q(table)}` +
      (appliedFilter ? `\nWHERE ${appliedFilter}` : '') +
      (sorts.length ? `\nORDER BY ${sorts.map((s) => `${q(s.column)} ${s.dir}`).join(', ')}` : '')
    const res = await rpc<QueryResult>('query.execute', {
      connectionId: connection.id,
      database,
      sql,
      maxRows: 1_048_575,
      fullValues: true,
      requestId: `xl_${Date.now()}`,
    })
    if (!res.ok) throw new Error(res.error || L('Sorgu başarısız'))
    if (res.truncated) throw new Error(L('Sonuç kesildi; tüm kayıtlar alınamadı. Filtre uygulayıp tekrar deneyin.'))
    return res
  }

  // İçe aktarma bu tabloya yazdıysa ve bekleyen değişiklik yoksa yenile
  useEffect(() => {
    const onImported = (e: Event) => {
      const d = (e as CustomEvent).detail
      if (d.connectionId === connection.id && d.database === database && d.schema === schema && d.table === table && escRef.current.changeCount === 0) {
        void loadData()
      }
    }
    window.addEventListener('dbz:imported', onImported)
    return () => window.removeEventListener('dbz:imported', onImported)
  }, [connection.id, database, schema, table, loadData])

  const handleExport = async (kind: 'csv' | 'json' | 'sql') => {
    if (!data || data.columns.length === 0) return
    setShowExport(false)
    const content =
      kind === 'csv'
        ? toCsv(data.columns, data.rows)
        : kind === 'json'
        ? toJson(data.columns, data.rows)
        : toInsertSql(connection.engine, schema, table, data.columns, data.rows)
    const filter =
      kind === 'csv'
        ? L('CSV Dosyası (*.csv)|*.csv')
        : kind === 'json'
        ? L('JSON Dosyası (*.json)|*.json')
        : L('SQL Dosyası (*.sql)|*.sql')
    const res = await rpc<{ ok: boolean }>('file.save', {
      filename: `${table}.${kind}`,
      content,
      filter,
    })
    if (res.ok) onToast('success', L('{0}.{1} kaydedildi', table, kind))
  }

  const totalPages = data?.totalCount ? Math.max(1, Math.ceil(data.totalCount / pageSize)) : null

  // Yenileme ve sayfa değiştirme bekleyen değişiklikleri siler: önce sor
  const guard = (run: () => void) => {
    if (changeCount === 0) run()
    else setConfirmAction({ run })
  }

  // F5 ve Yenile düğmeleri: görünen alt sekmeyi yeniler
  const refresh = () => {
    if (subTab === 'data') guard(() => void loadData())
    else void loadStructure()
  }
  const refreshRef = useRef(refresh)
  refreshRef.current = () => {
    if (!loading && !loadingStruct && !saving) refresh()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'F5' || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return
      if (!rootRef.current?.offsetParent) return
      e.preventDefault()
      // Üstte pencere açıkken arkadaki tablo yenilenmez
      if (e.repeat || document.querySelector('.fixed.inset-0')) return
      // Açık hücre düzenlemesi önce tamamlanır ki yazılan değer sorulmadan silinmesin
      const active = document.activeElement as HTMLElement | null
      if (active?.closest('[data-cell]')) active.blur()
      setTimeout(() => refreshRef.current(), 0)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  // Kayıtlar: önce sayfadaki satırlar, sonra eklenecek yeni satırlar
  const rowCount = data?.rows.length ?? 0
  const recordCount = rowCount + pendingInserts.length
  const formAt = Math.min(formIndex, Math.max(0, recordCount - 1))
  const currentRecord: { row: number; isInsert: boolean } | null =
    view === 'form'
      ? recordCount === 0
        ? null
        : formAt < rowCount
        ? { row: formAt, isInsert: false }
        : { row: formAt - rowCount, isInsert: true }
      : selectedRow && selectedRow.row < (selectedRow.isInsert ? pendingInserts.length : rowCount)
      ? selectedRow
      : null

  const addRecord = () => {
    if (view === 'form') {
      setPendingInserts((prev) => [...prev, {}])
      setFormIndex(recordCount)
    } else addNewRow()
  }

  const deleteRecord = () => {
    if (view === 'grid' && selectedRows.length > 1) {
      deleteRows(
        selectedRows,
        pendingDeletes,
        (row) =>
          setPendingDeletes((prev) => {
            const next = new Set(prev)
            if (!next.delete(row)) next.add(row)
            return next
          }),
        (index) => setPendingInserts((prev) => prev.filter((_, i) => i !== index))
      )
      return
    }
    if (!currentRecord) return
    const { row, isInsert } = currentRecord
    if (isInsert) {
      setPendingInserts((prev) => prev.filter((_, i) => i !== row))
      setSelectedRow(null)
    } else {
      setPendingDeletes((prev) => {
        const next = new Set(prev)
        if (next.has(row)) next.delete(row)
        else next.add(row)
        return next
      })
    }
  }

  const switchView = (next: 'grid' | 'form') => {
    if (next === 'form' && view === 'grid' && currentRecord) {
      setFormIndex(currentRecord.isInsert ? rowCount + currentRecord.row : currentRecord.row)
    }
    setView(next)
  }

  // Oklar: tablo görünümünde sayfa, form görünümünde kayıt değiştirir
  const lastPageReached = totalPages ? page >= totalPages : rowCount < pageSize
  const nav =
    view === 'form'
      ? {
          first: { title: L('İlk kayıt'), disabled: formAt <= 0, run: () => setFormIndex(0) },
          prev: { title: L('Önceki kayıt'), disabled: formAt <= 0, run: () => setFormIndex(formAt - 1) },
          next: { title: L('Sonraki kayıt'), disabled: formAt >= recordCount - 1, run: () => setFormIndex(formAt + 1) },
          last: { title: L('Son kayıt'), disabled: formAt >= recordCount - 1, run: () => setFormIndex(recordCount - 1) },
        }
      : {
          first: { title: L('İlk sayfa'), disabled: page <= 1, run: () => guard(() => setPage(1)) },
          prev: { title: L('Önceki sayfa'), disabled: page <= 1, run: () => guard(() => setPage(page - 1)) },
          next: { title: L('Sonraki sayfa'), disabled: lastPageReached, run: () => guard(() => setPage(page + 1)) },
          last: { title: L('Son sayfa'), disabled: !totalPages || page >= totalPages, run: () => totalPages && guard(() => setPage(totalPages)) },
        }

  const recordText = !currentRecord
    ? L('{0} kayıt (sayfa {1})', rowCount.toLocaleString(locale), loaded?.page ?? page)
    : currentRecord.isInsert
    ? L('Yeni satır {0}', currentRecord.row + 1)
    : L('Kayıt {0} / {1} (sayfa {2})', currentRecord.row + 1, rowCount, loaded?.page ?? page)

  const formRecord =
    view !== 'form' || !data || !currentRecord
      ? null
      : currentRecord.isInsert
      ? pendingInserts[currentRecord.row] ?? {}
      : {
          ...Object.fromEntries(data.columns.map((c, i) => [c.name, data.rows[currentRecord.row]?.[i] ?? null])),
          ...pendingUpdates[currentRecord.row],
        }

  return (
    <div ref={rootRef} className="flex flex-col w-full h-full overflow-hidden" style={{ background: 'var(--bg-surface)' }} data-pending-changes={changeCount || undefined}>
      {/* Table Top Header */}
      <div
        className="flex items-center justify-between gap-2 px-3 py-1.5 border-b shrink-0"
        style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-1 min-w-0 overflow-hidden">
          <TabPill active={subTab === 'data'} onClick={() => setSubTab('data')} icon={<Table2 size={13} />} label={L('Veri')} />
          <TabPill active={subTab === 'structure'} onClick={() => setSubTab('structure')} icon={<Layers size={13} />} label={L('Yapı')} />
          <TabPill active={subTab === 'ddl'} onClick={() => setSubTab('ddl')} icon={<Code2 size={13} />} label="DDL" />
          <div className="h-4 w-px mx-1.5 shrink-0" style={{ background: 'var(--border)' }} />
          <span className="text-[11.5px] font-mono-sql truncate" style={{ color: 'var(--text-muted)' }}>
            {schema}.<span className="font-semibold" style={{ color: 'var(--text)' }}>{table}</span>
          </span>
          {structure?.totalSizeBytes != null && (
            <span
              className="hidden md:inline-block px-1.5 py-0.5 rounded-md text-[10.5px] tabular-nums ml-1 shrink-0"
              style={{ background: 'var(--bg-hover)', color: 'var(--text-muted)' }}
            >
              {formatBytes(structure.totalSizeBytes)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setShowExport(!showExport)
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Download size={12.5} /> {L('Dışa Aktar')}
            </button>
            {showExport && (
              <div
                className="absolute right-0 top-full mt-1 w-44 rounded-xl p-1 z-40 animate-pop"
                style={{ background: 'var(--bg-elevated)', boxShadow: 'var(--shadow-md)' }}
                onClick={(e) => e.stopPropagation()}
              >
                <button type="button" onClick={() => { setShowExport(false); setShowExcel(true) }} className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)]">{L('Excel\'e aktar (.xlsx)…')}</button>
                <button type="button" onClick={() => handleExport('csv')} className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)]">{L('CSV olarak kaydet')}</button>
                <button type="button" onClick={() => handleExport('json')} className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)]">{L('JSON olarak kaydet')}</button>
                <button type="button" hidden={connection.engine === 'mongodb'} onClick={() => handleExport('sql')} className="w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)]">{L('INSERT SQL kaydet')}</button>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={refresh}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-secondary)' }}
            title={L('Yenile (F5)')}
          >
            <RefreshCw size={13.5} className={loading || loadingStruct ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* Sub-Tab: DATA */}
      {subTab === 'data' && (
        <>
          {/* Navicat-style Filter & Sort Builder Panel */}
          <FilterSortPanel
            open={filterPanelOpen}
            onToggleOpen={() => setFilterPanelOpen((v) => !v)}
            rawMode={rawFilterMode}
            onRawModeChange={setRawFilterMode}
            engine={connection.engine}
            columns={filterColumns}
            filters={filterRules}
            onFiltersChange={setFilterRules}
            sorts={sortRules}
            onSortsChange={setSortRules}
            rawFilter={filterDraft}
            onRawFilterChange={setFilterDraft}
            onApply={() => guard(applyFilterAndSort)}
            onClearAll={() => guard(clearFilterAndSort)}
          />

          {/* Quick Search Bar */}
          <div
            className="flex items-center justify-end gap-2 px-3 py-1 border-b shrink-0"
            style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border)' }}
          >
            <button
              type="button"
              onClick={() => setFindTrigger((n) => n + 1)}
              className="px-2.5 py-1 rounded-lg text-[11.5px] font-medium hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
              title="Ctrl+H"
            >
              {L('Bul / Değiştir')}
            </button>
            <div className="relative">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-dim)' }} />
              <input
                value={quickSearch}
                onChange={(e) => setQuickSearch(e.target.value)}
                placeholder={L('Yüklenen sayfada hızlı ara...')}
                className="pl-7 pr-2.5 py-1 w-[210px] rounded-lg text-[11.5px] outline-none border focus:border-[var(--accent)]"
                style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
              />
            </div>
          </div>

          {/* Staged Changes Banner */}
          {changeCount > 0 && (
            <div
              className="flex items-center justify-between px-3 py-1.5 border-b animate-pop shrink-0"
              style={{ background: 'rgba(245, 158, 11, 0.12)', borderColor: 'rgba(245, 158, 11, 0.25)' }}
            >
              <span className="text-[12px] font-medium" style={{ color: 'var(--warn)' }}>
                {changeCount} {L('kaydedilmemiş değişiklik bekliyor')}
                {pkCols.length === 0 && L(' • (Primary key olmadığı için tüm sütunlar eşleştirilecek)')}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handleSaveChanges(true)}
                  className="px-2.5 py-1 rounded-lg text-[11.5px] font-medium hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text)' }}
                >
                  {L('SQL Önizle')}
                </button>
                <button
                  type="button"
                  onClick={discardChanges}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium hover:bg-[var(--bg-hover)]"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <RotateCcw size={12} /> {L('Geri Al')}
                  <span className="text-[10px] opacity-70 font-mono-sql">Esc</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSaveChanges(false)}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-lg text-[11.5px] font-semibold text-white"
                  style={{ background: 'var(--ok-solid, var(--ok))' }}
                >
                  {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />} {L('Kaydet')}
                  <span className="text-[10px] opacity-80 font-mono-sql">Ctrl+S</span>
                </button>
              </div>
            </div>
          )}

          {/* Son kayıt hatası: bildirim kaybolduktan sonra da okunabilsin */}
          {saveError && changeCount > 0 && (
            <div
              className="flex items-start justify-between gap-3 px-3 py-1.5 border-b shrink-0 text-[12px] select-text"
              style={{ background: 'var(--err-soft)', color: 'var(--err)', borderColor: 'rgba(239,68,68,0.3)' }}
            >
              <span className="whitespace-pre-line break-words min-w-0">{saveError}</span>
              <button type="button" onClick={() => setSaveError(null)} className="shrink-0 p-0.5" title={L('Kapat')}>
                <X size={13} />
              </button>
            </div>
          )}

          {/* Main Grid */}
          <div className="flex-1 overflow-hidden relative">
            {view === 'form' && data?.ok && (
              <div className="absolute inset-0 z-10" style={{ background: 'var(--bg-surface)' }}>
                <RecordForm
                  columns={data.columns}
                  meta={structure?.columns}
                  record={formRecord}
                  recordKey={`${loaded?.time}:${currentRecord?.isInsert}:${currentRecord?.row}`}
                  changed={(name) =>
                    Boolean(currentRecord && name in ((currentRecord.isInsert ? pendingInserts : pendingUpdates)[currentRecord.row] ?? {}))
                  }
                  readOnly={!editable}
                  deleted={Boolean(currentRecord && !currentRecord.isInsert && pendingDeletes.has(currentRecord.row))}
                  onChange={(name, value) => {
                    if (!currentRecord) return
                    if (currentRecord.isInsert)
                      setPendingInserts((prev) => prev.map((r, i) => (i === currentRecord.row ? { ...r, [name]: value } : r)))
                    else handleEditCell(currentRecord.row, name, value)
                  }}
                />
              </div>
            )}
            {loading && !data ? (
              <div className="flex items-center justify-center h-full gap-2" style={{ color: 'var(--text-muted)' }}>
                <Loader2 size={18} className="animate-spin" /> {L('Veriler yükleniyor…')}
              </div>
            ) : data && !data.ok ? (
              <div className="p-6">
                <div className="p-4 rounded-xl border text-[12.5px] font-mono-sql" style={{ background: 'var(--err-soft)', borderColor: 'rgba(239,68,68,0.3)', color: 'var(--err)' }}>
                  <div className="font-sans font-semibold mb-1 flex items-center gap-1.5">
                    <AlertTriangle size={15} /> {L('Veri yüklenemedi')}
                  </div>
                  {data.error}
                </div>
              </div>
            ) : data ? (
              <div className={view === 'form' ? 'h-full invisible' : 'h-full'}>
                <DataGrid
                  columns={data.columns}
                  rows={data.rows}
                  tableColumnsMeta={structure?.columns}
                  engine={connection.engine}
                  schema={schema}
                  table={table}
                  editable={editable}
                  orderBy={orderBy}
                  orderDir={orderDir}
                  onSort={(column) => guard(() => handleSort(column))}
                  layoutKey={`${connection.id}:${database}.${schema}.${table}`}
                  onFilterValue={(column, value, exclude) => guard(() => filterByValue(column, value, exclude))}
                  lookup={lookup}
                  findTrigger={findTrigger}
                  pendingUpdates={pendingUpdates}
                  pendingDeletes={pendingDeletes}
                  pendingInserts={pendingInserts}
                  onSelectedRowsChange={setSelectedRows}
                  onEditCell={handleEditCell}
                  onEditInsertCell={(iIdx, colName, val) =>
                    setPendingInserts((prev) =>
                      prev.map((row, i) => (i === iIdx ? { ...row, [colName]: val } : row))
                    )
                  }
                  onAppendRows={(added) => setPendingInserts((prev) => [...prev, ...added])}
                  onRevertCell={handleRevertCell}
                  onRevertInsertCell={handleRevertInsertCell}
                  onSelectedRowChange={setSelectedRow}
                  focusNewRowTrigger={focusNewRowTrigger}
                  onToggleDeleteRow={(rIdx) =>
                    setPendingDeletes((prev) => {
                      const next = new Set(prev)
                      if (next.has(rIdx)) next.delete(rIdx)
                      else next.add(rIdx)
                      return next
                    })
                  }
                  onDeleteInsertRow={(iIdx) =>
                    setPendingInserts((prev) => prev.filter((_, i) => i !== iIdx))
                  }
                  searchQuery={quickSearch}
                  rowOffset={(page - 1) * pageSize}
                  onCopyToast={(m) => onToast('success', m)}
                />
              </div>
            ) : null}
            {loading && data && <div className="absolute top-0 left-0 right-0 h-[2px] loading-bar" />}
          </div>

          <RecordBar
            editable={editable}
            loading={loading}
            dirty={changeCount > 0}
            canDelete={currentRecord !== null || (view === 'grid' && selectedRows.length > 1)}
            onAdd={addRecord}
            onDelete={deleteRecord}
            onSave={() => {
              ;(document.activeElement as HTMLElement | null)?.blur()
              setTimeout(() => saveRef.current(), 0)
            }}
            onDiscard={() => {
              ;(document.activeElement as HTMLElement | null)?.blur()
              setTimeout(discardChanges, 0)
            }}
            onRefresh={refresh}
            onStop={stopLoading}
            {...nav}
            page={page}
            totalPages={totalPages}
            onPage={(n) => guard(() => setPage(n))}
            pageSize={pageSize}
            onPageSize={(n) =>
              guard(() => {
                setPageSize(n)
                setPage(1)
              })
            }
            view={view}
            onView={switchView}
            sql={loaded?.sql ?? ''}
            recordText={recordText}
            countText={data?.totalCount != null ? L('Toplam {0} satır', data.totalCount.toLocaleString(locale)) : ''}
            refreshedText={loaded ? L('Son yenileme {0} ({1})', loaded.time, formatSeconds(data?.elapsedMs ?? 0)) : ''}
          />
        </>
      )}

      {/* Sub-Tab: STRUCTURE */}
      {subTab === 'structure' && (
        <div className="flex-1 overflow-auto p-5 space-y-6">
          {loadingStruct && !structure ? (
            <div className="flex items-center justify-center h-40 gap-2" style={{ color: 'var(--text-muted)' }}>
              <Loader2 size={18} className="animate-spin" /> {L('Yapı yükleniyor…')}
            </div>
          ) : structure ? (
            <>
              {/* Summary Stat Cards */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <StatCard label={L('Tahmini Satır')} value={formatNumber(structure.rowCount)} />
                <StatCard label={L('Toplam Boyut')} value={formatBytes(structure.totalSizeBytes)} />
                <StatCard label={L('Sütun Sayısı')} value={String(structure.columns.length)} />
                <StatCard label={L('İndeks / FK')} value={`${structure.indexes.length} / ${structure.foreignKeys.length}`} />
              </div>

              {/* Columns Table */}
              <SectionCard title={L('Sütunlar')} count={structure.columns.length}>
                <table className="w-full text-left border-collapse text-[12px]">
                  <thead>
                    <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                      <th className="py-2 px-3 w-10">#</th>
                      <th className="py-2 px-3">{L('Ad')}</th>
                      <th className="py-2 px-3">{L('Veri Tipi')}</th>
                      <th className="py-2 px-3 w-24">Nullable</th>
                      <th className="py-2 px-3">{L('Varsayılan')}</th>
                      <th className="py-2 px-3">{L('Kısıt / İlişki')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {structure.columns.map((c) => (
                      <tr key={c.name} className="border-b last:border-b-0 hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border)' }}>
                        <td className="py-2 px-3 tabular-nums" style={{ color: 'var(--text-dim)' }}>{c.ordinal}</td>
                        <td className="py-2 px-3 font-mono-sql font-semibold">{c.name}</td>
                        <td className="py-2 px-3 font-mono-sql" style={{ color: 'var(--val-number)' }}>{c.dataType}</td>
                        <td className="py-2 px-3">
                          <span className="px-1.5 py-0.5 rounded text-[10.5px] font-semibold" style={{ background: c.isNullable ? 'var(--bg-hover)' : 'var(--warn-soft)', color: c.isNullable ? 'var(--text-muted)' : 'var(--warn)' }}>
                            {c.isNullable ? 'NULL' : 'NOT NULL'}
                          </span>
                        </td>
                        <td className="py-2 px-3 font-mono-sql text-[11.5px]" style={{ color: 'var(--text-secondary)' }}>{c.defaultValue ?? '—'}</td>
                        <td className="py-2 px-3">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {c.isPrimaryKey && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}>
                                <KeyRound size={10} /> PK
                              </span>
                            )}
                            {c.isIdentity && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                                AUTO
                              </span>
                            )}
                            {c.isForeignKey && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono-sql" style={{ background: 'var(--pg-soft)', color: 'var(--pg)' }}>
                                <Link2 size={10} /> {c.foreignTable}.{c.foreignColumn}
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </SectionCard>

              <KeyEditor
                connection={connection}
                database={database}
                structure={structure}
                editable={objectKind === 'table' && fullTools(connection.engine)}
                onChanged={loadStructure}
                onToast={onToast}
              />
            </>
          ) : null}
        </div>
      )}

      {/* Sub-Tab: DDL */}
      {subTab === 'ddl' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="flex items-center justify-end gap-2 px-3 py-2 border-b" style={{ borderColor: 'var(--border)', background: 'var(--bg-chrome)' }}>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(structure?.ddl ?? '')
                onToast('success', L('DDL panoya kopyalandı'))
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Copy size={13} /> {L('Kopyala')}
            </button>
            <button
              type="button"
              onClick={() => onOpenQueryWithSql(structure?.ddl ?? '', `${table} DDL`)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold text-white"
              style={{ background: 'var(--accent-solid)' }}
            >
              <Code2 size={13} /> {L('Editörde Aç')}
            </button>
          </div>
          <div className="flex-1 overflow-hidden">
            <SqlEditor value={structure?.ddl ?? L('-- DDL yükleniyor...')} engine={connection.engine} theme={theme} readOnly />
          </div>
        </div>
      )}

      {confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.72)' }} onClick={() => setConfirmAction(null)}>
          <div className="w-full max-w-[380px] rounded-2xl p-4 animate-pop" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }} onClick={(e) => e.stopPropagation()}>
            <div className="font-semibold text-[14px] mb-1">{L('Emin misin?')}</div>
            <div className="text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>{changeCount} {L('kaydedilmemiş değişiklik silinecek.')}</div>
            <div className="flex justify-end gap-2 mt-4">
              <button type="button" onClick={() => setConfirmAction(null)} className="px-3.5 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)]">{L('Vazgeç')}</button>
              <button
                type="button"
                onClick={() => {
                  setConfirmAction(null)
                  discardChanges()
                  confirmAction.run()
                }}
                className="px-4 py-1.5 rounded-lg text-[12px] font-semibold text-white"
                style={{ background: 'var(--err)' }}
              >
                {L('Devam et')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SQL Preview Modal */}
      {showExcel && data && (
        <ExcelExportModal name={table} page={data} loadAll={loadAllRows} onClose={() => setShowExcel(false)} onToast={onToast} />
      )}

      {previewSql !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.72)', backdropFilter: 'blur(6px)' }} onClick={() => setPreviewSql(null)}>
          <div className="w-full max-w-[640px] rounded-2xl overflow-hidden animate-pop" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }} onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: 'var(--border)' }}>
              <span className="font-semibold text-[14px]">{L('Uygulanacak SQL Önizlemesi')}</span>
              <button type="button" onClick={() => setPreviewSql(null)} className="p-1 rounded-lg hover:bg-[var(--bg-hover)]"><X size={15} /></button>
            </div>
            <div className="h-[280px]"><SqlEditor value={previewSql} engine={connection.engine} theme={theme} readOnly /></div>
            <div className="flex justify-end gap-2 px-4 py-3 border-t" style={{ borderColor: 'var(--border)' }}>
              <button type="button" onClick={() => setPreviewSql(null)} className="px-3.5 py-1.5 rounded-lg text-[12px] hover:bg-[var(--bg-hover)]">{L('Kapat')}</button>
              <button
                type="button"
                onClick={() => {
                  setPreviewSql(null)
                  handleSaveChanges(false)
                }}
                className="px-4 py-1.5 rounded-lg text-[12px] font-semibold text-white"
                style={{ background: 'var(--ok-solid, var(--ok))' }}
              >
                {L('Şimdi Uygula')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function TabPill({ active, onClick, icon, label }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[12px] font-medium transition-colors"
      style={{ background: active ? 'var(--bg-active)' : 'transparent', color: active ? 'var(--accent)' : 'var(--text-secondary)' }}
    >
      {icon} {label}
    </button>
  )
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border p-3.5" style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)' }}>
      <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>{label}</div>
      <div className="text-[20px] font-semibold tabular-nums mt-0.5">{value}</div>
    </div>
  )
}

function SectionCard({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border overflow-hidden" style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)' }}>
      <div className="flex items-center justify-between px-3.5 py-2.5 border-b" style={{ borderColor: 'var(--border)', background: 'var(--bg-sidebar)' }}>
        <span className="text-[12.5px] font-semibold">{title}</span>
        <span className="text-[11px] px-2 py-0.5 rounded-full tabular-nums" style={{ background: 'var(--bg-hover)', color: 'var(--text-muted)' }}>{count}</span>
      </div>
      <div className="overflow-x-auto">{children}</div>
    </div>
  )
}
