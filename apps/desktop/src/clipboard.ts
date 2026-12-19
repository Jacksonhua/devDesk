import { isTauri } from '@tauri-apps/api/core';
import { writeText as writeTauriText } from '@tauri-apps/plugin-clipboard-manager';

/**
 * Copies text with a layered strategy:
 * 1. Inside the Tauri app, the official clipboard-manager plugin (allowed only for
 *    `write_text` in the main window capability). This is the robust desktop path.
 * 2. Web Clipboard API, for browser preview / tests.
 * 3. Legacy `document.execCommand('copy')` with a temporary read-only textarea.
 *
 * Returns true only when one mechanism reported success; callers must show a manual-copy
 * fallback on false. Never throws.
 */
export async function copyText(text: string): Promise<boolean> {
  if (isTauri()) {
    try {
      await writeTauriText(text);
      return true;
    } catch {
      // Fall through to the browser mechanisms: a clipboard permission/runtime problem
      // must not leave the recovery screen without a copy attempt.
    }
  }

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand.
  }

  return legacyCopy(text);
}

function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;

  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.setAttribute('aria-hidden', 'true');
  area.tabIndex = -1;
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '-9999px';
  area.style.opacity = '0';

  document.body.appendChild(area);
  try {
    area.focus();
    area.select();
    return typeof document.execCommand === 'function' && document.execCommand('copy') === true;
  } catch {
    return false;
  } finally {
    document.body.removeChild(area);
  }
}
