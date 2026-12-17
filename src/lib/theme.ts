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
  root.style.colorScheme = theme
  // Match the phone's status bar and the Mac window bar to the chosen theme.
  const meta = root.ownerDocument?.querySelector('meta[name="theme-color"]')
  meta?.setAttribute('content', theme === 'dark' ? '#0b0f14' : '#ffffff')
}

/** True when running as the installed Home Screen / Dock app rather than in a browser tab. */
export function isInstalled(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
}
