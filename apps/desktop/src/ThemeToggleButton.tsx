import { useEffect, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

import {
  applyTheme,
  nextTheme,
  persistTheme,
  readStoredTheme,
  type AppTheme,
} from './theme';

/**
 * Compact icon-only theme switch shared by page headers. The icon shows the target theme
 * (sun -> switch to light, moon -> switch to dark); the accessible name spells out the action.
 */
export function ThemeToggleButton({ className = '' }: { className?: string }) {
  const [theme, setTheme] = useState<AppTheme>(() => readStoredTheme());
  const next = nextTheme(theme);
  const label = next === 'light' ? '切换到浅色主题' : '切换到深色主题';

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  function toggle() {
    applyTheme(next);
    persistTheme(next);
    setTheme(next);
  }

  return (
    <button
      type="button"
      className={`theme-toggle ${className}`.trim()}
      aria-label={label}
      title={label}
      onClick={toggle}
    >
      {next === 'light' ? (
        <Sun size={16} strokeWidth={1.8} aria-hidden="true" />
      ) : (
        <Moon size={16} strokeWidth={1.8} aria-hidden="true" />
      )}
    </button>
  );
}
