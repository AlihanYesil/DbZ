// Temalar: renkler index.css'teki [data-theme] (koyu / açık taban) ve [data-palette] kurallarında
import { rpc } from './rpc'
import { L } from '../i18n'

export type ThemeMode = 'dark' | 'light'

/** colors: menüdeki örnek (zemin, yüzey, vurgu); zemin pencere başlığına da verilir */
export const THEMES = [
  { id: 'dark', name: L('Gece'), mode: 'dark', colors: ['#0b0d14', '#121620', '#38bdf8'] },
  { id: 'graphite', name: L('Grafit'), mode: 'dark', colors: ['#2b2d30', '#1e1f22', '#4d9de8'] },
  { id: 'navy', name: L('Lacivert'), mode: 'dark', colors: ['#122036', '#172842', '#60a5fa'] },
  { id: 'cobalt2', name: 'Cobalt 2', mode: 'dark', colors: ['#15232d', '#193549', '#ffc600'] },
  { id: 'light', name: L('Açık'), mode: 'light', colors: ['#ffffff', '#ffffff', '#0284c7'] },
  { id: 'sky', name: L('Açık Mavi'), mode: 'light', colors: ['#dfebf9', '#f8fbff', '#2563eb'] },
] as const satisfies readonly { id: string; name: string; mode: ThemeMode; colors: readonly [string, string, string] }[]

export type ThemeId = (typeof THEMES)[number]['id']

const find = (id: string | null) => THEMES.find((t) => t.id === id) ?? THEMES[0]

export const savedTheme = (): ThemeId => find(localStorage.getItem('dbz_theme')).id
export const themeMode = (id: ThemeId): ThemeMode => find(id).mode

function paint(id: ThemeId) {
  document.documentElement.setAttribute('data-theme', themeMode(id))
  document.documentElement.setAttribute('data-palette', id)
}

export function applyTheme(id: ThemeId) {
  paint(id)
  localStorage.setItem('dbz_theme', id)
  rpc('app.setTheme', { theme: themeMode(id), caption: find(id).colors[0] }).catch(() => {})
}

// ilk çizimden önce: açılışta başka temanın renkleri görünmesin
if (typeof document !== 'undefined') paint(savedTheme())
