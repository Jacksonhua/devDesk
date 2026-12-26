import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (rel) => fs.readFileSync(path.join(root, rel));
const pngSize = (rel) => {
  const b = read(rel);
  assert.equal(b.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${rel} 不是 PNG`);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), bytes: b.length };
};

test('brand master is a self-contained 1024px vector and matches its app copy', () => {
  const svg = read('docs/assets/brand/devdesk-mark.svg').toString('utf8');
  assert.match(svg, /viewBox="0 0 1024 1024"/);
  for (const token of ['#161a20', '#ff6854', '#ffb9ad', '#ff8b78', '#2a3038']) {
    assert.ok(svg.includes(token), `missing ${token}`);
  }
  assert.doesNotMatch(svg, /(?:href|src)\s*=\s*["']https?:|url\(\s*["']?https?:|<image|<script/);
  assert.deepEqual(read('apps/desktop/src/assets/devdesk-mark.svg'), read('docs/assets/brand/devdesk-mark.svg'));
});

test('brand PNG and bilingual hero renders have exact expected dimensions', () => {
  const mark = pngSize('docs/assets/brand/devdesk-mark-1024.png');
  assert.equal(mark.width, 1024);
  assert.equal(mark.height, 1024);
  assert.ok(mark.bytes > 1000);
  for (const lang of ['zh', 'en']) {
    const hero = pngSize(`docs/assets/readme/hero.${lang}.png`);
    assert.equal(hero.width, 1600);
    assert.equal(hero.height, 600);
    assert.ok(hero.bytes > 1000);
    const svg = read(`docs/assets/brand/hero.${lang}.svg`).toString('utf8');
    assert.match(svg, /viewBox="0 0 1600 600"/);
    assert.doesNotMatch(svg, /(?:href|src)\s*=\s*["']https?:|url\(\s*["']?https?:|<script/);
  }
});

test('application and Tauri icon sets are populated by the new master', () => {
  assert.deepEqual(read('apps/desktop/app-icon.png'), read('docs/assets/brand/devdesk-mark-1024.png'));
  assert.equal(pngSize('apps/desktop/app-icon.png').width, 1024);
  const expected = new Map([
    ['apps/desktop/src-tauri/icons/32x32.png', 32],
    ['apps/desktop/src-tauri/icons/128x128.png', 128],
    ['apps/desktop/src-tauri/icons/128x128@2x.png', 256],
    ['apps/desktop/src-tauri/icons/icon.png', 512],
  ]);
  for (const [rel, size] of expected) {
    const info = pngSize(rel);
    assert.equal(info.width, size, rel);
    assert.equal(info.height, size, rel);
    assert.ok(info.bytes > 500, `${rel} unexpectedly small`);
  }
  for (const rel of ['apps/desktop/src-tauri/icons/icon.ico', 'apps/desktop/src-tauri/icons/icon.icns']) {
    assert.ok(read(rel).length > 500, `${rel} unexpectedly small`);
  }
});
