import React, { useEffect, useMemo, useRef, useState } from 'react'
import { FileCode2, ImageDown, KeyRound, LayoutGrid, Link2, Loader2, Minus, PencilRuler, Plus, RefreshCw, Table2, TableProperties } from 'lucide-react'
import { ConnectionProfile, SchemaDiagram } from '../types/db'
import { rpc } from '../lib/rpc'
import { dbQuery } from '../lib/dbQuery'
import { addForeignKeySql, CARD_W, diagramSvg, dropForeignKeySql, HEADER_H, Link, linkPath, modelSql, ROW_H, svgToPng } from '../lib/model'
import { saveBinary } from '../lib/saveFile'
import { TableRef } from '../lib/tableOps'
import { fullTools } from '../lib/utils'
import { TableDesigner } from './TableDialogs'
import { L } from '../i18n'

interface DiagramTabViewProps {
  connection: ConnectionProfile
  database: string
  schema: string
  onOpenTable: (schema: string, table: string) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

const TOOL = 'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] hover:bg-[var(--bg-hover)]'
const TOOL_STYLE = { color: 'var(--text-secondary)' }

export function DiagramTabView({ connection, database, schema, onOpenTable, onToast }: DiagramTabViewProps) {
  const [diagram, setDiagram] = useState<SchemaDiagram | null>(null)
  const [loading, setLoading] = useState(true)
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({})
  const [zoom, setZoom] = useState(0.92)
  const [hoveredTable, setHoveredTable] = useState<string | null>(null)
  const dragRef = useRef<{ name: string; startX: number; startY: number; origX: number; origY: number } | null>(null)
  const panRef = useRef<{ el: HTMLElement; startX: number; startY: number; left: number; top: number } | null>(null)

  // tasarlanan tablo, silinecek / eklenecek ilişki
  const [design, setDesign] = useState<{ table: TableRef; isNew: boolean } | null>(null)
  const [confirm, setConfirm] = useState<{ title: string; sql: string } | null>(null)
  const [busy, setBusy] = useState(false)
  // sütundan sütuna sürüklenen yeni ilişki
  const [linking, setLinking] = useState<{ table: string; column: string; x1: number; y1: number; x: number; y: number } | null>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const engine = connection.engine
  const editable = fullTools(engine)
  // SQLite var olan tabloya ilişki ekleyip çıkaramaz
  const linkable = editable && engine !== 'sqlite'
  const layoutKey = `dbz_model:${connection.id}:${database}:${schema}`

  const layoutTables = (d: SchemaDiagram, keep = false) => {
    const cols = Math.max(2, Math.ceil(Math.sqrt(d.tables.length)))
    const pos: Record<string, { x: number; y: number }> = {}
    let curY = 48
    let rowMaxH = 0
    d.tables.forEach((t, idx) => {
      const col = idx % cols
      if (col === 0 && idx > 0) {
        curY += rowMaxH + 56
        rowMaxH = 0
      }
      const h = HEADER_H + Math.min(t.columns.length, 14) * ROW_H + 14
      rowMaxH = Math.max(rowMaxH, h)
      pos[t.name] = { x: 48 + col * (CARD_W + 76), y: curY }
    })
    let saved: Record<string, { x: number; y: number }> = {}
    try {
      if (keep) saved = JSON.parse(localStorage.getItem(layoutKey) || '{}')
      else localStorage.removeItem(layoutKey)
    } catch {
      // bozuk kayıt: otomatik yerleşim
    }
    for (const t of d.tables) if (saved[t.name]) pos[t.name] = saved[t.name]
    setPositions(pos)
  }

  const load = async () => {
    setLoading(true)
    try {
      const d = await rpc<SchemaDiagram>('schema.diagram', {
        connectionId: connection.id,
        database,
        schema,
      })
      setDiagram(d)
      layoutTables(d, true)
    } catch (e) {
      onToast('error', L('ER diyagramı yüklenemedi'), (e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.id, database, schema])

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const pan = panRef.current
      if (pan) {
        pan.el.scrollLeft = pan.left - (e.clientX - pan.startX)
        pan.el.scrollTop = pan.top - (e.clientY - pan.startY)
        return
      }
      const dr = dragRef.current
      if (!dr) return
      const dx = (e.clientX - dr.startX) / zoom
      const dy = (e.clientY - dr.startY) / zoom
      setPositions((prev) => ({
        ...prev,
        [dr.name]: { x: Math.max(12, dr.origX + dx), y: Math.max(12, dr.origY + dy) },
      }))
    }
    const onUp = () => {
      // elle taşınan yerleşim saklanır
      if (dragRef.current) {
        setPositions((prev) => {
          localStorage.setItem(layoutKey, JSON.stringify(prev))
          return prev
        })
      }
      dragRef.current = null
      panRef.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [zoom, layoutKey])

  useEffect(() => {
    if (!linking) return
    const point = (e: MouseEvent) => {
      const box = canvasRef.current!.getBoundingClientRect()
      return { x: (e.clientX - box.left) / zoom, y: (e.clientY - box.top) / zoom }
    }
    const onMove = (e: MouseEvent) => setLinking((l) => l && { ...l, ...point(e) })
    const onUp = (e: MouseEvent) => {
      setLinking(null)
      const row = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-column]')
      if (!row) return
      const link: Link = { fromTable: linking.table, fromColumn: linking.column, toTable: row.dataset.table!, toColumn: row.dataset.column! }
      if (link.fromTable === link.toTable && link.fromColumn === link.toColumn) return
      setConfirm({ title: L('{0}.{1} → {2}.{3} ilişkisi eklensin mi?', link.fromTable, link.fromColumn, link.toTable, link.toColumn), sql: addForeignKeySql(engine, schema, link) })
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linking?.table, linking?.column, zoom])

  const applySql = async () => {
    setBusy(true)
    try {
      await dbQuery(connection.id, database, confirm!.sql)
      onToast('success', L('İlişki güncellendi'))
      setConfirm(null)
      await load()
    } catch (e) {
      onToast('error', L('Uygulanamadı'), (e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const exportModel = async (kind: 'svg' | 'png' | 'sql') => {
    if (!diagram) return
    try {
      const saved = await saveBinary(`${schema}-model.${kind}`, kind === 'sql' ? L('SQL betiği') : kind === 'svg' ? L('SVG resmi') : L('PNG resmi'), `.${kind}`, async () => {
        if (kind === 'sql') return new TextEncoder().encode(await modelSql(connection, database, schema, diagram.tables.map((t) => t.name)))
        const { svg, width, height } = diagramSvg(diagram, positions)
        return kind === 'svg' ? new TextEncoder().encode(svg) : svgToPng(svg, width, height)
      })
      if (saved) onToast('success', L('{0} kaydedildi', saved))
    } catch (e) {
      onToast('error', L('Dışa aktarılamadı'), (e as Error).message)
    }
  }

  const canvasSize = useMemo(() => {
    let maxX = 1200
    let maxY = 800
    if (diagram) {
      for (const t of diagram.tables) {
        const p = positions[t.name]
        if (!p) continue
        maxX = Math.max(maxX, p.x + CARD_W + 120)
        maxY = Math.max(maxY, p.y + HEADER_H + Math.min(t.columns.length, 14) * ROW_H + 120)
      }
    }
    return { w: maxX, h: maxY }
  }, [diagram, positions])

  const renderLines = () => {
    if (!diagram) return null
    return diagram.relations.map((rel) => {
      const path = linkPath(diagram, positions, rel)
      if (!path) return null
      const active = hoveredTable === rel.fromTable || hoveredTable === rel.toTable

      return (
        <g key={`${rel.fromTable}_${rel.name}_${rel.fromColumn}`}>
          <path d={path.d} fill="none" stroke={active ? 'var(--accent)' : 'rgba(148,163,184,0.35)'} strokeWidth={active ? 2.2 : 1.4} />
          <circle cx={path.x1} cy={path.y1} r={3} fill={active ? 'var(--accent)' : 'var(--pg)'} />
          <circle cx={path.x2} cy={path.y2} r={3} fill={active ? 'var(--accent)' : 'var(--warn)'} />
          {linkable && (
            // tıklaması kolay olsun diye görünmez kalın çizgi
            <path
              data-relation={rel.name}
              d={path.d}
              fill="none"
              stroke="transparent"
              strokeWidth={12}
              style={{ pointerEvents: 'stroke', cursor: 'pointer' }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => setConfirm({ title: L('"{0}" ilişkisi silinsin mi?', rel.name), sql: dropForeignKeySql(engine, schema, rel.fromTable, rel.name) })}
            >
              <title>{rel.name} {L('— silmek için tıkla')}</title>
            </path>
          )}
        </g>
      )
    })
  }

  return (
    <div className="flex flex-col w-full h-full overflow-hidden">
      <div
        className="flex items-center justify-between px-3 py-1.5 border-b shrink-0"
        style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2 text-[12px]">
          <span className="font-semibold">{database} / {schema}</span>
          {diagram && (
            <span className="px-2 py-0.5 rounded-full text-[11px]" style={{ background: 'var(--bg-hover)', color: 'var(--text-muted)' }}>
              {diagram.tables.length} {L('tablo •')} {diagram.relations.length} {L('ilişki')}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {editable && (
            <button type="button" onClick={() => setDesign({ table: { conn: connection, database, schema, name: '' }, isNew: true })} className={TOOL} style={TOOL_STYLE}>
              <TableProperties size={13} /> {L('Yeni Tablo')}
            </button>
          )}
          <button type="button" onClick={() => void exportModel('png')} className={TOOL} style={TOOL_STYLE} title={L('Modeli PNG resmi olarak kaydet')}>
            <ImageDown size={13} /> PNG
          </button>
          <button type="button" onClick={() => void exportModel('svg')} className={TOOL} style={TOOL_STYLE} title={L('Modeli SVG olarak kaydet')}>
            <ImageDown size={13} /> SVG
          </button>
          {editable && (
            <button type="button" onClick={() => void exportModel('sql')} className={TOOL} style={TOOL_STYLE} title={L('Tabloları oluşturan SQL betiğini kaydet')}>
              <FileCode2 size={13} /> SQL
            </button>
          )}
          <button type="button" onClick={() => diagram && layoutTables(diagram)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] hover:bg-[var(--bg-hover)]" style={{ color: 'var(--text-secondary)' }}>
            <LayoutGrid size={13} /> {L('Otomatik Düzenle')}
          </button>
          <button type="button" onClick={() => setZoom((z) => Math.max(0.45, +(z - 0.1).toFixed(2)))} className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]"><Minus size={13} /></button>
          <span className="w-11 text-center text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>{Math.round(zoom * 100)}%</span>
          <button type="button" onClick={() => setZoom((z) => Math.min(1.5, +(z + 0.1).toFixed(2)))} className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]"><Plus size={13} /></button>
          <button type="button" onClick={load} className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] ml-1"><RefreshCw size={13} className={loading ? 'animate-spin' : ''} /></button>
        </div>
      </div>

      {/* Boş alandan tutup sürüklemek tuvali kaydırır */}
      <div
        className="flex-1 overflow-auto bg-dot-grid relative cursor-move"
        onMouseDown={(e) => {
          if (e.button !== 0) return
          const el = e.currentTarget
          const box = el.getBoundingClientRect()
          // kaydırma çubuklarına dokunma
          if (e.clientX - box.left >= el.clientWidth || e.clientY - box.top >= el.clientHeight) return
          e.preventDefault()
          panRef.current = { el, startX: e.clientX, startY: e.clientY, left: el.scrollLeft, top: el.scrollTop }
        }}
      >
        {loading ? (
          <div className="flex items-center justify-center h-full gap-2" style={{ color: 'var(--text-muted)' }}>
            <Loader2 size={18} className="animate-spin" /> {L('Şema ilişkileri çiziliyor…')}
          </div>
        ) : diagram && diagram.tables.length === 0 ? (
          <div className="flex items-center justify-center h-full text-[13px]" style={{ color: 'var(--text-muted)' }}>
            {L('Bu şemada tablo bulunamadı.')}
          </div>
        ) : diagram ? (
          <div style={{ width: canvasSize.w * zoom, height: canvasSize.h * zoom, position: 'relative' }}>
            <div style={{ transform: `scale(${zoom})`, transformOrigin: '0 0', width: canvasSize.w, height: canvasSize.h, position: 'relative' }} ref={canvasRef}>
              <svg width={canvasSize.w} height={canvasSize.h} className="absolute inset-0 pointer-events-none">
                {renderLines()}
                {linking && <path d={`M ${linking.x1} ${linking.y1} L ${linking.x} ${linking.y}`} fill="none" stroke="var(--accent)" strokeWidth={2} strokeDasharray="6 4" />}
              </svg>

              {diagram.tables.map((t) => {
                const pos = positions[t.name] ?? { x: 40, y: 40 }
                const isHov = hoveredTable === t.name
                return (
                  <div
                    key={t.name}
                    className="absolute rounded-xl overflow-hidden border transition-shadow select-none cursor-grab active:cursor-grabbing"
                    style={{
                      left: pos.x,
                      top: pos.y,
                      width: CARD_W,
                      background: 'var(--bg-surface)',
                      borderColor: isHov ? 'var(--accent)' : 'var(--border-strong)',
                      boxShadow: isHov ? '0 12px 32px rgba(56,189,248,0.18)' : 'var(--shadow-md)',
                    }}
                    onMouseDown={(e) => {
                      if (e.button !== 0) return
                      e.preventDefault()
                      e.stopPropagation()
                      dragRef.current = { name: t.name, startX: e.clientX, startY: e.clientY, origX: pos.x, origY: pos.y }
                    }}
                    onMouseEnter={() => setHoveredTable(t.name)}
                    onMouseLeave={() => setHoveredTable(null)}
                  >
                    <div
                      className="flex items-center justify-between px-3 border-b"
                      style={{ height: HEADER_H, background: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
                      onDoubleClick={() => onOpenTable(t.schema, t.name)}
                    >
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold truncate">
                        <Table2 size={12.5} style={{ color: 'var(--accent)' }} /> {t.name}
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="text-[10px] tabular-nums" style={{ color: 'var(--text-dim)' }}>{t.columns.length}</span>
                        {editable && (
                          <button
                            type="button"
                            title={L('{0} tablosunu tasarla', t.name)}
                            className="p-0.5 rounded opacity-60 hover:opacity-100 hover:bg-[var(--bg-hover)]"
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={() => setDesign({ table: { conn: connection, database, schema: t.schema, name: t.name }, isNew: false })}
                          >
                            <PencilRuler size={12} />
                          </button>
                        )}
                      </span>
                    </div>
                    <div className="py-1">
                      {t.columns.slice(0, 14).map((c, index) => (
                        <div key={c.name} data-table={t.name} data-column={c.name} className="group/col flex items-center justify-between px-3 text-[11px] font-mono-sql hover:bg-[var(--bg-hover)]" style={{ height: ROW_H }}>
                          <span className="inline-flex items-center gap-1.5 truncate pr-2">
                            {c.isPrimaryKey ? (
                              <KeyRound size={10} style={{ color: 'var(--warn)' }} />
                            ) : c.isForeignKey ? (
                              <Link2 size={10} style={{ color: 'var(--pg)' }} />
                            ) : (
                              <span className="w-2.5" />
                            )}
                            <span className="truncate" style={{ color: c.isPrimaryKey ? 'var(--text)' : 'var(--text-secondary)' }}>{c.name}</span>
                          </span>
                          <span className="inline-flex items-center gap-1 min-w-0">
                            <span className="truncate max-w-[78px] text-[10px]" style={{ color: 'var(--text-dim)' }}>{c.dataType}</span>
                            {linkable && (
                              <span
                                data-link-handle={`${t.name}.${c.name}`}
                                title={L('Başka bir sütuna sürükleyerek ilişki kur')}
                                className="opacity-0 group-hover/col:opacity-100 cursor-crosshair"
                                onMouseDown={(e) => {
                                  if (e.button !== 0) return
                                  e.preventDefault()
                                  e.stopPropagation()
                                  const x1 = pos.x + CARD_W
                                  const y1 = pos.y + HEADER_H + index * ROW_H + ROW_H / 2 + 4
                                  setLinking({ table: t.name, column: c.name, x1, y1, x: x1, y: y1 })
                                }}
                              >
                                <Link2 size={11} style={{ color: 'var(--accent)' }} />
                              </span>
                            )}
                          </span>
                        </div>
                      ))}
                      {t.columns.length > 14 && (
                        <div className="px-3 py-0.5 text-[10px]" style={{ color: 'var(--text-dim)' }}>
                          +{t.columns.length - 14} {L('sütun daha…')}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ) : null}
      </div>

      {design && (
        <TableDesigner
          table={design.table}
          isNew={design.isNew}
          onClose={() => setDesign(null)}
          onDone={async (message) => {
            setDesign(null)
            onToast('success', message)
            await load()
          }}
        />
      )}
      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(3,6,12,0.65)' }}>
          <div className="w-full max-w-[560px] rounded-2xl p-4 space-y-3 text-[12px]" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}>
            <h3 className="text-[14px] font-semibold">{confirm.title}</h3>
            <div style={{ color: 'var(--err)' }}>{L('Emin misin? Aşağıdaki SQL')} {connection.name} › {database} {L('üzerinde çalıştırılacak.')}</div>
            <pre className="max-h-[160px] overflow-auto select-text whitespace-pre-wrap font-mono-sql text-[11.5px]">{confirm.sql};</pre>
            <div className="flex justify-end gap-2">
              <button type="button" disabled={busy} onClick={() => setConfirm(null)} className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)]">{L('Vazgeç')}</button>
              <button type="button" disabled={busy} onClick={() => void applySql()} className="px-3 py-1.5 rounded-lg font-semibold text-white disabled:opacity-50" style={{ background: 'var(--err)' }}>{L('Uygula')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
