import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { BrandLockup } from './AppShell';

describe('BrandLockup', () => {
  it('renders the graphic brand mark alongside the readable product name', () => {
    const { container } = render(<BrandLockup />);
    const mark = container.querySelector('img.brand-mark');
    expect(mark).not.toBeNull();
    expect(mark?.getAttribute('alt')).toBe('');
    expect(mark?.getAttribute('aria-hidden')).toBe('true');
    expect(mark?.getAttribute('src')).toMatch(/^(?:data:image\/svg\+xml|.*devdesk-mark.*\.svg)/);
    expect(mark?.getAttribute('src')).toContain('%23ff6854');
    expect(mark?.textContent).toBe('');
    expect(container.querySelector('.brand-name')?.textContent).toBe('DevDesk');
    expect(container.querySelector('.brand-subtitle')?.textContent).toBe('本地开发者工作台');
  });
});
