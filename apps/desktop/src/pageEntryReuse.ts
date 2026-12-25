/**
 * Page-entry reuse window. Entering a page reuses data that was already confirmed
 * within this window instead of fetching it again.
 *
 * This is a scheduling rule for page entries only. It is not a freshness TTL:
 * `ttlMs` still decides FRESH/STALE, and `refreshIntervalMs` still drives the
 * background timer and visibility refreshes. Manual refresh actions ignore it.
 */
export const PAGE_ENTRY_REUSE_WINDOW_MS = 15 * 60 * 1000;

/**
 * True when every current confirmation timestamp exists and is strictly younger
 * than the page-entry window. Missing confirmation is never reusable, and data
 * that is exactly 15 minutes old is due again. An empty list is not reusable.
 */
export function isReusableForPageEntry(
  confirmedAt: readonly (number | null)[],
  now = Date.now(),
): boolean {
  return (
    confirmedAt.length > 0 &&
    confirmedAt.every(
      (value) => value !== null && now - value < PAGE_ENTRY_REUSE_WINDOW_MS,
    )
  );
}
