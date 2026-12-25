import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { invoke } from '@tauri-apps/api/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ExternalLinkAnchor } from './ExternalLinkAnchor';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

describe('ExternalLinkAnchor', () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it('hands the GitHub URL to the browser command instead of keeping the denied new window', async () => {
    render(
      <ExternalLinkAnchor href="https://github.com/acme/alpha">
        在 GitHub 查看仓库
      </ExternalLinkAnchor>,
    );
    const link = screen.getByRole('link', { name: '在 GitHub 查看仓库' });
    expect(link.getAttribute('href')).toBe('https://github.com/acme/alpha');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noreferrer noopener');

    // The anchor would request a new Tauri/WebView2 window without the handler.
    expect(fireEvent.click(link)).toBe(false);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('open_external_url', {
        url: 'https://github.com/acme/alpha',
      }),
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps a caller-provided rel and className so existing links stay unchanged', () => {
    render(
      <ExternalLinkAnchor
        href="https://github.com/apps/devdesk-jacksonhua/installations/new"
        rel="noreferrer"
        className="github-app-install-link"
      >
        去 GitHub 选择仓库
      </ExternalLinkAnchor>,
    );
    const link = screen.getByRole('link', { name: '去 GitHub 选择仓库' });
    expect(link.getAttribute('rel')).toBe('noreferrer');
    expect(link.className).toBe('github-app-install-link');
  });

  it('shows a visible error when the browser handoff fails instead of staying silent', async () => {
    vi.mocked(invoke).mockRejectedValueOnce({
      code: 'external-url-open-failed',
      message: '无法在系统默认浏览器中打开这个 GitHub 链接，请重试。',
    });
    render(
      <ExternalLinkAnchor href="https://github.com/acme/alpha/pull/7">
        在 GitHub 查看 Pull Request
      </ExternalLinkAnchor>,
    );

    expect(
      fireEvent.click(screen.getByRole('link', { name: '在 GitHub 查看 Pull Request' })),
    ).toBe(false);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('无法在浏览器中打开链接');
    expect(alert.textContent).toContain('无法在系统默认浏览器中打开这个 GitHub 链接，请重试。');
    expect(invoke).toHaveBeenCalledWith('open_external_url', {
      url: 'https://github.com/acme/alpha/pull/7',
    });
  });

  it('clears the previous error after a later click succeeds', async () => {
    vi.mocked(invoke)
      .mockRejectedValueOnce({ code: 'external-url-open-failed', message: '打开失败，请重试。' })
      .mockResolvedValueOnce(undefined);
    render(
      <ExternalLinkAnchor href="https://github.com/acme/alpha/issues/7">
        在 GitHub 查看 Issue
      </ExternalLinkAnchor>,
    );
    const link = screen.getByRole('link', { name: '在 GitHub 查看 Issue' });

    fireEvent.click(link);
    expect(await screen.findByRole('alert')).toBeTruthy();

    fireEvent.click(link);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});
