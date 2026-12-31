import { fullTools } from './lib/utils'
import { Activity, Clock, GitCompare, Save, Search as SearchIcon, Bug } from 'lucide-react'
import { ToolKind, ToolModal } from './components/Tools'
import { template } from './lib/tools'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeftRight,
  FileSpreadsheet,
  Eye,
  FilePlus2,
  DatabaseBackup,
  UserRound,
  Wrench,
  FunctionSquare,
  Plug,
  CheckCircle2,
  Command,
  FileCode2,
  History,
  Home,
  Palette,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Table2,
  X,
  AlertCircle,
  Info,
  Terminal,
  Layers,
} from 'lucide-react'
import {
  CompletionItem,
  ConnectionProfile,
  ConnectionTestResult,
  DatabaseInfo,
  DbObjectInfo,
  HistoryEntry,
  SavedQuery,
  ToastItem,
  WorkspaceTab,
  ObjectListKind,
} from './types/db'
import { rpc } from './lib/rpc'
import { DbzLogo, EngineBadge } from './components/EngineBadge'
import { ExplorerSidebar } from './components/ExplorerSidebar'
import { QueryTabView } from './components/QueryTabView'
import { TableTabView } from './components/TableTabView'
import { DiagramTabView } from './components/DiagramTabView'
import { ConnectionModal } from './components/ConnectionModal'
import { CommandPalette } from './components/CommandPalette'
import { HistoryDrawer } from './components/HistoryDrawer'
import { HomeLaunchpad } from './components/HomeLaunchpad'
import { TransferModal } from './components/TransferModal'
import { RedisView } from './components/RedisView'
import { ObjectsTabView } from './components/ObjectsTabView'
import { DebugTabView } from './components/DebugTabView'
import { Toolbar, ToolbarItem } from './components/Toolbar'
import { routineDefinition } from './lib/dbQuery'
import { UsersTabView } from './components/UsersTabView'
import { OthersTabView } from './components/OthersTabView'
import { BackupModal } from './components/BackupModal'
import { TabMenu } from './components/TabMenu'
import { databaseKey, OpenDatabase } from './lib/paletteSearch'
import { SqlFile, sqlHandles, takeOpenedFiles } from './lib/sqlFile'
import { OpenFileDialog } from './components/OpenFileDialog'
import { forgetSavedTabs, hasUnsavedQuery, initialTabs } from './lib/workspace'
import { ImportModal, ImportPreset } from './components/ImportModal'
import type { TableMenuRequest } from './components/ExplorerSidebar'
import { L, lang, saveLang } from './i18n'
import { ThemeMenu } from './components/ThemeMenu'
import { applyTheme, savedTheme, themeMode } from './lib/theme'
import { UpdateNotice } from './components/UpdateNotice'

export function App() {
  const [themeId, setThemeId] = useState(savedTheme)
  const theme = themeMode(themeId)
  const [themeMenu, setThemeMenu] = useState(false)
  const [version, setVersion] = useState('')
  useEffect(() => {
    rpc<{ version?: string }>('app.info')
      .then((info) => setVersion(info?.version ?? ''))
      .catch(() => {})
  }, [])
  const [connections, setConnections] = useState<ConnectionProfile[]>([])
  const [connectedIds, setConnectedIds] = useState<Set<string>>(new Set())
  const [latencyByConn, setLatencyByConn] = useState<Record<string, number>>({})
  const [databasesByConn, setDatabasesByConn] = useState<Record<string, DatabaseInfo[]>>({})
  const [completionsMap, setCompletionsMap] = useState<Record<string, CompletionItem[]>>({})
  const [activeConnectionId, setActiveConnectionId] = useState<string | null>(null)

  const [restored] = useState(initialTabs)
  const [tabs, setTabs] = useState<WorkspaceTab[]>(restored)
  const [activeTabId, setActiveTabId] = useState('home')
  // geri getirilen sekmeler ancak seçilince yüklenir: açılışta her sunucuya bağlanılmaz
  const sleeping = useRef(new Set(restored.filter((t) => t.kind !== 'home').map((t) => t.id)))
  const [closing, setClosing] = useState<{ ids: string[]; reasons: string[] } | null>(null)
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; id: string } | null>(null)
  const draggedTab = useRef<string | null>(null)
  useEffect(forgetSavedTabs, [])

  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [tableMenuRequest, setTableMenuRequest] = useState<TableMenuRequest | null>(null)
  const [objectsVersion, setObjectsVersion] = useState(0)
  const [sidebarWidth, setSidebarWidth] = useState(280)
  const [draggingSidebar, setDraggingSidebar] = useState(false)

  const [connModal, setConnModal] = useState<{ open: boolean; editing: ConnectionProfile | null }>({
    open: false,
    editing: null,
  })
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [treeDatabases, setTreeDatabases] = useState<string[]>([])
  const [historyOpen, setHistoryOpen] = useState<false | 'history' | 'saved'>(false)
  // Araç çubuğunun çalışacağı yer: son tıklanan şema ya da etkin sekme
  const [context, setContext] = useState<{ connectionId: string; database: string; schema?: string } | null>(null)
  const [transferOpen, setTransferOpen] = useState(false)
  const [tool, setTool] = useState<ToolKind | null>(null)
  const [backupOpen, setBackupOpen] = useState(false)
  const [importOpen, setImportOpen] = useState<{ preset: ImportPreset | null } | null>(null)
  const [saveDialog, setSaveDialog] = useState<{ sql: string; connId: string; db: string; name: string } | null>(null)

  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([])
  const [toasts, setToasts] = useState<ToastItem[]>([])

  const toast = useCallback((type: ToastItem['type'], title: string, detail?: string) => {
    const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
    setToasts((prev) => [...prev.slice(-3), { id, type, title, detail }])
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id))
    }, 3600)
  }, [])

  // Theme sync with native Windows titlebar
  useEffect(() => {
    applyTheme(themeId)
  }, [themeId])

  // bağlantı listesi okundu mu
  const [ready, setReady] = useState(false)
  const loadInitialData = useCallback(async () => {
    try {
      const [conns, hist, saved] = await Promise.all([
        rpc<ConnectionProfile[]>('connections.list'),
        rpc<HistoryEntry[]>('history.list'),
        rpc<SavedQuery[]>('saved.list'),
      ])
      setConnections(conns)
      // silinmiş bağlantıların saklanan sekmeleri gösterilmez
      setTabs((prev) => prev.filter((t) => t.kind === 'home' || conns.some((c) => c.id === t.connectionId)))
      setHistory(hist)
      setSavedQueries(saved)
      if (conns.length > 0 && !activeConnectionId) setActiveConnectionId(conns[0].id)
    } catch {
      // ignore on first browser mount
    }
    setReady(true)
  }, [activeConnectionId])

  useEffect(() => {
    loadInitialData()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const refreshHistory = useCallback(async () => {
    try {
      const hist = await rpc<HistoryEntry[]>('history.list')
      setHistory(hist)
    } catch {
      // ignore
    }
  }, [])

  const ensureCompletions = useCallback(async (connId: string, db: string) => {
    const key = `${connId}:${db}`
    if (completionsMap[key]) return
    try {
      const items = await rpc<CompletionItem[]>('schema.completions', { connectionId: connId, database: db })
      setCompletionsMap((prev) => ({ ...prev, [key]: items }))
    } catch {
      // silent
    }
  }, [completionsMap])

  const connectConnection = useCallback(async (conn: ConnectionProfile) => {
    const res = await rpc<ConnectionTestResult>('connections.connect', { connectionId: conn.id })
    if (!res.ok) throw new Error(res.error || L('Bağlantı reddedildi'))
    setConnectedIds((prev) => new Set(prev).add(conn.id))
    setLatencyByConn((prev) => ({ ...prev, [conn.id]: res.latencyMs }))
    setActiveConnectionId(conn.id)
    if (conn.engine !== 'redis' && conn.database) void ensureCompletions(conn.id, conn.database)
  }, [ensureCompletions])

  const openQueryTab = useCallback(
    (conn: ConnectionProfile, db?: string, sql = '', title?: string) => {
      // '' = veritabanını kullanıcı seçecek
      const targetDb = db ?? conn.database
      // Redis'te SQL sekmesi yerine anahtar ekranı açılır; aynı db için tek sekme
      if (conn.engine === 'redis') {
        const redisId = `redis_${conn.id}_${targetDb || '0'}`
        setTabs((prev) =>
          prev.some((t) => t.id === redisId)
            ? prev
            : [...prev, { id: redisId, kind: 'redis', title: `${conn.name} • db${targetDb || '0'}`, connectionId: conn.id, database: targetDb || '0' }]
        )
        setActiveTabId(redisId)
        setActiveConnectionId(conn.id)
        return
      }
      const id = `q_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`
      const defaultTitle = title || L('Sorgu {0}', tabs.filter((t) => t.kind === 'query').length + 1)
      setTabs((prev) => [
        ...prev,
        { id, kind: 'query', title: defaultTitle, connectionId: conn.id, database: targetDb, sql, openedSql: sql },
      ])
      setActiveTabId(id)
      setActiveConnectionId(conn.id)
      if (targetDb) void ensureCompletions(conn.id, targetDb)
      return id
    },
    [tabs, ensureCompletions]
  )

  // ───────── Windows'tan "dbZ ile aç" denen .sql dosyaları ─────────
  const [openedFiles, setOpenedFiles] = useState<SqlFile[]>([])
  const fileConnections = connections.filter((c) => c.engine !== 'redis')

  const openFiles = (files: SqlFile[], conn: ConnectionProfile) => {
    setOpenedFiles([])
    localStorage.setItem('dbz_file_connection', conn.id)
    // dosyanın hangi veritabanına ait olduğu bilinemez: kullanıcı seçer
    const database = conn.engine === 'sqlite' || conn.engine === 'oracle' ? conn.database : ''
    for (const file of files) {
      const id = openQueryTab(conn, database, file.text, file.name)
      if (!id) continue
      sqlHandles.set(id, file.handle)
      setTabs((prev) => prev.map((t) => (t.id === id && t.kind === 'query' ? { ...t, filePath: file.path } : t)))
    }
  }

  // Veritabanı seçilmemiş sorgu sekmesi açıkken seçim listesi dolu olsun
  const current = tabs.find((t) => t.id === activeTabId)
  const choosing = ready && current?.kind === 'query' && current.database === '' && !databasesByConn[current.connectionId] ? current.connectionId : null
  useEffect(() => {
    const conn = connections.find((c) => c.id === choosing)
    if (!conn) return
    connectConnection(conn)
      .then(() => rpc<DatabaseInfo[]>('schema.databases', { connectionId: conn.id }))
      .then((dbs) => setDatabasesByConn((prev) => ({ ...prev, [conn.id]: dbs })))
      .catch((e: Error) => toast('error', L('{0} bağlanamadı', conn.name), e.message))
  }, [choosing])

  const receiveFiles = async () => {
    const files = await takeOpenedFiles((name, error) => toast('error', L('{0} açılamadı', name), error)).catch(() => [])
    const fresh: SqlFile[] = []
    for (const file of files) {
      const open = tabs.find((t) => t.kind === 'query' && t.filePath?.toLowerCase() === file.path.toLowerCase())
      if (!open) {
        fresh.push(file)
        continue
      }
      // zaten açık: kaydedilmemiş düzenleme varsa ona dokunulmaz, yoksa dosyanın son hâli gelir
      sqlHandles.set(open.id, file.handle)
      setTabs((prev) => prev.map((t) => (t.id === open.id && t.kind === 'query' && t.sql === t.openedSql ? { ...t, sql: file.text, openedSql: file.text } : t)))
      setActiveTabId(open.id)
    }
    if (!fresh.length) return
    if (fileConnections.length === 1) openFiles(fresh, fileConnections[0])
    else setOpenedFiles((prev) => [...prev.filter((p) => !fresh.some((f) => f.path === p.path)), ...fresh])
  }
  const receiveRef = useRef(receiveFiles)
  receiveRef.current = receiveFiles
  useEffect(() => {
    if (!ready) return
    const receive = () => void receiveRef.current()
    receive()
    window.addEventListener('dbz-openFiles', receive)
    return () => window.removeEventListener('dbz-openFiles', receive)
  }, [ready])

  const openTableTab = useCallback(
    (conn: ConnectionProfile, db: string, obj: DbObjectInfo, initialSubTab: 'data' | 'structure' | 'ddl' = 'data') => {
      const existingId = `tbl_${conn.id}_${db}_${obj.schema}_${obj.name}`
      const existing = tabs.find((t) => t.id === existingId)
      if (existing) {
        setActiveTabId(existing.id)
        return
      }
      setTabs((prev) => [
        ...prev,
        {
          id: existingId,
          kind: 'table',
          title: obj.name,
          connectionId: conn.id,
          database: db,
          schema: obj.schema,
          table: obj.name,
          objectKind: obj.kind === 'view' ? 'view' : obj.kind === 'matview' ? 'matview' : 'table',
          initialSubTab,
        },
      ])
      setActiveTabId(existingId)
      setActiveConnectionId(conn.id)
    },
    [tabs]
  )

  const openDiagramTab = useCallback(
    (conn: ConnectionProfile, db: string, schema: string) => {
      const id = `er_${conn.id}_${db}_${schema}`
      const existing = tabs.find((t) => t.id === id)
      if (existing) {
        setActiveTabId(id)
        return
      }
      setTabs((prev) => [
        ...prev,
        { id, kind: 'diagram', title: `ER: ${schema}`, connectionId: conn.id, database: db, schema },
      ])
      setActiveTabId(id)
      setActiveConnectionId(conn.id)
    },
    [tabs]
  )

  const openDebugTab = useCallback((conn: ConnectionProfile, db: string, schema: string, name: string) => {
    const id = `dbg_${conn.id}_${db}_${schema}_${name}`
    setTabs((prev) => (prev.some((t) => t.id === id) ? prev : [...prev, { id, kind: 'debug', title: L('Ayıkla: {0}', name), connectionId: conn.id, database: db, schema, name }]))
    setActiveTabId(id)
    setActiveConnectionId(conn.id)
  }, [])

  // Navicat gibi tek bir liste sekmesi: başka şemaya tıklayınca içeriği değişir
  const openObjectsTab = useCallback(
    (conn: ConnectionProfile, db: string, schema: string, objectKind: ObjectListKind) => {
      const tab: WorkspaceTab = {
        id: 'objects',
        kind: 'objects',
        title: `${{ table: L('Tablolar'), view: L("View'lar"), function: L('Fonksiyonlar'), procedure: L('Prosedürler'), routine: L('Fonksiyonlar') }[objectKind]}: ${schema}`,
        connectionId: conn.id,
        database: db,
        schema,
        objectKind,
      }
      setTabs((prev) =>
        prev.some((t) => t.id === 'objects') ? prev.map((t) => (t.id === 'objects' ? tab : t)) : [prev[0], tab, ...prev.slice(1)]
      )
      setActiveTabId('objects')
      setActiveConnectionId(conn.id)
    },
    []
  )

  // Kullanıcı ve Diğer sekmeleri de tektir; hedef değişince içerikleri değişir
  const openSingleTab = useCallback((tab: Extract<WorkspaceTab, { kind: 'users' | 'others' }>) => {
    setTabs((prev) =>
      prev.some((t) => t.id === tab.id) ? prev.map((t) => (t.id === tab.id ? tab : t)) : [prev[0], tab, ...prev.slice(1)]
    )
    setActiveTabId(tab.id)
    setActiveConnectionId(tab.connectionId)
  }, [])

  // Sekmeler sonraki açılışa kalmaz: pencere kapanırken (MainForm, nativeHost) bu işarete bakılıp sorulur
  const unsavedQueries = useMemo(() => tabs.some((t) => hasUnsavedQuery(t, savedQueries)), [tabs, savedQueries])

  /** Sekme kapanırsa kaybolacaklar */
  const lossesOf = (tab: WorkspaceTab) => {
    const inside = (selector: string) => Boolean(document.querySelector(`[data-tab="${CSS.escape(tab.id)}"] ${selector}`))
    return [
      inside('[data-pending-changes]') ? L('Kaydedilmemiş satır değişiklikleri silinecek.') : '',
      inside('[data-open-transaction]') ? L('Açık işlem geri alınacak (ROLLBACK).') : '',
      hasUnsavedQuery(tab, savedQueries) ? L('Kaydedilmemiş sorgu metni silinecek.') : '',
    ].filter(Boolean)
  }

  const removeTab = useCallback(
    (id: string) => {
      void rpc('session.close', { sessionId: id }).catch(() => {})
      sqlHandles.delete(id)
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.id === id)
        const next = prev.filter((t) => t.id !== id)
        if (activeTabId === id) {
          const fallback = next[Math.max(0, idx - 1)] ?? next[0]
          if (fallback) setActiveTabId(fallback.id)
        }
        return next
      })
    },
    [activeTabId]
  )

  const closeTab = (id: string) => {
    const tab = tabs.find((t) => t.id === id)
    if (!tab || tab.kind === 'home') return
    const reasons = lossesOf(tab)
    if (reasons.length) setClosing({ ids: [id], reasons })
    else removeTab(id)
  }

  // Dil değişince sayfa yeniden yüklenir: kaydedilmemiş iş varsa önce o bitirilir
  const switchLanguage = () => {
    if (tabs.some((t) => lossesOf(t).length > 0)) {
      toast('error', L('Dil değiştirilemedi'), L('Önce kaydedilmemiş sekmeleri kaydedin ya da kapatın.'))
      return
    }
    const next = lang === 'tr' ? 'en' : 'tr'
    saveLang(next)
    void rpc('app.setLanguage', { language: next })
      .catch(() => {})
      .finally(() => location.reload())
  }

  // Toplu kapatma: kayıpsız sekmeler hemen kapanır, diğerleri için bir kez sorulur
  const closeMany = (ids: string[]) => {
    const list = tabs.filter((t) => ids.includes(t.id) && t.kind !== 'home')
    const risky = list.filter((t) => lossesOf(t).length > 0)
    removeTabs(list.filter((t) => !risky.includes(t)).map((t) => t.id))
    if (risky.length) setClosing({ ids: risky.map((t) => t.id), reasons: risky.flatMap((t) => lossesOf(t).map((r) => `${t.title}: ${r}`)) })
  }

  const removeTabs = (ids: string[]) => {
    if (!ids.length) return
    for (const id of ids) {
      void rpc('session.close', { sessionId: id }).catch(() => {})
      sqlHandles.delete(id)
    }
    const at = tabs.findIndex((t) => t.id === activeTabId)
    if (ids.includes(activeTabId)) {
      const fallback = tabs.slice(0, at).reverse().find((t) => !ids.includes(t.id))
      setActiveTabId(fallback?.id ?? 'home')
    }
    setTabs((prev) => prev.filter((t) => !ids.includes(t.id)))
  }

  // Başlangıç sekmesi hep başta kalır
  const moveTab = (from: string, to: string) => {
    if (from === to || to === 'home' || from === 'home') return
    setTabs((prev) => {
      const target = prev.findIndex((t) => t.id === to)
      const moved = prev.find((t) => t.id === from)
      if (!moved || target < 0) return prev
      const next = prev.filter((t) => t.id !== from)
      next.splice(target, 0, moved)
      return next
    })
  }
  // klavye kısayolu her zaman güncel sekme listesini görsün
  const closeTabRef = useRef(closeTab)
  closeTabRef.current = closeTab

  // Kapatılan bağlantının / veritabanının sekmeleri de kapanır
  const closeTabsOf = (connectionId: string, database?: string) => {
    const affected = tabs.filter(
      (t) => t.kind !== 'home' && t.connectionId === connectionId && (database === undefined || t.database === database)
    )
    // kaydedilmemiş işi olan sekme kapatılmaz
    const kept = new Set(affected.filter((t) => lossesOf(t).some((r) => !r.startsWith(L('Açık işlem')))).map((t) => t.id))
    const gone = (t: WorkspaceTab) => affected.some((a) => a.id === t.id) && !kept.has(t.id)
    for (const t of affected) void rpc('session.close', { sessionId: t.id }).catch(() => {})
    window.dispatchEvent(new CustomEvent('dbz-sessions-closed', { detail: connectionId }))
    if (kept.size) toast('info', L('Kaydedilmemiş sekmeler açık bırakıldı'))
    setTabs((prev) => prev.filter((t) => !gone(t)))
    if (tabs.some((t) => t.id === activeTabId && gone(t))) setActiveTabId('home')
    setContext(null)
  }

  // Ctrl+K'nin tablo aradığı veritabanları: ağaçta açılanlar ve açık sekmelerin veritabanları
  const openDatabases = useMemo(() => {
    if (!paletteOpen) return []
    const found = new Map<string, OpenDatabase>()
    const add = (connectionId: string, database: string) => {
      const conn = connections.find((c) => c.id === connectionId)
      if (conn && conn.engine !== 'redis' && database) found.set(databaseKey({ connectionId, database }), { connectionId, database })
    }
    // bağlantı kimliğinde ':' yoktur, veritabanı adında olabilir
    for (const key of treeDatabases) add(key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1))
    for (const t of tabs) if (t.kind !== 'home') add(t.connectionId, t.database)
    return [...found.values()]
  }, [paletteOpen, treeDatabases, tabs, connections])

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      } else if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        (e.key.toLowerCase() === 'f' || e.key.toLowerCase() === 't')
      ) {
        e.preventDefault()
        const conn = connections.find((c) => c.id === activeConnectionId) ?? connections[0]
        const targetDb =
          activeTabId !== 'home'
            ? (() => {
                const cur = tabs.find((t) => t.id === activeTabId)
                return cur && cur.kind !== 'home' ? cur.database : conn?.database
              })()
            : conn?.database
        if (conn) openQueryTab(conn, targetDb)
        else setConnModal({ open: true, editing: null })
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
        if (activeTabId !== 'home') {
          e.preventDefault()
          closeTabRef.current(activeTabId)
        }
      } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'h') {
        e.preventDefault()
        setHistoryOpen((v) => (v ? false : 'history'))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [connections, activeConnectionId, activeTabId, tabs, openQueryTab, closeTab])

  const startSidebarDrag = (e: React.MouseEvent) => {
    e.preventDefault()
    setDraggingSidebar(true)
    const startX = e.clientX
    const startW = sidebarWidth
    const onMove = (ev: MouseEvent) => {
      setSidebarWidth(Math.max(210, Math.min(480, startW + (ev.clientX - startX))))
    }
    const onUp = () => {
      setDraggingSidebar(false)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const handleDeleteConnection = async (conn: ConnectionProfile) => {
    await rpc('connections.delete', { id: conn.id })
    setConnections((prev) => prev.filter((c) => c.id !== conn.id))
    setTabs((prev) => prev.filter((t) => t.kind === 'home' || t.connectionId !== conn.id))
    setConnectedIds((prev) => {
      const next = new Set(prev)
      next.delete(conn.id)
      return next
    })
    toast('info', L('{0} silindi', conn.name))
  }

  const handleSaveQueryConfirm = async () => {
    if (!saveDialog || !saveDialog.name.trim()) return
    const saved = await rpc<SavedQuery>('saved.save', {
      name: saveDialog.name.trim(),
      connectionId: saveDialog.connId,
      database: saveDialog.db,
      sql: saveDialog.sql,
    })
    setSavedQueries((prev) => [saved, ...prev.filter((s) => s.id !== saved.id)])
    setSaveDialog(null)
    toast('success', L('Sorgu kaydedildi'), saved.name)
  }

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0]
  const activeConn = connections.find((c) => c.id === (activeTab.kind !== 'home' ? activeTab.connectionId : activeConnectionId))

  useEffect(() => {
    const tab = tabs.find((t) => t.id === activeTabId)
    if (!tab || tab.kind === 'home') return
    // sorgu sekmesinin şeması yoktur: aynı veritabanındaysa seçili şema korunur
    setContext((prev) => ({
      connectionId: tab.connectionId,
      database: tab.database,
      schema:
        'schema' in tab ? tab.schema : prev?.connectionId === tab.connectionId && prev.database === tab.database ? prev.schema : undefined,
    }))
    // yalnızca sekme ya da sekmenin hedefi değişince
  }, [activeTabId, tabs.find((t) => t.id === activeTabId)])

  // Butonun hedefi; seçili yer yoksa bağlantının varsayılan veritabanı ve şeması
  const withTarget = (run: (conn: ConnectionProfile, db: string, schema: string) => void) => {
    const conn = connections.find((c) => c.id === context?.connectionId) ?? activeConn ?? connections[0]
    if (!conn) return setConnModal({ open: true, editing: null })
    if (conn.engine === 'redis') return toast('info', L('Redis\'te bu işlem yok'), L('Soldan bir SQL veritabanı seçin'))
    const db = (context?.connectionId === conn.id ? context.database : '') || conn.database
    if (!db) return toast('info', L('Önce soldan bir veritabanı seçin'))
    const schema =
      (context?.connectionId === conn.id && context.database === db ? context.schema : undefined) ??
      (conn.engine === 'mssql' ? 'dbo' : conn.engine === 'postgres' ? 'public' : conn.engine === 'oracle' ? conn.username.toUpperCase() : db)
    run(conn, db, schema)
  }

  const listItem = (id: ObjectListKind, label: string, icon: ToolbarItem['icon'], color: string): ToolbarItem => ({
    id,
    label,
    icon,
    color,
    active: activeTab.kind === 'objects' && (activeTab.objectKind === id || (id === 'routine' && (activeTab.objectKind === 'function' || activeTab.objectKind === 'procedure'))),
    onClick: () => withTarget((conn, db, schema) => openObjectsTab(conn, db, schema, id)),
  })

  const toolbar: ToolbarItem[][] = [
    [
      { id: 'conn', label: L('Bağlantı'), icon: Plug, color: 'var(--accent)', onClick: () => setConnModal({ open: true, editing: null }) },
      {
        id: 'newQuery',
        label: L('Yeni Sorgu'),
        icon: FilePlus2,
        color: 'var(--pg)',
        title: L('Yeni sorgu sekmesi (Ctrl+F / Ctrl+T)'),
        onClick: () => {
          const conn = connections.find((c) => c.id === context?.connectionId) ?? activeConn ?? connections[0]
          if (conn) openQueryTab(conn, context?.connectionId === conn.id ? context.database : undefined)
          else setConnModal({ open: true, editing: null })
        },
      },
    ],
    [
      listItem('table', L('Tablo'), Table2, 'var(--accent)'),
      listItem('view', 'View', Eye, 'var(--pg)'),
      listItem('routine', L('Fonksiyon'), FunctionSquare, 'var(--ok)'),
    ],
    [
      {
        id: 'users',
        label: L('Kullanıcı'),
        icon: UserRound,
        color: 'var(--warn)',
        active: activeTab.kind === 'users',
        onClick: () =>
          withTarget((conn, database) => {
            if (conn.engine === 'sqlite') return toast('info', L('SQLite\'ta kullanıcı yoktur'))
            if (!fullTools(conn.engine)) return toast('info', L('Kullanıcı yönetimi bu veritabanında yok'))
            openSingleTab({ id: 'users', kind: 'users', title: L('Kullanıcılar: {0}', conn.name), connectionId: conn.id, database })
          }),
      },
      {
        id: 'others',
        label: L('Diğer'),
        icon: Wrench,
        color: 'var(--text-muted)',
        title: L('Trigger ve index\'ler'),
        active: activeTab.kind === 'others',
        onClick: () =>
          withTarget((conn, database, schema) =>
            !fullTools(conn.engine) ? toast('info', L('Bu ekran bu veritabanında yok')) : openSingleTab({ id: 'others', kind: 'others', title: L('Diğer: {0}', schema), connectionId: conn.id, database, schema })
          ),
      },
      {
        id: 'backup',
        label: L('SQL Server Yedek'),
        icon: DatabaseBackup,
        color: 'var(--accent)',
        onClick: () =>
          connections.some((c) => c.engine === 'mssql')
            ? setBackupOpen(true)
            : toast('info', L('Önce bir SQL Server bağlantısı ekleyin')),
      },
      { id: 'dump', label: L('SQL Yedek'), icon: Save, color: 'var(--accent)', title: L('Tüm veritabanını SQL dosyasına yedekle'), onClick: () => setTool('dump') },
      { id: 'monitor', label: L('İzleme'), icon: Activity, color: 'var(--err)', title: L('Sunucu oturumları'), onClick: () => setTool('monitor') },
      { id: 'search', label: L('Ara'), icon: SearchIcon, color: 'var(--text-muted)', title: L('Veritabanında değer ara'), onClick: () => setTool('search') },
      { id: 'jobs', label: L('Otomasyon'), icon: Clock, color: 'var(--warn)', title: L('Zamanlanmış sorgu ve yedekler'), onClick: () => setTool('jobs') },
    ],
    [
      { id: 'saved', label: L('Sorgu'), icon: FileCode2, color: 'var(--warn)', title: L('Kayıtlı sorgular'), onClick: () => setHistoryOpen('saved') },
      { id: 'model', label: 'Model', icon: Network, color: 'var(--warn)', title: L('ER diyagramı'), onClick: () => withTarget((c, db, schema) => (c.engine === 'mongodb' ? toast('info', L('MongoDB\'de ER diyagramı yok')) : openDiagramTab(c, db, schema))) },
    ],
    [
      { id: 'sync', label: L('Eşitle'), icon: GitCompare, color: 'var(--ok)', title: L('Yapı ve veri eşitleme'), onClick: () => setTool('sync') },
      { id: 'transfer', label: 'Transfer', icon: ArrowLeftRight, color: 'var(--ok)', title: L('Veritabanları arası aktarım'), onClick: () => setTransferOpen(true) },
      {
        id: 'import',
        label: L('İçe Aktar'),
        icon: FileSpreadsheet,
        color: 'var(--ok)',
        title: L('Excel, CSV, JSON ya da XML dosyasından içe aktar'),
        onClick: () =>
          setImportOpen({
            preset:
              activeTab.kind === 'table' && activeTab.objectKind === 'table'
                ? { connectionId: activeTab.connectionId, database: activeTab.database, schema: activeTab.schema, table: activeTab.table }
                : null,
          }),
      },
    ],
  ]

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden" style={{ background: 'var(--bg-app)', color: 'var(--text)' }}>
      {unsavedQueries && <span hidden data-pending-changes />}
      {/* Top App Toolbar */}
      <header
        className="h-[44px] flex items-center justify-between px-3 border-b shrink-0 gap-3 select-none"
        style={{ background: 'var(--bg-chrome)', borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            title={L('Gezgini Göster/Gizle')}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--text-muted)' }}
          >
            {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
          </button>

          <button
            type="button"
            onClick={() => setActiveTabId('home')}
            className="flex items-center gap-2 pr-2"
          >
            <DbzLogo size={23} />
            <span className="text-[14px] font-bold tracking-tight">
              db<span style={{ color: 'var(--accent)' }}>Z</span>
            </span>
            {version && (
              <span
                data-version
                title={L('Yüklü sürüm: {0}', version)}
                className="px-1.5 py-0.5 rounded-md border text-[10.5px] leading-none font-medium tabular-nums whitespace-nowrap"
                style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              >
                v{version}
              </span>
            )}
          </button>

        </div>

        {/* Center Command Palette Trigger */}
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          className="hidden md:flex items-center justify-between gap-8 px-3 py-1.5 rounded-xl border text-[12px] min-w-[260px] transition-colors hover:border-[var(--accent-ring)]"
          style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text-muted)' }}
        >
          <span className="inline-flex items-center gap-2">
            <Command size={12.5} /> {L('Hızlı arama ve komutlar...')}
          </span>
          <kbd className="px-1.5 py-0.5 rounded text-[10px] font-mono-sql" style={{ background: 'var(--bg-elevated)' }}>
            Ctrl+K
          </kbd>
        </button>

        {/* Right Status & Tools */}
        <div className="flex items-center gap-1.5 shrink-0">
          <UpdateNotice onToast={toast} />

          {activeConn && (
            <div
              className="hidden lg:flex items-center gap-2 px-2.5 py-1 rounded-full border text-[11.5px] mr-1"
              style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)' }}
            >
              <span
                className="w-2 h-2 rounded-full"
                style={{ background: connectedIds.has(activeConn.id) ? 'var(--ok)' : activeConn.color }}
              />
              <span className="font-medium max-w-[130px] truncate">{activeConn.name}</span>
              <EngineBadge engine={activeConn.engine} compact />
              {latencyByConn[activeConn.id] != null && (
                <span className="text-[10.5px] tabular-nums" style={{ color: 'var(--ok)' }}>
                  {latencyByConn[activeConn.id]} ms
                </span>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setHistoryOpen('history')}
            title={L('Sorgu Geçmişi (Ctrl+Shift+H)')}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--text-muted)' }}
          >
            <History size={16} />
          </button>

          <button
            type="button"
            onClick={() => setThemeMenu(true)}
            title={L('Tema')}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--text-muted)' }}
          >
            <Palette size={16} />
          </button>

          <button
            type="button"
            onClick={switchLanguage}
            title={lang === 'tr' ? 'Switch to English' : 'Türkçeye geç'}
            aria-label={lang === 'tr' ? 'Switch to English' : 'Türkçeye geç'}
            data-language={lang}
            className="px-1.5 py-1 rounded-lg text-[11px] font-semibold hover:bg-[var(--bg-hover)] transition-colors"
            style={{ color: 'var(--text-muted)' }}
          >
            {lang.toUpperCase()}
          </button>
        </div>
      </header>

      <Toolbar groups={toolbar} />

      {/* Main Split Layout */}
      <div className="flex-1 flex overflow-hidden">
        {
          <>
            <div style={{ width: sidebarWidth }} className={`shrink-0 h-full overflow-hidden ${sidebarOpen ? '' : 'hidden'}`}>
              <ExplorerSidebar
                tableMenuRequest={tableMenuRequest}
                onObjectsChanged={() => setObjectsVersion((v) => v + 1)}
                connections={connections}
                activeConnectionId={activeConnectionId}
                connectedIds={connectedIds}
                databasesByConn={databasesByConn}
                onSelectConnection={(c) => setActiveConnectionId(c.id)}
                onConnectConnection={connectConnection}
                onDatabasesLoaded={(connId, dbs) => setDatabasesByConn((prev) => ({ ...prev, [connId]: dbs }))}
                onNewConnection={() => setConnModal({ open: true, editing: null })}
                onEditConnection={(c) => setConnModal({ open: true, editing: c })}
                onDeleteConnection={handleDeleteConnection}
                onUpdateConnection={async (conn) => {
                  const saved = await rpc<ConnectionProfile>('connections.save', { ...conn })
                  setConnections((prev) => prev.map((c) => (c.id === saved.id ? saved : c)))
                }}
                onDuplicateConnection={async (conn) => {
                  const copy = await rpc<ConnectionProfile>('connections.duplicate', { id: conn.id })
                  setConnections((prev) => [...prev, copy])
                  toast('success', L('Bağlantı çoğaltıldı'), copy.name)
                }}
                onDatabaseRemoved={(conn, db) => {
                  const gone = (t: WorkspaceTab) =>
                    t.kind !== 'home' && t.kind !== 'query' && t.connectionId === conn.id && t.database === db
                  setTabs((prev) => prev.filter((t) => !gone(t)))
                  if (tabs.some((t) => t.id === activeTabId && gone(t))) setActiveTabId('home')
                  setContext(null)
                }}
                onOpenDatabases={setTreeDatabases}
                onDatabaseClosed={(conn, db) => closeTabsOf(conn.id, db)}
                onTableChanged={(conn, db, schema, name) => {
                  const id = `tbl_${conn.id}_${db}_${schema}_${name}`
                  setTabs((prev) => prev.filter((t) => t.id !== id))
                  if (activeTabId === id) setActiveTabId('home')
                }}
                onImport={(preset) => setImportOpen({ preset })}
                onDisconnect={(conn) => {
                  setConnectedIds((prev) => new Set([...prev].filter((id) => id !== conn.id)))
                  setLatencyByConn((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== conn.id)))
                  setDatabasesByConn((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => id !== conn.id)))
                  rpc('connections.disconnect', { id: conn.id }).catch(() => {})
                  closeTabsOf(conn.id)
                  toast('info', L('{0} bağlantısı kapatıldı', conn.name))
                }}
                onOpenTable={openTableTab}
                onOpenQuery={openQueryTab}
                onOpenDiagram={openDiagramTab}
                onDebug={openDebugTab}
                onOpenObjects={openObjectsTab}
                onSelectSchema={(c, database, schema) => {
                  setContext({ connectionId: c.id, database, schema })
                  setActiveConnectionId(c.id)
                }}
                onToast={toast}
              />
            </div>
            <div
              className={`resize-handle-x ${draggingSidebar ? 'dragging' : ''}`}
              style={{ background: 'transparent' }}
              onMouseDown={startSidebarDrag}
            />
          </>
        }

        {/* Workspace Area */}
        <main className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
          {/* Tab Strip */}
          <div
            className="h-[36px] flex items-center gap-0.5 px-2 border-b overflow-x-auto shrink-0 select-none"
            style={{ background: 'var(--bg-chrome)', borderColor: 'var(--border)' }}
          >
            {tabs.map((tab) => {
              const isActive = tab.id === activeTabId
              const conn = tab.kind !== 'home' ? connections.find((c) => c.id === tab.connectionId) : undefined
              return (
                <div
                  key={tab.id}
                  onClick={() => setActiveTabId(tab.id)}
                  data-tab-handle={tab.id}
                  draggable={tab.id !== 'home'}
                  onDragStart={(e) => {
                    draggedTab.current = tab.id
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', tab.title)
                  }}
                  onDragOver={(e) => draggedTab.current && e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault()
                    if (draggedTab.current) moveTab(draggedTab.current, tab.id)
                    draggedTab.current = null
                  }}
                  onDragEnd={() => (draggedTab.current = null)}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    if (tab.id !== 'home') setTabMenu({ x: e.clientX, y: e.clientY, id: tab.id })
                  }}
                  onMouseDown={(e) => {
                    if (e.button === 1 && tab.id !== 'home') {
                      e.preventDefault()
                      closeTab(tab.id)
                    }
                  }}
                  className="group relative flex items-center gap-2 px-3 h-[28px] rounded-lg cursor-pointer text-[12px] font-medium shrink-0 transition-all max-w-[210px]"
                  style={{
                    background: isActive ? 'var(--bg-surface)' : 'transparent',
                    color: isActive ? 'var(--text)' : 'var(--text-muted)',
                    boxShadow: isActive ? 'inset 0 0 0 1px var(--border-strong)' : undefined,
                  }}
                >
                  {isActive && tab.kind !== 'home' && (
                    <span
                      className="absolute bottom-0 left-2.5 right-2.5 h-[2px] rounded-full"
                      style={{ background: conn?.color || 'var(--accent)' }}
                    />
                  )}
                  {tab.kind === 'home' ? (
                    <Home size={13} />
                  ) : tab.kind === 'query' ? (
                    <FileCode2 size={13} style={{ color: conn?.color || 'var(--accent)' }} />
                  ) : tab.kind === 'users' ? (
                    <UserRound size={13} style={{ color: 'var(--warn)' }} />
                  ) : tab.kind === 'others' ? (
                    <Wrench size={13} />
                  ) : tab.kind === 'objects' ? (
                    <Layers size={13} style={{ color: 'var(--accent)' }} />
                  ) : tab.kind === 'redis' ? (
                    <Terminal size={13} style={{ color: 'var(--redis)' }} />
                  ) : tab.kind === 'debug' ? (
                    <Bug size={13} style={{ color: 'var(--warn)' }} />
                  ) : tab.kind === 'diagram' ? (
                    <Network size={13} style={{ color: 'var(--pg)' }} />
                  ) : (
                    <Table2 size={13} style={{ color: 'var(--accent)' }} />
                  )}
                  <span className="truncate">{tab.title}</span>
                  {tab.id !== 'home' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        closeTab(tab.id)
                      }}
                      className="p-0.5 rounded opacity-50 group-hover:opacity-100 hover:bg-[var(--bg-hover)]"
                    >
                      <X size={11.5} />
                    </button>
                  )}
                </div>
              )
            })}

            <button
              type="button"
              onClick={() => {
                const target = activeConn ?? connections[0]
                if (target) openQueryTab(target)
                else setConnModal({ open: true, editing: null })
              }}
              title={L('Yeni Sorgu Sekmesi (Ctrl+F / Ctrl+T)')}
              className="p-1.5 rounded-lg ml-1 hover:bg-[var(--bg-hover)] shrink-0"
              style={{ color: 'var(--text-dim)' }}
            >
              <Plus size={14} />
            </button>
          </div>

          {/* Active Tab Content */}
          <div className="flex-1 overflow-hidden relative">
            {[...tabs].sort((a, b) => a.id.localeCompare(b.id)).map((tab) => {
              const hidden = tab.id !== activeTabId
              if (tab.kind === 'home') {
                return (
                  <div key={tab.id} data-tab={tab.id} className={hidden ? 'hidden' : 'w-full h-full'}>
                    <HomeLaunchpad
                      onToast={toast}
                      onConnectionsImported={() => {
                        rpc<ConnectionProfile[]>('connections.list').then(setConnections).catch((e) => toast('error', L('Bağlantılar okunamadı'), e.message))
                      }}
                      connections={connections}
                      history={history}
                      connectedIds={connectedIds}
                      onNewConnection={() => setConnModal({ open: true, editing: null })}
                      onOpenQuery={(c, sql) => openQueryTab(c, c.database, sql)}
                      onConnect={async (c) => {
                        try {
                          await connectConnection(c)
                          const dbs = await rpc<DatabaseInfo[]>('schema.databases', { connectionId: c.id })
                          setDatabasesByConn((prev) => ({ ...prev, [c.id]: dbs }))
                          openQueryTab(c, c.database)
                        } catch (e) {
                          toast('error', L('{0} bağlanamadı', c.name), (e as Error).message)
                        }
                      }}
                      onOpenPalette={() => setPaletteOpen(true)}
                    />
                  </div>
                )
              }

              const conn = connections.find((c) => c.id === tab.connectionId)
              if (!conn) return null
              if (sleeping.current.has(tab.id)) {
                if (hidden) return null
                sleeping.current.delete(tab.id)
                if (tab.kind === 'query') {
                  void ensureCompletions(conn.id, tab.database)
                  if (conn.engine !== 'redis' && !databasesByConn[conn.id])
                    void rpc<DatabaseInfo[]>('schema.databases', { connectionId: conn.id })
                      .then((dbs) => setDatabasesByConn((prev) => ({ ...prev, [conn.id]: dbs })))
                      .catch(() => {})
                }
              }

              if (tab.kind === 'debug') {
                return (
                  <div key={tab.id} data-tab={tab.id} className={hidden ? 'hidden' : 'w-full h-full'}>
                    <DebugTabView connection={conn} database={tab.database} schema={tab.schema} name={tab.name} hidden={hidden} />
                  </div>
                )
              }

              if (tab.kind === 'objects') {
                return (
                  <div key={tab.id} data-tab={tab.id} className={hidden ? 'hidden' : 'w-full h-full'}>
                    <ObjectsTabView
                      onDebug={(obj) => openDebugTab(conn, tab.database, obj.schema, obj.name)}
                      onNew={(kind) => openQueryTab(conn, tab.database, template(conn.engine, kind, tab.schema), { view: L('Yeni view'), function: L('Yeni fonksiyon'), procedure: L('Yeni prosedür') }[kind])}
                      version={objectsVersion}
                      onMenu={(obj, x, y) => setTableMenuRequest({ conn, database: tab.database, obj, x, y })}
                      connection={conn}
                      database={tab.database}
                      schema={tab.schema}
                      objectKind={tab.objectKind}
                      onOpen={async (obj, subTab) => {
                        if (obj.kind !== 'function' && obj.kind !== 'procedure') return openTableTab(conn, tab.database, obj, subTab)
                        try {
                          const code = await routineDefinition(conn.id, tab.database, conn.engine, obj.schema, obj.name, obj.kind)
                          openQueryTab(conn, tab.database, code, obj.name)
                        } catch (e) {
                          toast('error', L('{0} açılamadı', obj.name), (e as Error).message)
                        }
                      }}
                    />
                  </div>
                )
              }

              if (tab.kind === 'users') {
                return (
                  <div key={tab.id} data-tab={tab.id} className={hidden ? 'hidden' : 'w-full h-full'}>
                    <UsersTabView key={`${conn.id}:${tab.database}`} connection={conn} database={tab.database} onToast={toast} />
                  </div>
                )
              }

              if (tab.kind === 'others') {
                return (
                  <div key={tab.id} data-tab={tab.id} className={hidden ? 'hidden' : 'w-full h-full'}>
                    <OthersTabView
                      version={objectsVersion}
                      onMenu={(obj, x, y) => setTableMenuRequest({ conn, database: tab.database, obj, x, y })}
                      connection={conn}
                      database={tab.database}
                      schema={tab.schema}
                      onOpenCode={(name, code) => openQueryTab(conn, tab.database, code, name)}
                      onOpenTable={(name) => openTableTab(conn, tab.database, { kind: 'table', schema: tab.schema, name }, 'structure')}
                    />
                  </div>
                )
              }

              if (tab.kind === 'redis') {
                return (
                  <div key={tab.id} data-tab={tab.id} className={hidden ? 'hidden' : 'w-full h-full'}>
                    <RedisView connection={conn} database={tab.database} onToast={toast} />
                  </div>
                )
              }

              if (tab.kind === 'query') {
                return (
                  <div key={tab.id} data-tab={tab.id} className={hidden ? 'hidden' : 'w-full h-full'}>
                    <QueryTabView
                      tabId={tab.id}
                      connection={conn}
                      database={tab.database}
                      sql={tab.sql}
                      theme={theme}
                      databases={databasesByConn[conn.id] ?? []}
                      completions={completionsMap[`${conn.id}:${tab.database}`]}
                      onSqlChange={(sql) =>
                        setTabs((prev) => prev.map((t) => (t.id === tab.id && t.kind === 'query' ? { ...t, sql } : t)))
                      }
                      onDatabaseChange={(db) => {
                        setTabs((prev) =>
                          prev.map((t) => (t.id === tab.id && t.kind === 'query' ? { ...t, database: db } : t))
                        )
                        void ensureCompletions(conn.id, db)
                      }}
                      onSaveQuery={(sql) =>
                        setSaveDialog({ sql, connId: conn.id, db: tab.database, name: tab.title })
                      }
                      onToast={toast}
                      onHistoryUpdated={refreshHistory}
                      title={tab.title}
                      onFileOpened={(handle, text) => {
                        // boş sekme dosyayı kendisi alır, doluysa yeni sekme açılır
                        if (tab.sql.trim()) {
                          const id = openQueryTab(conn, tab.database, text, handle.name)
                          if (id) sqlHandles.set(id, handle)
                          return
                        }
                        sqlHandles.set(tab.id, handle)
                        setTabs((prev) => prev.map((t) => (t.id === tab.id && t.kind === 'query' ? { ...t, sql: text, openedSql: text, title: handle.name, filePath: handle.path } : t)))
                      }}
                      onFileSaved={(name, text) =>
                        setTabs((prev) => prev.map((t) => (t.id === tab.id && t.kind === 'query' ? { ...t, openedSql: text, title: name, filePath: sqlHandles.get(tab.id)?.path } : t)))
                      }
                    />
                  </div>
                )
              }

              if (tab.kind === 'table') {
                return (
                  <div key={tab.id} data-tab={tab.id} className={hidden ? 'hidden' : 'w-full h-full'}>
                    <TableTabView
                      connection={conn}
                      database={tab.database}
                      schema={tab.schema}
                      table={tab.table}
                      objectKind={tab.objectKind}
                      initialSubTab={tab.initialSubTab}
                      theme={theme}
                      onOpenQueryWithSql={(sql, title) => openQueryTab(conn, tab.database, sql, title)}
                      onToast={toast}
                    />
                  </div>
                )
              }

              return (
                <div key={tab.id} data-tab={tab.id} className={hidden ? 'hidden' : 'w-full h-full'}>
                  <DiagramTabView
                    connection={conn}
                    database={tab.database}
                    schema={tab.schema}
                    onOpenTable={(schema, table) =>
                      openTableTab(conn, tab.database, { kind: 'table', schema, name: table }, 'data')
                    }
                    onToast={toast}
                  />
                </div>
              )
            })}
          </div>
        </main>
      </div>

      {/* Modals & Drawers */}
      {importOpen && (
        <ImportModal
          connections={connections.filter((c) => fullTools(c.engine))}
          preset={importOpen.preset}
          onClose={() => {
            setImportOpen(null)
            void refreshHistory()
          }}
        />
      )}

      {tool && (
        <ToolModal
          tool={tool}
          connections={connections}
          initial={
            activeTab.kind !== 'home' && 'connectionId' in activeTab
              ? { connectionId: activeTab.connectionId, database: activeTab.database, schema: 'schema' in activeTab ? String(activeTab.schema) : '' }
              : null
          }
          onClose={() => setTool(null)}
          onOpenQuery={(c, database, sql) => openQueryTab(c, database, sql)}
        />
      )}

      {transferOpen && (
        <TransferModal
          connections={connections.filter((c) => fullTools(c.engine) && c.engine !== 'sqlite')}
          onClose={() => {
            setTransferOpen(false)
            void refreshHistory()
          }}
        />
      )}

      {backupOpen && (
        <BackupModal
          connections={connections.filter((c) => c.engine === 'mssql')}
          initialConnectionId={context?.connectionId}
          initialDatabase={context?.database}
          onClose={() => setBackupOpen(false)}
        />
      )}

      {connModal.open && (
        <ConnectionModal
          initial={connModal.editing}
          onClose={() => setConnModal({ open: false, editing: null })}
          onSaved={(saved) => {
            setConnections((prev) => {
              const idx = prev.findIndex((c) => c.id === saved.id)
              if (idx >= 0) return prev.map((c) => (c.id === saved.id ? saved : c))
              return [...prev, saved]
            })
            setActiveConnectionId(saved.id)
            setConnModal({ open: false, editing: null })
            toast('success', L('Bağlantı kaydedildi'), saved.name)
          }}
        />
      )}

      {openedFiles.length > 0 && !connModal.open && (
        <OpenFileDialog
          names={openedFiles.map((f) => f.name)}
          connections={fileConnections}
          preferred={activeTab.kind !== 'home' ? activeTab.connectionId : localStorage.getItem('dbz_file_connection') ?? undefined}
          onPick={(conn) => openFiles(openedFiles, conn)}
          onNewConnection={() => setConnModal({ open: true, editing: null })}
          onClose={() => setOpenedFiles([])}
        />
      )}

      {themeMenu && <ThemeMenu value={themeId} onChange={setThemeId} onClose={() => setThemeMenu(false)} />}

      {paletteOpen && (
        <CommandPalette
          connections={connections}
          savedQueries={savedQueries}
          openDatabases={openDatabases}
          onOpenTable={openTableTab}
          onClose={() => setPaletteOpen(false)}
          onNewConnection={() => setConnModal({ open: true, editing: null })}
          onOpenQuery={(c, sql, title) => openQueryTab(c, c.database, sql, title)}
          onSelectConnection={async (c) => {
            setActiveConnectionId(c.id)
            try {
              await connectConnection(c)
              const dbs = await rpc<DatabaseInfo[]>('schema.databases', { connectionId: c.id })
              setDatabasesByConn((prev) => ({ ...prev, [c.id]: dbs }))
              toast('success', L('{0} bağlandı', c.name))
            } catch (e) {
              toast('error', L('{0} bağlanamadı', c.name), (e as Error).message)
            }
          }}
          onPickTheme={() => setThemeMenu(true)}
          onSetTheme={setThemeId}
          onOpenHistory={() => setHistoryOpen('history')}
        />
      )}

      {historyOpen && (
        <HistoryDrawer
          initialTab={historyOpen}
          history={history}
          savedQueries={savedQueries}
          onClose={() => setHistoryOpen(false)}
          onOpenSql={(sql, connId, db, title) => {
            const target = connections.find((c) => c.id === connId) ?? activeConn ?? connections[0]
            if (target) openQueryTab(target, db || target.database, sql, title)
          }}
          onClearHistory={async () => {
            await rpc('history.clear')
            setHistory([])
            toast('info', L('Sorgu geçmişi temizlendi'))
          }}
          onDeleteSaved={async (id) => {
            await rpc('saved.delete', { id })
            setSavedQueries((prev) => prev.filter((s) => s.id !== id))
          }}
        />
      )}

      {closing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}>
          <div role="alertdialog" className="w-full max-w-[420px] rounded-2xl p-5 space-y-3 animate-pop text-[12.5px]" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }}>
            <h3 className="text-[15px] font-semibold">{L('Sekme kapatılsın mı?')}</h3>
            {closing.reasons.map((r) => (
              <div key={r} style={{ color: 'var(--err)' }}>{r}</div>
            ))}
            <div className="flex justify-end gap-2">
              <button type="button" autoFocus onClick={() => setClosing(null)} className="px-3.5 py-1.5 rounded-xl text-[12px] hover:bg-[var(--bg-hover)]">{L('Vazgeç')}</button>
              <button
                type="button"
                onClick={() => {
                  removeTabs(closing.ids)
                  setClosing(null)
                }}
                className="px-4 py-1.5 rounded-xl text-[12px] font-semibold text-white"
                style={{ background: 'var(--err)' }}
              >
                {L('Kapat')}
              </button>
            </div>
          </div>
        </div>
      )}

      {tabMenu && (
        <TabMenu
          x={tabMenu.x}
          y={tabMenu.y}
          onClose={() => setTabMenu(null)}
          items={(() => {
            const all = tabs.filter((t) => t.kind !== 'home').map((t) => t.id)
            const at = all.indexOf(tabMenu.id)
            const tab = tabs.find((t) => t.id === tabMenu.id)
            const conn = tab && tab.kind !== 'home' ? connections.find((c) => c.id === tab.connectionId) : undefined
            return [
              { label: L('Kapat'), run: () => closeTab(tabMenu.id) },
              { label: L('Diğerlerini Kapat'), disabled: all.length < 2, run: () => closeMany(all.filter((id) => id !== tabMenu.id)) },
              { label: L('Sağdakileri Kapat'), disabled: at >= all.length - 1, run: () => closeMany(all.slice(at + 1)) },
              { label: L('Tümünü Kapat'), run: () => closeMany(all) },
              ...(tab?.kind === 'query' && conn ? [{ label: L('Sekmeyi Çoğalt'), run: () => void openQueryTab(conn, tab.database, tab.sql, L('{0} (kopya)', tab.title)) }] : []),
            ]
          })()}
        />
      )}

      {saveDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 animate-fade" style={{ background: 'rgba(3,6,12,0.65)', backdropFilter: 'blur(6px)' }}>
          <div className="w-full max-w-[380px] rounded-2xl p-5 space-y-4 animate-pop" style={{ background: 'var(--bg-surface)', boxShadow: 'var(--shadow-lg)' }} onClick={(e) => e.stopPropagation()}>
            <h3 className="text-[15px] font-semibold">{L('Sorguyu Kaydet')}</h3>
            <input
              autoFocus
              value={saveDialog.name}
              onChange={(e) => setSaveDialog({ ...saveDialog, name: e.target.value })}
              onKeyDown={(e) => e.key === 'Enter' && handleSaveQueryConfirm()}
              placeholder={L('Sorgu adı...')}
              className="w-full px-3 py-2 rounded-xl text-[13px] outline-none border focus:border-[var(--accent)]"
              style={{ background: 'var(--bg-editor)', borderColor: 'var(--border-strong)', color: 'var(--text)' }}
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setSaveDialog(null)} className="px-3.5 py-1.5 rounded-xl text-[12px] hover:bg-[var(--bg-hover)]">{L('Vazgeç')}</button>
              <button type="button" onClick={handleSaveQueryConfirm} className="px-4 py-1.5 rounded-xl text-[12px] font-semibold text-white" style={{ background: 'var(--accent-solid)' }}>{L('Kaydet')}</button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notifications */}
      <div className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="pointer-events-auto flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl border min-w-[240px] max-w-[380px] animate-pop"
            style={{
              background: 'var(--bg-elevated)',
              borderColor:
                t.type === 'success'
                  ? 'rgba(52,211,153,0.35)'
                  : t.type === 'error'
                  ? 'rgba(248,113,113,0.35)'
                  : 'var(--border-strong)',
              boxShadow: 'var(--shadow-md)',
            }}
          >
            {t.type === 'success' ? (
              <CheckCircle2 size={15} className="shrink-0 mt-0.5" style={{ color: 'var(--ok)' }} />
            ) : t.type === 'error' ? (
              <AlertCircle size={15} className="shrink-0 mt-0.5" style={{ color: 'var(--err)' }} />
            ) : (
              <Info size={15} className="shrink-0 mt-0.5" style={{ color: 'var(--accent)' }} />
            )}
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold">{t.title}</div>
              {t.detail && (
                <div className="text-[11px] mt-0.5 break-words" style={{ color: 'var(--text-muted)' }}>
                  {t.detail}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export default App
