export type Theme = 'light' | 'dark'
const KEY = 'll-theme'

export function loadTheme(storage: Pick<Storage, 'getItem'> = localStorage,
                          prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false): Theme {
  const saved = storage.getItem(KEY)
  if (saved === 'light' || saved === 'dark') return saved
  return prefersDark ? 'dark' : 'light'
}

export function saveTheme(theme: Theme, storage: Pick<Storage, 'setItem'> = localStorage): void {
  storage.setItem(KEY, theme)
}

export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement): void {
  root.dataset.theme = theme
}
