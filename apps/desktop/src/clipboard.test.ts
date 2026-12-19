import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { tauriWriteText } = vi.hoisted(() => ({ tauriWriteText: vi.fn() }));

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText: tauriWriteText }));

import { copyText } from './clipboard';

const globals = globalThis as typeof globalThis & { isTauri?: boolean; __TAURI_INTERNALS__?: unknown };

function setNavigatorClipboard(writeText?: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: writeText ? { writeText } : undefined,
  });
}

function setExecCommand(execCommand?: (command: string) => boolean) {
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    value: execCommand,
  });
}

beforeEach(() => {
  delete globals.isTauri;
  tauriWriteText.mockReset();
  setNavigatorClipboard(undefined);
  setExecCommand(undefined);
});

afterEach(() => {
  delete globals.isTauri;
  setNavigatorClipboard(undefined);
  setExecCommand(undefined);
});

describe('clipboard adapter', () => {
  it('prefers the Tauri clipboard plugin inside the desktop app', async () => {
    globals.isTauri = true;
    tauriWriteText.mockResolvedValue(undefined);
    const webWrite = vi.fn().mockResolvedValue(undefined);
    setNavigatorClipboard(webWrite);

    await expect(copyText('redacted diagnostic text')).resolves.toBe(true);

    expect(tauriWriteText).toHaveBeenCalledExactlyOnceWith('redacted diagnostic text');
    expect(webWrite).not.toHaveBeenCalled();
  });

  it('uses the Web Clipboard API in a browser-like environment', async () => {
    const webWrite = vi.fn().mockResolvedValue(undefined);
    setNavigatorClipboard(webWrite);

    await expect(copyText('from the browser')).resolves.toBe(true);

    expect(webWrite).toHaveBeenCalledExactlyOnceWith('from the browser');
    expect(tauriWriteText).not.toHaveBeenCalled();
  });

  it('falls back to execCommand copy when the Tauri plugin rejects and navigator.clipboard is absent', async () => {
    globals.isTauri = true;
    tauriWriteText.mockRejectedValue(new Error('plugin denied'));
    const execCommand = vi.fn().mockReturnValue(true);
    setExecCommand(execCommand);
    const select = vi
      .spyOn(HTMLTextAreaElement.prototype, 'select')
      .mockImplementation(function selectStub(this: HTMLTextAreaElement) {
        void this;
      });

    try {
      await expect(copyText('fallback text')).resolves.toBe(true);
      expect(execCommand).toHaveBeenCalledWith('copy');
      expect(select).toHaveBeenCalled();
      expect(document.querySelectorAll('textarea')).toHaveLength(0);
    } finally {
      select.mockRestore();
    }
  });

  it('tries the legacy path when the Web Clipboard API rejects', async () => {
    setNavigatorClipboard(vi.fn().mockRejectedValue(new Error('NotAllowedError')));
    const execCommand = vi.fn().mockReturnValue(true);
    setExecCommand(execCommand);
    const select = vi
      .spyOn(HTMLTextAreaElement.prototype, 'select')
      .mockImplementation(function selectStub(this: HTMLTextAreaElement) {
        void this;
      });

    try {
      await expect(copyText('fallback after rejection')).resolves.toBe(true);
      expect(execCommand).toHaveBeenCalledWith('copy');
    } finally {
      select.mockRestore();
    }
  });

  it('returns false without throwing when every clipboard mechanism is unavailable', async () => {
    globals.isTauri = true;
    tauriWriteText.mockRejectedValue(new Error('plugin denied'));
    setExecCommand(vi.fn().mockReturnValue(false));

    await expect(copyText('nowhere to go')).resolves.toBe(false);
  });
});
