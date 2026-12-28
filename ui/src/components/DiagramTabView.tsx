import React, { useEffect, useMemo, useRef, useState } from 'react'
import { KeyRound, LayoutGrid, Link2, Loader2, Minus, Plus, RefreshCw, Table2 } from 'lucide-react'
import { ConnectionProfile, SchemaDiagram } from '../types/db'
import { rpc } from '../lib/rpc'

interface DiagramTabViewProps {
  connection: ConnectionProfile
  database: string
  schema: string
  onOpenTable: (schema: string, table: string) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

const CARD_W = 240
const HEADER_H = 34
const ROW_H = 22

export function DiagramTabView({ connection, database, schema, onOpenTable, onToast }: DiagramTabViewProps) {
  const [diagram, setDiagram] = useState<SchemaDiagram | null>(null)
  const [loading, setLoading] = useState(true)
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({})
  const [zoom, setZoom] = useState(0.92)
  const [hoveredTable, setHoveredTable] = useState<string | null>(null)
  const dragRef = useRef<{ name: string; startX: number; startY: number; origX: number; origY: number } | null>(null)
  const panRef = useRef<{ el: HTMLElement; startX: number; startY: number; left: number; top: number } | null>(null)

  const layoutTables = (d: SchemaDiagram) => {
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
      layoutTables(d)
    } catch (e) {
      onToast('error', 'ER diyagramı yüklenemedi', (e as Error).message)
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
      dragRef.current = null
      panRef.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [zoom])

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
      const fromPos = positions[rel.fromTable]
      const toPos = positions[rel.toTable]
      const fromTbl = diagram.tables.find((t) => t.name === rel.fromTable)
      const toTbl = diagram.tables.find((t) => t.name === rel.toTable)
      if (!fromPos || !toPos || !fromTbl || !toTbl) return null

      const fromIdx = Math.min(13, Math.max(0, fromTbl.columns.findIndex((c) => c.name === rel.fromColumn)))
      const toIdx = Math.min(13, Math.max(0, toTbl.columns.findIndex((c) => c.name === rel.toColumn)))
      const y1 = fromPos.y + HEADER_H + fromIdx * ROW_H + ROW_H / 2 + 4
      const y2 = toPos.y + HEADER_H + toIdx * ROW_H + ROW_H / 2 + 4

      const rightToLeft = fromPos.x > toPos.x
      const x1 = rightToLeft ? fromPos.x : fromPos.x + CARD_W
      const x2 = rightToLeft ? toPos.x + CARD_W : toPos.x
      const dx = Math.max(50, Math.abs(x2 - x1) * 0.45)
      const cp1 = rightToLeft ? x1 - dx : x1 + dx
      const cp2 = rightToLeft ? x2 + dx : x2 - dx
      const active = hoveredTable === rel.fromTable || hoveredTable === rel.toTable

      return (
        <g key={`${rel.name}_${rel.fromColumn}`}>
          <path
            d={`M ${x1} ${y1} C ${cp1} ${y1}, ${cp2} ${y2}, ${x2} ${y2}`}
            fill="none"
            stroke={active ? 'var(--accent)' : 'rgba(148,163,184,0.35)'}
            strokeWidth={active ? 2.2 : 1.4}
          />
          <circle cx={x1} cy={y1} r={3} fill={active ? 'var(--accent)' : 'var(--pg)'} />
          <circle cx={x2} cy={y2} r={3} fill={active ? 'var(--accent)' : 'var(--warn)'} />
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
              {diagram.tables.length} tablo • {diagram.relations.length} ilişki
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => diagram && layoutTables(diagram)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] hover:bg-[var(--bg-hover)]" style={{ color: 'var(--text-secondary)' }}>
            <LayoutGrid size={13} /> Otomatik Düzenle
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
            <Loader2 size={18} className="animate-spin" /> Şema ilişkileri çiziliyor…
          </div>
        ) : diagram && diagram.tables.length === 0 ? (
          <div className="flex items-center justify-center h-full text-[13px]" style={{ color: 'var(--text-muted)' }}>
            Bu şemada tablo bulunamadı.
          </div>
        ) : diagram ? (
          <div style={{ width: canvasSize.w * zoom, height: canvasSize.h * zoom, position: 'relative' }}>
            <div style={{ transform: `scale(${zoom})`, transformOrigin: '0 0', width: canvasSize.w, height: canvasSize.h, position: 'relative' }}>
              <svg width={canvasSize.w} height={canvasSize.h} className="absolute inset-0 pointer-events-none">
                {renderLines()}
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
                      <span className="text-[10px] tabular-nums" style={{ color: 'var(--text-dim)' }}>{t.columns.length}</span>
                    </div>
                    <div className="py-1">
                      {t.columns.slice(0, 14).map((c) => (
                        <div key={c.name} className="flex items-center justify-between px-3 text-[11px] font-mono-sql" style={{ height: ROW_H }}>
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
                          <span className="truncate max-w-[78px] text-[10px]" style={{ color: 'var(--text-dim)' }}>{c.dataType}</span>
                        </div>
                      ))}
                      {t.columns.length > 14 && (
                        <div className="px-3 py-0.5 text-[10px]" style={{ color: 'var(--text-dim)' }}>
                          +{t.columns.length - 14} sütun daha…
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
    </div>
  )
}
