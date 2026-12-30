import React, { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronRight,
  Database,
  Edit3,
  Eye,
  FileCode2,
  FolderOpen,
  Layers,
  Loader2,
  Network,
  Plus,
  RefreshCw,
  Search,
  Server,
  Table2,
  Trash2,
  Copy,
  FunctionSquare,
  CopyPlus,
  DatabaseZap,
  FileInput,
  FolderInput,
  PlugZap,
  Star,
  Unplug,
  Wrench,
  PencilRuler,
  KeyRound,
  Dices,
  BookOpen,
  Scissors,
  Files,
  FileOutput,
  Eraser,
  Download,
  X, Bug, Play, Package, Zap, ListOrdered,
  ChartColumn,
} from 'lucide-react'
import { ProfileDialog } from './ProfileDialog'
import { ProfileTarget } from '../lib/profile'
import {
  ConnectionProfile,
  DatabaseInfo,
  DbObjectInfo,
  ObjectListKind,
  QueryResult,
  SchemaInfo,
} from '../types/db'
import { rpc } from '../lib/rpc'
import { fullTools, routineCall, buildSelectSql, formatNumber } from '../lib/utils'
import { definitions, dropSql, duplicateSql, editScript, newObjectName, ObjectRef, renameSql, splitSignature } from '../lib/routines'
import { dbQuery } from '../lib/dbQuery'
import { RunRoutineDialog } from './RunRoutineDialog'
import { EngineBadge } from './EngineBadge'
import { quoteIdent } from '../lib/utils'
import { AskDialog, SqlFileDialog } from './SidebarDialogs'
import { EditDatabaseDialog } from './EditDatabaseDialog'
import { ExcelExportModal } from './ExcelExportModal'
import { DataGenModal, PrivilegesModal, TableDesigner } from './TableDialogs'
import { dataDictionary } from '../lib/tableExtras'
import type { ImportPreset } from './ImportModal'
import { saveBinary } from '../lib/saveFile'
import { dropTable, duplicateTable, dumpTableSql, emptyTable, renameTable, truncateTable, TableRef } from '../lib/tableOps'
import { createSchema, dropDatabase, isSystemDatabase, maintenanceDatabase, maintenanceTasks, MaintenanceTask } from '../lib/dbAdmin'
import { L } from '../i18n'

/** Başka bir ekrandan (tablo listesi sekmesi) tablo menüsünü açma isteği */
export interface TableMenuRequest {
  conn: ConnectionProfile
  database: string
  obj: DbObjectInfo
  x: number
  y: number
}

interface ExplorerSidebarProps {
  tableMenuRequest: TableMenuRequest | null
  onObjectsChanged: () => void
  connections: ConnectionProfile[]
  activeConnectionId: string | null
  connectedIds: Set<string>
  databasesByConn: Record<string, DatabaseInfo[]>
  onSelectConnection: (conn: ConnectionProfile) => void
  onConnectConnection: (conn: ConnectionProfile) => Promise<void>
  onDatabasesLoaded: (connId: string, dbs: DatabaseInfo[]) => void
  onNewConnection: () => void
  onEditConnection: (conn: ConnectionProfile) => void
  onDeleteConnection: (conn: ConnectionProfile) => void
  onUpdateConnection: (conn: ConnectionProfile) => Promise<void>
  onDuplicateConnection: (conn: ConnectionProfile) => Promise<void>
  onDisconnect: (conn: ConnectionProfile) => void
  /** Veritabanı silinince ya da adı değişince ona ait sekmeler kapanır */
  onDatabaseRemoved: (conn: ConnectionProfile, db: string) => void
  onDatabaseClosed: (conn: ConnectionProfile, db: string) => void
  /** Ağaçta açılmış veritabanları ("bağlantı:veritabanı"); Ctrl+K tabloları bunlarda arar */
  onOpenDatabases: (keys: string[]) => void
  /** Tablo silinince, adı ya da verisi değişince açık sekmesi kapanır */
  onTableChanged: (conn: ConnectionProfile, db: string, schema: string, name: string) => void
  onImport: (preset: ImportPreset) => void
  onOpenTable: (conn: ConnectionProfile, db: string, obj: DbObjectInfo, subTab?: 'data' | 'structure' | 'ddl') => void
  onOpenQuery: (conn: ConnectionProfile, db: string, sql?: string, title?: string) => void
  onOpenDiagram: (conn: ConnectionProfile, db: string, schema: string) => void
  onDebug: (conn: ConnectionProfile, db: string, schema: string, name: string) => void
  /** Araç çubuğu butonları son tıklanan veritabanı / şemaya göre çalışır */
  onSelectSchema: (conn: ConnectionProfile, db: string, schema?: string) => void
  onOpenObjects: (conn: ConnectionProfile, db: string, schema: string, kind: ObjectListKind) => void
  onToast: (type: 'success' | 'error' | 'info', title: string, detail?: string) => void
}

// pencere yeniden çizildikçe profil baştan hesaplanmasın: aynı nesne için aynı hedef döner
const profileTargets = new WeakMap<DbObjectInfo, ProfileTarget>()
function profileTarget(conn: ConnectionProfile, database: string, o: DbObjectInfo): ProfileTarget {
  let target = profileTargets.get(o)
  if (!target) profileTargets.set(o, (target = { connectionId: conn.id, engine: conn.engine, database, schema: o.schema, name: o.name }))
  return target
}

export function ExplorerSidebar({
  tableMenuRequest,
  onObjectsChanged,
  connections,
  activeConnectionId,
  connectedIds,
  databasesByConn,
  onSelectConnection,
  onConnectConnection,
  onDatabasesLoaded,
  onNewConnection,
  onEditConnection,
  onDeleteConnection,
  onUpdateConnection,
  onDuplicateConnection,
  onDisconnect,
  onDatabaseRemoved,
  onDatabaseClosed,
  onOpenDatabases,
  onTableChanged,
  onImport,
  onOpenTable,
  onOpenQuery,
  onOpenDiagram,
  onDebug,
  onOpenObjects,
  onSelectSchema,
  onToast,
}: ExplorerSidebarProps) {
  const [filter, setFilter] = useState('')
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [loadingKeys, setLoadingKeys] = useState<Set<string>>(new Set())
  const [schemasMap, setSchemasMap] = useState<Record<string, SchemaInfo[]>>({})
  const [objectsMap, setObjectsMap] = useState<Record<string, DbObjectInfo[]>>({})
  useEffect(() => {
    onOpenDatabases(Object.keys(schemasMap).map((key) => key.slice('db:'.length)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schemasMap])
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null)
  const [openSub, setOpenSub] = useState<string | null>(null)
  const [dialog, setDialog] = useState<
    | { kind: 'newDb' | 'delete' | 'group'; conn: ConnectionProfile }
    | { kind: 'sqlFile'; conn: ConnectionProfile; database: string }
    | { kind: 'editDb' | 'dropDb' | 'newSchema'; conn: ConnectionProfile; database: string }
    | { kind: 'maintain'; conn: ConnectionProfile; database: string; task: MaintenanceTask }
    | { kind: 'dropTable' | 'emptyTable' | 'truncateTable'; table: TableRef }
    | { kind: 'renameTable'; table: TableRef }
    | { kind: 'duplicateTable'; table: TableRef; withData: boolean }
    | { kind: 'excel'; table: TableRef; data: QueryResult }
    | { kind: 'design'; table: TableRef; isNew: boolean }
    | { kind: 'privileges' | 'generate'; table: TableRef }
    | { kind: 'profile'; conn: ConnectionProfile; database: string; obj: DbObjectInfo }
    | { kind: 'runRoutine'; conn: ConnectionProfile; database: string; obj: DbObjectInfo }
    | { kind: 'dropObject' | 'renameObject' | 'copyObject'; conn: ConnectionProfile; database: string; obj: DbObjectInfo }
    | null
  >(null)
  const [closedGroups, setClosedGroups] = useState<Set<string>>(new Set())
  const menuRef = useRef<HTMLDivElement>(null)

  // Menü ekranın altından taşmasın (alt menü açılınca da)
  useLayoutEffect(() => {
    const menu = menuRef.current
    if (menu && ctxMenu) menu.style.top = `${Math.max(8, Math.min(ctxMenu.y, window.innerHeight - menu.offsetHeight - 8))}px`
  }, [ctxMenu, openSub])
  useEffect(() => setOpenSub(null), [ctxMenu])

  useEffect(() => {
    const close = () => setCtxMenu(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [])

  const setKeyLoading = (key: string, val: boolean) =>
    setLoadingKeys((prev) => {
      const next = new Set(prev)
      if (val) next.add(key)
      else next.delete(key)
      return next
    })

  const toggleExpand = async (key: string, loader?: () => Promise<void>) => {
    const willOpen = !expanded.has(key)
    setExpanded((prev) => {
      const next = new Set(prev)
      if (willOpen) next.add(key)
      else next.delete(key)
      return next
    })
    if (willOpen && loader) await loader()
  }

  const loadDatabases = async (conn: ConnectionProfile) => {
    const key = `conn:${conn.id}`
    setKeyLoading(key, true)
    try {
      await onConnectConnection(conn)
      const dbs = await rpc<DatabaseInfo[]>('schema.databases', { connectionId: conn.id })
      onDatabasesLoaded(conn.id, dbs)
    } catch (e) {
      onToast('error', L('{0} bağlantısı kurulamadı', conn.name), (e as Error).message)
    } finally {
      setKeyLoading(key, false)
    }
  }

  const loadSchemas = async (conn: ConnectionProfile, dbName: string) => {
    const key = `db:${conn.id}:${dbName}`
    setKeyLoading(key, true)
    try {
      const schemas = await rpc<SchemaInfo[]>('schema.schemas', { connectionId: conn.id, database: dbName })
      setSchemasMap((prev) => ({ ...prev, [key]: schemas }))
      if (conn.engine === 'mysql' || conn.engine === 'sqlite' || conn.engine === 'mongodb') await loadObjects(conn, dbName, dbName)
    } catch (e) {
      onToast('error', L('{0} şemaları okunamadı', dbName), (e as Error).message)
    } finally {
      setKeyLoading(key, false)
    }
  }

  const loadObjects = async (conn: ConnectionProfile, dbName: string, schemaName: string) => {
    const key = `schema:${conn.id}:${dbName}:${schemaName}`
    setKeyLoading(key, true)
    try {
      const objs = await rpc<DbObjectInfo[]>('schema.objects', {
        connectionId: conn.id,
        database: dbName,
        schema: schemaName,
      })
      setObjectsMap((prev) => ({ ...prev, [key]: objs }))
      onObjectsChanged()
    } catch (e) {
      onToast('error', L('{0} nesneleri okunamadı', schemaName), (e as Error).message)
    } finally {
      setKeyLoading(key, false)
    }
  }

  const q = filter.trim().toLowerCase()

  const run = (action: Promise<unknown>) => void action.catch((e) => onToast('error', L('İşlem yapılamadı'), (e as Error).message))

  const disconnect = (conn: ConnectionProfile) => {
    const keep = (key: string) => !key.includes(conn.id)
    setExpanded((prev) => new Set([...prev].filter(keep)))
    setSchemasMap((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => keep(k))))
    setObjectsMap((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => keep(k))))
    onDisconnect(conn)
  }

  const createDatabase = async (conn: ConnectionProfile, name: string) => {
    const from = conn.engine === 'mssql' ? 'master' : conn.database
    await dbQuery(conn.id, from, `CREATE DATABASE ${quoteIdent(name, conn.engine)}`)
    onToast('success', L('{0} veritabanı oluşturuldu', name))
    await loadDatabases(conn)
  }

  const canCreateDb = (conn: ConnectionProfile) => conn.engine === 'mssql' || conn.engine === 'postgres' || conn.engine === 'mysql'

  const openSqlFile = async (conn: ConnectionProfile, database?: string) => {
    if (!databasesByConn[conn.id]) await loadDatabases(conn)
    setDialog({ kind: 'sqlFile', conn, database: database || conn.database })
  }

  const groupNames = [...new Set(connections.map((c) => c.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'tr'))

  // Ağaçta bu veritabanına ait açık dalları ve önbelleği temizler
  const closeDatabase = (conn: ConnectionProfile, database: string) => {
    const dKey = `db:${conn.id}:${database}`
    const sPrefix = `schema:${conn.id}:${database}:`
    const keep = (key: string) => key !== dKey && !key.startsWith(sPrefix)
    setExpanded((prev) => new Set([...prev].filter(keep)))
    setSchemasMap((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => keep(k))))
    setObjectsMap((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => keep(k))))
  }

  // Silinen / adı değişen veritabanı: ağaç, sekmeler ve gerekiyorsa bağlantının varsayılanı güncellenir
  const databaseGone = async (conn: ConnectionProfile, database: string, newName?: string) => {
    closeDatabase(conn, database)
    onDatabaseRemoved(conn, database)
    let current = conn
    if (conn.database === database) {
      current = { ...conn, database: newName ?? (conn.engine === 'mysql' ? '' : maintenanceDatabase(conn, database)) }
      await onUpdateConnection(current)
    }
    await loadDatabases(current)
  }

  const databaseMenu = (conn: ConnectionProfile, database: string): MenuEntry[] => {
    const server = canCreateDb(conn)
    const editable = server && !isSystemDatabase(conn.engine, database)
    const flat = conn.engine === 'mysql' || conn.engine === 'sqlite' || conn.engine === 'mongodb'
    const opened = expanded.has(`db:${conn.id}:${database}`)
    const target = { conn, database }
    if (!fullTools(conn.engine))
      return [
        { label: L('Yeni Sorgu'), icon: <FileCode2 size={13} />, onClick: () => onOpenQuery(conn, database) },
        ...(opened
          ? [{ label: L('Veritabanını Kapat'), icon: <X size={13} />, onClick: () => { closeDatabase(conn, database); onDatabaseClosed(conn, database) } }]
          : []),
        { label: L('Yenile'), icon: <RefreshCw size={13} />, onClick: () => void loadSchemas(conn, database) },
      ]
    return [
      opened
        ? {
            label: L('Veritabanını Kapat'),
            icon: <X size={13} />,
            onClick: () => {
              closeDatabase(conn, database)
              onDatabaseClosed(conn, database)
            },
          }
        : {
            label: L('Veritabanını Aç'),
            icon: <FolderOpen size={13} />,
            onClick: () => {
              setExpanded((prev) => new Set(prev).add(`db:${conn.id}:${database}`))
              void loadSchemas(conn, database)
            },
          },
      'separator',
      ...(editable ? [{ label: L('Veritabanını Düzenle…'), icon: <Edit3 size={13} />, onClick: () => setDialog({ kind: 'editDb', ...target }) }] : []),
      ...(server ? [{ label: L('Yeni Veritabanı…'), icon: <DatabaseZap size={13} />, onClick: () => setDialog({ kind: 'newDb', conn }) }] : []),
      ...(editable ? [{ label: L('Veritabanını Sil'), icon: <Trash2 size={13} />, danger: true, onClick: () => setDialog({ kind: 'dropDb', ...target }) }] : []),
      'separator',
      ...(flat ? [] : [{ label: L('Yeni Şema…'), icon: <Plus size={13} />, onClick: () => setDialog({ kind: 'newSchema', ...target }) }]),
      { label: L('Yeni SQL Sorgusu'), icon: <FileCode2 size={13} />, onClick: () => onOpenQuery(conn, database) },
      ...(flat ? [{ label: L('ER Diyagramı Görüntüle'), icon: <Network size={13} />, onClick: () => onOpenDiagram(conn, database, database) }] : []),
      'separator',
      { label: L('SQL Dosyası Çalıştır…'), icon: <FileInput size={13} />, onClick: () => run(openSqlFile(conn, database)) },
      {
        label: L('Bakım'),
        icon: <Wrench size={13} />,
        children: maintenanceTasks(conn.engine).map((task) => ({ label: task.label, onClick: () => setDialog({ kind: 'maintain', ...target, task }) })),
      },
      'separator',
      { label: L('Yenile'), icon: <RefreshCw size={13} />, onClick: () => void loadSchemas(conn, database) },
    ]
  }

  const readRows = async (t: TableRef, sql: string, maxRows: number) => {
    const res = await rpc<QueryResult>('query.execute', { connectionId: t.conn.id, database: t.database, sql, maxRows, noHistory: true, fullValues: true, requestId: `xl_${Date.now()}` })
    if (!res.ok) throw new Error(res.error || L('Sorgu başarısız'))
    return res
  }
  const allRowsSql = (t: TableRef) => `SELECT * FROM ${quoteIdent(t.schema, t.conn.engine)}.${quoteIdent(t.name, t.conn.engine)}`

  const openExcel = async (t: TableRef) =>
    setDialog({ kind: 'excel', table: t, data: await readRows(t, buildSelectSql(t.conn.engine, t.schema, t.name, 1), 1) })

  const dump = async (t: TableRef, withData: boolean) => {
    const saved = await saveBinary(`${t.name}.sql`, L('SQL betiği'), '.sql', async () => new TextEncoder().encode(await dumpTableSql(t, withData)))
    if (saved) onToast('success', L('{0} kaydedildi', saved))
  }

  const dictionary = async (t: TableRef) => {
    const saved = await saveBinary(`${t.name}-sozluk.html`, L('HTML belgesi'), '.html', async () => new TextEncoder().encode(await dataDictionary(t)))
    if (saved) onToast('success', L('{0} kaydedildi', saved))
  }

  // Tablo değişince: açık sekme kapanır, ağaç yenilenir
  const tableChanged = async (t: TableRef) => {
    onTableChanged(t.conn, t.database, t.schema, t.name)
    await loadObjects(t.conn, t.database, t.schema)
  }

  const tableMenu = (conn: ConnectionProfile, database: string, o: DbObjectInfo): MenuEntry[] => {
    const table: TableRef = { conn, database, schema: o.schema, name: o.name }
    const sqlite = conn.engine === 'sqlite'
    if (!fullTools(conn.engine))
      return [
        { label: conn.engine === 'mongodb' ? L('Koleksiyonu Aç') : L('Tabloyu Aç'), icon: <Table2 size={13} />, onClick: () => onOpenTable(conn, database, o, 'data') },
        { label: L('Yapıyı Gör (Columns / Index)'), icon: <Layers size={13} />, onClick: () => onOpenTable(conn, database, o, 'structure') },
        { label: conn.engine === 'mongodb' ? L('İndeks Betiği') : L('DDL Göster'), icon: <FileCode2 size={13} />, onClick: () => onOpenTable(conn, database, o, 'ddl') },
        { label: L('Sorgu aç'), icon: <FileCode2 size={13} />, onClick: () => onOpenQuery(conn, database, buildSelectSql(conn.engine, o.schema, o.name, 100), o.name) },
        'separator',
        { label: L('Excel\'e Aktar…'), icon: <FileOutput size={13} />, onClick: () => run(openExcel(table)) },
        {
          label: L('Adı Kopyala'),
          icon: <Copy size={13} />,
          onClick: () => {
            void navigator.clipboard?.writeText(conn.engine === 'mongodb' ? o.name : `${o.schema}.${o.name}`)
            onToast('success', L('Ad kopyalandı'))
          },
        },
        { label: L('Yenile'), icon: <RefreshCw size={13} />, onClick: () => void loadObjects(conn, database, o.schema) },
      ]
    return [
      { label: L('Tabloyu Aç'), icon: <Table2 size={13} />, onClick: () => onOpenTable(conn, database, o, 'data') },
      { label: L('Tabloyu Tasarla…'), icon: <PencilRuler size={13} />, onClick: () => setDialog({ kind: 'design', table, isNew: false }) },
      { label: L('Yeni Tablo…'), icon: <Plus size={13} />, onClick: () => setDialog({ kind: 'design', table, isNew: true }) },
      { label: L('Yapıyı Gör (Columns / Index)'), icon: <Layers size={13} />, onClick: () => onOpenTable(conn, database, o, 'structure') },
      { label: L('DDL Göster'), icon: <FileCode2 size={13} />, onClick: () => onOpenTable(conn, database, o, 'ddl') },
      { label: L('SELECT sorgusu aç'), icon: <FileCode2 size={13} />, onClick: () => onOpenQuery(conn, database, buildSelectSql(conn.engine, o.schema, o.name, 100), o.name) },
      'separator',
      {
        label: L('Tabloyu Çoğalt'),
        icon: <Files size={13} />,
        children: [
          { label: L('Yapı ve veri…'), onClick: () => setDialog({ kind: 'duplicateTable', table, withData: true }) },
          { label: L('Yalnızca yapı…'), onClick: () => setDialog({ kind: 'duplicateTable', table, withData: false }) },
        ],
      },
      { label: L('Tabloyu Boşalt…'), icon: <Eraser size={13} />, danger: true, onClick: () => setDialog({ kind: 'emptyTable', table }) },
      ...(sqlite ? [] : [{ label: L('Tabloyu Kırp (Truncate)…'), icon: <Scissors size={13} />, danger: true, onClick: () => setDialog({ kind: 'truncateTable', table }) }]),
      { label: L('Tabloyu Sil…'), icon: <Trash2 size={13} />, danger: true, onClick: () => setDialog({ kind: 'dropTable', table }) },
      'separator',
      { label: L('Excel / CSV\'den İçe Aktar…'), icon: <FileInput size={13} />, onClick: () => onImport({ connectionId: conn.id, database, schema: o.schema, table: o.name }) },
      { label: L('Excel\'e Aktar…'), icon: <FileOutput size={13} />, onClick: () => run(openExcel(table)) },
      {
        label: L('SQL Dökümü Al'),
        icon: <Download size={13} />,
        children: [
          { label: L('Yapı ve veri…'), onClick: () => run(dump(table, true)) },
          { label: L('Yalnızca yapı…'), onClick: () => run(dump(table, false)) },
        ],
      },
      { label: L('Veri Sözlüğü…'), icon: <BookOpen size={13} />, onClick: () => run(dictionary(table)) },
      { label: L('Veri Profili…'), icon: <ChartColumn size={13} />, onClick: () => setDialog({ kind: 'profile', conn, database, obj: o }) },
      { label: L('Veri Üret…'), icon: <Dices size={13} />, onClick: () => setDialog({ kind: 'generate', table }) },
      ...(sqlite ? [] : [{ label: L('Yetkiler…'), icon: <KeyRound size={13} />, onClick: () => setDialog({ kind: 'privileges', table }) }]),
      { label: L('Modelde Göster'), icon: <Network size={13} />, onClick: () => onOpenDiagram(conn, database, o.schema) },
      'separator',
      {
        label: L('Adı Kopyala'),
        icon: <Copy size={13} />,
        onClick: () => {
          void navigator.clipboard?.writeText(`${o.schema}.${o.name}`)
          onToast('success', L('Tablo adı kopyalandı'))
        },
      },
      { label: L('Yeniden Adlandır…'), icon: <Edit3 size={13} />, onClick: () => setDialog({ kind: 'renameTable', table }) },
      { label: L('Yenile'), icon: <RefreshCw size={13} />, onClick: () => void loadObjects(conn, database, o.schema) },
    ]
  }

  const objectRef = (conn: ConnectionProfile, o: DbObjectInfo): ObjectRef => ({ engine: conn.engine, kind: o.kind, schema: o.schema, name: o.name, table: o.table })
  const objectQuery = (conn: ConnectionProfile, database: string) => (sql: string) => dbQuery(conn.id, database, sql)

  const editObject = async (conn: ConnectionProfile, database: string, o: DbObjectInfo) => {
    const ref = objectRef(conn, o)
    onOpenQuery(conn, database, editScript(ref, await definitions(objectQuery(conn, database), ref)), splitSignature(conn.engine, o.name).bare)
  }

  const changeObject = async (conn: ConnectionProfile, database: string, o: DbObjectInfo, action: 'dropObject' | 'renameObject' | 'copyObject', input: string) => {
    const ref = objectRef(conn, o)
    const query = objectQuery(conn, database)
    const newName = newObjectName(conn.engine, input)
    if (action !== 'dropObject' && newName === splitSignature(conn.engine, o.name).bare) throw new Error(L('Farklı bir ad yazın'))
    // ad değiştirmenin kendi komutu olan yerde kod okunmaz
    const needsCode = action === 'copyObject' || (action === 'renameObject' && conn.engine !== 'postgres')
    const defs = needsCode ? await definitions(query, ref) : []
    const statements = action === 'dropObject' ? [dropSql(ref)] : action === 'copyObject' ? duplicateSql(ref, defs, newName) : renameSql(ref, defs, newName).sql
    try {
      for (const sql of statements) await query(sql)
    } finally {
      // yarıda kalsa da ağaç sunucudakini göstersin
      onTableChanged(conn, database, o.schema, o.name)
      await loadObjects(conn, database, o.schema)
    }
    onToast('success', action === 'dropObject' ? L('Silindi') : action === 'copyObject' ? L('Kopyalandı') : L('Yeniden adlandırıldı'))
  }

  /** Fonksiyon, prosedür, view, trigger, package ve sequence menüsü. */
  const objectMenu = (conn: ConnectionProfile, database: string, o: DbObjectInfo): MenuEntry[] => {
    const target = { conn, database, obj: o }
    const routine = o.kind === 'function' || o.kind === 'procedure'
    const view = o.kind === 'view' || o.kind === 'matview'
    const bare = splitSignature(conn.engine, o.name).bare
    return [
      ...(routine
        ? [{ label: L('Çalıştır…'), icon: <Play size={13} />, onClick: () => setDialog({ kind: 'runRoutine', ...target }) }]
        : []),
      ...(view
        ? [
            { label: L('View Verisini Aç'), icon: <Eye size={13} />, onClick: () => onOpenTable(conn, database, o, 'data') },
            { label: L('Tanım / DDL Gör'), icon: <FileCode2 size={13} />, onClick: () => onOpenTable(conn, database, o, 'ddl') },
            { label: L('SELECT sorgusu aç'), icon: <FileCode2 size={13} />, onClick: () => onOpenQuery(conn, database, buildSelectSql(conn.engine, o.schema, o.name, 100), o.name) },
            ...(fullTools(conn.engine) ? [{ label: L('Veri Profili…'), icon: <ChartColumn size={13} />, onClick: () => setDialog({ kind: 'profile', ...target }) }] : []),
          ]
        : []),
      { label: L('Kodu Düzenle'), icon: <PencilRuler size={13} />, onClick: () => run(editObject(conn, database, o)) },
      ...(routine && (conn.engine === 'postgres' || conn.engine === 'oracle')
        ? [{ label: L('Adım Adım Hata Ayıkla…'), icon: <Bug size={13} />, onClick: () => onDebug(conn, database, o.schema, o.name) }]
        : []),
      'separator',
      { label: L('Yeniden Adlandır…'), icon: <Edit3 size={13} />, onClick: () => setDialog({ kind: 'renameObject', ...target }) },
      { label: L('Çoğalt…'), icon: <Files size={13} />, onClick: () => setDialog({ kind: 'copyObject', ...target }) },
      {
        label: L('Adını kopyala'),
        icon: <Copy size={13} />,
        onClick: () => {
          void navigator.clipboard?.writeText(`${o.schema}.${bare}`)
          onToast('success', L('Ad kopyalandı'))
        },
      },
      { label: L('Sil…'), icon: <Trash2 size={13} />, danger: true, onClick: () => setDialog({ kind: 'dropObject', ...target }) },
    ]
  }

  useEffect(() => {
    if (!tableMenuRequest) return
    const { conn, database, obj, x, y } = tableMenuRequest
    setCtxMenu({ x, y, items: obj.kind === 'table' ? tableMenu(conn, database, obj) : objectMenu(conn, database, obj) })
  }, [tableMenuRequest])

  const connectionMenu = (conn: ConnectionProfile): MenuEntry[] => {
    const connected = connectedIds.has(conn.id)
    const sql = conn.engine !== 'redis'
    const scripts = fullTools(conn.engine)
    return [
      connected
        ? { label: L('Bağlantıyı Kapat'), icon: <Unplug size={13} />, onClick: () => disconnect(conn) }
        : {
            label: L('Bağlantıyı Aç'),
            icon: <PlugZap size={13} />,
            onClick: () => {
              setExpanded((prev) => new Set(prev).add(`conn:${conn.id}`))
              void loadDatabases(conn)
            },
          },
      'separator',
      { label: L('Bağlantıyı Düzenle…'), icon: <Edit3 size={13} />, onClick: () => onEditConnection(conn) },
      { label: L('Yeni Bağlantı…'), icon: <Plus size={13} />, onClick: onNewConnection },
      { label: L('Bağlantıyı Çoğalt'), icon: <CopyPlus size={13} />, onClick: () => run(onDuplicateConnection(conn)) },
      { label: L('Bağlantıyı Sil'), icon: <Trash2 size={13} />, danger: true, onClick: () => setDialog({ kind: 'delete', conn }) },
      'separator',
      ...(canCreateDb(conn) ? [{ label: L('Yeni Veritabanı…'), icon: <DatabaseZap size={13} />, onClick: () => setDialog({ kind: 'newDb', conn }) }] : []),
      { label: !sql ? L('Anahtarları Aç') : conn.engine === 'mongodb' ? L('Yeni Sorgu') : L('Yeni SQL Sorgusu'), icon: <FileCode2 size={13} />, onClick: () => onOpenQuery(conn, conn.database) },
      ...(scripts ? [{ label: L('SQL Dosyası Çalıştır…'), icon: <FileInput size={13} />, onClick: () => run(openSqlFile(conn)) }] : []),
      'separator',
      {
        label: conn.starred ? L('Yıldızı Kaldır') : L('Yıldız Ekle'),
        icon: <Star size={13} />,
        onClick: () => run(onUpdateConnection({ ...conn, starred: !conn.starred })),
      },
      { swatches: conn.color, onPick: (color) => run(onUpdateConnection({ ...conn, color })) },
      {
        label: L('Grup'),
        icon: <FolderInput size={13} />,
        children: [
          ...groupNames
            .filter((g) => g !== conn.group)
            .map((g) => ({ label: g, onClick: () => run(onUpdateConnection({ ...conn, group: g })) })),
          { label: L('Yeni grup…'), onClick: () => setDialog({ kind: 'group', conn }) },
          ...(conn.group ? [{ label: L('Gruptan çıkar'), onClick: () => run(onUpdateConnection({ ...conn, group: '' })) }] : []),
        ],
      },
      'separator',
      { label: L('Yenile'), icon: <RefreshCw size={13} />, onClick: () => void loadDatabases(conn) },
    ]
  }

  // Gruplar ada göre, sonra grupsuzlar; her birinde yıldızlılar üstte
  const ordered = [...connections].sort(
    (a, b) =>
      Number(!a.group) - Number(!b.group) ||
      (a.group || '').localeCompare(b.group || '', 'tr') ||
      Number(Boolean(b.starred)) - Number(Boolean(a.starred))
  )

  return (
    <aside
      className="flex flex-col h-full w-full overflow-hidden border-r"
      style={{ background: 'var(--bg-sidebar)', borderColor: 'var(--border)' }}
    >
      {/* Header */}
      <div className="flex items-center justify-between px-3 pt-2.5 pb-2 shrink-0">
        <span className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
          {L('Bağlantılar')}
        </span>
        <button
          type="button"
          onClick={onNewConnection}
          title={L('Yeni Bağlantı')}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold transition-colors hover:brightness-110"
          style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
        >
          <Plus size={12.5} /> {L('Yeni')}
        </button>
      </div>

      {/* Live Search */}
      <div className="px-2.5 pb-2 shrink-0">
        <div className="relative">
          <Search size={12.5} className="absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-dim)' }} />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={L('Bağlantı, tablo, view ara…')}
            className="w-full pl-7 pr-2.5 py-1.5 rounded-lg text-[12px] outline-none border focus:border-[var(--accent)] transition-colors"
            style={{ background: 'var(--bg-editor)', borderColor: 'var(--border)', color: 'var(--text)' }}
          />
        </div>
      </div>

      {/* Tree Content */}
      <div className="flex-1 overflow-y-auto px-1.5 pb-4 space-y-0.5">
        {connections.length === 0 ? (
          <div className="px-3 py-8 text-center space-y-2.5">
            <div className="w-10 h-10 rounded-xl mx-auto flex items-center justify-center" style={{ background: 'var(--bg-elevated)', color: 'var(--text-dim)' }}>
              <Server size={18} />
            </div>
            <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>{L('Henüz bağlantı yok')}</div>
            <button
              type="button"
              onClick={onNewConnection}
              className="px-3 py-1.5 rounded-lg text-[12px] font-semibold text-white"
              style={{ background: 'var(--accent-solid)' }}
            >
              {L('İlk Bağlantıyı Ekle')}
            </button>
          </div>
        ) : (
          ordered.map((conn, index) => {
            const cKey = `conn:${conn.id}`
            const isConnOpen = expanded.has(cKey)
            const isConnLoading = loadingKeys.has(cKey)
            const isConnected = connectedIds.has(conn.id)
            const dbs = databasesByConn[conn.id] ?? []

            const groupStart = conn.group && conn.group !== ordered[index - 1]?.group
            const groupClosed = Boolean(conn.group) && closedGroups.has(conn.group) && !q

            return (
              <div key={conn.id} className={!conn.group && ordered[index - 1]?.group ? 'pt-1.5' : ''}>
                {groupStart && (
                  <div
                    className="flex items-center gap-1.5 px-2 py-1 rounded-lg cursor-pointer select-none hover:bg-[var(--bg-hover)]"
                    onClick={() =>
                      setClosedGroups((prev) => {
                        const next = new Set(prev)
                        if (next.has(conn.group)) next.delete(conn.group)
                        else next.add(conn.group)
                        return next
                      })
                    }
                  >
                    <ChevronRight size={11.5} className={`shrink-0 ${groupClosed ? '' : 'rotate-90'}`} style={{ color: 'var(--text-dim)' }} />
                    <FolderOpen size={12.5} className="shrink-0" style={{ color: 'var(--warn)' }} />
                    <span className="flex-1 truncate text-[11.5px] font-bold" style={{ color: 'var(--text-muted)' }}>{conn.group}</span>
                  </div>
                )}
                {!groupClosed && <div className={conn.group ? 'ml-3' : ''}>
                {/* Connection Row */}
                <div
                  className="group flex items-center gap-1.5 px-2 py-1.5 rounded-lg cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    background: activeConnectionId === conn.id ? 'var(--bg-active)' : undefined,
                  }}
                  onClick={() => {
                    onSelectConnection(conn)
                    toggleExpand(cKey, () => loadDatabases(conn))
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setCtxMenu({
                      x: e.clientX,
                      y: e.clientY,
                      items: connectionMenu(conn),
                    })
                  }}
                >
                  {isConnLoading ? (
                    <Loader2 size={12.5} className="animate-spin shrink-0" style={{ color: 'var(--accent)' }} />
                  ) : (
                    <ChevronRight
                      size={12.5}
                      className={`shrink-0 transition-transform duration-150 ${isConnOpen ? 'rotate-90' : ''}`}
                      style={{ color: 'var(--text-dim)' }}
                    />
                  )}
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{
                      background: conn.color || 'var(--accent)',
                      boxShadow: isConnected ? `0 0 8px ${conn.color || 'var(--accent)'}` : undefined,
                    }}
                  />
                  <span className="flex-1 truncate text-[12.5px] font-medium">{conn.name}</span>
                  {conn.starred && <Star size={11} className="shrink-0" fill="currentColor" style={{ color: 'var(--warn)' }} />}
                  <EngineBadge engine={conn.engine} compact />
                  <button
                    type="button"
                    title={L('Yeni Sorgu')}
                    onClick={(e) => {
                      e.stopPropagation()
                      onOpenQuery(conn, conn.database)
                    }}
                    className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--bg-elevated)] transition-opacity"
                    style={{ color: 'var(--accent)' }}
                  >
                    <FileCode2 size={12.5} />
                  </button>
                </div>

                {/* Databases */}
                {isConnOpen && (
                  <div className="ml-3 pl-2 border-l space-y-0.5 mt-0.5" style={{ borderColor: 'var(--border)' }}>
                    {conn.engine === 'redis' &&
                      dbs.map((db) => (
                        <div
                          key={db.name}
                          className="flex items-center gap-1.5 px-2 py-1 rounded-lg cursor-pointer hover:bg-[var(--bg-hover)]"
                          onClick={() => onOpenQuery(conn, db.name)}
                        >
                          <Database size={12.5} className="shrink-0" style={{ color: db.sizeBytes ? 'var(--redis)' : 'var(--text-dim)' }} />
                          <span className="flex-1 text-[12px]" style={{ color: db.sizeBytes ? 'var(--text)' : 'var(--text-muted)' }}>db{db.name}</span>
                          {!!db.sizeBytes && <span className="text-[10px] tabular-nums" style={{ color: 'var(--text-dim)' }}>{db.sizeBytes}</span>}
                        </div>
                      ))}
                    {conn.engine !== 'redis' && dbs.map((db) => {
                      const dKey = `db:${conn.id}:${db.name}`
                      const isDbOpen = expanded.has(dKey)
                      const isDbLoading = loadingKeys.has(dKey)
                      const schemas = schemasMap[dKey] ?? []

                      return (
                        <div key={db.name}>
                          <div
                            className="group flex items-center gap-1.5 px-2 py-1 rounded-lg cursor-pointer hover:bg-[var(--bg-hover)]"
                            onClick={() => {
                              onSelectSchema(conn, db.name)
                              toggleExpand(dKey, () => loadSchemas(conn, db.name))
                            }}
                            onContextMenu={(e) => {
                              e.preventDefault()
                              setCtxMenu({ x: e.clientX, y: e.clientY, items: databaseMenu(conn, db.name) })
                            }}
                          >
                            {isDbLoading ? (
                              <Loader2 size={11.5} className="animate-spin shrink-0" style={{ color: 'var(--accent)' }} />
                            ) : (
                              <ChevronRight
                                size={11.5}
                                className={`shrink-0 transition-transform duration-150 ${isDbOpen ? 'rotate-90' : ''}`}
                                style={{ color: 'var(--text-dim)' }}
                              />
                            )}
                            <Database size={12.5} className="shrink-0" style={{ color: db.isDefault ? 'var(--accent)' : 'var(--text-muted)' }} />
                            <span className="flex-1 truncate text-[12px]" style={{ color: db.isDefault ? 'var(--text)' : 'var(--text-secondary)' }}>
                              {db.name}
                            </span>
                          </div>

                          {/* Schemas */}
                          {isDbOpen && (
                            <div className="ml-3 pl-2 border-l space-y-0.5 mt-0.5" style={{ borderColor: 'var(--border)' }}>
                              {schemas.map((s) => {
                                const sKey = `schema:${conn.id}:${db.name}:${s.name}`
                                const flat = conn.engine === 'mysql' || conn.engine === 'sqlite' || conn.engine === 'mongodb'
                                const isSOpen = flat || expanded.has(sKey)
                                const isSLoading = loadingKeys.has(sKey)
                                const rawObjs = objectsMap[sKey] ?? []
                                const objs = q ? rawObjs.filter((o) => o.name.toLowerCase().includes(q)) : rawObjs

                                const tables = objs.filter((o) => o.kind === 'table')
                                const views = objs.filter((o) => o.kind === 'view' || o.kind === 'matview')
                                const procedures = objs.filter((o) => o.kind === 'procedure')
                                const functions = objs.filter((o) => o.kind === 'function')

                                const tblCatKey = `${sKey}:cat:tables`
                                const viewCatKey = `${sKey}:cat:views`
                                const procCatKey = `${sKey}:cat:procs`
                                const funcCatKey = `${sKey}:cat:funcs`

                                const isTblOpen = expanded.has(tblCatKey) || Boolean(q && tables.length > 0)
                                const isViewOpen = expanded.has(viewCatKey) || Boolean(q && views.length > 0)
                                const isProcOpen = expanded.has(procCatKey) || Boolean(q && procedures.length > 0)
                                const isFuncOpen = expanded.has(funcCatKey) || Boolean(q && functions.length > 0)

                                return (
                                  <div key={s.name}>
                                    {!flat && <div
                                      className="group flex items-center gap-1.5 px-2 py-1 rounded-lg cursor-pointer hover:bg-[var(--bg-hover)]"
                                      onClick={() => {
                                        onSelectSchema(conn, db.name, s.name)
                                        toggleExpand(sKey, () => loadObjects(conn, db.name, s.name))
                                      }}
                                      onContextMenu={(e) => {
                                        e.preventDefault()
                                        setCtxMenu({
                                          x: e.clientX,
                                          y: e.clientY,
                                          items: [
                                            { label: L('ER Diyagramı Görüntüle'), icon: <Network size={13} />, onClick: () => onOpenDiagram(conn, db.name, s.name) },
                                            { label: L('Yeni SQL Sorgusu'), icon: <FileCode2 size={13} />, onClick: () => onOpenQuery(conn, db.name) },
                                            { label: L('Yenile'), icon: <RefreshCw size={13} />, onClick: () => loadObjects(conn, db.name, s.name) },
                                          ],
                                        })
                                      }}
                                    >
                                      {isSLoading ? (
                                        <Loader2 size={11.5} className="animate-spin shrink-0" style={{ color: 'var(--accent)' }} />
                                      ) : (
                                        <ChevronRight
                                          size={11.5}
                                          className={`shrink-0 transition-transform duration-150 ${isSOpen ? 'rotate-90' : ''}`}
                                          style={{ color: 'var(--text-dim)' }}
                                        />
                                      )}
                                      <FolderOpen size={12.5} className="shrink-0" style={{ color: 'var(--warn)' }} />
                                      <span className="flex-1 truncate text-[12px] font-medium">{s.name}</span>
                                      <button
                                        type="button"
                                        title={L('ER Diyagramı')}
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          onOpenDiagram(conn, db.name, s.name)
                                        }}
                                        className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--bg-elevated)]"
                                        style={{ color: 'var(--accent)' }}
                                      >
                                        <Network size={11.5} />
                                      </button>
                                      <span className="text-[10px] tabular-nums" style={{ color: 'var(--text-dim)' }}>
                                        {s.tableCount + s.viewCount}
                                      </span>
                                    </div>}
                                    {flat && isSLoading && <Loader2 size={12} className="animate-spin ml-4 my-1" style={{ color: 'var(--accent)' }} />}

                                    {isSOpen && (
                                      <div className={flat ? 'space-y-0.5' : 'ml-3 pl-1.5 border-l space-y-0.5 mt-0.5'} style={{ borderColor: 'var(--border)' }}>
                                        {/* Tables folder */}
                                        {tables.length > 0 && (
                                          <CategoryFolder
                                            label={L('Tablolar')}
                                            count={tables.length}
                                            open={isTblOpen}
                                            icon={<Table2 size={12} style={{ color: 'var(--accent)' }} />}
                                            onToggle={() => toggleExpand(tblCatKey)}
                                            onSelect={() => onOpenObjects(conn, db.name, s.name, 'table')}
                                          >
                                            {tables.map((o) => (
                                              <ObjectRow
                                                key={`t:${o.name}`}
                                                obj={o}
                                                icon={<Table2 size={11.5} style={{ color: 'var(--accent)' }} />}
                                                onClick={() => onOpenTable(conn, db.name, o, 'data')}
                                                onContextMenu={(e) => {
                                                  e.preventDefault()
                                                  setCtxMenu({ x: e.clientX, y: e.clientY, items: tableMenu(conn, db.name, o) })
                                                }}
                                              />
                                            ))}
                                          </CategoryFolder>
                                        )}

                                        {/* Views folder */}
                                        {views.length > 0 && (
                                          <CategoryFolder
                                            label={L('View\'lar')}
                                            count={views.length}
                                            open={isViewOpen}
                                            icon={<Eye size={12} style={{ color: 'var(--pg)' }} />}
                                            onToggle={() => toggleExpand(viewCatKey)}
                                            onSelect={() => onOpenObjects(conn, db.name, s.name, 'view')}
                                          >
                                            {views.map((o) => (
                                              <ObjectRow
                                                key={`v:${o.name}`}
                                                obj={o}
                                                icon={<Eye size={11.5} style={{ color: 'var(--pg)' }} />}
                                                onClick={() => onOpenTable(conn, db.name, o, 'data')}
                                                onContextMenu={(e) => {
                                                  e.preventDefault()
                                                  setCtxMenu({ x: e.clientX, y: e.clientY, items: conn.engine === 'mongodb' ? [{ label: L('View Verisini Aç'), icon: <Eye size={13} />, onClick: () => onOpenTable(conn, db.name, o, 'data') }] : objectMenu(conn, db.name, o) })
                                                }}
                                              />
                                            ))}
                                          </CategoryFolder>
                                        )}

                                        {/* Procedures folder */}
                                        {procedures.length > 0 && (
                                          <CategoryFolder
                                            label={L('Prosedürler')}
                                            count={procedures.length}
                                            open={isProcOpen}
                                            icon={<FileCode2 size={12} style={{ color: 'var(--warn)' }} />}
                                            onToggle={() => toggleExpand(procCatKey)}
                                            onSelect={() => onOpenObjects(conn, db.name, s.name, 'procedure')}
                                          >
                                            {procedures.map((o) => (
                                              <ObjectRow
                                                key={`p:${o.name}`}
                                                obj={o}
                                                icon={<FileCode2 size={11.5} style={{ color: 'var(--warn)' }} />}
                                                onClick={() => {
                                                  const callSql = routineCall(conn.engine, o.schema, o.name, 'procedure')
                                                  onOpenQuery(conn, db.name, callSql, o.name)
                                                }}
                                                onContextMenu={(e) => {
                                                  e.preventDefault()
                                                  setCtxMenu({ x: e.clientX, y: e.clientY, items: objectMenu(conn, db.name, o) })
                                                }}
                                              />
                                            ))}
                                          </CategoryFolder>
                                        )}

                                        {/* Functions folder */}
                                        {functions.length > 0 && (
                                          <CategoryFolder
                                            label={L('Fonksiyonlar')}
                                            count={functions.length}
                                            open={isFuncOpen}
                                            icon={<FunctionSquare size={12} style={{ color: 'var(--ok)' }} />}
                                            onToggle={() => toggleExpand(funcCatKey)}
                                            onSelect={() => onOpenObjects(conn, db.name, s.name, 'function')}
                                          >
                                            {functions.map((o) => (
                                              <ObjectRow
                                                key={`f:${o.name}`}
                                                obj={o}
                                                icon={<FunctionSquare size={11.5} style={{ color: 'var(--ok)' }} />}
                                                onClick={() => {
                                                  const fnSql = routineCall(conn.engine, o.schema, o.name, 'function')
                                                  onOpenQuery(conn, db.name, fnSql, o.name)
                                                }}
                                                onContextMenu={(e) => {
                                                  e.preventDefault()
                                                  setCtxMenu({ x: e.clientX, y: e.clientY, items: objectMenu(conn, db.name, o) })
                                                }}
                                              />
                                            ))}
                                          </CategoryFolder>
                                        )}

                                        {([['package', L('Package\'lar'), Package], ['trigger', L('Trigger\'lar'), Zap], ['sequence', L('Sequence\'lar'), ListOrdered]] as const).map(([kind, label, Icon]) => {
                                          const list = objs.filter((o) => o.kind === kind)
                                          const key = `${sKey}:cat:${kind}`
                                          return list.length === 0 ? null : (
                                            <CategoryFolder
                                              key={kind}
                                              label={label}
                                              count={list.length}
                                              open={expanded.has(key) || Boolean(q)}
                                              icon={<Icon size={12} style={{ color: 'var(--text-muted)' }} />}
                                              onToggle={() => toggleExpand(key)}
                                            >
                                              {list.map((o) => (
                                                <ObjectRow
                                                  key={o.name}
                                                  obj={o}
                                                  icon={<Icon size={11.5} style={{ color: 'var(--text-muted)' }} />}
                                                  onClick={() => run(editObject(conn, db.name, o))}
                                                  onContextMenu={(e) => {
                                                    e.preventDefault()
                                                    setCtxMenu({ x: e.clientX, y: e.clientY, items: objectMenu(conn, db.name, o) })
                                                  }}
                                                />
                                              ))}
                                            </CategoryFolder>
                                          )
                                        })}

                                        {objs.length === 0 && !isSLoading && (
                                          <div className="px-2 py-1 text-[11px]" style={{ color: 'var(--text-dim)' }}>
                                            {q ? L('Eşleşme yok') : L('Boş şema')}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
                </div>}
              </div>
            )
          })
        )}
      </div>

      {createPortal(
      <>
      {/* Context Menu */}
      {ctxMenu && (
        <div
          ref={menuRef}
          className="fixed z-50 w-[230px] max-h-[calc(100vh-16px)] overflow-y-auto rounded-xl p-1.5 animate-pop"
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 240),
            top: ctxMenu.y,
            background: 'var(--bg-elevated)',
            boxShadow: 'var(--shadow-md)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {ctxMenu.items.map((it, i) => {
            if (it === 'separator') return <div key={i} className="my-1 border-t" style={{ borderColor: 'var(--border)' }} />
            if ('swatches' in it)
              return (
                <div key={i} className="flex items-center gap-1.5 px-2.5 py-1.5" title={L('Renk')}>
                  {COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      aria-label={L('Renk {0}', color)}
                      onClick={() => {
                        it.onPick(color)
                        setCtxMenu(null)
                      }}
                      className="w-[18px] h-[18px] rounded-full"
                      style={{ background: color, boxShadow: it.swatches === color ? '0 0 0 2px var(--text)' : undefined }}
                    />
                  ))}
                </div>
              )
            if ('children' in it)
              return (
                <div key={i}>
                  <MenuButton icon={it.icon} label={it.label} onClick={() => setOpenSub(openSub === it.label ? null : it.label)}>
                    <ChevronRight size={12} className={`ml-auto ${openSub === it.label ? 'rotate-90' : ''}`} />
                  </MenuButton>
                  {openSub === it.label && (
                    <div className="ml-4 border-l pl-1" style={{ borderColor: 'var(--border)' }}>
                      {it.children.map((child) => (
                        <MenuButton
                          key={child.label}
                          label={child.label}
                          onClick={() => {
                            child.onClick()
                            setCtxMenu(null)
                          }}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )
            return (
              <MenuButton
                key={i}
                icon={it.icon}
                label={it.label}
                danger={it.danger}
                onClick={() => {
                  it.onClick()
                  setCtxMenu(null)
                }}
              />
            )
          })}
        </div>
      )}

      {dialog?.kind === 'profile' && (
        <ProfileDialog
          target={profileTarget(dialog.conn, dialog.database, dialog.obj)}
          onClose={() => setDialog(null)}
          onToast={(m) => onToast('success', m)}
        />
      )}
      {dialog?.kind === 'runRoutine' && (
        <RunRoutineDialog
          connection={dialog.conn}
          database={dialog.database}
          obj={dialog.obj}
          onOpenQuery={(sql) => onOpenQuery(dialog.conn, dialog.database, sql, splitSignature(dialog.conn.engine, dialog.obj.name).bare)}
          onClose={() => setDialog(null)}
        />
      )}
      {(dialog?.kind === 'dropObject' || dialog?.kind === 'renameObject' || dialog?.kind === 'copyObject') && (() => {
        const { kind, conn, database, obj } = dialog
        const bare = splitSignature(conn.engine, obj.name).bare
        const recreates = kind === 'renameObject' && conn.engine !== 'postgres' && !(conn.engine === 'mysql' && obj.kind === 'view') && !(conn.engine === 'oracle' && obj.kind === 'trigger')
        return (
          <AskDialog
            title={kind === 'dropObject' ? L('"{0}" silinsin mi?', bare) : kind === 'renameObject' ? L('"{0}" yeniden adlandır', bare) : L('"{0}" çoğalt', bare)}
            message={
              kind === 'dropObject'
                ? L('Emin misin? Bu işlem geri alınamaz.')
                : recreates
                  ? L('Yeni adla yeniden oluşturulup eskisi silinir. Eskisine verilmiş yetkiler taşınmaz; onu çağıran kodlar güncellenmez.')
                  : kind === 'copyObject' && obj.kind === 'trigger'
                    ? L('Kopya trigger de aynı olaylarda çalışır.')
                    : undefined
            }
            inputLabel={kind === 'dropObject' ? undefined : L('Yeni ad')}
            initialValue={kind === 'dropObject' ? '' : kind === 'copyObject' ? `${bare}_${L('kopya')}` : bare}
            confirmLabel={kind === 'dropObject' ? L('Sil') : kind === 'renameObject' ? L('Adlandır') : L('Çoğalt')}
            danger={kind === 'dropObject'}
            onConfirm={(value) => changeObject(conn, database, obj, kind, value)}
            onClose={() => setDialog(null)}
          />
        )
      })()}
      {dialog?.kind === 'newDb' && (
        <AskDialog
          title={L('Yeni veritabanı: {0}', dialog.conn.name)}
          inputLabel={L('Veritabanı adı')}
          confirmLabel={L('Oluştur')}
          onConfirm={(name) => createDatabase(dialog.conn, name)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'delete' && (
        <AskDialog
          title={L('Bağlantı silinsin mi?')}
          message={L('"{0}" bağlantı kaydı silinecek. Veritabanındaki verilere dokunulmaz.', dialog.conn.name)}
          confirmLabel={L('Sil')}
          danger
          onConfirm={() => onDeleteConnection(dialog.conn)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'group' && (
        <AskDialog
          title={L('Yeni grup')}
          inputLabel={L('Grup adı')}
          confirmLabel={L('Ekle')}
          onConfirm={(group) => onUpdateConnection({ ...dialog.conn, group })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'editDb' && (
        <EditDatabaseDialog
          connection={dialog.conn}
          database={dialog.database}
          onSaved={async (name) => {
            onToast('success', L('Veritabanı güncellendi'))
            if (name !== dialog.database) await databaseGone(dialog.conn, dialog.database, name)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'dropDb' && (
        <AskDialog
          title={L('Emin misin? "{0}" silinecek', dialog.database)}
          message={L('{0} sunucusundaki bu veritabanı tüm tabloları ve verileriyle silinir, açık bağlantılar kesilir. Geri alınamaz; canlı sunucuda önce yedek al. Onaylamak için veritabanı adını yaz.', dialog.conn.name)}
          inputLabel={L('Onay için veritabanı adı')}
          mustType={dialog.database}
          confirmLabel={L('Kalıcı olarak sil')}
          danger
          onConfirm={async () => {
            await dropDatabase(dialog.conn, dialog.database)
            onToast('success', L('{0} silindi', dialog.database))
            await databaseGone(dialog.conn, dialog.database)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'newSchema' && (
        <AskDialog
          title={L('Yeni şema: {0}', dialog.database)}
          inputLabel={L('Şema adı')}
          confirmLabel={L('Oluştur')}
          onConfirm={async (name) => {
            await createSchema(dialog.conn, dialog.database, name)
            onToast('success', L('{0} şeması oluşturuldu', name))
            setExpanded((prev) => new Set(prev).add(`db:${dialog.conn.id}:${dialog.database}`))
            await loadSchemas(dialog.conn, dialog.database)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'maintain' && (
        <AskDialog
          title={L('Emin misin? {0}', dialog.task.label)}
          message={L('"{0}" veritabanında ({1}) çalıştırılacak. {2}', dialog.database, dialog.conn.name, dialog.task.warning)}
          confirmLabel={L('Evet, çalıştır')}
          onConfirm={async () => {
            await dialog.task.run(dialog.conn, dialog.database)
            onToast('success', L('{0} tamamlandı', dialog.task.label), dialog.database)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {(dialog?.kind === 'dropTable' || dialog?.kind === 'emptyTable' || dialog?.kind === 'truncateTable') && (
        <AskDialog
          title={L('Emin misin? "{0}" {1}', dialog.table.name, { dropTable: L('silinecek'), emptyTable: L('boşaltılacak'), truncateTable: L('kırpılacak') }[dialog.kind])}
          message={L('{0} › {1} › {2}.{3}. {4} Geri alınamaz; canlı sunucuda önce yedek al. Onaylamak için tablo adını yaz.', dialog.table.conn.name, dialog.table.database, dialog.table.schema, dialog.table.name, {
              dropTable: L('Tablo, yapısı ve tüm verisiyle silinir.'),
              emptyTable: L('Tablodaki tüm satırlar silinir, yapı kalır.'),
              truncateTable: L('Tablodaki tüm satırlar hızlıca silinir ve sayaç başa döner; silme trigger’ları çalışmaz.'),
            }[dialog.kind])}
          inputLabel={L('Onay için tablo adı')}
          mustType={dialog.table.name}
          confirmLabel={{ dropTable: L('Evet, sil'), emptyTable: L('Evet, boşalt'), truncateTable: L('Evet, kırp') }[dialog.kind]}
          danger
          onConfirm={async () => {
            const action = { dropTable, emptyTable, truncateTable }[dialog.kind]
            await action(dialog.table)
            onToast('success', `${dialog.table.name} ${{ dropTable: L('silindi'), emptyTable: L('boşaltıldı'), truncateTable: L('kırpıldı') }[dialog.kind]}`)
            await tableChanged(dialog.table)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'renameTable' && (
        <AskDialog
          title={L('Yeniden adlandır: {0}.{1}', dialog.table.schema, dialog.table.name)}
          message={L('Emin misin? Eski adı kullanan sorgular, view\'lar ve uygulamalar çalışmaz.')}
          inputLabel={L('Yeni ad')}
          initialValue={dialog.table.name}
          confirmLabel={L('Evet, adını değiştir')}
          onConfirm={async (name) => {
            if (name === dialog.table.name) return
            await renameTable(dialog.table, name)
            onToast('success', L('Yeni ad: {0}', name))
            await tableChanged(dialog.table)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'duplicateTable' && (
        <AskDialog
          title={L('Çoğalt: {0}.{1}', dialog.table.schema, dialog.table.name)}
          message={L('{0} kopyalanır. Foreign key ve trigger\'lar kopyalanmaz{1}.', dialog.withData ? L('Yapı ve veri') : L('Yalnızca yapı'), dialog.table.conn.engine === 'sqlite' ? L(', index\'ler de kopyalanmaz') : '')}
          inputLabel={L('Yeni tablo adı')}
          initialValue={`${dialog.table.name}_${L('kopya')}`}
          confirmLabel={L('Çoğalt')}
          onConfirm={async (name) => {
            await duplicateTable(dialog.table, name, dialog.withData)
            onToast('success', L('{0} oluşturuldu', name))
            await loadObjects(dialog.table.conn, dialog.table.database, dialog.table.schema)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'design' && (
        <TableDesigner
          table={dialog.table}
          isNew={dialog.isNew}
          onDone={async (message) => {
            onToast('success', message)
            if (dialog.isNew) await loadObjects(dialog.table.conn, dialog.table.database, dialog.table.schema)
            else await tableChanged(dialog.table)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'privileges' && <PrivilegesModal table={dialog.table} onDone={(m) => onToast('success', m)} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'generate' && (
        <DataGenModal
          table={dialog.table}
          onDone={async (message) => {
            onToast('success', message)
            await tableChanged(dialog.table)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'excel' && (
        <ExcelExportModal
          name={dialog.table.name}
          page={{ columns: dialog.data.columns, rows: [] }}
          allOnly
          loadAll={async () => {
            const res = await readRows(dialog.table, allRowsSql(dialog.table), 1_048_575)
            if (res.truncated) throw new Error(L('Tablo Excel\'in satır sınırını aşıyor. SQL dökümü kullanın.'))
            return res
          }}
          onClose={() => setDialog(null)}
          onToast={onToast}
        />
      )}
      {dialog?.kind === 'sqlFile' && (
        <SqlFileDialog
          connection={dialog.conn}
          databases={databasesByConn[dialog.conn.id] ?? []}
          initialDatabase={dialog.database}
          onClose={() => setDialog(null)}
        />
      )}
      </>,
      document.body
      )}
    </aside>
  )
}

type MenuAction = { label: string; icon?: React.ReactNode; danger?: boolean; onClick: () => void }
type MenuEntry =
  | MenuAction
  | 'separator'
  | { swatches: string; onPick: (color: string) => void }
  | { label: string; icon?: React.ReactNode; children: MenuAction[] }

const COLORS = ['#38bdf8', '#818cf8', '#34d399', '#fbbf24', '#fb7185', '#c084fc', '#2dd4bf', '#94a3b8']

function MenuButton({
  icon,
  label,
  danger,
  onClick,
  children,
}: {
  icon?: React.ReactNode
  label: string
  danger?: boolean
  onClick: () => void
  children?: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-[12px] text-left hover:bg-[var(--bg-hover)]"
      style={{ color: danger ? 'var(--err)' : 'var(--text)' }}
    >
      {icon && <span style={{ color: danger ? 'var(--err)' : 'var(--text-muted)' }}>{icon}</span>}
      <span className="truncate">{label}</span>
      {children}
    </button>
  )
}

function CategoryFolder({
  label,
  count,
  open,
  icon,
  onToggle,
  onSelect,
  children,
}: {
  label: string
  count: number
  open: boolean
  icon: React.ReactNode
  onToggle: () => void
  /** Başlığa tıklayınca listeyi de aç; ok işareti yalnızca klasörü açıp kapatır */
  onSelect?: () => void
  children: React.ReactNode
}) {
  return (
    <div>
      <div
        className="flex items-center gap-1.5 px-2 py-1 rounded-md cursor-pointer select-none transition-colors hover:bg-[var(--bg-hover)]"
        onClick={() => {
          onSelect?.()
          if (!onSelect || !open) onToggle()
        }}
      >
        <span
          className="shrink-0 -m-1 p-1"
          onClick={(e) => {
            e.stopPropagation()
            onToggle()
          }}
        >
          <ChevronRight
            size={11}
            className={`transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
            style={{ color: 'var(--text-dim)' }}
          />
        </span>
        <span className="shrink-0">{icon}</span>
        <span className="flex-1 truncate text-[11.5px] font-medium" style={{ color: 'var(--text)' }}>
          {label}
        </span>
        <span
          className="px-1.5 py-0.2 rounded-full text-[10px] tabular-nums shrink-0"
          style={{ background: 'var(--bg-hover)', color: 'var(--text-dim)' }}
        >
          {count}
        </span>
      </div>
      {open && (
        <div className="ml-3 pl-1.5 border-l space-y-0.5 mt-0.5" style={{ borderColor: 'var(--border)' }}>
          {children}
        </div>
      )}
    </div>
  )
}

function ObjectRow({
  obj,
  icon,
  onClick,
  onContextMenu,
}: {
  obj: DbObjectInfo
  icon: React.ReactNode
  onClick: () => void
  onContextMenu: (e: React.MouseEvent) => void
}) {
  return (
    <div
      className="flex items-center gap-1.5 px-2 py-1 rounded-md cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
      onClick={onClick}
      onContextMenu={onContextMenu}
    >
      <span className="shrink-0">{icon}</span>
      <span className="flex-1 truncate text-[12px] font-mono-sql" style={{ color: 'var(--text-secondary)' }}>
        {obj.name}
      </span>
      {obj.estimatedRows != null && obj.estimatedRows > 0 && (
        <span className="text-[10px] tabular-nums shrink-0" style={{ color: 'var(--text-dim)' }}>
          {formatNumber(obj.estimatedRows)}
        </span>
      )}
    </div>
  )
}
