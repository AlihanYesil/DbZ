// Kullanıcının kod parçacıkları (bu bilgisayarda saklanır).
export interface Snippet {
  name: string
  sql: string
}

const KEY = 'dbz_snippets'

export function loadSnippets(): Snippet[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(list) ? list.filter((s) => s && typeof s.name === 'string' && typeof s.sql === 'string') : []
  } catch {
    return []
  }
}

function store(list: Snippet[]): Snippet[] {
  localStorage.setItem(KEY, JSON.stringify(list))
  return list
}

/** Aynı adlı parçacığın üzerine yazar. */
export const saveSnippet = (snippet: Snippet) =>
  store([...loadSnippets().filter((s) => s.name !== snippet.name), snippet].sort((a, b) => a.name.localeCompare(b.name, 'tr')))

export const deleteSnippet = (name: string) => store(loadSnippets().filter((s) => s.name !== name))
