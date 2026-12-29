// Açık sekmeler bu bilgisayarda saklanır; uygulama yeniden açılınca geri gelir.
import { WorkspaceTab } from '../types/db'
import { L } from '../i18n'

const KEY = 'dbz_tabs'
const HOME: WorkspaceTab = { id: 'home', kind: 'home', title: L('Başlangıç') }

export function loadWorkspace(): { tabs: WorkspaceTab[]; activeTabId: string } {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null') as { tabs: WorkspaceTab[]; activeTabId: string } | null
    const tabs = (saved?.tabs ?? []).filter((t) => t && typeof t.id === 'string' && t.kind !== 'home' && t.kind !== 'debug')
    if (tabs.length) return { tabs: [HOME, ...tabs], activeTabId: tabs.some((t) => t.id === saved!.activeTabId) ? saved!.activeTabId : 'home' }
  } catch {
    // bozuk kayıt: boş başla
  }
  return { tabs: [HOME], activeTabId: 'home' }
}

export function saveWorkspace(tabs: WorkspaceTab[], activeTabId: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ tabs: tabs.filter((t) => t.kind !== 'home' && t.kind !== 'debug'), activeTabId }))
  } catch {
    // yer kalmadıysa saklanamaz
  }
}

/** Sekme kapanınca geri getirilemeyecek sorgu metni var mı. */
export function hasUnsavedQuery(tab: WorkspaceTab, saved: { sql: string }[]): boolean {
  if (tab.kind !== 'query') return false
  const sql = tab.sql.trim()
  return sql !== '' && sql !== (tab.openedSql ?? '').trim() && !saved.some((s) => s.sql.trim() === sql)
}
