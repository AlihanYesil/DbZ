import React, { useMemo, useRef, useState, useEffect } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Copy,
  Eye,
  KeyRound,
  Plus,
  RotateCcw,
  Trash2,
  X,
  Check,
  Code2,
  Pencil,
  EyeOff,
  Filter,
  Pin,
  PinOff,
  Search,
} from 'lucide-react'
import { CellValue, ColumnInfo, DbEngine, ResultColumn } from '../types/db'
import { quoteIdent, tryFormatJson } from '../lib/utils'
import { toInList } from '../lib/sqlList'
import { coerceDraft, normalizeNumber } from '../lib/values'
import { readClipboard, rememberCopy } from '../lib/gridClipboard'
import { arrange, EMPTY_LAYOUT, GridLayout, isDefault, moveColumn } from '../lib/gridLayout'
import { matches, replaceText } from '../lib/findReplace'
import { valueProblem } from '../lib/values'
import { DatePick, FindBar, FindState, isDateType, Lookup, LookupList } from './GridExtras'
import { L } from '../i18n'

interface DataGridProps {
  columns: ResultColumn[]
  rows: CellValue[][]
  tableColumnsMeta?: ColumnInfo[]
  engine: DbEngine
  schema?: string
  table?: string
  editable?: boolean
  orderBy?: string | null
  orderDir?: 'ASC' | 'DESC'
  onSort?: (colName: string) => void
  pendingUpdates?: Record<number, Record<string, CellValue>>
  pendingDeletes?: Set<number>
  pendingInserts?: Array<Record<string, CellValue>>
  onEditCell?: (rowIdx: number, colName: string, value: CellValue) => void
  onEditInsertCell?: (insertIdx: number, colName: string, value: CellValue) => void
  onRevertCell?: (rowIdx: number, colName: string) => void
  onRevertInsertCell?: (insertIdx: number, colName: string) => void
  onToggleDeleteRow?: (rowIdx: number) => void
  onDeleteInsertRow?: (insertIdx: number) => void
  onSelectedRowChange?: (sel: { row: number; isInsert: boolean } | null) => void
  onSelectedRowsChange?: (rows: RowRef[]) => void
  focusNewRowTrigger?: number
  onAddRow?: () => void
  onCopyToast?: (msg: string) => void
  onAppendRows?: (rows: Array<Record<string, CellValue>>) => void
  searchQuery?: string
  rowOffset?: number
  /** verilirse sütun düzeni bu anahtarla saklanır */
  layoutKey?: string
  /** hücre menüsünden "bu değere göre filtrele" */
  onFilterValue?: (column: ResultColumn, value: CellValue, exclude: boolean) => void
  lookup?: Lookup
  /** her artışta bul / değiştir kutusu açılır */
  findTrigger?: number
}

interface ColumnTools {
  frozen: number
  hidden: number
  custom: boolean
  hide: (names: string[]) => void
  freeze: (names: string[]) => void
  move: (from: string, to: string) => void
  showAll: () => void
  reset: () => void
}

export type RowRef = { row: number; isInsert: boolean }

/** Seçili satırları toplu siler: hepsi zaten işaretliyse işaretleri kaldırır. Yeni satırlar doğrudan kalkar. */
export function deleteRows(list: RowRef[], marked: Set<number>, toggle: (row: number) => void, removeInsert: (index: number) => void) {
  const existing = list.filter((r) => !r.isInsert).map((r) => r.row)
  const unmarked = existing.filter((row) => !marked.has(row))
  const inserts = list.filter((r) => r.isInsert).map((r) => r.row)
  ;(unmarked.length > 0 || inserts.length > 0 ? unmarked : existing).forEach(toggle)
  // sondan başa: kalanların sırası kaymasın
  inserts.sort((a, b) => b - a).forEach(removeInsert)
}

const DEFAULT_COL_WIDTH = 165
const ROW_NUM_WIDTH = 52
const ROW_HEIGHT = 31
const HEADER_HEIGHT = 34
const ARROWS: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }

const layoutStore = (key?: string) => (key ? `dbz_cols:${key}` : null)

function readLayout(key: string | null): GridLayout {
  try {
    const saved = key ? (JSON.parse(localStorage.getItem(key) || 'null') as GridLayout | null) : null
    return saved ? { ...EMPTY_LAYOUT, ...saved } : EMPTY_LAYOUT
  } catch {
    return EMPTY_LAYOUT
  }
}

/** Sütun düzeni burada uygulanır: alttaki tablo yalnızca görünen sütunları sırayla alır. */
export function DataGrid(props: DataGridProps) {
  const key = layoutStore(props.layoutKey)
  const [layout, setLayout] = useState(() => readLayout(key))
  const names = useMemo(() => props.columns.map((c) => c.name), [props.columns])
  const view = useMemo(() => arrange(names, layout), [names, layout])
  const plain = view.indices.length === names.length && view.indices.every((from, to) => from === to)
  const columns = useMemo(() => (plain ? props.columns : view.indices.map((i) => props.columns[i])), [plain, view, props.columns])
  const rows = useMemo(() => (plain ? props.rows : props.rows.map((row) => view.indices.map((i) => row[i]))), [plain, view, props.rows])

  const change = (next: GridLayout) => {
    setLayout(next)
    if (!key) return
    try {
      if (isDefault(next)) localStorage.removeItem(key)
      else localStorage.setItem(key, JSON.stringify(next))
    } catch {
      // yer kalmadıysa saklanmaz
    }
  }

  const tools: ColumnTools = {
    frozen: view.frozen,
    hidden: view.hidden,
    custom: !isDefault(layout),
    hide: (hidden) => change({ ...layout, hidden: [...new Set([...layout.hidden, ...hidden])], frozen: layout.frozen.filter((n) => !hidden.includes(n)) }),
    freeze: (frozen) => change({ ...layout, frozen }),
    move: (from, to) => change(moveColumn(names, layout, from, to)),
    showAll: () => change({ ...layout, hidden: [] }),
    reset: () => change(EMPTY_LAYOUT),
  }

  return <Grid {...props} columns={columns} rows={rows} tools={tools} />
}

function Grid({
  columns,
  rows,
  tableColumnsMeta,
  engine,
  schema = 'public',
  table = 'result',
  editable = false,
  orderBy,
  orderDir,
  onSort,
  pendingUpdates = {},
  pendingDeletes = new Set(),
  pendingInserts = [],
  onEditCell,
  onEditInsertCell,
  onRevertCell,
  onRevertInsertCell,
  onToggleDeleteRow,
  onDeleteInsertRow,
  onSelectedRowChange,
  onSelectedRowsChange,
  focusNewRowTrigger = 0,
  onCopyToast,
  onAppendRows,
  searchQuery = '',
  rowOffset = 0,
  onFilterValue,
  lookup,
  findTrigger = 0,
  tools,
}: DataGridProps & { tools: ColumnTools }) {
  const [find, setFind] = useState<FindState | null>(null)
  // liste yalnızca yazılınca daralır; açılışta hücredeki değer arama sayılmaz
  const [search, setSearch] = useState('')
  const [editRect, setEditRect] = useState<DOMRect | null>(null)
  const dragColumn = useRef<string | null>(null)
  // Shift + ok ile genişleyen seçimin hareketli ucu
  const extentRef = useRef<{ display: number; col: number } | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const cancelledRef = useRef(false)
  // F2 ile açılınca metnin tamamı seçilmez, imleç sona gelir (Excel gibi)
  const caretAtEndRef = useRef(false)
  const origBeforeEditRef = useRef<{ existed: boolean; value: CellValue } | null>(null)
  const [colWidths, setColWidths] = useState<Record<string, number>>({})
  const [selectedCell, setSelectedCell] = useState<{ row: number; col: number; isInsert?: boolean } | null>(null)
  const [editing, setEditing] = useState<{ row: number; col: number; isInsert?: boolean; draft: string; isNull: boolean } | null>(null)
  const [inspector, setInspector] = useState<{ col: ResultColumn; value: CellValue; row: number; isInsert?: boolean; colIdx: number } | null>(null)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; row: number; col: number; isInsert?: boolean; bulkOnly?: boolean; text?: string } | null>(null)
  // Toplu seçim: satırlar görünen sıra numarasıyla, sütunlar indeksle, hücreler (sıra * sütun sayısı + sütun) ile tutulur
  const [picked, setPicked] = useState<{ kind: 'rows' | 'cols' | 'cells'; set: Set<number>; all?: boolean } | null>(null)
  // Seçili hücrelere toplu değer yazma kutusu
  const [bulk, setBulk] = useState<{ draft: string; isNull: boolean } | null>(null)
  const anchorRef = useRef<number | null>(null)
  const cellAnchorRef = useRef<{ display: number; col: number } | null>(null)
  // Sürükleyerek hücre seçimi; base: Ctrl ile eklenirken korunan önceki seçim
  const dragRef = useRef<{ base: Set<number> } | null>(null)

  const pkSet = useMemo(
    () => new Set((tableColumnsMeta ?? []).filter((c) => c.isPrimaryKey).map((c) => c.name)),
    [tableColumnsMeta]
  )

  const filteredRowIndices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return rows.map((_, i) => i)
    const out: number[] = []
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]
      for (let j = 0; j < r.length; j++) {
        const v = r[j]
        if (v !== null && v !== undefined && String(v).toLowerCase().includes(q)) {
          out.push(i)
          break
        }
      }
    }
    return out
  }, [rows, searchQuery])

  const totalDisplayRows = pendingInserts.length + filteredRowIndices.length

  const virtualizer = useVirtualizer({
    count: totalDisplayRows,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 14,
  })

  // başlık kesilmesin, kısa veriler de gereksiz yer kaplamasın
  const autoWidths = useMemo(
    () =>
      columns.map((col, i) => {
        if (col.isJson) return 240
        let longest = 4 // NULL
        for (let r = 0; r < Math.min(rows.length, 100); r++) longest = Math.max(longest, String(rows[r][i] ?? '').length)
        // plan metni uzun olur, kesilmesin
        const max = col.name === 'Plan' || col.name === 'QUERY PLAN' ? 900 : 320
        return Math.round(Math.max(90, Math.min(max, Math.max(col.name.length * 7.6 + 50, longest * 7.4 + 26))))
      }),
    [columns, rows]
  )

  const getColWidth = (col: ResultColumn) => colWidths[col.name] ?? autoWidths[columns.indexOf(col)] ?? DEFAULT_COL_WIDTH

  const totalWidth = useMemo(
    () => ROW_NUM_WIDTH + columns.reduce((sum, c) => sum + getColWidth(c), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [columns, colWidths, autoWidths]
  )

  useEffect(() => {
    const close = () => setContextMenu(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [])

  // Veri, arama veya sayfa değişince seçim geçersiz olur
  useEffect(() => {
    setPicked(null)
    anchorRef.current = null
    cellAnchorRef.current = null
  }, [rows, columns, searchQuery, pendingInserts.length])

  // Seçim değişince yazılmakta olan toplu değer iptal olur
  useEffect(() => setBulk(null), [picked])

  useEffect(() => {
    const stop = () => (dragRef.current = null)
    window.addEventListener('mouseup', stop)
    return () => window.removeEventListener('mouseup', stop)
  }, [])

  // Scroll to bottom & focus first editable column when a new row is added
  useEffect(() => {
    if (focusNewRowTrigger <= 0 || columns.length === 0 || pendingInserts.length === 0) return
    const newInsertIdx = pendingInserts.length - 1
    const displayIdx = filteredRowIndices.length + newInsertIdx
    virtualizer.scrollToIndex(displayIdx, { align: 'end' })
    const firstEditableIdx = Math.max(
      0,
      columns.findIndex((c) => {
        const meta = tableColumnsMeta?.find((m) => m.name === c.name)
        return !meta?.isIdentity
      })
    )
    setTimeout(() => {
      virtualizer.scrollToIndex(displayIdx, { align: 'end' })
      setSelectedCell({ row: newInsertIdx, col: firstEditableIdx, isInsert: true })
      cancelledRef.current = false
      origBeforeEditRef.current = { existed: false, value: null }
      setEditing({ row: newInsertIdx, col: firstEditableIdx, isInsert: true, draft: '', isNull: true })
    }, 30)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusNewRowTrigger])

  // Report active row to parent toolbar (for Delete Row button)
  useEffect(() => {
    if (picked?.kind === 'rows' && picked.set.size === 1) {
      const [display] = picked.set
      onSelectedRowChange?.(rowRef(display))
      return
    }
    onSelectedRowChange?.(
      selectedCell ? { row: selectedCell.row, isInsert: Boolean(selectedCell.isInsert) } : null
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCell, picked, onSelectedRowChange])

  const startResize = (e: React.MouseEvent, col: ResultColumn) => {
    e.stopPropagation()
    e.preventDefault()
    const startX = e.clientX
    const startW = getColWidth(col)
    const onMove = (ev: MouseEvent) => {
      const w = Math.max(70, Math.min(640, startW + (ev.clientX - startX)))
      setColWidths((prev) => ({ ...prev, [col.name]: w }))
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const getEffectiveValue = (rowIdx: number, colIdx: number, isInsert: boolean): { value: CellValue; modified: boolean } => {
    const colName = columns[colIdx].name
    if (isInsert) {
      const ins = pendingInserts[rowIdx]
      const val = ins && colName in ins ? ins[colName] : null
      return { value: val ?? null, modified: true }
    }
    const upd = pendingUpdates[rowIdx]
    if (upd && colName in upd) {
      return { value: upd[colName], modified: true }
    }
    return { value: rows[rowIdx]?.[colIdx] ?? null, modified: false }
  }

  const beginEdit = (rowIdx: number, colIdx: number, isInsert: boolean) => {
    if (!editable) return
    cancelledRef.current = false
    const colName = columns[colIdx].name
    const existed = isInsert
      ? Boolean(pendingInserts[rowIdx] && colName in pendingInserts[rowIdx])
      : Boolean(pendingUpdates[rowIdx] && colName in pendingUpdates[rowIdx])
    const { value } = getEffectiveValue(rowIdx, colIdx, isInsert)
    origBeforeEditRef.current = { existed, value }
    setSelectedCell({ row: rowIdx, col: colIdx, isInsert })
    setSearch('')
    setEditRect(null)
    setEditing({
      row: rowIdx,
      col: colIdx,
      isInsert,
      draft: value === null || value === undefined ? '' : String(value),
      isNull: value === null || value === undefined,
    })
  }

  const cancelEdit = () => {
    cancelledRef.current = true
    if (editing && origBeforeEditRef.current) {
      const colName = columns[editing.col].name
      const snap = origBeforeEditRef.current
      if (editing.isInsert) {
        if (!snap.existed) onRevertInsertCell?.(editing.row, colName)
        else onEditInsertCell?.(editing.row, colName, snap.value)
      } else {
        if (!snap.existed) onRevertCell?.(editing.row, colName)
        else onEditCell?.(editing.row, colName, snap.value)
      }
    }
    origBeforeEditRef.current = null
    setEditing(null)
  }

  const commitEdit = () => {
    if (cancelledRef.current) {
      cancelledRef.current = false
      return
    }
    if (!editing) return
    const col = columns[editing.col]
    const snap = origBeforeEditRef.current
    const finalVal = coerceDraft(col, editing.draft, editing.isNull)
    const unchanged = snap && snap.value === finalVal

    if (!unchanged) {
      if (editing.isInsert) onEditInsertCell?.(editing.row, col.name, finalVal)
      else onEditCell?.(editing.row, col.name, finalVal)
    }
    origBeforeEditRef.current = null
    setEditing(null)
  }

  const stageLiveValue = (rowIdx: number, colIdx: number, isInsert: boolean, draft: string, isNull: boolean) => {
    const col = columns[colIdx]
    const finalVal = coerceDraft(col, draft, isNull)
    if (isInsert) onEditInsertCell?.(rowIdx, col.name, finalVal)
    else onEditCell?.(rowIdx, col.name, finalVal)
  }

  const editWithF2 = (cell: { row: number; col: number; isInsert?: boolean }) => {
    if (!editable) return
    setPicked(null)
    caretAtEndRef.current = true
    // başka yere kaydırılmışsa hücre çizilmiyor olabilir; düzenleme kutusu görünür yerde açılsın
    reveal(displayOf(cell), cell.col)
    beginEdit(cell.row, cell.col, Boolean(cell.isInsert))
  }

  const handleGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (editing) return
    const mod = e.ctrlKey || e.metaKey

    if (e.key === 'Escape' && (contextMenu || inspector)) {
      e.preventDefault()
      setContextMenu(null)
      setInspector(null)
      return
    }

    if (mod && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      selectAll()
      return
    }
    if (mod && (e.key.toLowerCase() === 'h' || e.key.toLowerCase() === 'f')) {
      e.preventDefault()
      openFind()
      return
    }
    const selectedText = window.getSelection()?.toString()
    if (e.key === 'Escape' && selectedText) {
      e.preventDefault()
      window.getSelection()?.removeAllRanges()
      return
    }
    if (selectedCell && !e.altKey && (!picked || picked.kind === 'cells') && navigate(e)) {
      // eski hücrede seçili kalan metin Ctrl+C'ye karışmasın
      window.getSelection()?.removeAllRanges()
      return
    }
    if (picked) {
      // Delete: seçili satırlar; hücre seçiminde yanlışlıkla silinmesin diye Ctrl+Delete
      if (editable && e.key === 'Delete' && (mod || picked.kind === 'rows') && pickedRows.length > 0) {
        e.preventDefault()
        removePicked()
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setPicked(null)
        return
      }
      if (mod && e.key.toLowerCase() === 'c') {
        e.preventDefault()
        copySelection()
        return
      }
      // tek hücre seçiliyse F2 toplu kutuyu değil hücrenin kendisini açar
      if (e.key === 'F2' && picked.kind === 'cells' && picked.set.size === 1 && selectedCell) {
        e.preventDefault()
        editWithF2(selectedCell)
        return
      }
      // Navicat gibi: seçim varken yazmaya başlamak (ya da Enter / F2) toplu güncellemeyi açar
      const typed = e.key.length === 1 && (!mod || e.getModifierState('AltGraph'))
      if (editable && (typed || e.key === 'Enter' || e.key === 'F2')) {
        e.preventDefault()
        openBulkEdit(typed ? e.key : '')
        return
      }
    }
    if (!selectedCell) return

    if (e.key === 'Escape') {
      const col = columns[selectedCell.col]
      if (!col) return
      if (selectedCell.isInsert) {
        const ins = pendingInserts[selectedCell.row]
        if (ins && col.name in ins) {
          e.preventDefault()
          onRevertInsertCell?.(selectedCell.row, col.name)
        }
      } else {
        const upd = pendingUpdates[selectedCell.row]
        if (upd && col.name in upd) {
          e.preventDefault()
          onRevertCell?.(selectedCell.row, col.name)
        }
      }
      return
    }

    if (e.key === 'F2') {
      e.preventDefault()
      editWithF2(selectedCell)
      return
    }

    if (e.key === 'Enter' && editable) {
      e.preventDefault()
      beginEdit(selectedCell.row, selectedCell.col, Boolean(selectedCell.isInsert))
      return
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      const winSel = window.getSelection()?.toString() ?? ''
      if (!winSel) {
        const { value } = getEffectiveValue(selectedCell.row, selectedCell.col, Boolean(selectedCell.isInsert))
        const cellText = value === null || value === undefined ? 'NULL' : String(value)
        rememberCopy(cellText, { columns: [columns[selectedCell.col].name], rows: [[value]] })
        copyText(cellText, L('Hücre değeri'))
      }
    }
  }

  const displayOf = (sel: { row: number; isInsert?: boolean }) => (sel.isInsert ? filteredRowIndices.length + sel.row : filteredRowIndices.indexOf(sel.row))

  const leftOf = (col: number) => ROW_NUM_WIDTH + columns.slice(0, col).reduce((sum, c) => sum + getColWidth(c), 0)

  const reveal = (display: number, col: number) => {
    const el = scrollRef.current
    if (!el) return
    const top = display * ROW_HEIGHT
    if (top < el.scrollTop) el.scrollTop = top
    else if (top + ROW_HEIGHT + HEADER_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT + HEADER_HEIGHT - el.clientHeight
    if (col < tools.frozen) return
    const left = leftOf(col)
    const stuck = leftOf(tools.frozen)
    const width = getColWidth(columns[col])
    if (left - stuck < el.scrollLeft) el.scrollLeft = left - stuck
    else if (left + width > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.min(left - stuck, left + width - el.clientWidth)
  }

  const goTo = (display: number, col: number) => {
    const { row, isInsert } = rowRef(display)
    extentRef.current = null
    setPicked(null)
    setSelectedCell({ row, col, isInsert })
    cellAnchorRef.current = { display, col }
    reveal(display, col)
  }

  // Ok tuşları, Home / End, PageUp / PageDown, Tab: Shift seçimi genişletir, Ctrl kenara atlar
  const navigate = (e: React.KeyboardEvent) => {
    if (!selectedCell) return false
    const anchor = { display: displayOf(selectedCell), col: selectedCell.col }
    if (anchor.display < 0) return false
    const extend = e.shiftKey && e.key !== 'Tab'
    const from = extend && picked && extentRef.current ? extentRef.current : anchor
    const mod = e.ctrlKey || e.metaKey
    const page = Math.max(1, Math.floor(((scrollRef.current?.clientHeight ?? 300) - HEADER_HEIGHT) / ROW_HEIGHT) - 1)
    let { display, col } = from
    const step = ARROWS[e.key]
    if (step) {
      display = step[0] ? (mod ? (step[0] < 0 ? 0 : totalDisplayRows - 1) : display + step[0]) : display
      col = step[1] ? (mod ? (step[1] < 0 ? 0 : columns.length - 1) : col + step[1]) : col
    } else if (e.key === 'Home' || e.key === 'End') {
      col = e.key === 'Home' ? 0 : columns.length - 1
      if (mod) display = e.key === 'Home' ? 0 : totalDisplayRows - 1
    } else if (e.key === 'PageUp' || e.key === 'PageDown') {
      display += e.key === 'PageUp' ? -page : page
    } else if (e.key === 'Tab' && !mod) {
      col += e.shiftKey ? -1 : 1
      // uçtaysa odak tablodan çıkabilsin
      if (col < 0 || col >= columns.length) return false
    } else return false
    e.preventDefault()
    display = Math.max(0, Math.min(totalDisplayRows - 1, display))
    col = Math.max(0, Math.min(columns.length - 1, col))
    if (extend) {
      extentRef.current = { display, col }
      cellAnchorRef.current = anchor
      setPicked(display === anchor.display && col === anchor.col ? null : { kind: 'cells', set: rectKeys(anchor, { display, col }, new Set()) })
      reveal(display, col)
    } else goTo(display, col)
    return true
  }

  const focusGrid = () => setTimeout(() => scrollRef.current?.focus({ preventScroll: true }), 0)

  const openFind = () => setFind((f) => f ?? { find: '', by: '', column: '', matchCase: false, wholeCell: false })
  useEffect(() => {
    if (findTrigger > 0) openFind()
  }, [findTrigger])

  const found: { display: number; col: number }[] = []
  if (find?.find) {
    for (let display = 0; display < totalDisplayRows; display++) {
      const { row, isInsert } = rowRef(display)
      for (let col = 0; col < columns.length; col++) {
        if (find.column && columns[col].name !== find.column) continue
        const { value } = getEffectiveValue(row, col, isInsert)
        if (value !== null && value !== undefined && matches(String(value), find.find, find)) found.push({ display, col })
      }
    }
  }

  const findNext = (back: boolean, skipCurrent = true) => {
    if (!found.length) return
    const at = selectedCell ? displayOf(selectedCell) * columns.length + selectedCell.col : -1
    const key = (m: { display: number; col: number }) => m.display * columns.length + m.col
    const next = back
      ? [...found].reverse().find((m) => key(m) < at) ?? found[found.length - 1]
      : found.find((m) => (skipCurrent ? key(m) > at : key(m) >= at)) ?? found[0]
    goTo(next.display, next.col)
  }

  /** Yazılabiliyorsa yazar; anahtar, kimlik ya da türe uymayan değer atlanır. */
  const replaceAt = (display: number, col: number) => {
    if (!find) return false
    const { row, isInsert } = rowRef(display)
    if (!isInsert && pendingDeletes.has(row)) return false
    const column = columns[col]
    const meta = tableColumnsMeta?.find((m) => m.name === column.name)
    if (meta?.isIdentity || meta?.isPrimaryKey || column.isBinary || column.dataType === 'timestamp') return false
    const text = replaceText(String(getEffectiveValue(row, col, isInsert).value), find.find, find.by, find)
    const value = coerceDraft(column, text, false)
    if (value === null && meta?.isNullable === false) return false
    if (value !== null && column.isNumeric && !Number.isFinite(Number(value))) return false
    if (value !== null && column.isBoolean && !/^(true|false|1|0|t|f|yes|no)$/i.test(text.trim())) return false
    if (meta && valueProblem(meta, value)) return false
    if (isInsert) onEditInsertCell?.(row, column.name, value)
    else onEditCell?.(row, column.name, value)
    return true
  }

  const replaceOne = () => {
    const current = selectedCell && found.find((m) => m.display === displayOf(selectedCell) && m.col === selectedCell.col)
    if (!current) return findNext(false)
    if (!replaceAt(current.display, current.col)) onCopyToast?.(L('Bu hücre değiştirilemez (anahtar ya da türe uymayan değer)'))
    findNext(false)
  }

  const replaceAll = () => {
    let written = 0
    for (const m of found) if (replaceAt(m.display, m.col)) written++
    const skipped = found.length - written
    onCopyToast?.(L('{0} hücre değiştirildi{1}', written, skipped > 0 ? L(', {0} hücre atlandı (anahtar ya da türe uymayan değer)', skipped) : ''))
  }

  const copyText = (text: string, label: string) => {
    navigator.clipboard?.writeText(text).catch(() => {})
    onCopyToast?.(L('{0} panoya kopyalandı', label))
  }

  function rowRef(display: number) {
    const isInsert = display >= filteredRowIndices.length
    return { row: isInsert ? display - filteredRowIndices.length : filteredRowIndices[display], isInsert }
  }

  // Tıklama: tekli, Ctrl: ekle/çıkar, Shift: aralık
  const pick = (kind: 'rows' | 'cols', index: number, e: React.MouseEvent) => {
    window.getSelection()?.removeAllRanges()
    setSelectedCell(null)
    const same = picked?.kind === kind ? picked.set : null
    let set: Set<number>
    if (e.shiftKey && same && anchorRef.current !== null) {
      set = new Set(e.ctrlKey || e.metaKey ? same : [])
      const from = Math.min(anchorRef.current, index)
      const to = Math.max(anchorRef.current, index)
      for (let i = from; i <= to; i++) set.add(i)
    } else {
      anchorRef.current = index
      if (e.ctrlKey || e.metaKey) {
        set = new Set(same ?? [])
        if (set.has(index)) set.delete(index)
        else set.add(index)
      } else {
        set = new Set(same?.size === 1 && same.has(index) ? [] : [index])
      }
    }
    setPicked(set.size > 0 ? { kind, set } : null)
  }

  // # sütunu: tıklanan satır seçime eklenir (seçiliyse çıkar), sürükleme aradaki satırlara da aynısını yapar.
  // Kenara gelince liste kayar; Shift son tıklanan satırdan buraya kadar ekler.
  const startRowSelect = (index: number, e: React.MouseEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    window.getSelection()?.removeAllRanges()
    focusGrid()
    setSelectedCell(null)
    const base = new Set(picked?.kind === 'rows' ? picked.set : [])
    const extend = e.shiftKey && anchorRef.current !== null
    const from = extend ? anchorRef.current! : index
    const add = extend || !base.has(index)
    anchorRef.current = from

    let last = -1
    const reach = (to: number) => {
      if (to === last) return
      last = to
      const set = new Set(base)
      for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
        if (add) set.add(i)
        else set.delete(i)
      }
      setPicked(set.size > 0 ? { kind: 'rows', set } : null)
    }
    reach(index)

    let y = e.clientY
    let moved = false
    const follow = () => {
      const el = scrollRef.current
      if (!el || !moved) return
      const top = el.getBoundingClientRect().top + HEADER_HEIGHT
      const bottom = top - HEADER_HEIGHT + el.clientHeight
      if (y < top) el.scrollTop -= Math.min(ROW_HEIGHT * 3, top - y)
      else if (y > bottom) el.scrollTop += Math.min(ROW_HEIGHT * 3, y - bottom)
      const at = Math.max(top, Math.min(bottom - 1, y)) - top + el.scrollTop
      reach(Math.max(0, Math.min(totalDisplayRows - 1, Math.floor(at / ROW_HEIGHT))))
    }
    const onMove = (ev: MouseEvent) => {
      if (!(ev.buttons & 1)) return stop()
      if (Math.abs(ev.clientY - e.clientY) > 3) moved = true
      y = ev.clientY
      follow()
    }
    const timer = setInterval(follow, 40)
    const stop = () => {
      clearInterval(timer)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', stop)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', stop)
  }

  const selectAll = () => {
    window.getSelection()?.removeAllRanges()
    setSelectedCell(null)
    setPicked(
      picked?.kind === 'rows' && picked.set.size === totalDisplayRows
        ? null
        : { kind: 'rows', all: true, set: new Set(Array.from({ length: totalDisplayRows }, (_, i) => i)) }
    )
  }

  const cellKey = (display: number, col: number) => display * columns.length + col

  const rectKeys = (a: { display: number; col: number }, b: { display: number; col: number }, base: Set<number>) => {
    const set = new Set(base)
    for (let d = Math.min(a.display, b.display); d <= Math.max(a.display, b.display); d++) {
      for (let c = Math.min(a.col, b.col); c <= Math.max(a.col, b.col); c++) set.add(cellKey(d, c))
    }
    return set
  }

  // Tıklama: tek hücre, sürükleme / Shift: dikdörtgen aralık, Ctrl: ekle / çıkar
  const startCellSelect = (display: number, col: number, e: React.MouseEvent) => {
    if (e.button !== 0) return
    window.getSelection()?.removeAllRanges()
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      // tarayıcı Shift + tıklamayla metin seçimini uzatmasın
      e.preventDefault()
      focusGrid()
    }
    const here = { display, col }
    const { row, isInsert } = rowRef(display)
    const current = new Set(picked?.kind === 'cells' ? picked.set : [])
    if (!picked && selectedCell) {
      const d = selectedCell.isInsert
        ? filteredRowIndices.length + selectedCell.row
        : filteredRowIndices.indexOf(selectedCell.row)
      if ((e.ctrlKey || e.metaKey) && d >= 0) current.add(cellKey(d, selectedCell.col))
      if (e.shiftKey && d >= 0) cellAnchorRef.current = { display: d, col: selectedCell.col }
    }

    if (e.shiftKey && cellAnchorRef.current) {
      const base = e.ctrlKey || e.metaKey ? current : new Set<number>()
      setPicked({ kind: 'cells', set: rectKeys(cellAnchorRef.current, here, base) })
      return
    }

    cellAnchorRef.current = here
    extentRef.current = null
    if (e.ctrlKey || e.metaKey) {
      const key = cellKey(display, col)
      if (current.has(key)) {
        current.delete(key)
        setPicked(current.size > 0 ? { kind: 'cells', set: current } : null)
        setSelectedCell(null)
        return
      }
      dragRef.current = { base: current }
      setPicked({ kind: 'cells', set: new Set(current).add(key) })
    } else {
      dragRef.current = { base: new Set() }
      setPicked(null)
    }
    setSelectedCell({ row, col, isInsert })
  }

  const dragOverCell = (display: number, col: number, e: React.MouseEvent) => {
    const drag = dragRef.current
    const anchor = cellAnchorRef.current
    if (!drag || !anchor || !(e.buttons & 1)) return
    if (!picked && anchor.display === display && anchor.col === col) return
    window.getSelection()?.removeAllRanges()
    setPicked({ kind: 'cells', set: rectKeys(anchor, { display, col }, drag.base) })
  }

  // Seçim, satır satır (görünen sırada) sütun indeksleri olarak
  const selectionLines = (): { display: number; cols: number[] }[] => {
    if (!picked) return []
    const sorted = [...picked.set].sort((a, b) => a - b)
    const allCols = columns.map((_, i) => i)
    if (picked.kind === 'rows') return sorted.map((display) => ({ display, cols: allCols }))
    if (picked.kind === 'cols') {
      return Array.from({ length: totalDisplayRows }, (_, display) => ({ display, cols: sorted }))
    }
    const lines: { display: number; cols: number[] }[] = []
    for (const key of sorted) {
      const display = Math.floor(key / columns.length)
      if (lines[lines.length - 1]?.display !== display) lines.push({ display, cols: [] })
      lines[lines.length - 1].cols.push(key % columns.length)
    }
    return lines
  }

  const pickedRows: RowRef[] = picked && picked.kind !== 'cols' ? selectionLines().map((l) => rowRef(l.display)) : []
  useEffect(() => {
    onSelectedRowsChange?.(pickedRows)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked])
  const allMarked = pickedRows.length > 0 && pickedRows.every((r) => !r.isInsert && pendingDeletes.has(r.row))
  const removePicked = () => deleteRows(pickedRows, pendingDeletes, (row) => onToggleDeleteRow?.(row), (index) => onDeleteInsertRow?.(index))

  const valueAt = (display: number, colIdx: number): CellValue => {
    const { row, isInsert } = rowRef(display)
    return getEffectiveValue(row, colIdx, isInsert).value
  }

  const asText = (v: CellValue) => (v === null || v === undefined ? 'NULL' : String(v))

  const columnValues = (colIdx: number) =>
    selectionLines()
      .filter((l) => picked?.kind !== 'cells' || l.cols.includes(colIdx))
      .map((l) => valueAt(l.display, colIdx))
      .filter((v) => v !== null && v !== undefined)

  // Başlık satırıyla, Excel'e sütun sütun yapışan sekmeli metin
  const copyWithHeader = (lines: { display: number; cols: number[] }[]) => {
    if (lines.length === 0) return
    const cols = [...new Set(lines.flatMap((l) => l.cols))].sort((a, b) => a - b)
    const quote = (s: string) => (/[\t\r\n"]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
    const body = lines.map((l) =>
      cols.map((c) => (l.cols.includes(c) ? quote(asText(valueAt(l.display, c))) : '')).join('\t')
    )
    const text = [cols.map((c) => quote(columns[c].name)).join('\t'), ...body].join('\n')
    // uygulama içine yapıştırırken başlık satırı veri sayılmaz
    rememberCopy(text, {
      columns: cols.map((c) => columns[c].name),
      rows: lines.map((l) => cols.map((c) => valueAt(l.display, c))),
    })
    copyText(text, L('{0} satır (sütun başlıklarıyla)', lines.length))
  }

  // Tek sütun -> "a, b, c"; çok sütun -> Excel'e yapışan sekmeli metin
  const copySelection = (mode: 'auto' | 'comma' = 'auto') => {
    const lines = selectionLines()
    if (lines.length === 0) return
    // Ctrl+A ile tümü seçiliyse başlıklar da alınır
    if (mode === 'auto' && picked?.all) return copyWithHeader(lines)
    if (singleCol !== null) {
      const values = columnValues(singleCol)
      const joined = values.map(String).join(', ')
      rememberCopy(joined, {
        columns: [columns[singleCol].name],
        rows: lines.map((l) => [valueAt(l.display, singleCol)]),
      })
      copyText(joined, L('{0} değer', values.length))
      return
    }
    const sep = mode === 'comma' ? ', ' : '\t'
    const text = lines.map((l) => l.cols.map((c) => asText(valueAt(l.display, c))).join(sep)).join('\n')
    rememberCopy(text, {
      columns: lines[0].cols.map((c) => columns[c].name),
      rows: lines.map((l) => l.cols.map((c) => valueAt(l.display, c))),
    })
    copyText(text, L('{0} satır', lines.length))
  }

  const copyInList = (colIdx: number) => {
    copyText(toInList(columnValues(colIdx), columns[colIdx], engine), L('IN listesi'))
  }

  const isPicked = (display: number, colIdx: number) =>
    picked !== null &&
    picked.set.has(picked.kind === 'rows' ? display : picked.kind === 'cols' ? colIdx : cellKey(display, colIdx))

  const openBulkMenu = (kind: 'rows' | 'cols', index: number, e: React.MouseEvent) => {
    e.preventDefault()
    if (!(picked?.kind === kind && picked.set.has(index))) pick(kind, index, e)
    setContextMenu({ x: e.clientX, y: e.clientY, row: 0, col: kind === 'cols' ? index : 0, bulkOnly: true })
  }

  // Seçim tek bir sütundaysa o sütunun indeksi
  const singleCol = (() => {
    if (!picked || picked.kind === 'rows') return null
    const cols = new Set([...picked.set].map((k) => (picked.kind === 'cells' ? k % columns.length : k)))
    return cols.size === 1 ? [...cols][0] : null
  })()

  // Ctrl+V: panodaki satırları seçili satır / hücrelere yazar (kaydedilene kadar bekleyen değişiklik).
  // Panoda seçimden fazla satır varsa aşağı doğru devam eder, sondaki yeni satırlardan taşanlar eklenir;
  // seçim daha büyükse panodaki satırlar tekrarlanır.
  const pasteText = (text: string, anchor: { display: number; col: number } | null) => {
    const clip = readClipboard(text)
    if (!editable || clip.rows.length === 0) return
    const width = clip.rows[0].length
    const allCols = columns.map((_, i) => i)

    let lines = selectionLines()
    if (lines.length === 0) {
      if (!anchor) return
      // tam satır kopyalandıysa hangi hücrede olursa olsun ilk sütundan başla
      const start = width === columns.length ? 0 : anchor.col
      lines = [{ display: anchor.display, cols: allCols.slice(start, start + width) }]
    }

    const identity = new Set((tableColumnsMeta ?? []).filter((c) => c.isIdentity).map((c) => c.name))
    const readOnlyCol = (c: number) => identity.has(columns[c].name) || columns[c].dataType === 'timestamp'

    // j: satırdaki kaçıncı hedef sütun
    const sourceValue = (source: CellValue[], col: number, j: number, wholeRow: boolean): CellValue | undefined => {
      if (wholeRow && clip.columns.length === columns.length) {
        const byName = clip.columns.indexOf(columns[col].name)
        if (byName >= 0) return source[byName]
      }
      return source.length === 1 ? source[0] : source[j]
    }

    const toValue = (v: CellValue, col: number): CellValue =>
      typeof v === 'string' && clip.columns.length === 0 ? coerceDraft(columns[col], v, false) : v

    const last = lines[lines.length - 1]
    const total = Math.max(lines.length, clip.rows.length)
    const appended: Array<Record<string, CellValue>> = []
    let written = 0

    for (let i = 0; i < total; i++) {
      const line = i < lines.length ? lines[i] : { display: last.display + (i - lines.length + 1), cols: last.cols }
      const source = clip.rows[i % clip.rows.length]
      const wholeRow = line.cols.length === columns.length
      const values: Array<[number, CellValue]> = []
      line.cols.forEach((col, j) => {
        const v = sourceValue(source, col, j, wholeRow)
        if (v !== undefined && !readOnlyCol(col)) values.push([col, toValue(v, col)])
      })

      if (line.display >= totalDisplayRows) {
        // tabloda sığmayan satırlar yalnızca yeni satır bölümünün devamına eklenir
        if (!rowRef(last.display).isInsert || !onAppendRows) break
        appended.push(Object.fromEntries(values.map(([col, v]) => [columns[col].name, v])))
      } else {
        const { row, isInsert } = rowRef(line.display)
        if (!isInsert && pendingDeletes.has(row)) continue
        for (const [col, v] of values) {
          if (isInsert) onEditInsertCell?.(row, columns[col].name, v)
          else onEditCell?.(row, columns[col].name, v)
        }
      }
      written++
    }

    if (appended.length) onAppendRows?.(appended)
    const skipped = total - written
    onCopyToast?.(L('{0} satıra yapıştırıldı{1}', written, skipped > 0 ? L(', {0} satır sığmadı', skipped) : ''))
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (editing || !editable) return
    const text = e.clipboardData.getData('text')
    if (!text) return
    e.preventDefault()
    let anchor: { display: number; col: number } | null = null
    if (selectedCell) {
      const display = selectedCell.isInsert
        ? filteredRowIndices.length + selectedCell.row
        : filteredRowIndices.indexOf(selectedCell.row)
      if (display >= 0) anchor = { display, col: selectedCell.col }
    }
    pasteText(text, anchor)
  }

  // Toplu yazma: seçili tüm hücrelere aynı değer (ya da NULL); seçim yoksa yalnızca `single` hücresi
  const nullCount = picked ? selectionLines().reduce((n, l) => n + l.cols.length, 0) : 1
  const writeCells = (draft: string, isNull: boolean, single?: { row: number; col: number; isInsert: boolean }) => {
    const targets = picked
      ? selectionLines().flatMap((l) => l.cols.map((col) => ({ ...rowRef(l.display), col })))
      : single
      ? [single]
      : []
    let written = 0
    let skipped = 0
    for (const t of targets) {
      if (!t.isInsert && pendingDeletes.has(t.row)) continue
      const column = columns[t.col]
      const meta = tableColumnsMeta?.find((m) => m.name === column.name)
      const value = coerceDraft(column, draft, isNull)
      // kaydederken hata verecek ya da sessizce yanlış yazılacak hücreler atlanır
      const invalid =
        meta?.isIdentity ||
        column.dataType === 'timestamp' ||
        (value === null && meta?.isNullable === false) ||
        (targets.length > 1 && meta?.isPrimaryKey) ||
        (value !== null && column.isNumeric && !Number.isFinite(Number(value))) ||
        (value !== null && column.isBoolean && !/^(true|false|1|0|t|f|yes|no)$/i.test(draft.trim()))
      if (invalid) {
        skipped++
        continue
      }
      if (t.isInsert) onEditInsertCell?.(t.row, column.name, value)
      else onEditCell?.(t.row, column.name, value)
      written++
    }
    if (skipped > 0) onCopyToast?.(L('{0} hücre değişti, {1} hücre sütun türüne uymadığı için atlandı', written, skipped))
  }

  const openBulkEdit = (draft = '') => setBulk({ draft, isNull: false })

  const closeBulkEdit = () => {
    setBulk(null)
    scrollRef.current?.focus()
  }

  const applyBulkEdit = () => {
    if (!bulk) return
    writeCells(bulk.draft, bulk.isNull)
    closeBulkEdit()
  }

  const copyRowAsJson = (rowIdx: number, isInsert: boolean) => {
    const obj: Record<string, CellValue> = {}
    columns.forEach((c, ci) => {
      obj[c.name] = getEffectiveValue(rowIdx, ci, isInsert).value
    })
    copyText(JSON.stringify(obj, null, 2), L('JSON satırı'))
  }

  const copyRowAsInsert = (rowIdx: number, isInsert: boolean) => {
    const full = `${quoteIdent(schema, engine)}.${quoteIdent(table, engine)}`
    const cols = columns.map((c) => quoteIdent(c.name, engine)).join(', ')
    const vals = columns
      .map((_, ci) => {
        const v = getEffectiveValue(rowIdx, ci, isInsert).value
        if (v === null || v === undefined) return 'NULL'
        if (typeof v === 'boolean') return engine === 'mssql' ? (v ? '1' : '0') : v ? 'TRUE' : 'FALSE'
        if (typeof v === 'number') return String(v)
        return `'${String(v).replace(/'/g, "''")}'`
      })
      .join(', ')
    copyText(`INSERT INTO ${full} (${cols}) VALUES (${vals});`, 'INSERT SQL')
  }

  if (columns.length === 0) {
    return (
      <div className="flex items-center justify-center h-full text-sm" style={{ color: 'var(--text-muted)' }}>
        {L('Görüntülenecek sütun yok.')}
      </div>
    )
  }

  return (
    <div className="relative flex w-full h-full overflow-hidden">
      {find && (
        <FindBar
          state={find}
          columns={columns.map((c) => c.name)}
          count={found.length}
          editable={editable}
          onChange={setFind}
          onNext={(back) => findNext(back)}
          onReplace={replaceOne}
          onReplaceAll={replaceAll}
          onClose={() => {
            setFind(null)
            focusGrid()
          }}
        />
      )}
      {tools.hidden > 0 && (
        <button
          type="button"
          onClick={tools.showAll}
          className="absolute bottom-3 right-4 z-30 px-2.5 py-1 rounded-lg text-[11.5px] font-medium"
          style={{ background: 'var(--bg-elevated)', boxShadow: 'var(--shadow-md)', color: 'var(--accent)' }}
        >
          {tools.hidden} {L('sütun gizli · Göster')}
        </button>
      )}
      {/* Main virtualized scroll grid */}
      <div
        ref={scrollRef}
        tabIndex={0}
        onKeyDown={handleGridKeyDown}
        onPaste={handlePaste}
        className="flex-1 overflow-auto outline-none"
        style={{ background: 'var(--bg-surface)' }}
      >
        <div style={{ width: totalWidth, minWidth: '100%', position: 'relative' }}>
          {/* Sticky Header */}
          <div
            className="sticky top-0 z-20 flex items-stretch border-b"
            style={{
              background: 'var(--bg-elevated)',
              borderColor: 'var(--border-strong)',
              height: 34,
            }}
          >
            <div
              className="sticky left-0 z-30 flex items-center justify-center text-[11px] font-medium border-r shrink-0 cursor-pointer select-none hover:brightness-125"
              title={L('Tümünü seç (Ctrl+A)')}
              onClick={selectAll}
              style={{
                width: ROW_NUM_WIDTH,
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border)',
                color: 'var(--text-dim)',
              }}
            >
              #
            </div>
            {columns.map((col, colIdx) => {
              const w = getColWidth(col)
              const sorted = orderBy === col.name
              const isPk = pkSet.has(col.name)
              return (
                <div
                  key={col.name}
                  className="relative flex items-center gap-1.5 px-2.5 border-r shrink-0 group transition-colors hover:bg-[var(--bg-hover)] cursor-pointer select-none"
                  style={{
                    width: w,
                    borderColor: 'var(--border)',
                    background: picked?.kind === 'cols' && picked.set.has(colIdx) ? 'var(--accent-soft)' : undefined,
                    ...(colIdx < tools.frozen
                      ? {
                          position: 'sticky' as const,
                          left: leftOf(colIdx),
                          zIndex: 25,
                          background: picked?.kind === 'cols' && picked.set.has(colIdx) ? 'linear-gradient(var(--accent-soft), var(--accent-soft)), var(--bg-elevated)' : 'var(--bg-elevated)',
                        }
                      : null),
                  }}
                  data-column={col.name}
                  draggable
                  onDragStart={(e) => {
                    dragColumn.current = col.name
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', col.name)
                  }}
                  onDragOver={(e) => dragColumn.current && e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault()
                    if (dragColumn.current) tools.move(dragColumn.current, col.name)
                    dragColumn.current = null
                  }}
                  onDragEnd={() => (dragColumn.current = null)}
                  title={L('Sütunu seç (Ctrl / Shift ile çoklu); sürükleyerek taşı')}
                  onClick={(e) => pick('cols', colIdx, e)}
                  onContextMenu={(e) => openBulkMenu('cols', colIdx, e)}
                >
                  {isPk && (
                    <KeyRound size={11} className="shrink-0" style={{ color: 'var(--warn)' }} />
                  )}
                  <div className="min-w-0 flex-1 leading-tight">
                    <div className="flex items-center gap-1">
                      <span
                        className="truncate text-[12px] font-semibold"
                        style={{ color: sorted ? 'var(--accent)' : 'var(--text)' }}
                      >
                        {col.name}
                      </span>
                    </div>
                    <div
                      className="truncate text-[10px] font-mono-sql leading-none mt-0.5"
                      style={{ color: 'var(--text-dim)' }}
                    >
                      {col.dataType}
                    </div>
                  </div>
                  {onSort && (
                    <button
                      type="button"
                      title={L('Sırala')}
                      className={`shrink-0 p-0.5 rounded hover:bg-[var(--bg-hover)] group-hover:opacity-100 ${sorted ? '' : 'opacity-0'}`}
                      style={{ color: sorted ? 'var(--accent)' : 'var(--text-muted)' }}
                      onClick={(e) => {
                        e.stopPropagation()
                        onSort(col.name)
                      }}
                    >
                      {!sorted ? <ArrowUpDown size={11} /> : orderDir === 'DESC' ? <ArrowDown size={11} /> : <ArrowUp size={11} />}
                    </button>
                  )}
                  {/* Resize handle */}
                  <div
                    className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-[var(--accent)] opacity-0 group-hover:opacity-70 transition-opacity"
                    onMouseDown={(e) => startResize(e, col)}
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              )
            })}
          </div>

          {/* Virtualized Rows Container */}
          <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((vRow) => {
              const isInsert = vRow.index >= filteredRowIndices.length
              const dataIdx = isInsert
                ? vRow.index - filteredRowIndices.length
                : filteredRowIndices[vRow.index]
              const isDeleted = !isInsert && pendingDeletes.has(dataIdx)

              return (
                <div
                  key={vRow.key}
                  className="absolute left-0 right-0 flex items-stretch border-b"
                  style={{
                    top: vRow.start,
                    height: ROW_HEIGHT,
                    borderColor: 'var(--border)',
                    background: isInsert
                      ? 'rgba(16, 185, 129, 0.10)'
                      : isDeleted
                      ? 'rgba(239, 68, 68, 0.10)'
                      : vRow.index % 2 === 1
                      ? 'var(--bg-row-alt)'
                      : 'transparent',
                    opacity: isDeleted ? 0.65 : 1,
                    textDecoration: isDeleted ? 'line-through' : 'none',
                  }}
                >
                  {/* Sticky row number */}
                  <div
                    className="sticky left-0 z-10 flex items-center justify-center text-[11px] tabular-nums border-r shrink-0 cursor-pointer select-none hover:brightness-125"
                    title={L('Satırı seç: tıkladıkça eklenir, sürükleyerek toplu seçilir')}
                    onMouseDown={(e) => startRowSelect(vRow.index, e)}
                    onContextMenu={(e) => openBulkMenu('rows', vRow.index, e)}
                    style={{
                      width: ROW_NUM_WIDTH,
                      background: isInsert
                        ? 'rgba(16, 185, 129, 0.16)'
                        : isDeleted
                        ? 'rgba(239, 68, 68, 0.16)'
                        : 'var(--bg-sidebar)',
                      borderColor: 'var(--border)',
                      color: isInsert ? 'var(--ok)' : isDeleted ? 'var(--err)' : 'var(--text-dim)',
                      ...(picked?.kind === 'rows' && picked.set.has(vRow.index)
                        ? { background: 'var(--accent-solid)', color: '#fff' }
                        : null),
                    }}
                  >
                    {isInsert ? (
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-bold">
                        <Plus size={10} /> {L('YENİ')}
                      </span>
                    ) : (
                      rowOffset + dataIdx + 1
                    )}
                  </div>

                  {/* Cells */}
                  {columns.map((col, colIdx) => {
                    const w = getColWidth(col)
                    const { value, modified } = getEffectiveValue(dataIdx, colIdx, isInsert)
                    const isSelected =
                      selectedCell?.row === dataIdx &&
                      selectedCell?.col === colIdx &&
                      Boolean(selectedCell?.isInsert) === isInsert
                    const isEditing =
                      editing?.row === dataIdx &&
                      editing?.col === colIdx &&
                      Boolean(editing?.isInsert) === isInsert

                    const isNull = value === null || value === undefined

                    return (
                      <div
                        key={col.name}
                        className="relative flex items-center px-2.5 border-r shrink-0 overflow-hidden text-[12px] font-mono-sql select-none cursor-default"
                        style={{
                          width: w,
                          borderColor: 'var(--border)',
                          background: isPicked(vRow.index, colIdx)
                            ? 'var(--accent-soft)'
                            : !isInsert && modified
                            ? 'rgba(245, 158, 11, 0.13)'
                            : undefined,
                          boxShadow: isSelected ? 'inset 0 0 0 1.5px var(--accent)' : undefined,
                          justifyContent: col.isNumeric && !isNull ? 'flex-end' : 'flex-start',
                          // sabit hücre altından kayanları göstermesin: renkler düz zeminin üstüne biner
                          ...(colIdx < tools.frozen
                            ? {
                                position: 'sticky' as const,
                                left: leftOf(colIdx),
                                zIndex: 5,
                                background: [
                                  isPicked(vRow.index, colIdx) ? 'var(--accent-soft)' : !isInsert && modified ? 'rgba(245, 158, 11, 0.13)' : null,
                                  isInsert ? 'rgba(16, 185, 129, 0.10)' : isDeleted ? 'rgba(239, 68, 68, 0.10)' : vRow.index % 2 === 1 ? 'var(--bg-row-alt)' : null,
                                ]
                                  .flatMap((tint) => (tint ? [`linear-gradient(${tint}, ${tint})`] : []))
                                  .concat('var(--bg-surface)')
                                  .join(', '),
                              }
                            : null),
                        }}
                        data-cell={`${vRow.index}:${col.name}`}
                        onMouseDown={(e) => {
                          if (!isEditing) startCellSelect(vRow.index, colIdx, e)
                        }}
                        onMouseEnter={(e) => dragOverCell(vRow.index, colIdx, e)}
                        onDoubleClick={() => {
                          if (isEditing) return
                          setPicked(null)
                          if (editable) beginEdit(dataIdx, colIdx, isInsert)
                          else setInspector({ col, value, row: dataIdx, isInsert, colIdx })
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          if (!isPicked(vRow.index, colIdx)) setPicked(null)
                          setSelectedCell({ row: dataIdx, col: colIdx, isInsert })
                          const chosen = window.getSelection()
                          const text = chosen?.anchorNode && e.currentTarget.contains(chosen.anchorNode) ? chosen.toString() : ''
                          setContextMenu({ x: e.clientX, y: e.clientY, row: dataIdx, col: colIdx, isInsert, text })
                        }}
                      >
                        {isEditing ? (
                          <div
                            className="flex items-center gap-1 w-full h-full"
                            onBlur={(e) => {
                              // takvim düğmesine geçiş düzenlemeyi bitirmez
                              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) commitEdit()
                            }}
                          >
                            <input
                              autoFocus
                              onFocus={(e) => {
                                if (caretAtEndRef.current) e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)
                                else e.currentTarget.select()
                                caretAtEndRef.current = false
                                setEditRect(e.currentTarget.getBoundingClientRect())
                              }}
                              className="w-full h-[23px] px-1.5 rounded text-[12px] font-mono-sql outline-none cursor-text"
                              style={{
                                background: 'var(--bg-app)',
                                color: 'var(--text)',
                                border: '1px solid var(--accent)',
                              }}
                              value={editing.isNull ? '' : editing.draft}
                              placeholder={editing.isNull ? 'NULL' : ''}
                              onChange={(e) => {
                                const val = e.target.value
                                setEditing({ ...editing, draft: val, isNull: false })
                                setSearch(val)
                                stageLiveValue(editing.row, editing.col, Boolean(editing.isInsert), val, false)
                              }}
                              onKeyDown={(e) => {
                                e.stopPropagation()
                                if (e.key === 'Enter') {
                                  e.preventDefault()
                                  commitEdit()
                                  focusGrid()
                                } else if (e.key === 'Escape') {
                                  e.preventDefault()
                                  cancelEdit()
                                  focusGrid()
                                } else if (e.key === 'Tab') {
                                  e.preventDefault()
                                  const nextCol = e.shiftKey ? editing.col - 1 : editing.col + 1
                                  const r = editing.row
                                  const ins = Boolean(editing.isInsert)
                                  commitEdit()
                                  if (nextCol >= 0 && nextCol < columns.length) {
                                    setTimeout(() => beginEdit(r, nextCol, ins), 0)
                                  }
                                }
                              }}
                              onPaste={(e) => {
                                e.stopPropagation()
                                const text = e.clipboardData.getData('text')
                                const clip = readClipboard(text)
                                if (clip.rows.length < 2 && (clip.rows[0]?.length ?? 0) < 2) return
                                e.preventDefault()
                                cancelledRef.current = true
                                setEditing(null)
                                pasteText(text, { display: vRow.index, col: colIdx })
                              }}
                            />
                            {isDateType(col.dataType) && !(engine === 'mssql' && col.dataType === 'timestamp') && (
                              <DatePick
                                draft={editing.isNull ? '' : editing.draft}
                                onDone={(keep) => {
                                  if (keep) commitEdit()
                                  else cancelEdit()
                                  focusGrid()
                                }}
                                onPick={(val) => {
                                  setEditing({ ...editing, draft: val, isNull: false })
                                  stageLiveValue(editing.row, editing.col, Boolean(editing.isInsert), val, false)
                                }}
                              />
                            )}
                            {(() => {
                              const meta = tableColumnsMeta?.find((m) => m.name === col.name)
                              if (!lookup || !editRect || !meta?.foreignTable || !meta.foreignColumn) return null
                              return (
                                <LookupList
                                  anchor={editRect}
                                  column={meta}
                                  search={search}
                                  lookup={lookup}
                                  onPick={(picked) => {
                                    const val = picked === null ? '' : String(picked)
                                    stageLiveValue(editing.row, editing.col, Boolean(editing.isInsert), val, picked === null)
                                    cancelledRef.current = true
                                    origBeforeEditRef.current = null
                                    setEditing(null)
                                    focusGrid()
                                  }}
                                />
                              )
                            })()}
                          </div>
                        ) : isNull ? (
                          <span
                            className="text-[10.5px] font-semibold px-1.5 py-0.5 rounded"
                            style={{
                              background: 'rgba(148,163,184,0.09)',
                              color: 'var(--text-dim)',
                              fontStyle: 'italic',
                            }}
                          >
                            NULL
                          </span>
                        ) : col.isBoolean ? (
                          <span
                            className="text-[11px] font-semibold px-1.5 py-0.5 rounded-md"
                            style={{
                              background: value ? 'var(--ok-soft)' : 'var(--err-soft)',
                              color: value ? 'var(--ok)' : 'var(--err)',
                            }}
                          >
                            {value ? 'true' : 'false'}
                          </span>
                        ) : (
                          <span
                            // tek hücre içinde sürükleyince metin seçilir; başka hücreye geçince hücre seçimi başlar
                            className={`truncate w-full tabular-nums ${picked ? '' : 'select-text'}`}
                            style={{
                              textAlign: col.isNumeric ? 'right' : 'left',
                              color: col.isNumeric
                                ? 'var(--val-number)'
                                : col.isDate
                                ? 'var(--val-date)'
                                : col.isJson
                                ? 'var(--val-json)'
                                : 'var(--text)',
                            }}
                          >
                            {String(value)}
                          </span>
                        )}
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>
        </div>
      </div>

      {/* Right-click context menu */}
      {contextMenu && (
        <div
          className="fixed z-50 min-w-[210px] rounded-xl p-1.5 animate-pop"
          style={{
            left: Math.min(contextMenu.x, window.innerWidth - 220),
            top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - (picked ? 460 : 390))),
            maxHeight: 'calc(100vh - 16px)',
            overflowY: 'auto',
            background: 'var(--bg-elevated)',
            boxShadow: 'var(--shadow-md)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.bulkOnly && picked?.kind === 'cols' && (
            <>
              {(() => {
                const chosen = [...picked.set].sort((a, b) => a - b).map((i) => columns[i].name)
                const first = columns[contextMenu.col]?.name
                const run = (action: () => void) => () => {
                  action()
                  setPicked(null)
                  setContextMenu(null)
                }
                return (
                  <>
                    {chosen.length < columns.length && (
                      <MenuItem icon={<EyeOff size={13} />} label={chosen.length > 1 ? L('{0} Sütunu Gizle', chosen.length) : L('Sütunu Gizle')} onClick={run(() => tools.hide(chosen))} />
                    )}
                    <MenuItem icon={<Pin size={13} />} label={L('Bu Sütuna Kadar Sabitle')} onClick={run(() => tools.freeze(columns.slice(0, contextMenu.col + 1).map((c) => c.name)))} />
                    {tools.frozen > 0 && <MenuItem icon={<PinOff size={13} />} label={L('Sabitlemeyi Kaldır')} onClick={run(() => tools.freeze([]))} />}
                    {contextMenu.col > 0 && <MenuItem icon={<ArrowLeft size={13} />} label={L('Sola Taşı')} onClick={run(() => tools.move(first, columns[contextMenu.col - 1].name))} />}
                    {contextMenu.col < columns.length - 1 && <MenuItem icon={<ArrowRight size={13} />} label={L('Sağa Taşı')} onClick={run(() => tools.move(first, columns[contextMenu.col + 1].name))} />}
                    {tools.hidden > 0 && <MenuItem icon={<Eye size={13} />} label={L('Gizli {0} Sütunu Göster', tools.hidden)} onClick={run(tools.showAll)} />}
                    {tools.custom && <MenuItem icon={<RotateCcw size={13} />} label={L('Sütun Düzenini Sıfırla')} onClick={run(tools.reset)} />}
                  </>
                )
              })()}
              <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
            </>
          )}
          {!contextMenu.bulkOnly && contextMenu.text && (
            <>
              <MenuItem
                icon={<Copy size={13} />}
                label={L('Seçili Metni Kopyala')}
                onClick={() => {
                  copyText(contextMenu.text ?? '', L('Seçili metin'))
                  setContextMenu(null)
                }}
              />
              <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
            </>
          )}
          {!contextMenu.bulkOnly && onFilterValue && !contextMenu.isInsert && !columns[contextMenu.col].isBinary && !columns[contextMenu.col].isJson && (
            <>
              {[false, true].map((exclude) => (
                <MenuItem
                  key={String(exclude)}
                  icon={<Filter size={13} />}
                  label={exclude ? L('Bu Değeri Hariç Tut') : L('Bu Değere Göre Filtrele')}
                  onClick={() => {
                    // sunucudaki değer: bekleyen (kaydedilmemiş) değişiklik aranmaz
                    onFilterValue(columns[contextMenu.col], rows[contextMenu.row]?.[contextMenu.col] ?? null, exclude)
                    setContextMenu(null)
                  }}
                />
              ))}
              <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
            </>
          )}
          {!contextMenu.bulkOnly && (
            <MenuItem
              icon={<Search size={13} />}
              label={editable ? L('Bul ve Değiştir… (Ctrl+H)') : L('Bul… (Ctrl+F)')}
              onClick={() => {
                openFind()
                setContextMenu(null)
              }}
            />
          )}
          {editable && !contextMenu.bulkOnly && (
            <>
              <MenuItem
                icon={<X size={13} />}
                label={nullCount > 1 ? L('Seçili {0} Hücreyi NULL Yap', nullCount) : L('Hücreyi NULL Yap')}
                onClick={() => {
                  writeCells('', true, { row: contextMenu.row, col: contextMenu.col, isInsert: Boolean(contextMenu.isInsert) })
                  setContextMenu(null)
                }}
              />
              {picked && nullCount > 1 && (
                <MenuItem
                  icon={<Pencil size={13} />}
                  label={L('Seçili {0} Hücreyi Güncelle…', nullCount)}
                  onClick={() => {
                    openBulkEdit()
                    setContextMenu(null)
                  }}
                />
              )}
              <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
            </>
          )}
          {editable && pickedRows.length > (contextMenu.bulkOnly ? 0 : 1) && (
            <>
              <MenuItem
                icon={allMarked ? <RotateCcw size={13} /> : <Trash2 size={13} />}
                label={allMarked ? L('{0} Satırın Silme İşaretini Kaldır', pickedRows.length) : L('Seçili {0} Satırı Sil', pickedRows.length)}
                danger={!allMarked}
                onClick={() => {
                  removePicked()
                  setContextMenu(null)
                }}
              />
              <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
            </>
          )}
          {picked && (
            <>
              <MenuItem
                icon={<Copy size={13} />}
                label={L('Seçimi Kopyala (Ctrl+C)')}
                onClick={() => {
                  copySelection()
                  setContextMenu(null)
                }}
              />
              <MenuItem
                icon={<Copy size={13} />}
                label={L('Sütun Başlıklarıyla Kopyala')}
                onClick={() => {
                  copyWithHeader(selectionLines())
                  setContextMenu(null)
                }}
              />
              {singleCol === null && (
                <MenuItem
                  icon={<Copy size={13} />}
                  label={L('Seçimi Virgüllü Kopyala')}
                  onClick={() => {
                    copySelection('comma')
                    setContextMenu(null)
                  }}
                />
              )}
              {(singleCol !== null || (picked.kind === 'rows' && !contextMenu.bulkOnly)) && (
                <MenuItem
                  icon={<Code2 size={13} />}
                  label={L('IN (...) Olarak Kopyala: {0}', columns[singleCol ?? contextMenu.col]?.name)}
                  onClick={() => {
                    copyInList(singleCol ?? contextMenu.col)
                    setContextMenu(null)
                  }}
                />
              )}
              {!contextMenu.bulkOnly && <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />}
            </>
          )}
          {!contextMenu.bulkOnly && (
          <>
          <MenuItem
            icon={<Eye size={13} />}
            label={L('Hücreyi İncele / Düzenle')}
            onClick={() => {
              const col = columns[contextMenu.col]
              const { value } = getEffectiveValue(contextMenu.row, contextMenu.col, Boolean(contextMenu.isInsert))
              setInspector({ col, value, row: contextMenu.row, isInsert: contextMenu.isInsert, colIdx: contextMenu.col })
              setContextMenu(null)
            }}
          />
          <MenuItem
            icon={<Copy size={13} />}
            label={L('Hücre Değerini Kopyala')}
            onClick={() => {
              const { value } = getEffectiveValue(contextMenu.row, contextMenu.col, Boolean(contextMenu.isInsert))
              const cellText = value === null ? 'NULL' : String(value)
              rememberCopy(cellText, { columns: [columns[contextMenu.col].name], rows: [[value]] })
              copyText(cellText, L('Hücre değeri'))
              setContextMenu(null)
            }}
          />
          {!picked && (
            <MenuItem
              icon={<Copy size={13} />}
              label={L('Satırı Başlıklarıyla Kopyala')}
              onClick={() => {
                const display = contextMenu.isInsert
                  ? filteredRowIndices.length + contextMenu.row
                  : filteredRowIndices.indexOf(contextMenu.row)
                copyWithHeader([{ display, cols: columns.map((_, i) => i) }])
                setContextMenu(null)
              }}
            />
          )}
          <MenuItem
            icon={<Code2 size={13} />}
            label={L('Satırı JSON Olarak Kopyala')}
            onClick={() => {
              copyRowAsJson(contextMenu.row, Boolean(contextMenu.isInsert))
              setContextMenu(null)
            }}
          />
          <MenuItem
            icon={<Code2 size={13} />}
            label={L('Satırı INSERT SQL Kopyala')}
            onClick={() => {
              copyRowAsInsert(contextMenu.row, Boolean(contextMenu.isInsert))
              setContextMenu(null)
            }}
          />
          {editable && pickedRows.length <= 1 && (
            <>
              <div className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
              {contextMenu.isInsert ? (
                <MenuItem
                  icon={<Trash2 size={13} />}
                  label={L('Yeni Satırı Kaldır')}
                  danger
                  onClick={() => {
                    onDeleteInsertRow?.(contextMenu.row)
                    setContextMenu(null)
                  }}
                />
              ) : (
                <MenuItem
                  icon={pendingDeletes.has(contextMenu.row) ? <RotateCcw size={13} /> : <Trash2 size={13} />}
                  label={pendingDeletes.has(contextMenu.row) ? L('Silme İşaretini Kaldır') : L('Satırı Sil')}
                  danger={!pendingDeletes.has(contextMenu.row)}
                  onClick={() => {
                    onToggleDeleteRow?.(contextMenu.row)
                    setContextMenu(null)
                  }}
                />
              )}
            </>
          )}
          </>
          )}
        </div>
      )}

      {/* Toplu seçim araç çubuğu */}
      {picked && (
        <div
          className="absolute bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1 pl-3 pr-1.5 py-1.5 rounded-xl text-[12px] whitespace-nowrap select-none"
          style={{ background: 'var(--bg-elevated)', boxShadow: 'var(--shadow-md)', color: 'var(--text)' }}
        >
          <span className="font-semibold mr-2" style={{ color: 'var(--accent)' }}>
            {picked.set.size} {picked.kind === 'rows' ? L('satır') : picked.kind === 'cols' ? L('sütun') : L('hücre')} {L('seçili')}
          </span>
          {editable &&
            (bulk ? (
              <span className="flex items-center gap-1 mr-1">
                <input
                  autoFocus
                  aria-label={L('Toplu güncelleme değeri')}
                  className="w-[220px] h-[26px] px-2 rounded-md font-mono-sql outline-none select-text"
                  style={{ background: 'var(--bg-app)', color: 'var(--text)', border: '1px solid var(--accent)' }}
                  value={bulk.draft}
                  placeholder={bulk.isNull ? 'NULL' : L('Yeni değer, Enter ile uygula')}
                  onChange={(e) => setBulk({ draft: e.target.value, isNull: false })}
                  onKeyDown={(e) => {
                    const save = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's'
                    if (e.key === 'Enter' || save) {
                      e.preventDefault()
                      applyBulkEdit()
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      e.stopPropagation()
                      closeBulkEdit()
                    }
                  }}
                />
                <BarButton onClick={() => setBulk({ draft: '', isNull: true })}>NULL</BarButton>
                <BarButton onClick={applyBulkEdit}>{L('Uygula')}</BarButton>
              </span>
            ) : (
              <BarButton onClick={() => openBulkEdit()}>{L('Toplu güncelle')}</BarButton>
            ))}
          {editable && pickedRows.length > 0 && picked.kind === 'rows' && (
            <BarButton onClick={removePicked}>{allMarked ? L('Silmeyi geri al') : L('Sil')}</BarButton>
          )}
          <BarButton onClick={() => copySelection()}>{L('Kopyala')}</BarButton>
          {singleCol === null ? (
            <BarButton onClick={() => copySelection('comma')}>{L('Virgüllü kopyala')}</BarButton>
          ) : (
            <BarButton onClick={() => copyInList(singleCol)}>{L('IN (...) kopyala')}</BarButton>
          )}
          <button
            type="button"
            title={L('Seçimi temizle (Esc)')}
            onClick={() => setPicked(null)}
            className="p-1 rounded-md hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-muted)' }}
          >
            <X size={13} />
          </button>
        </div>
      )}

      {/* Cell Inspector Side Drawer */}
      {inspector && (
        <CellInspector
          column={inspector.col}
          value={inspector.value}
          editable={editable}
          onClose={() => setInspector(null)}
          onCopy={(t) => copyText(t, inspector.col.name)}
          onSave={(val) => {
            if (inspector.isInsert) onEditInsertCell?.(inspector.row, inspector.col.name, val)
            else onEditCell?.(inspector.row, inspector.col.name, val)
            setInspector(null)
          }}
        />
      )}
    </div>
  )
}

function BarButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="px-2.5 py-1 rounded-lg font-medium hover:bg-[var(--bg-hover)]">
      {children}
    </button>
  )
}

function MenuItem({
  icon,
  label,
  onClick,
  danger = false,
}: {
  icon: React.ReactNode
  label: string
  onClick: () => void
  danger?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-left transition-colors hover:bg-[var(--bg-hover)]"
      style={{ color: danger ? 'var(--err)' : 'var(--text)' }}
    >
      <span style={{ color: danger ? 'var(--err)' : 'var(--text-muted)' }}>{icon}</span>
      <span>{label}</span>
    </button>
  )
}

function CellInspector({
  column,
  value,
  editable,
  onClose,
  onCopy,
  onSave,
}: {
  column: ResultColumn
  value: CellValue
  editable: boolean
  onClose: () => void
  onCopy: (t: string) => void
  onSave: (v: CellValue) => void
}) {
  const initialRaw = value === null || value === undefined ? '' : String(value)
  const pretty = tryFormatJson(initialRaw)
  const [text, setText] = useState(pretty ?? initialRaw)
  const [isNull, setIsNull] = useState(value === null || value === undefined)

  return (
    <div
      className="w-[340px] border-l flex flex-col shrink-0 animate-drawer z-30"
      style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border-strong)' }}
    >
      <div
        className="flex items-center justify-between px-3.5 py-2.5 border-b"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold truncate">{column.name}</div>
          <div className="text-[10.5px] font-mono-sql" style={{ color: 'var(--text-dim)' }}>
            {column.dataType} • {isNull ? 'NULL' : L('{0} karakter', text.length)}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded-md hover:bg-[var(--bg-hover)]"
          style={{ color: 'var(--text-muted)' }}
        >
          <X size={15} />
        </button>
      </div>

      <div className="flex-1 p-3 flex flex-col gap-2 overflow-hidden">
        {pretty && (
          <div className="flex items-center justify-between">
            <span
              className="text-[10px] font-semibold px-2 py-0.5 rounded-md"
              style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }}
            >
              {L('JSON Otomatik Formatlandı')}
            </span>
            <button
              type="button"
              className="text-[11px] hover:underline"
              style={{ color: 'var(--accent)' }}
              onClick={() => setText(JSON.stringify(JSON.parse(text)))}
            >
              {L('Sıkıştır')}
            </button>
          </div>
        )}
        <textarea
          readOnly={!editable}
          value={isNull ? '' : text}
          placeholder={isNull ? 'NULL' : ''}
          onChange={(e) => {
            setIsNull(false)
            setText(e.target.value)
          }}
          className="flex-1 w-full rounded-xl p-3 text-[12px] font-mono-sql outline-none resize-none border"
          style={{
            background: 'var(--bg-editor)',
            borderColor: 'var(--border)',
            color: 'var(--text)',
          }}
        />
      </div>

      <div
        className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-t"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--text-secondary)' }}
            onClick={() => onCopy(isNull ? 'NULL' : text)}
          >
            <Copy size={12} /> {L('Kopyala')}
          </button>
          {editable && (
            <button
              type="button"
              className="px-2 py-1.5 rounded-lg text-[11px] font-semibold"
              style={{
                background: isNull ? 'var(--err-soft)' : 'var(--bg-hover)',
                color: isNull ? 'var(--err)' : 'var(--text-muted)',
              }}
              onClick={() => {
                setIsNull(!isNull)
                if (!isNull) setText('')
              }}
            >
              NULL
            </button>
          )}
        </div>
        {editable && (
          <button
            type="button"
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[12px] font-semibold text-white"
            style={{ background: 'var(--accent-solid)' }}
            onClick={() => onSave(isNull ? null : text)}
          >
            <Check size={13} /> {L('Uygula')}
          </button>
        )}
      </div>
    </div>
  )
}
