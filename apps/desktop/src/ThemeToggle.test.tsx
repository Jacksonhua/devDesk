import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AppShell } from './AppShell';
import { THEME_STORAGE_KEY } from './theme';

function renderShell() {
  return render(
    <MemoryRouter initialEntries={['/overview']}>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="overview" element={<div>Overview outlet</div>} />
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

describe('AppShell — Graphite / Daylight theme switch', () => {
  it('switches the whole document theme, updates its action label, and persists the choice', () => {
    renderShell();

    expect(document.documentElement.dataset.theme).toBe('dark');
    const toLight = screen.getByRole('button', { name: '切换到浅色主题' });
    expect(toLight.textContent).toContain('浅色模式');
    expect(toLight.getAttribute('title')).toBe('切换到浅色主题');

    fireEvent.click(toLight);

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    const toDark = screen.getByRole('button', { name: '切换到深色主题' });
    expect(toDark.textContent).toContain('深色模式');

    fireEvent.click(toDark);

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(screen.getByRole('button', { name: '切换到浅色主题' })).toBeTruthy();
    expect(screen.getByText('Overview outlet')).toBeTruthy();
  });

  it('restores a stored light preference on the first render', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'light');
    renderShell();

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(screen.getByRole('button', { name: '切换到深色主题' })).toBeTruthy();
    expect(screen.getByText('Overview outlet')).toBeTruthy();
  });
});
