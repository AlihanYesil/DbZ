import { useMemo, useState } from 'react'
import {
  ArrowRight,
  Check,
  Code2,
  Filter,
  GitMerge,
  Play,
  Plus,
  Search,
  SortAsc,
  Table2,
  Trash2,
  X,
} from 'lucide-react'
import { CompletionItem, DbEngine } from '../types/db'
import { quoteIdent, sqlString } from '../lib/utils'
import { L } from '../i18n'

interface SelectedTable {
  key: string
  schema: string
  table: string
  alias: string
  columns: string[]
  selectedCols: string[]
}

interface JoinRule {
  id: string
  type: 'INNER JOIN' | 'LEFT JOIN' | 'RIGHT JOIN' | 'FULL OUTER JOIN'
  fromKey: string
  fromCol: string
  toKey: string
  toCol: string
}

interface WhereRule {
  id: string
  logic: 'AND' | 'OR'
  column: string // alias.col
  op: '=' | '!=' | '>' | '<' | '>=' | '<=' | 'LIKE' | 'ILIKE' | 'IN' | 'IS NULL' | 'IS NOT NULL'
  value: string
}

interface OrderRule {
  id: string
  column: string
  dir: 'ASC' | 'DESC'
}

interface QueryBuilderProps {
  engine: DbEngine
  completions?: CompletionItem[]
  onRunSql: (sql: string) => void
  onSendToEditor: (sql: string) => void
}

const OPERATORS: WhereRule['op'][] = [
  '=',
  '!=',
  '>',
  '<',
  '>=',
  '<=',
  'LIKE',
  'ILIKE',
  'IN',
  'IS NULL',
  'IS NOT NULL',
]

export function QueryBuilder({
  engine,
  completions = [],
  onRunSql,
  onSendToEditor,
}: QueryBuilderProps) {
  const [tableSearch, setTableSearch] = useState('')
  const [selectedTables, setSelectedTables] = useState<SelectedTable[]>([])
  const [joins, setJoins] = useState<JoinRule[]>([])
  const [wheres, setWheres] = useState<WhereRule[]>([])
  const [orders, setOrders] = useState<OrderRule[]>([])
  const [distinct, setDistinct] = useState(false)
  const [limit, setLimit] = useState<number>(100)
  const [builderTab, setBuilderTab] = useState<'where' | 'join' | 'order'>('where')

  const filteredTables = useMemo(() => {
    const q = tableSearch.trim().toLowerCase()
    if (!q) return completions
    return completions.filter(
      (c) =>
        c.table.toLowerCase().includes(q) ||
        c.schema.toLowerCase().includes(q)
    )
  }, [completions, tableSearch])

  const allAvailableCols = useMemo(() => {
    const list: Array<{ label: string; value: string }> = []
    for (const t of selectedTables) {
      for (const c of t.columns) {
        list.push({ label: `${t.alias}.${c}`, value: `${t.alias}.${c}` })
      }
    }
    return list
  }, [selectedTables])

  const addTable = (item: CompletionItem) => {
    const key = `${item.schema}.${item.table}`
    if (selectedTables.some((t) => t.key === key)) return

    const baseAlias = item.table.replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toLowerCase() || 't'
    let alias = baseAlias
    let n = 2
    while (selectedTables.some((t) => t.alias === alias)) {
      alias = `${baseAlias}${n++}`
    }

    const next: SelectedTable = {
      key,
      schema: item.schema,
      table: item.table,
      alias,
      columns: item.columns,
      selectedCols: [...item.columns],
    }

    // Smart auto-suggest JOIN when adding a 2nd+ table
    if (selectedTables.length > 0) {
      const prev = selectedTables[selectedTables.length - 1]
      const matchingCol =
        item.columns.find((c) => c === `${prev.table}_id` || c === `${prev.table.replace(/s$/, '')}_id`) ||
        prev.columns.find((c) => c === `${item.table}_id` || c === `${item.table.replace(/s$/, '')}_id`)

      if (matchingCol) {
        const fromHas = prev.columns.includes(matchingCol)
        setJoins((j) => [
          ...j,
          {
            id: `j_${Date.now()}`,
            type: 'INNER JOIN',
            fromKey: prev.key,
            fromCol: fromHas ? matchingCol : prev.columns.includes('id') ? 'id' : prev.columns[0] ?? '',
            toKey: next.key,
            toCol: fromHas ? (item.columns.includes('id') ? 'id' : item.columns[0] ?? '') : matchingCol,
          },
        ])
      } else {
        setJoins((j) => [
          ...j,
          {
            id: `j_${Date.now()}`,
            type: 'INNER JOIN',
            fromKey: prev.key,
            fromCol: prev.columns[0] ?? '',
            toKey: next.key,
            toCol: item.columns[0] ?? '',
          },
        ])
      }
    }

    setSelectedTables((prev) => [...prev, next])
  }

  const removeTable = (key: string) => {
    setSelectedTables((prev) => prev.filter((t) => t.key !== key))
    setJoins((prev) => prev.filter((j) => j.fromKey !== key && j.toKey !== key))
  }

  const toggleColumn = (key: string, col: string) => {
    setSelectedTables((prev) =>
      prev.map((t) => {
        if (t.key !== key) return t
        const has = t.selectedCols.includes(col)
        return {
          ...t,
          selectedCols: has ? t.selectedCols.filter((c) => c !== col) : [...t.selectedCols, col],
        }
      })
    )
  }

  const setAllCols = (key: string, checked: boolean) => {
    setSelectedTables((prev) =>
      prev.map((t) => (t.key === key ? { ...t, selectedCols: checked ? [...t.columns] : [] } : t))
    )
  }

  const generatedSql = useMemo(() => {
    if (selectedTables.length === 0) return ''
    const q = (id: string) => quoteIdent(id, engine)

    const selectItems: string[] = []
    for (const t of selectedTables) {
      for (const c of t.selectedCols) {
        selectItems.push(`  ${t.alias}.${q(c)}`)
      }
    }
    const selectBody = selectItems.length > 0 ? selectItems.join(',\n') : '  *'
    const distKw = distinct ? 'DISTINCT ' : ''
    const topKw = engine === 'mssql' && limit > 0 ? `TOP (${limit}) ` : ''

    const first = selectedTables[0]
    const lines: string[] = [
      `SELECT ${distKw}${topKw}`,
      selectBody,
      `FROM ${q(first.schema)}.${q(first.table)} AS ${first.alias}`,
    ]

    for (const t of selectedTables.slice(1)) {
      const joinRule = joins.find((j) => j.toKey === t.key || j.fromKey === t.key)
      const fromTbl = selectedTables.find((x) => x.key === (joinRule?.fromKey === t.key ? joinRule.toKey : joinRule?.fromKey)) ?? first
      const leftCol = joinRule?.fromKey === t.key ? joinRule.toCol : joinRule?.fromCol
      const rightCol = joinRule?.fromKey === t.key ? joinRule.fromCol : joinRule?.toCol
      if (joinRule && leftCol && rightCol) {
        lines.push(
          `${joinRule.type} ${q(t.schema)}.${q(t.table)} AS ${t.alias} ON ${fromTbl.alias}.${q(leftCol)} = ${t.alias}.${q(rightCol)}`
        )
      } else {
        lines.push(`CROSS JOIN ${q(t.schema)}.${q(t.table)} AS ${t.alias}`)
      }
    }

    const validWheres = wheres.filter((w) => w.column)
    if (validWheres.length > 0) {
      lines.push('WHERE')
      validWheres.forEach((w, idx) => {
        const prefix = idx === 0 ? '  ' : `  ${w.logic} `
        const [al, col] = w.column.split('.')
        const colRef = col ? `${al}.${q(col)}` : q(w.column)
        if (w.op === 'IS NULL' || w.op === 'IS NOT NULL') {
          lines.push(`${prefix}${colRef} ${w.op}`)
        } else if (w.op === 'IN') {
          const vals = w.value
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)
            .map((v) => (/^-?\d+(\.\d+)?$/.test(v) ? v : sqlString(v, engine)))
            .join(', ')
          lines.push(`${prefix}${colRef} IN (${vals || "''"})`)
        } else {
          const isNum = w.op !== 'LIKE' && w.op !== 'ILIKE' && /^-?\d+(\.\d+)?$/.test(w.value.trim())
          const formattedVal = isNum ? w.value.trim() : sqlString(w.value, engine)
          lines.push(`${prefix}${colRef} ${w.op} ${formattedVal}`)
        }
      })
    }

    const validOrders = orders.filter((o) => o.column)
    if (validOrders.length > 0) {
      const orderStr = validOrders
        .map((o) => {
          const [al, col] = o.column.split('.')
          return `${col ? `${al}.${q(col)}` : q(o.column)} ${o.dir}`
        })
        .join(', ')
      lines.push(`ORDER BY ${orderStr}`)
    }

    if (engine !== 'mssql' && limit > 0) {
      lines.push(`LIMIT ${limit}`)
    }

    return lines.join('\n') + ';'
  }, [selectedTables, joins, wheres, orders, distinct, limit, engine])

  return (
    <div className="flex w-full h-full overflow-hidden" style={{ background: 'var(--bg-editor)' }}>
      {/* Left: Table Picker */}
      <div
        className="w-[225px] shrink-0 flex flex-col border-r overflow-hidden"
        style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border)' }}
      >
        <div className="px-3 pt-2.5 pb-1.5 text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
          {L('Tablo Seç (')}{completions.length})
        </div>
        <div className="px-2.5 pb-2">
          <div className="relative">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-dim)' }} />
            <input
              value={tableSearch}
              onChange={(e) => setTableSearch(e.target.value)}
              placeholder={L('Tablo ara...')}
              className="w-full pl-7 pr-2 py-1 rounded-lg text-[11.5px] outline-none border"
              style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-1.5 pb-3 space-y-0.5">
          {filteredTables.length === 0 ? (
            <div className="px-3 py-6 text-center text-[11.5px]" style={{ color: 'var(--text-dim)' }}>
              {completions.length === 0
                ? L('Önce sol gezginden bağlantıyı açın.')
                : L('Tablo bulunamadı.')}
            </div>
          ) : (
            filteredTables.map((item) => {
              const key = `${item.schema}.${item.table}`
              const added = selectedTables.some((t) => t.key === key)
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => (added ? removeTable(key) : addTable(item))}
                  className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    background: added ? 'var(--bg-active)' : 'transparent',
                    color: added ? 'var(--accent)' : 'var(--text-secondary)',
                  }}
                >
                  <Table2 size={12.5} className="shrink-0" />
                  <span className="flex-1 truncate font-mono-sql">{item.table}</span>
                  {added && <Check size={12} className="shrink-0" />}
                </button>
              )
            })
          )}
        </div>
      </div>

      {/* Right: Visual Canvas + Rules + Live SQL */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Selected Tables & Column Checkboxes */}
        <div className="flex-1 overflow-auto p-3.5 bg-dot-grid">
          {selectedTables.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center gap-2 text-center" style={{ color: 'var(--text-muted)' }}>
              <Table2 size={28} className="opacity-30" />
              <div className="text-[13.5px] font-medium">{L('Sol listeden tablo seçerek başlayın')}</div>
              <div className="text-[11.5px] opacity-80">
                {L('İstediğiniz sütunları işaretleyin, JOIN / WHERE / ORDER BY ekleyin ve tek tıkla çalıştırın.')}
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-3 items-start">
              {selectedTables.map((t) => (
                <div
                  key={t.key}
                  className="w-[235px] rounded-xl border overflow-hidden animate-pop"
                  style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-strong)', boxShadow: 'var(--shadow-md)' }}
                >
                  <div
                    className="flex items-center justify-between px-3 py-2 border-b"
                    style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Table2 size={12.5} style={{ color: 'var(--accent)' }} />
                      <span className="text-[12px] font-semibold truncate">{t.table}</span>
                      <span className="text-[10px] font-mono-sql px-1.5 py-0.2 rounded" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
                        {t.alias}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeTable(t.key)}
                      className="p-0.5 rounded hover:bg-[var(--bg-hover)]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="flex items-center justify-between px-3 py-1 border-b text-[10.5px]" style={{ borderColor: 'var(--border)', color: 'var(--text-dim)' }}>
                    <span>{t.selectedCols.length} / {t.columns.length} {L('seçili')}</span>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setAllCols(t.key, true)} className="hover:underline" style={{ color: 'var(--accent)' }}>{L('Tümü')}</button>
                      <button type="button" onClick={() => setAllCols(t.key, false)} className="hover:underline">{L('Temizle')}</button>
                    </div>
                  </div>
                  <div className="max-h-[170px] overflow-y-auto p-1.5 space-y-0.5">
                    {t.columns.map((col) => {
                      const checked = t.selectedCols.includes(col)
                      return (
                        <label
                          key={col}
                          className="flex items-center gap-2 px-2 py-1 rounded-md cursor-pointer text-[11.5px] font-mono-sql hover:bg-[var(--bg-hover)]"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleColumn(t.key, col)}
                            className="accent-sky-500 rounded"
                          />
                          <span className="truncate" style={{ color: checked ? 'var(--text)' : 'var(--text-dim)' }}>
                            {col}
                          </span>
                        </label>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Rule Builders (WHERE / JOIN / ORDER) */}
        {selectedTables.length > 0 && (
          <div className="border-t shrink-0" style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border)' }}>
            <div className="flex items-center justify-between px-3 py-1.5 border-b" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center gap-1">
                <MiniTab active={builderTab === 'where'} onClick={() => setBuilderTab('where')} icon={<Filter size={12} />} label={`WHERE (${wheres.length})`} />
                <MiniTab active={builderTab === 'join'} onClick={() => setBuilderTab('join')} icon={<GitMerge size={12} />} label={`JOIN (${joins.length})`} />
                <MiniTab active={builderTab === 'order'} onClick={() => setBuilderTab('order')} icon={<SortAsc size={12} />} label={`ORDER (${orders.length})`} />
              </div>
              <div className="flex items-center gap-3 text-[11.5px]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                  <input type="checkbox" checked={distinct} onChange={(e) => setDistinct(e.target.checked)} className="accent-sky-500" />
                  DISTINCT
                </label>
                <div className="flex items-center gap-1.5">
                  <span style={{ color: 'var(--text-muted)' }}>{engine === 'mssql' ? 'TOP' : 'LIMIT'}</span>
                  <select
                    value={limit}
                    onChange={(e) => setLimit(Number(e.target.value))}
                    className="px-1.5 py-0.5 rounded border text-[11px] outline-none"
                    style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
                  >
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                    <option value={500}>500</option>
                    <option value={1000}>1.000</option>
                    <option value={0}>{L('Tümü')}</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="max-h-[115px] overflow-y-auto px-3 py-2 space-y-1.5">
              {builderTab === 'where' && (
                <>
                  {wheres.map((w, idx) => (
                    <div key={w.id} className="flex items-center gap-1.5">
                      {idx > 0 && (
                        <select
                          value={w.logic}
                          onChange={(e) => setWheres((prev) => prev.map((x) => (x.id === w.id ? { ...x, logic: e.target.value as 'AND' | 'OR' } : x)))}
                          className="px-1.5 py-1 rounded-md border text-[11px] font-semibold outline-none"
                          style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--accent)' }}
                        >
                          <option value="AND">AND</option>
                          <option value="OR">OR</option>
                        </select>
                      )}
                      <select
                        value={w.column}
                        onChange={(e) => setWheres((prev) => prev.map((x) => (x.id === w.id ? { ...x, column: e.target.value } : x)))}
                        className="px-2 py-1 rounded-md border text-[11.5px] font-mono-sql outline-none min-w-[140px]"
                        style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
                      >
                        {allAvailableCols.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                      </select>
                      <select
                        value={w.op}
                        onChange={(e) => setWheres((prev) => prev.map((x) => (x.id === w.id ? { ...x, op: e.target.value as WhereRule['op'] } : x)))}
                        className="px-2 py-1 rounded-md border text-[11.5px] font-mono-sql outline-none"
                        style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--warn)' }}
                      >
                        {OPERATORS.map((op) => <option key={op} value={op}>{op}</option>)}
                      </select>
                      {w.op !== 'IS NULL' && w.op !== 'IS NOT NULL' && (
                        <input
                          value={w.value}
                          onChange={(e) => setWheres((prev) => prev.map((x) => (x.id === w.id ? { ...x, value: e.target.value } : x)))}
                          placeholder={w.op === 'IN' ? '1, 2, 3' : w.op.includes('LIKE') ? L('%metin%') : L('Değer...')}
                          className="flex-1 px-2.5 py-1 rounded-md border text-[11.5px] font-mono-sql outline-none"
                          style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
                        />
                      )}
                      <button type="button" onClick={() => setWheres((prev) => prev.filter((x) => x.id !== w.id))} className="p-1 rounded hover:bg-[var(--err-soft)]" style={{ color: 'var(--err)' }}>
                        <Trash2 size={12.5} />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setWheres((prev) => [
                        ...prev,
                        { id: `w_${Date.now()}`, logic: 'AND', column: allAvailableCols[0]?.value ?? '', op: '=', value: '' },
                      ])
                    }
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--accent)' }}
                  >
                    <Plus size={12.5} /> {L('Koşul Ekle')}
                  </button>
                </>
              )}

              {builderTab === 'join' && (
                <>
                  {joins.length === 0 ? (
                    <div className="text-[11.5px] py-1" style={{ color: 'var(--text-dim)' }}>
                      {L('Birden fazla tablo seçtiğinizde JOIN otomatik önerilir.')}
                    </div>
                  ) : (
                    joins.map((j) => {
                      const fromTbl = selectedTables.find((t) => t.key === j.fromKey)
                      const toTbl = selectedTables.find((t) => t.key === j.toKey)
                      if (!fromTbl || !toTbl) return null
                      return (
                        <div key={j.id} className="flex items-center gap-1.5 flex-wrap text-[11.5px]">
                          <select
                            value={j.type}
                            onChange={(e) => setJoins((prev) => prev.map((x) => (x.id === j.id ? { ...x, type: e.target.value as JoinRule['type'] } : x)))}
                            className="px-2 py-1 rounded-md border font-semibold outline-none"
                            style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--pg)' }}
                          >
                            <option value="INNER JOIN">INNER JOIN</option>
                            <option value="LEFT JOIN">LEFT JOIN</option>
                            <option value="RIGHT JOIN">RIGHT JOIN</option>
                            <option value="FULL OUTER JOIN">FULL OUTER JOIN</option>
                          </select>
                          <select
                            value={j.fromCol}
                            onChange={(e) => setJoins((prev) => prev.map((x) => (x.id === j.id ? { ...x, fromCol: e.target.value } : x)))}
                            className="px-2 py-1 rounded-md border font-mono-sql outline-none"
                            style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
                          >
                            {fromTbl.columns.map((c) => <option key={c} value={c}>{fromTbl.alias}.{c}</option>)}
                          </select>
                          <span className="font-mono-sql" style={{ color: 'var(--text-muted)' }}>=</span>
                          <select
                            value={j.toCol}
                            onChange={(e) => setJoins((prev) => prev.map((x) => (x.id === j.id ? { ...x, toCol: e.target.value } : x)))}
                            className="px-2 py-1 rounded-md border font-mono-sql outline-none"
                            style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
                          >
                            {toTbl.columns.map((c) => <option key={c} value={c}>{toTbl.alias}.{c}</option>)}
                          </select>
                        </div>
                      )
                    })
                  )}
                </>
              )}

              {builderTab === 'order' && (
                <>
                  {orders.map((o) => (
                    <div key={o.id} className="flex items-center gap-1.5">
                      <select
                        value={o.column}
                        onChange={(e) => setOrders((prev) => prev.map((x) => (x.id === o.id ? { ...x, column: e.target.value } : x)))}
                        className="px-2 py-1 rounded-md border text-[11.5px] font-mono-sql outline-none min-w-[160px]"
                        style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
                      >
                        {allAvailableCols.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                      </select>
                      <select
                        value={o.dir}
                        onChange={(e) => setOrders((prev) => prev.map((x) => (x.id === o.id ? { ...x, dir: e.target.value as 'ASC' | 'DESC' } : x)))}
                        className="px-2 py-1 rounded-md border text-[11.5px] font-semibold outline-none"
                        style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--accent)' }}
                      >
                        <option value="ASC">{L('ASC (Artan)')}</option>
                        <option value="DESC">{L('DESC (Azalan)')}</option>
                      </select>
                      <button type="button" onClick={() => setOrders((prev) => prev.filter((x) => x.id !== o.id))} className="p-1 rounded hover:bg-[var(--err-soft)]" style={{ color: 'var(--err)' }}>
                        <Trash2 size={12.5} />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setOrders((prev) => [
                        ...prev,
                        { id: `o_${Date.now()}`, column: allAvailableCols[0]?.value ?? '', dir: 'ASC' },
                      ])
                    }
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--accent)' }}
                  >
                    <Plus size={12.5} /> {L('Sıralama Ekle')}
                  </button>
                </>
              )}
            </div>

            {/* Action bar with live SQL preview */}
            <div className="flex items-center justify-between gap-2 px-3 py-2 border-t" style={{ background: 'var(--bg-chrome)', borderColor: 'var(--border)' }}>
              <code className="flex-1 truncate text-[11px] font-mono-sql" style={{ color: 'var(--text-muted)' }}>
                {generatedSql.replace(/\s+/g, ' ')}
              </code>
              <button
                type="button"
                onClick={() => onSendToEditor(generatedSql)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium border hover:bg-[var(--bg-hover)] shrink-0"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
              >
                <Code2 size={12.5} /> {L('Editöre Aktar')} <ArrowRight size={11.5} />
              </button>
              <button
                type="button"
                onClick={() => onRunSql(generatedSql)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold text-white shrink-0"
                style={{ background: 'var(--accent-solid)' }}
              >
                <Play size={12} fill="currentColor" /> {L('Çalıştır')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function MiniTab({ active, onClick, icon, label }: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium transition-colors"
      style={{
        background: active ? 'var(--bg-active)' : 'transparent',
        color: active ? 'var(--accent)' : 'var(--text-muted)',
      }}
    >
      {icon} {label}
    </button>
  )
}
