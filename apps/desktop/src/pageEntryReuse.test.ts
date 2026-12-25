import { describe, expect, it } from 'vitest';

import { isReusableForPageEntry, PAGE_ENTRY_REUSE_WINDOW_MS } from './pageEntryReuse';

const NOW = 1_800_000_000_000;

describe('page-entry reuse window', () => {
  it('reuses only confirmations strictly younger than 15 minutes', () => {
    expect(PAGE_ENTRY_REUSE_WINDOW_MS).toBe(15 * 60 * 1000);
    expect(isReusableForPageEntry([NOW - PAGE_ENTRY_REUSE_WINDOW_MS + 1], NOW)).toBe(true);
    expect(isReusableForPageEntry([NOW - PAGE_ENTRY_REUSE_WINDOW_MS], NOW)).toBe(false);
    expect(isReusableForPageEntry([NOW - PAGE_ENTRY_REUSE_WINDOW_MS - 1], NOW)).toBe(false);
  });

  it('requires every current confirmation to exist and be recent', () => {
    expect(isReusableForPageEntry([NOW - 60_000, NOW - 60_000], NOW)).toBe(true);
    expect(isReusableForPageEntry([NOW - 60_000, NOW - PAGE_ENTRY_REUSE_WINDOW_MS], NOW)).toBe(
      false,
    );
    expect(isReusableForPageEntry([NOW - 60_000, null], NOW)).toBe(false);
    expect(isReusableForPageEntry([null], NOW)).toBe(false);
  });

  it('does not treat missing data as reusable', () => {
    expect(isReusableForPageEntry([], NOW)).toBe(false);
    // A confirmation slightly ahead of this clock is not older data.
    expect(isReusableForPageEntry([NOW + 1_000], NOW)).toBe(true);
  });
});
