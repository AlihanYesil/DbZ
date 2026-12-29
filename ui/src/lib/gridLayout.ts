// Sütun gizleme / sabitleme / sıralama: yalnızca görünümü değiştirir, veri sütun adıyla işlenir.
export interface GridLayout {
  order: string[]
  hidden: string[]
  frozen: string[]
}

export const EMPTY_LAYOUT: GridLayout = { order: [], hidden: [], frozen: [] }

export function isDefault(layout: GridLayout): boolean {
  return !layout.order.length && !layout.hidden.length && !layout.frozen.length
}

/** Gösterilecek sütunların asıl indeksleri; sabitlenenler başta. */
export function arrange(names: string[], layout: GridLayout): { indices: number[]; frozen: number; hidden: number } {
  const rank = new Map(layout.order.map((name, i) => [name, i]))
  const frozenSet = new Set(layout.frozen)
  // sonradan eklenen sütunlar kendi yerlerinde sona kalır
  const sorted = names.map((_, i) => i).sort((a, b) => (rank.get(names[a]) ?? rank.size + a) - (rank.get(names[b]) ?? rank.size + b))
  let visible = sorted.filter((i) => !layout.hidden.includes(names[i]))
  if (visible.length === 0) visible = sorted
  const front = visible.filter((i) => frozenSet.has(names[i]))
  return { indices: [...front, ...visible.filter((i) => !frozenSet.has(names[i]))], frozen: front.length, hidden: names.length - visible.length }
}

/** Görünen sütunlardan birini başka birinin yerine taşır; gizliler sırasını korur. */
export function moveColumn(names: string[], layout: GridLayout, from: string, to: string): GridLayout {
  if (from === to) return layout
  const rank = new Map(layout.order.map((name, i) => [name, i]))
  const order = [...names].sort((a, b) => (rank.get(a) ?? rank.size + names.indexOf(a)) - (rank.get(b) ?? rank.size + names.indexOf(b)))
  const at = order.indexOf(from)
  const target = order.indexOf(to)
  if (at < 0 || target < 0) return layout
  order.splice(at, 1)
  order.splice(target, 0, from)
  // sabit alana bırakılan sabitlenir, dışına çıkarılan serbest kalır
  const frozen = layout.frozen.includes(to) ? [...new Set([...layout.frozen, from])] : layout.frozen.filter((n) => n !== from)
  return { ...layout, order, frozen }
}
