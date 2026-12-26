import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { prepareAssets } from '../prepare-assets.mjs';

function makeTemp(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'devdesk-release-assets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('copies only the matching installer and writes SHA256SUMS.txt', (t) => {
  const temp = makeTemp(t);
  const bundle = path.join(temp, 'bundle');
  mkdirSync(bundle);
  const installerBytes = Buffer.from('fake installer payload');
  writeFileSync(path.join(bundle, 'DevDesk_1.2.3_x64-setup.exe'), installerBytes);
  writeFileSync(path.join(bundle, 'DevDesk_1.2.2_x64-setup.exe'), 'other version');
  writeFileSync(path.join(bundle, 'notes.txt'), 'not an installer');

  const result = prepareAssets({ bundleDir: bundle, outDir: path.join(temp, 'assets'), version: '1.2.3' });
  const expected = createHash('sha256').update(installerBytes).digest('hex');

  assert.equal(result.filename, 'DevDesk_1.2.3_x64-setup.exe');
  assert.equal(result.sha256, expected);
  assert.deepEqual(readFileSync(result.installer), installerBytes);
  assert.equal(readFileSync(result.checksumPath, 'utf8'), `${expected}  DevDesk_1.2.3_x64-setup.exe\n`);
  assert.deepEqual(readdirSync(path.join(temp, 'assets')).sort(), [
    'DevDesk_1.2.3_x64-setup.exe',
    'SHA256SUMS.txt',
  ]);
});

test('clears stale output after a successful preparation', (t) => {
  const temp = makeTemp(t);
  const bundle = path.join(temp, 'bundle');
  mkdirSync(bundle);
  writeFileSync(path.join(bundle, 'DevDesk_1.2.3_x64-setup.exe'), 'installer');
  const outDir = path.join(temp, 'assets');
  mkdirSync(outDir);
  writeFileSync(path.join(outDir, 'stale.txt'), 'stale');

  prepareAssets({ bundleDir: bundle, outDir, version: '1.2.3' });
  assert.deepEqual(readdirSync(outDir).sort(), [
    'DevDesk_1.2.3_x64-setup.exe',
    'SHA256SUMS.txt',
  ]);
});

test('rejects an ambiguous installer set without clearing existing output', (t) => {
  const temp = makeTemp(t);
  const bundle = path.join(temp, 'bundle');
  mkdirSync(bundle);
  writeFileSync(path.join(bundle, 'DevDesk_1.2.3_x64-setup.exe'), 'first');
  writeFileSync(path.join(bundle, 'DevDesk_1.2.3_arm64-setup.exe'), 'second');
  const outDir = path.join(temp, 'assets');
  mkdirSync(outDir);
  writeFileSync(path.join(outDir, 'stale.txt'), 'stale');

  assert.throws(
    () => prepareAssets({ bundleDir: bundle, outDir, version: '1.2.3' }),
    /expected exactly one/,
  );
  assert.deepEqual(readdirSync(outDir), ['stale.txt'], 'failed preparation must not clear existing output');
});

test('rejects an invalid version and a missing bundle directory', (t) => {
  const temp = makeTemp(t);
  assert.throws(
    () => prepareAssets({ bundleDir: temp, outDir: path.join(temp, 'assets'), version: 'v1.2.3' }),
    /invalid release version/,
  );
  assert.throws(
    () => prepareAssets({ bundleDir: path.join(temp, 'missing'), outDir: path.join(temp, 'assets'), version: '1.2.3' }),
    /bundle directory not found/,
  );
});
