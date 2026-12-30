export type DbEngine = 'postgres' | 'mssql' | 'mysql' | 'redis' | 'sqlite' | 'oracle' | 'mongodb'

export interface ConnectionProfile {
  id: string
  name: string
  group: string
  starred?: boolean
  color: string
  engine: DbEngine
  host: string
  port: number
  database: string
  username: string
  password?: string
  hasPassword?: boolean
  useWindowsAuth: boolean
  sslMode: 'Disable' | 'Prefer' | 'Require' | 'VerifyFull'
  encrypt: boolean
  trustServerCertificate: boolean
  useSsh?: boolean
  sshHost?: string
  sshPort?: number
  sshUser?: string
  sshKeyPath?: string
  sshPassword?: string
  hasSshPassword?: boolean
  sshHostKey?: string
  forgetSshHostKey?: boolean
  createdAt?: string
  lastConnectedAt?: string
}

export interface ConnectionTestResult {
  ok: boolean
  serverVersion?: string
  currentDatabase?: string
  currentUser?: string
  latencyMs: number
  error?: string
}

export interface DatabaseInfo {
  name: string
  sizeBytes?: number | null
  isDefault: boolean
}

export interface SchemaInfo {
  name: string
  tableCount: number
  viewCount: number
}

export interface DbObjectInfo {
  kind: 'table' | 'view' | 'matview' | 'procedure' | 'function' | 'trigger' | 'package' | 'sequence'
  schema: string
  name: string
  /** trigger'ın bağlı olduğu tablo */
  table?: string
  estimatedRows?: number | null
  sizeBytes?: number | null
  comment?: string | null
}

export interface ColumnInfo {
  ordinal: number
  name: string
  dataType: string
  rawType: string
  isNullable: boolean
  defaultValue?: string | null
  isPrimaryKey: boolean
  isIdentity: boolean
  isComputed?: boolean
  isForeignKey: boolean
  foreignSchema?: string | null
  foreignTable?: string | null
  foreignColumn?: string | null
  maxLength?: number | null
  precision?: number | null
  scale?: number | null
  comment?: string | null
}

export interface IndexInfo {
  name: string
  isUnique: boolean
  isPrimary: boolean
  type: string
  columns: string[]
  definition?: string | null
}

export interface ForeignKeyInfo {
  name: string
  fromSchema: string
  fromTable: string
  fromColumn: string
  toSchema: string
  toTable: string
  toColumn: string
  onDelete?: string | null
  onUpdate?: string | null
}

export interface TableStructure {
  schema: string
  table: string
  kind: string
  rowCount?: number | null
  totalSizeBytes?: number | null
  dataSizeBytes?: number | null
  indexSizeBytes?: number | null
  columns: ColumnInfo[]
  indexes: IndexInfo[]
  foreignKeys: ForeignKeyInfo[]
  ddl: string
}

export interface DiagramTable {
  schema: string
  name: string
  estimatedRows?: number | null
  columns: ColumnInfo[]
}

export interface SchemaDiagram {
  schema: string
  tables: DiagramTable[]
  relations: ForeignKeyInfo[]
}

export interface ResultColumn {
  name: string
  dataType: string
  isNumeric: boolean
  isBoolean: boolean
  isJson: boolean
  isDate: boolean
  isBinary: boolean
}

export type CellValue = string | number | boolean | null

export interface QueryResult {
  requestId: string
  ok: boolean
  columns: ResultColumn[]
  rows: CellValue[][]
  rowCount: number
  totalCount?: number | null
  affectedRows: number
  elapsedMs: number
  truncated: boolean
  cancelled: boolean
  statementType?: string | null
  messages: string[]
  error?: string | null
  errorLine?: number | null
  errorPosition?: number | null
}

export interface DataChangesResult {
  ok: boolean
  inserted: number
  updated: number
  deleted: number
  elapsedMs: number
  error?: string | null
  previewSql?: string | null
}

export interface HistoryEntry {
  id: string
  connectionId: string
  connectionName: string
  engine: DbEngine
  database: string
  sql: string
  ok: boolean
  rowCount: number
  elapsedMs: number
  error?: string | null
  executedAt: string
}

export interface SavedQuery {
  id: string
  name: string
  connectionId?: string | null
  engine?: DbEngine | null
  database?: string | null
  sql: string
  updatedAt?: string
}

export interface CompletionItem {
  schema: string
  table: string
  kind: string
  columns: string[]
}

/** routine: üst menüdeki düğme, fonksiyon ve prosedürler birlikte */
export type ObjectListKind = 'table' | 'view' | 'function' | 'procedure' | 'routine'

export type WorkspaceTab =
  | { id: string; kind: 'home'; title: string }
  | { id: string; kind: 'redis'; title: string; connectionId: string; database: string }
  | { id: 'users'; kind: 'users'; title: string; connectionId: string; database: string }
  | { id: 'others'; kind: 'others'; title: string; connectionId: string; database: string; schema: string }
  | { id: 'objects'; kind: 'objects'; title: string; connectionId: string; database: string; schema: string; objectKind: ObjectListKind }
  | {
      id: string
      kind: 'query'
      title: string
      connectionId: string
      database: string
      sql: string
      /** sekme açılırkenki metin: değişmediyse kapatırken sorulmaz */
      openedSql?: string
      /** Windows'tan açılan dosyanın yolu: yeniden açılınca aynı sekme öne gelir */
      filePath?: string
      dirty?: boolean
      savedQueryId?: string
    }
  | {
      id: string
      kind: 'table'
      title: string
      connectionId: string
      database: string
      schema: string
      table: string
      objectKind: 'table' | 'view' | 'matview'
      initialSubTab?: 'data' | 'structure' | 'ddl'
    }
  | { id: string; kind: 'debug'; title: string; connectionId: string; database: string; schema: string; name: string }
  | {
      id: string
      kind: 'diagram'
      title: string
      connectionId: string
      database: string
      schema: string
    }

export interface ToastItem {
  id: string
  type: 'info' | 'success' | 'error' | 'warning'
  title: string
  detail?: string
}
