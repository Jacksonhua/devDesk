#!/usr/bin/env node
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEMVER_PATTERN } from './release-version.mjs';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT_BUNDLE_DIR = path.join(DEFAULT_ROOT, 'apps', 'desktop', 'src-tauri', 'target', 'release', 'bundle', 'nsis');
const DEFAULT_OUT_DIR = path.join(DEFAULT_ROOT, 'release-assets');

export function prepareAssets({ bundleDir, outDir, version }) {
  if (!SEMVER_PATTERN.test(version)) throw new Error(`invalid release version: "${version}"`);
  if (!existsSync(bundleDir)) throw new Error(`bundle directory not found: ${bundleDir}`);

  const matches = readdirSync(bundleDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .filter((name) => name.startsWith(`DevDesk_${version}_`) && name.endsWith('-setup.exe'));
  if (matches.length !== 1) {
    throw new Error(
      `expected exactly one DevDesk_${version}_*-setup.exe in ${bundleDir}, found ${JSON.stringify(matches)}`,
    );
  }

  const resolvedOut = path.resolve(outDir);
  if (resolvedOut === path.parse(resolvedOut).root || resolvedOut === path.resolve(DEFAULT_ROOT)) {
    throw new Error(`refusing to use ${resolvedOut} as the release assets directory`);
  }
  rmSync(resolvedOut, { recursive: true, force: true });
  mkdirSync(resolvedOut, { recursive: true });

  const source = path.join(bundleDir, matches[0]);
  const installer = path.join(resolvedOut, matches[0]);
  copyFileSync(source, installer);
  const sha256 = createHash('sha256').update(readFileSync(installer)).digest('hex');
  const checksumPath = path.join(resolvedOut, 'SHA256SUMS.txt');
  writeFileSync(checksumPath, `${sha256}  ${matches[0]}\n`, 'ascii');

  return { installer, checksumPath, sha256, filename: matches[0] };
}

function parseArgs(argv) {
  let bundleDir = DEFAULT_BUNDLE_DIR;
  let outDir = DEFAULT_OUT_DIR;
  let version = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--version') {
      index += 1;
      if (!argv[index]) throw new Error('--version needs a value');
      version = argv[index];
    } else if (arg === '--bundle-dir') {
      index += 1;
      if (!argv[index]) throw new Error('--bundle-dir needs a value');
      bundleDir = path.resolve(argv[index]);
    } else if (arg === '--out-dir') {
      index += 1;
      if (!argv[index]) throw new Error('--out-dir needs a value');
      outDir = path.resolve(argv[index]);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!version) throw new Error('--version is required');
  return { bundleDir, outDir, version };
}

function main() {
  const result = prepareAssets(parseArgs(process.argv.slice(2)));
  console.log(`release-assets: ${result.filename}`);
  console.log(`release-assets: sha256 ${result.sha256}`);
  console.log(`release-assets: ${path.dirname(result.installer)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`release-assets: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
