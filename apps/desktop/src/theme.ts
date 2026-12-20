export type AppTheme = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'devdesk.theme';

export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): ThemeStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function defaultRoot(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.documentElement;
}

/** Unknown or unavailable storage always falls back to the existing dark theme. */
export function readStoredTheme(storage: ThemeStorage | null = defaultStorage()): AppTheme {
  try {
    return storage?.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function persistTheme(
  theme: AppTheme,
  storage: ThemeStorage | null = defaultStorage(),
): void {
  try {
    storage?.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // A blocked/unavailable localStorage must never prevent theme switching in this session.
  }
}

export function applyTheme(
  theme: AppTheme,
  root: HTMLElement | null = defaultRoot(),
): void {
  if (root !== null) root.dataset.theme = theme;
}

export function applyStoredTheme(
  storage: ThemeStorage | null = defaultStorage(),
  root: HTMLElement | null = defaultRoot(),
): AppTheme {
  const theme = readStoredTheme(storage);
  applyTheme(theme, root);
  return theme;
}

export function nextTheme(theme: AppTheme): AppTheme {
  return theme === 'dark' ? 'light' : 'dark';
}
