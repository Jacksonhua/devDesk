import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AppShell } from './AppShell';
import { THEME_STORAGE_KEY } from './theme';
import { PageHeader } from './ui';

function renderShell() {
  return render(
    <MemoryRouter initialEntries={['/overview']}>
      <Routes>
        <Route element={<AppShell />}>
          <Route
            path="overview"
            element={
              <PageHeader
                eyebrow="WORKSPACE / OVERVIEW"
                title="页面标题"
                description="页面说明"
                actions={<button type="button">刷新</button>}
              />
            }
          />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe('theme toggle — compact header icon button', () => {
  it('lives in the page header actions, not the sidebar, and switches/persists the whole document theme', () => {
    renderShell();

    const sidebar = document.querySelector('.sidebar') as HTMLElement;
    expect(within(sidebar).queryByRole('button')).toBeNull();

    const actions = document.querySelector('.ui-page-actions') as HTMLElement;
    const toLight = within(actions).getByRole('button', { name: '切换到浅色主题' });
    expect(toLight.textContent).toBe('');
    expect(toLight.classList.contains('theme-toggle')).toBe(true);
    expect(toLight.getAttribute('title')).toBe('切换到浅色主题');
    expect(within(actions).getByRole('button', { name: '刷新' })).toBeTruthy();
    expect(document.documentElement.dataset.theme).toBe('dark');

    fireEvent.click(toLight);

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    const toDark = within(actions).getByRole('button', { name: '切换到深色主题' });
    expect(toDark.textContent).toBe('');
    expect(toDark.getAttribute('aria-label')).toBe('切换到深色主题');

    fireEvent.click(toDark);

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(within(actions).getByRole('button', { name: '切换到浅色主题' })).toBeTruthy();
  });

  it('restores a stored light preference on the first render', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'light');
    renderShell();

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(screen.getByRole('button', { name: '切换到深色主题' })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: '页面标题' })).toBeTruthy();
  });
});
