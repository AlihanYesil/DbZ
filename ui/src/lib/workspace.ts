// Uygulama her açılışta yalnızca Başlangıç sekmesiyle gelir; açık sekmeler saklanmaz.
import { WorkspaceTab } from '../types/db'
import { L } from '../i18n'

const KEY = 'dbz_tabs'
const HOME: WorkspaceTab = { id: 'home', kind: 'home', title: L('Başlangıç') }

/** 1.0.0.10 ve öncesi sekmeleri saklıyordu: o kayıttaki kaydedilmemiş sorgular son bir kez getirilir. */
export function initialTabs(): WorkspaceTab[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || 'null') as { tabs: WorkspaceTab[] } | null
    return [HOME, ...(saved?.tabs ?? []).filter((t) => t && typeof t.id === 'string' && hasUnsavedQuery(t, []))]
  } catch {
    // bozuk kayıt: boş başla
  }
  return [HOME]
}

export const forgetSavedTabs = () => localStorage.removeItem(KEY)

/** Sekme kapanınca geri getirilemeyecek sorgu metni var mı. */
export function hasUnsavedQuery(tab: WorkspaceTab, saved: { sql: string }[]): boolean {
  if (tab.kind !== 'query') return false
  const sql = tab.sql.trim()
  return sql !== '' && sql !== (tab.openedSql ?? '').trim() && !saved.some((s) => s.sql.trim() === sql)
}
