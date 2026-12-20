import { afterEach, describe, expect, it } from 'vitest';

import {
  THEME_STORAGE_KEY,
  applyStoredTheme,
  applyTheme,
  nextTheme,
  persistTheme,
  readStoredTheme,
  type ThemeStorage,
} from './theme';

function memoryStorage(initial: Record<string, string> = {}): ThemeStorage & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

afterEach(() => {
  delete document.documentElement.dataset.theme;
});

describe('theme — Daylight Paper switching and persistence', () => {
  it('defaults to the existing dark Graphite theme and reads a stored light preference', () => {
    expect(readStoredTheme(null)).toBe('dark');
    expect(readStoredTheme(memoryStorage())).toBe('dark');
    expect(readStoredTheme(memoryStorage({ [THEME_STORAGE_KEY]: 'sepia' }))).toBe('dark');
    expect(readStoredTheme(memoryStorage({ [THEME_STORAGE_KEY]: 'light' }))).toBe('light');
  });

  it('applies theme to the document root and persists the chosen value', () => {
    const storage = memoryStorage();
    applyStoredTheme(storage, document.documentElement);
    expect(document.documentElement.dataset.theme).toBe('dark');

    applyTheme('light', document.documentElement);
    persistTheme('light', storage);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(storage.values.get(THEME_STORAGE_KEY)).toBe('light');

    applyStoredTheme(storage, document.documentElement);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('toggles only between Graphite dark and Daylight light', () => {
    expect(nextTheme('dark')).toBe('light');
    expect(nextTheme('light')).toBe('dark');
  });

  it('degrades safely when storage is unavailable or throws', () => {
    const throwing: ThemeStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(readStoredTheme(throwing)).toBe('dark');
    expect(() => persistTheme('light', throwing)).not.toThrow();
    expect(() => applyStoredTheme(throwing, document.documentElement)).not.toThrow();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});
