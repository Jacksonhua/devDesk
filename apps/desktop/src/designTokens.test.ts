import { describe, expect, it } from 'vitest';

import tokensCss from './design-tokens.css?raw';

function block(selector: string): Record<string, string> {
  const start = tokensCss.indexOf(selector);
  expect(start, `missing selector ${selector}`).toBeGreaterThanOrEqual(0);
  const open = tokensCss.indexOf('{', start);
  const close = tokensCss.indexOf('}', open);
  const body = tokensCss.slice(open + 1, close);
  const entries = [...body.matchAll(/(--ds-[\w-]+)\s*:\s*([^;]+);/g)].map(
    (match) => [match[1], match[2].trim()] as const,
  );
  return Object.fromEntries(entries);
}

function rgb(hex: string): [number, number, number] {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  expect(full).toMatch(/^[0-9a-f]{6}$/i);
  return [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16)) as [number, number, number];
}

function toHex(channels: [number, number, number]): string {
  return `#${channels.map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`;
}

/** Resolve a hex or rgba token onto an opaque base for contrast math. */
function colorOn(value: string, baseHex: string): string {
  if (value.startsWith('#')) return value;
  const match = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([.\d]+)\s*\)$/.exec(value);
  expect(match, `unsupported color ${value}`).not.toBeNull();
  const alpha = Number(match![4]);
  const base = rgb(baseHex);
  const top = [Number(match![1]), Number(match![2]), Number(match![3])] as [number, number, number];
  return toHex(top.map((channel, index) => channel * alpha + base[index] * (1 - alpha)) as [number, number, number]);
}

function luminance(hex: string): number {
  const channels = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

const darkBase = block(':root {');
const lightOverride = block(':root[data-theme="light"]');

const COMPARABLE_COLOR_TOKENS = [
  '--ds-bg-canvas',
  '--ds-bg-sidebar',
  '--ds-surface',
  '--ds-surface-raised',
  '--ds-surface-active',
  '--ds-surface-inset',
  '--ds-text',
  '--ds-text-secondary',
  '--ds-text-muted',
  '--ds-text-faint',
  '--ds-accent',
  '--ds-accent-hover',
  '--ds-accent-solid',
  '--ds-accent-solid-hover',
  '--ds-accent-soft',
  '--ds-sage',
  '--ds-amber',
  '--ds-red',
  '--ds-on-accent',
];

describe('Graphite Ledger and Daylight Paper token contrast', () => {
  it('defines a light theme override with the same semantic color token names', () => {
    expect(Object.keys(lightOverride)).toEqual(expect.arrayContaining(COMPARABLE_COLOR_TOKENS));
    expect(lightOverride['--ds-bg-canvas']).toBe('#f1f0e8');
    expect(lightOverride['--ds-surface']).toBe('#faf9f4');
    expect(lightOverride['--ds-text']).toBe('#1c2637');
    expect(lightOverride['--ds-accent']).toBe('#2a5bb5');
    expect(lightOverride['--ds-accent-soft']).toBe('#e6ecff');
    expect(lightOverride['--ds-bg-canvas']).not.toBe('#ffffff');
    expect(darkBase['--ds-bg-canvas']).not.toBe('#000000');
  });

  it('keeps primary, secondary and metadata text readable on both themes', () => {
    for (const [name, tokens] of [
      ['dark', darkBase],
      ['light', { ...darkBase, ...lightOverride }],
    ] as const) {
      for (const backgroundToken of ['--ds-bg-canvas', '--ds-surface', '--ds-surface-inset']) {
        const background = tokens[backgroundToken];
        expect(background, `${name}: missing ${backgroundToken}`).toBeTruthy();
        for (const foregroundToken of [
          '--ds-text',
          '--ds-text-secondary',
          '--ds-text-muted',
          '--ds-text-faint',
        ]) {
          expect(tokens[foregroundToken], `${name}: missing ${foregroundToken}`).toBeTruthy();
          expect(
            contrast(tokens[foregroundToken], background),
            `${name}: ${foregroundToken} on ${backgroundToken}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(contrast(tokens['--ds-accent'], tokens['--ds-surface'])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens['--ds-on-accent'], tokens['--ds-accent-solid'])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens['--ds-on-accent'], tokens['--ds-accent-solid-hover'])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens['--ds-sage'], tokens['--ds-surface'])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens['--ds-amber'], tokens['--ds-surface'])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens['--ds-red'], tokens['--ds-surface'])).toBeGreaterThanOrEqual(4.5);

      const attentionBackground = colorOn(tokens['--ds-attention-bg'], tokens['--ds-surface']);
      const dangerBackground = colorOn(tokens['--ds-danger-bg'], tokens['--ds-surface']);
      const accentSoft = colorOn(tokens['--ds-accent-soft'], tokens['--ds-surface']);
      expect(contrast(tokens['--ds-amber'], attentionBackground)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens['--ds-red'], dangerBackground)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(tokens['--ds-accent'], accentSoft)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
