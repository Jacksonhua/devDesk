import { describe, expect, it } from 'vitest';

import stylesCss from './styles.css?raw';

const css = stylesCss.replace(/\s+/g, ' ');
const mediumQuery = '(min-width: 1200px) and (max-width: 1899px)';
const mediumStart = css.indexOf(`@media ${mediumQuery}`);

/** Returns the inside of the first balanced `{...}` starting at or after `from`. */
function balancedBlock(source: string, from: number): string {
  const start = source.indexOf('{', from);
  if (start < 0) throw new Error('Opening brace not found');
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') depth -= 1;
    if (depth === 0) return source.slice(start + 1, index);
  }
  throw new Error('Unbalanced CSS block');
}

const mediumCss = mediumStart >= 0 ? balancedBlock(css, mediumStart) : '';

describe('Tasks medium-width six-column board (0054)', () => {
  it('keeps six equal flexible columns visible between 1200px and 1899px', () => {
    expect(mediumStart).toBeGreaterThanOrEqual(0);
    expect(mediumCss).toMatch(
      /\.task-board-scroll\s*\{[^}]*overflow-x:\s*hidden/,
    );
    expect(mediumCss).toMatch(
      /\.task-board\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*repeat\(6,\s*minmax\(0,\s*1fr\)\)[^}]*width:\s*100%/,
    );
    expect(mediumCss).toMatch(/\.task-board\s*\{[^}]*gap:\s*12px/);
    // The old fixed 260px column constraints must not win inside the medium grid.
    const columnRule = mediumCss.match(/\.task-column\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(columnRule).toContain('width: auto');
    expect(columnRule).toContain('min-width: 0');
    expect(columnRule).toContain('max-width: none');
    expect(columnRule).not.toContain('260px');
  });

  it('compacts the column header and cards without removing their accessible heading', () => {
    expect(mediumCss).toMatch(/\.task-status-code\s*\{[^}]*display:\s*none/);
    expect(mediumCss).toMatch(/\.task-card\s*\{[^}]*padding:\s*9px 8px 8px 9px/);
    expect(mediumCss).toMatch(/\.task-card-title\s*\{[^}]*font-size:\s*13\.5px/);
    expect(mediumCss).toMatch(/\.task-card-title\s*\{[^}]*-webkit-line-clamp:\s*2/);
    expect(mediumCss).toMatch(/\.task-card-description\s*\{[^}]*font-size:\s*11\.5px/);
    expect(mediumCss).toMatch(
      /\.task-due\s*\{[^}]*max-width:\s*100%[^}]*flex-wrap:\s*wrap[^}]*white-space:\s*normal/,
    );
    // The heading keeps its own aria-label and still contains the raw code node for the
    // accessible name / drawer source; only its compact visual copy is hidden by CSS.
    expect(css).not.toMatch(/\.task-column-title\s*\{[^}]*display:\s*none/);
  });

  it('leaves the full-screen fixed 260px layout and narrow-screen scroll layout intact', () => {
    const fullStart = css.indexOf('@media (min-width: 1900px)');
    expect(fullStart).toBeGreaterThan(mediumStart);
    const fullCss = balancedBlock(css, fullStart);
    expect(fullCss).toContain('max-width: 1720px');
    expect(fullCss).not.toContain('grid-template-columns');

    // The base rules outside the medium block still provide the original fixed columns and
    // horizontal scroller for narrow windows.
    const beforeMedium = css.slice(0, mediumStart);
    expect(beforeMedium).toMatch(
      /\.task-board-scroll\s*\{[^}]*overflow-x:\s*auto/,
    );
    expect(beforeMedium).toMatch(/\.task-board\s*\{[^}]*display:\s*flex[^}]*width:\s*max-content/);
    expect(beforeMedium).toMatch(/\.task-column\s*\{[^}]*width:\s*260px[^}]*min-width:\s*260px/);
    expect(beforeMedium).toMatch(/\.task-card-title\s*\{[^}]*display:\s*-webkit-box/);
    expect(beforeMedium).toMatch(/\.task-card-title\s*\{[^}]*overflow:\s*hidden/);
    expect(beforeMedium).toMatch(/\.task-card-title\s*\{[^}]*-webkit-line-clamp:\s*3/);

    // No media-query rule is added for narrow widths by this change.
    expect(css).toContain('@media (max-width: 899px)');
    expect(css).toContain('@media (max-width: 760px)');
  });
});
