import { useMemo, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Filter,
  Play,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { DbEngine } from '../types/db'
import { quoteIdent, sqlString } from '../lib/utils'
import { formatFilterList, parseList, sqlListForPaste } from '../lib/sqlList'
import { parseWhere } from '../lib/whereParse'
import { L } from '../i18n'

export interface FilterColumnMeta {
  name: string
  dataType: string
  isNumeric?: boolean
  isBoolean?: boolean
}

export type FilterOperator =
  | '='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | 'contains'
  | 'not_contains'
  | 'starts_with'
  | 'ends_with'
  | 'between'
  | 'in'
  | 'not_in'
  | 'is_null'
  | 'is_not_null'
  | 'is_empty'
  | 'is_not_empty'

export interface FilterRule {
  id: string
  enabled: boolean
  logic: 'AND' | 'OR'
  column: string
  op: FilterOperator
  value: string
  value2: string
}

export interface SortRule {
  id: string
  enabled: boolean
  column: string
  dir: 'ASC' | 'DESC'
}

const OPERATOR_OPTIONS: Array<{ value: FilterOperator; label: string; group: string }> = [
  { value: '=', label: L('=  Eşittir'), group: L('Karşılaştırma') },
  { value: '!=', label: L('≠  Eşit değil'), group: L('Karşılaştırma') },
  { value: '<', label: L('<  Küçüktür'), group: L('Karşılaştırma') },
  { value: '<=', label: L('≤  Küçük veya eşit'), group: L('Karşılaştırma') },
  { value: '>', label: L('>  Büyüktür'), group: L('Karşılaştırma') },
  { value: '>=', label: L('≥  Büyük veya eşit'), group: L('Karşılaştırma') },
  { value: 'contains', label: L('İçerir (LIKE)'), group: L('Metin') },
  { value: 'not_contains', label: L('İçermez (NOT LIKE)'), group: L('Metin') },
  { value: 'starts_with', label: L('İle başlar'), group: L('Metin') },
  { value: 'ends_with', label: L('İle biter'), group: L('Metin') },
  { value: 'between', label: L('Arasında (BETWEEN)'), group: L('Aralık') },
  { value: 'in', label: L('Listede (IN)'), group: L('Liste') },
  { value: 'not_in', label: L('Listede değil (NOT IN)'), group: L('Liste') },
  { value: 'is_null', label: L('NULL (Boş)'), group: L('Durum') },
  { value: 'is_not_null', label: L('NOT NULL (Dolu)'), group: L('Durum') },
  { value: 'is_empty', label: L('Metin boş (\'\')'), group: L('Durum') },
  { value: 'is_not_empty', label: L('Metin dolu (<> \'\')'), group: L('Durum') },
]

const NO_VALUE_OPS = new Set<FilterOperator>([
  'is_null',
  'is_not_null',
  'is_empty',
  'is_not_empty',
])

function isNumericCol(col?: FilterColumnMeta): boolean {
  if (!col) return false
  if (col.isNumeric) return true
  const t = col.dataType.toLowerCase()
  return (
    t.includes('int') ||
    t.includes('decimal') ||
    t.includes('numeric') ||
    t.includes('float') ||
    t.includes('double') ||
    t.includes('real') ||
    t.includes('money')
  )
}

function isBoolCol(col?: FilterColumnMeta): boolean {
  if (!col) return false
  if (col.isBoolean) return true
  const t = col.dataType.toLowerCase()
  return t === 'bool' || t === 'boolean' || t === 'bit'
}

function formatLiteral(raw: string, engine: DbEngine, col?: FilterColumnMeta): string {
  const trimmed = raw.trim()
  if (isBoolCol(col)) {
    const isTrue = ['true', '1', 't', 'yes', 'evet'].includes(trimmed.toLowerCase())
    return engine === 'mssql' ? (isTrue ? '1' : '0') : isTrue ? 'TRUE' : 'FALSE'
  }
  if (isNumericCol(col) && /^-?\d+(\.\d+)?$/.test(trimmed)) {
    return trimmed
  }
  const colType = (col?.dataType ?? '').toLowerCase()
  return sqlString(trimmed, engine, colType.startsWith('n'))
}

function formatLikeLiteral(pattern: string, engine: DbEngine, col?: FilterColumnMeta): string {
  return sqlString(pattern, engine, (col?.dataType ?? '').toLowerCase().startsWith('n'))
}

// MongoDB: aynı kurallar JSON filtresine çevrilir (AND, OR'dan önce bağlanır)
function buildMongoFilter(rules: FilterRule[], columns: FilterColumnMeta[]): string {
  const groups: object[][] = [[]]
  for (const r of rules) {
    if (!NO_VALUE_OPS.has(r.op) && r.value.trim() === '') continue
    if (r.op === 'between' && r.value2.trim() === '') continue
    const type = columns.find((c) => c.name === r.column)?.dataType ?? ''
    const value = (text: string): unknown => {
      const t = text.trim()
      if (type === 'objectId') return { $oid: t }
      if (type === 'date') return { $date: new Date(t).toISOString() }
      if (type === 'bool') return /^(true|1)$/i.test(t)
      if (type !== 'string' && /^-?\d+([.,]\d+)?$/.test(t)) return Number(t.replace(',', '.'))
      return t
    }
    const escaped = r.value.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const like = (pattern: string) => ({ $regex: pattern, $options: 'i' })
    const list = () => parseList(r.value).map((v) => value(v.text))
    const test: Record<FilterOperator, () => unknown> = {
      '=': () => value(r.value),
      '!=': () => ({ $ne: value(r.value) }),
      '<': () => ({ $lt: value(r.value) }),
      '<=': () => ({ $lte: value(r.value) }),
      '>': () => ({ $gt: value(r.value) }),
      '>=': () => ({ $gte: value(r.value) }),
      contains: () => like(escaped),
      not_contains: () => ({ $not: like(escaped) }),
      starts_with: () => like(`^${escaped}`),
      ends_with: () => like(`${escaped}$`),
      between: () => ({ $gte: value(r.value), $lte: value(r.value2) }),
      in: () => ({ $in: list() }),
      not_in: () => ({ $nin: list() }),
      is_null: () => null,
      is_not_null: () => ({ $ne: null }),
      is_empty: () => '',
      is_not_empty: () => ({ $ne: '' }),
    }
    if (r.logic === 'OR' && groups[groups.length - 1].length > 0) groups.push([])
    groups[groups.length - 1].push({ [r.column]: test[r.op]() })
  }
  const parts = groups.filter((g) => g.length > 0).map((g) => (g.length === 1 ? g[0] : { $and: g }))
  return parts.length === 0 ? '' : JSON.stringify(parts.length === 1 ? parts[0] : { $or: parts })
}

export function buildWhereFromRules(
  rules: FilterRule[],
  columns: FilterColumnMeta[],
  engine: DbEngine
): string {
  const active = rules.filter((r) => r.enabled && r.column)
  if (active.length === 0) return ''
  if (engine === 'mongodb') return buildMongoFilter(active, columns)

  const parts: string[] = []
  const likeKw = engine === 'postgres' ? 'ILIKE' : 'LIKE'
  const notLikeKw = engine === 'postgres' ? 'NOT ILIKE' : 'NOT LIKE'

  for (const r of active) {
    const meta = columns.find((c) => c.name === r.column)
    const colRef = quoteIdent(r.column, engine)
    // Skip rules expecting a value when user hasn't typed anything yet
    if (!NO_VALUE_OPS.has(r.op) && r.op !== 'between' && r.value.trim() === '') continue
    if (r.op === 'between' && (r.value.trim() === '' || r.value2.trim() === '')) continue

    let expr = ''
    switch (r.op) {
      case '=':
      case '!=':
      case '<':
      case '<=':
      case '>':
      case '>=':
        expr = `${colRef} ${r.op} ${formatLiteral(r.value, engine, meta)}`
        break
      case 'contains':
        expr = `${colRef} ${likeKw} ${formatLikeLiteral(`%${r.value.trim()}%`, engine, meta)}`
        break
      case 'not_contains':
        expr = `${colRef} ${notLikeKw} ${formatLikeLiteral(`%${r.value.trim()}%`, engine, meta)}`
        break
      case 'starts_with':
        expr = `${colRef} ${likeKw} ${formatLikeLiteral(`${r.value.trim()}%`, engine, meta)}`
        break
      case 'ends_with':
        expr = `${colRef} ${likeKw} ${formatLikeLiteral(`%${r.value.trim()}`, engine, meta)}`
        break
      case 'between':
        expr = `${colRef} BETWEEN ${formatLiteral(r.value, engine, meta)} AND ${formatLiteral(r.value2, engine, meta)}`
        break
      case 'in':
      case 'not_in': {
        const items = parseList(r.value).map((v) => formatLiteral(v.text, engine, meta))
        if (items.length === 0) continue
        expr = `${colRef} ${r.op === 'in' ? 'IN' : 'NOT IN'} (${items.join(', ')})`
        break
      }
      case 'is_null':
        expr = `${colRef} IS NULL`
        break
      case 'is_not_null':
        expr = `${colRef} IS NOT NULL`
        break
      case 'is_empty':
        expr = `${colRef} = ''`
        break
      case 'is_not_empty':
        expr = `${colRef} <> ''`
        break
    }

    if (!expr) continue
    if (parts.length === 0) parts.push(expr)
    else parts.push(`${r.logic} ${expr}`)
  }

  return parts.join(' ')
}

interface FilterSortPanelProps {
  open: boolean
  onToggleOpen: () => void
  /** Doğruysa uygulanan koşul elle yazılan metindir (rawFilter) */
  rawMode: boolean
  onRawModeChange: (raw: boolean) => void
  engine: DbEngine
  columns: FilterColumnMeta[]
  filters: FilterRule[]
  onFiltersChange: (rules: FilterRule[]) => void
  sorts: SortRule[]
  onSortsChange: (rules: SortRule[]) => void
  rawFilter: string
  onRawFilterChange: (val: string) => void
  onApply: () => void
  onClearAll: () => void
}

export function FilterSortPanel({
  open,
  onToggleOpen,
  rawMode,
  onRawModeChange,
  engine,
  columns,
  filters,
  onFiltersChange,
  sorts,
  onSortsChange,
  rawFilter,
  onRawFilterChange,
  onApply,
  onClearAll,
}: FilterSortPanelProps) {
  const previewWhere = useMemo(
    () => (rawMode ? rawFilter.trim() : buildWhereFromRules(filters, columns, engine)),
    [rawMode, rawFilter, filters, columns, engine]
  )

  const activeFilterCount = rawMode
    ? rawFilter.trim()
      ? 1
      : 0
    : filters.filter((f) => f.enabled && f.column && (NO_VALUE_OPS.has(f.op) || f.value.trim() !== '')).length

  const activeSortCount = sorts.filter((s) => s.enabled && s.column).length

  // Yazarken yarım kalan koşul için uyarı yanıp sönmesin: Enter'a ya da kutudan çıkışa kadar beklenir
  const [typing, setTyping] = useState(false)

  const changeFilters = (next: FilterRule[]) => {
    onRawModeChange(false)
    onFiltersChange(next)
  }

  const typeWhere = (text: string) => {
    setTyping(true)
    onRawFilterChange(text)
    onRawModeChange(true)
    const parsed = parseWhere(text, columns, engine)
    if (!parsed) return
    const active = filters.filter((f) => f.enabled)
    const stamp = Date.now()
    onFiltersChange([
      ...parsed.map((r, i) => ({ ...r, id: active[i]?.id ?? `t_${stamp}_${i}` })),
      ...filters.filter((f) => !f.enabled),
    ])
  }

  const unparsed = useMemo(
    () => !typing && rawMode && rawFilter.trim() !== '' && parseWhere(rawFilter, columns, engine) === null,
    [typing, rawMode, rawFilter, columns, engine]
  )

  const addFilter = () => {
    const firstCol = columns[0]?.name ?? ''
    changeFilters([
      ...filters,
      {
        id: `f_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        enabled: true,
        logic: 'AND',
        column: firstCol,
        op: '=',
        value: '',
        value2: '',
      },
    ])
  }

  const addSort = () => {
    const used = new Set(sorts.map((s) => s.column))
    const nextCol = columns.find((c) => !used.has(c.name))?.name ?? columns[0]?.name ?? ''
    onSortsChange([
      ...sorts,
      {
        id: `s_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        enabled: true,
        column: nextCol,
        dir: 'ASC',
      },
    ])
  }

  // Alt alta / Excel'den yapıştırılan listeyi IN değerlerine çevirir
  const handleValuePaste = (e: React.ClipboardEvent<HTMLInputElement>, rule: FilterRule) => {
    const text = e.clipboardData.getData('text').trim()
    const isList = rule.op === 'in' || rule.op === 'not_in'
    const multiline = /[\r\n\t]/.test(text)
    const canSwitch = rule.op === '=' || rule.op === '!='
    if (!(isList && (multiline || /^(\(|in\s*\()|;/i.test(text))) && !(canSwitch && multiline)) return

    const items = parseList(text)
    if (items.length === 0) return
    e.preventDefault()

    const input = e.currentTarget
    const before = rule.value.slice(0, input.selectionStart ?? 0).replace(/[,\s]+$/, '')
    const after = rule.value.slice(input.selectionEnd ?? rule.value.length).replace(/^[,\s]+/, '')
    const value = [before, formatFilterList(items), after].filter(Boolean).join(', ')
    const op: FilterOperator = canSwitch ? (rule.op === '=' ? 'in' : 'not_in') : rule.op
    changeFilters(filters.map((x) => (x.id === rule.id ? { ...x, op, value } : x)))
  }

  const handleRawPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const input = e.currentTarget
    const start = input.selectionStart ?? input.value.length
    const list = sqlListForPaste(input.value.slice(0, start), e.clipboardData.getData('text'), engine)
    if (list === null) return
    e.preventDefault()
    typeWhere(input.value.slice(0, start) + list + input.value.slice(input.selectionEnd ?? start))
  }

  const previewOrder = sorts
    .filter((s) => s.enabled && s.column)
    .map((s) => `${quoteIdent(s.column, engine)} ${s.dir}`)
    .join(', ')

  return (
    <div
      className="border-b shrink-0 transition-all"
      style={{ background: 'var(--bg-chrome)', borderColor: 'var(--border)' }}
    >
      {/* Compact Header Strip */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 flex-wrap overflow-hidden">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onToggleOpen}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-semibold transition-colors hover:bg-[var(--bg-hover)]"
            style={{
              background: activeFilterCount + activeSortCount > 0 ? 'var(--accent-soft)' : 'transparent',
              color: activeFilterCount + activeSortCount > 0 ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            <Filter size={12.5} />
            <span>{L('Filtre & Sıralama')}</span>
            {(activeFilterCount > 0 || activeSortCount > 0) && (
              <span
                className="px-1.5 py-0.2 rounded-full text-[10px] font-bold tabular-nums"
                style={{ background: 'var(--accent-solid)', color: '#fff' }}
              >
                {activeFilterCount + activeSortCount}
              </span>
            )}
            {open ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          </button>

          {/* Compact live SQL summary when collapsed */}
          {!open && (previewWhere || previewOrder) && (
            <code
              className="truncate max-w-[460px] text-[11px] font-mono-sql px-2 py-0.5 rounded"
              style={{ background: 'var(--bg-editor)', color: 'var(--text-muted)' }}
            >
              {previewWhere ? `WHERE ${previewWhere}` : ''}
              {previewWhere && previewOrder ? '  ' : ''}
              {previewOrder ? `ORDER BY ${previewOrder}` : ''}
            </code>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {(filters.length > 0 || sorts.length > 0 || rawFilter.trim() !== '') && (
            <button
              type="button"
              onClick={onClearAll}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-muted)' }}
            >
              <RotateCcw size={11.5} /> {L('Temizle')}
            </button>
          )}
          <button
            type="button"
            onClick={onApply}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-lg text-[11.5px] font-semibold text-white transition-all hover:brightness-110"
            style={{ background: 'var(--accent-solid)' }}
            title={L('Filtre ve sıralamayı uygula (Enter)')}
          >
            <Play size={10.5} fill="currentColor" /> {L('Uygula')}
          </button>
        </div>
      </div>

      {/* Expanded Builder Area */}
      {open && (
        <div
          className="px-3 pb-2.5 pt-1.5 border-t space-y-2.5 max-h-[235px] overflow-y-auto"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-sidebar)' }}
        >
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 min-w-0">
              {/* LEFT: Filters (8 cols) */}
              <div className="lg:col-span-8 space-y-1.5 min-w-0" style={{ opacity: unparsed ? 0.45 : 1 }}>
                <div className="flex items-center justify-between">
                  <span className="text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>
                    {L('Filtre Kuralları (WHERE)')}
                  </span>
                  <button
                    type="button"
                    onClick={addFilter}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold transition-colors hover:brightness-110"
                    style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    <Plus size={11.5} /> {L('Filtre Ekle')}
                  </button>
                </div>

                {filters.length === 0 ? (
                  <button
                    type="button"
                    onClick={addFilter}
                    className="w-full py-2 px-3 rounded-xl border border-dashed text-[11.5px] text-left transition-colors hover:border-[var(--accent-ring)]"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--text-dim)' }}
                  >
                    {L('+ Bir filtre kuralı eklemek için tıklayın (ör: Numara içerir "D19", Id > 41590...)')}
                  </button>
                ) : (
                  <div className="space-y-1.5">
                    {filters.map((rule, idx) => {
                      const needsVal = !NO_VALUE_OPS.has(rule.op)
                      const isBetween = rule.op === 'between'
                      return (
                        <div
                          key={rule.id}
                          className="flex items-center gap-1.5 flex-wrap animate-fade"
                          style={{ opacity: rule.enabled ? 1 : 0.5 }}
                        >
                          {/* Enable checkbox (Navicat signature!) */}
                          <input
                            type="checkbox"
                            checked={rule.enabled}
                            title={L('Kuralı geçici olarak aç/kapat')}
                            onChange={(e) =>
                              changeFilters(
                                filters.map((x) => (x.id === rule.id ? { ...x, enabled: e.target.checked } : x))
                              )
                            }
                            className="accent-sky-500 cursor-pointer shrink-0"
                          />

                          {/* AND / OR toggle pill */}
                          {idx === 0 ? (
                            <span
                              className="w-[46px] text-center text-[10px] font-mono-sql font-bold px-1.5 py-1 rounded-md shrink-0"
                              style={{ background: 'var(--bg-editor)', color: 'var(--text-dim)' }}
                            >
                              WHERE
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                changeFilters(
                                  filters.map((x) =>
                                    x.id === rule.id ? { ...x, logic: x.logic === 'AND' ? 'OR' : 'AND' } : x
                                  )
                                )
                              }
                              title={L('AND / OR değiştir')}
                              className="w-[46px] text-center text-[10px] font-mono-sql font-bold px-1.5 py-1 rounded-md border shrink-0 transition-colors hover:border-[var(--accent)]"
                              style={{
                                background: rule.logic === 'OR' ? 'var(--warn-soft)' : 'var(--accent-soft)',
                                borderColor: rule.logic === 'OR' ? 'rgba(245,158,11,0.35)' : 'var(--accent-ring)',
                                color: rule.logic === 'OR' ? 'var(--warn)' : 'var(--accent)',
                              }}
                            >
                              {rule.logic}
                            </button>
                          )}

                          {/* Column selector */}
                          <select
                            value={rule.column}
                            onChange={(e) =>
                              changeFilters(
                                filters.map((x) => (x.id === rule.id ? { ...x, column: e.target.value } : x))
                              )
                            }
                            className="px-2 py-1 rounded-lg border text-[11.5px] font-mono-sql outline-none focus:border-[var(--accent)] max-w-[185px]"
                            style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                          >
                            {columns.map((c) => (
                              <option key={c.name} value={c.name}>
                                {c.name} ({c.dataType})
                              </option>
                            ))}
                          </select>

                          {/* Operator selector */}
                          <select
                            value={rule.op}
                            onChange={(e) =>
                              changeFilters(
                                filters.map((x) =>
                                  x.id === rule.id ? { ...x, op: e.target.value as FilterOperator } : x
                                )
                              )
                            }
                            className="px-2 py-1 rounded-lg border text-[11.5px] outline-none focus:border-[var(--accent)]"
                            style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--warn)' }}
                          >
                            {OPERATOR_OPTIONS.map((o) => (
                              <option key={o.value} value={o.value}>
                                {o.label}
                              </option>
                            ))}
                          </select>

                          {/* Value input(s) */}
                          {needsVal && (
                            <input
                              value={rule.value}
                              onPaste={(e) => handleValuePaste(e, rule)}
                              onChange={(e) =>
                                changeFilters(
                                  filters.map((x) => (x.id === rule.id ? { ...x, value: e.target.value } : x))
                                )
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') onApply()
                              }}
                              placeholder={
                                rule.op === 'in' || rule.op === 'not_in'
                                  ? '5010, 5011, 5012'
                                  : isBetween
                                  ? L('Başlangıç')
                                  : L('Değer...')
                              }
                              className="flex-1 min-w-[110px] px-2.5 py-1 rounded-lg border text-[11.5px] font-mono-sql outline-none focus:border-[var(--accent)]"
                              style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                            />
                          )}

                          {isBetween && (
                            <>
                              <span className="text-[10.5px] font-mono-sql" style={{ color: 'var(--text-dim)' }}>AND</span>
                              <input
                                value={rule.value2}
                                onChange={(e) =>
                                  changeFilters(
                                    filters.map((x) => (x.id === rule.id ? { ...x, value2: e.target.value } : x))
                                  )
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') onApply()
                                }}
                                placeholder={L('Bitiş')}
                                className="flex-1 min-w-[95px] px-2.5 py-1 rounded-lg border text-[11.5px] font-mono-sql outline-none focus:border-[var(--accent)]"
                                style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                              />
                            </>
                          )}

                          <button
                            type="button"
                            onClick={() => changeFilters(filters.filter((x) => x.id !== rule.id))}
                            title={L('Kuralı sil')}
                            className="p-1 rounded-lg hover:bg-[var(--err-soft)] transition-colors shrink-0"
                            style={{ color: 'var(--text-dim)' }}
                          >
                            <Trash2 size={12.5} />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {/* RIGHT: Multi-column Sorting (4 cols) */}
              <div className="lg:col-span-4 space-y-1.5 lg:border-l lg:pl-3 min-w-0" style={{ borderColor: 'var(--border)' }}>
                <div className="flex items-center justify-between">
                  <span className="text-[10.5px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-dim)' }}>
                    {L('Sıralama (ORDER BY)')}
                  </span>
                  <button
                    type="button"
                    onClick={addSort}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold transition-colors hover:brightness-110"
                    style={{ background: 'var(--pg-soft)', color: 'var(--pg)' }}
                  >
                    <Plus size={11.5} /> {L('Sırala')}
                  </button>
                </div>

                {sorts.length === 0 ? (
                  <button
                    type="button"
                    onClick={addSort}
                    className="w-full py-2 px-3 rounded-xl border border-dashed text-[11.5px] text-left transition-colors hover:border-[var(--pg)]"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--text-dim)' }}
                  >
                    {L('+ Çoklu sütun sıralama ekle (veya başlıktaki oka tıkla)')}
                  </button>
                ) : (
                  <div className="space-y-1.5">
                    {sorts.map((sr) => (
                      <div
                        key={sr.id}
                        className="flex items-center gap-1.5 animate-fade"
                        style={{ opacity: sr.enabled ? 1 : 0.5 }}
                      >
                        <input
                          type="checkbox"
                          checked={sr.enabled}
                          title={L('Sıralamayı aç/kapat')}
                          onChange={(e) =>
                            onSortsChange(
                              sorts.map((x) => (x.id === sr.id ? { ...x, enabled: e.target.checked } : x))
                            )
                          }
                          className="accent-indigo-500 cursor-pointer shrink-0"
                        />
                        <select
                          value={sr.column}
                          onChange={(e) =>
                            onSortsChange(
                              sorts.map((x) => (x.id === sr.id ? { ...x, column: e.target.value } : x))
                            )
                          }
                          className="flex-1 min-w-0 px-2 py-1 rounded-lg border text-[11.5px] font-mono-sql outline-none focus:border-[var(--accent)]"
                          style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
                        >
                          {columns.map((c) => (
                            <option key={c.name} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            onSortsChange(
                              sorts.map((x) =>
                                x.id === sr.id ? { ...x, dir: x.dir === 'ASC' ? 'DESC' : 'ASC' } : x
                              )
                            )
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[10.5px] font-bold shrink-0 transition-colors"
                          style={{
                            background: sr.dir === 'DESC' ? 'var(--warn-soft)' : 'var(--accent-soft)',
                            borderColor: sr.dir === 'DESC' ? 'rgba(245,158,11,0.35)' : 'var(--accent-ring)',
                            color: sr.dir === 'DESC' ? 'var(--warn)' : 'var(--accent)',
                          }}
                        >
                          {sr.dir === 'DESC' ? <ArrowDown size={11} /> : <ArrowUp size={11} />}
                          {sr.dir}
                        </button>
                        <button
                          type="button"
                          onClick={() => onSortsChange(sorts.filter((x) => x.id !== sr.id))}
                          className="p-1 rounded-lg hover:bg-[var(--err-soft)] shrink-0"
                          style={{ color: 'var(--text-dim)' }}
                        >
                          <Trash2 size={12.5} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

          {/* Live SQL Preview Strip */}
          <div
            className="flex items-center gap-2 px-2.5 py-1 rounded-lg border text-[11px] font-mono-sql focus-within:border-[var(--accent)]"
            style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
          >
            <span className="text-[10px] font-bold uppercase shrink-0" style={{ color: 'var(--text-dim)' }}>
              SQL:
            </span>
            <span className="shrink-0" style={{ color: 'var(--accent)' }}>{engine === 'mongodb' ? 'JSON' : 'WHERE'}</span>
            <input
              value={rawMode ? rawFilter : previewWhere}
              onChange={(e) => typeWhere(e.target.value)}
              onPaste={handleRawPaste}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                setTyping(false)
                onApply()
              }}
              onBlur={() => setTyping(false)}
              aria-label={L('WHERE koşulu')}
              placeholder={L('Koşulu elle de yazabilirsiniz (Enter: uygula)')}
              spellCheck={false}
              className="flex-1 min-w-[180px] bg-transparent outline-none text-[11.5px] font-mono-sql py-0.5"
              style={{ color: 'var(--text)' }}
            />
            {previewOrder && (
              <span className="shrink-0 truncate max-w-[40%]">
                <span style={{ color: 'var(--pg)' }}>ORDER BY</span> {previewOrder}
              </span>
            )}
          </div>
          {unparsed && engine !== 'mongodb' && (
            <div className="text-[11px] px-1" style={{ color: 'var(--warn)' }}>
              {L('Bu koşul kurallarla gösterilemiyor; yazdığınız haliyle uygulanır. Kurallarda değişiklik yaparsanız metnin yerine geçer.')}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
