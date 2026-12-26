#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function isPrerelease(version) {
  return version.split('+')[0].includes('-');
}

export function readCargoPackageVersion(text) {
  let inPackage = false;
  for (const rawLine of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trim();
    const section = /^\[([^\]]+)\]/.exec(line);
    if (section) {
      inPackage = section[1].trim() === 'package';
      continue;
    }
    if (!inPackage) continue;
    const match = /^version\s*=\s*"([^"]+)"\s*(?:#.*)?$/.exec(line);
    if (match) return match[1];
  }
  throw new Error('apps/desktop/src-tauri/Cargo.toml: no version found in [package]');
}

export function readManifestVersions(root = DEFAULT_ROOT) {
  const readJsonVersion = (relativePath) => {
    const data = JSON.parse(readFileSync(path.join(root, relativePath), 'utf8'));
    if (typeof data.version !== 'string' || data.version.length === 0) {
      throw new Error(`${relativePath}: missing string version`);
    }
    return data.version;
  };
  const cargoToml = readFileSync(path.join(root, 'apps/desktop/src-tauri/Cargo.toml'), 'utf8');
  return {
    'package.json': readJsonVersion('package.json'),
    'apps/desktop/package.json': readJsonVersion('apps/desktop/package.json'),
    'apps/desktop/src-tauri/Cargo.toml': readCargoPackageVersion(cargoToml),
    'apps/desktop/src-tauri/tauri.conf.json': readJsonVersion('apps/desktop/src-tauri/tauri.conf.json'),
  };
}

export function validateManifestVersions(versions) {
  const entries = Object.entries(versions);
  if (entries.length === 0) throw new Error('no manifest versions provided');
  for (const [manifest, version] of entries) {
    if (typeof version !== 'string' || !SEMVER_PATTERN.test(version)) {
      throw new Error(`${manifest}: "${version}" is not a semantic version`);
    }
  }
  const distinct = [...new Set(entries.map(([, version]) => version))];
  if (distinct.length !== 1) {
    const details = entries.map(([manifest, version]) => `${manifest}=${version}`).join(', ');
    throw new Error(`release version mismatch: ${details}`);
  }
  return distinct[0];
}

export function validateReleaseTag(tag, version) {
  if (typeof tag !== 'string' || !tag.startsWith('v')) {
    throw new Error(`release tag "${tag}" must start with "v"`);
  }
  const tagVersion = tag.slice(1);
  if (!SEMVER_PATTERN.test(tagVersion)) {
    throw new Error(`release tag "${tag}" must be v<semver>, for example v1.2.3 or v1.2.3-rc.1`);
  }
  if (tagVersion !== version) {
    throw new Error(`release tag "${tag}" does not match manifest version "${version}"; bump the version fields before tagging`);
  }
  return { version, tag, prerelease: isPrerelease(tagVersion) };
}

export function evaluateRelease({ root = DEFAULT_ROOT, tag = null } = {}) {
  const version = validateManifestVersions(readManifestVersions(root));
  if (tag !== null) return validateReleaseTag(tag, version);
  return { version, tag: null, prerelease: isPrerelease(version) };
}

function parseArgs(argv) {
  let root = DEFAULT_ROOT;
  let tag = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--tag') {
      index += 1;
      if (!argv[index]) throw new Error('--tag needs a value');
      tag = argv[index];
    } else if (arg === '--root') {
      index += 1;
      if (!argv[index]) throw new Error('--root needs a value');
      root = path.resolve(argv[index]);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { root, tag };
}

function main() {
  const result = evaluateRelease(parseArgs(process.argv.slice(2)));
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `version=${result.version}\nprerelease=${result.prerelease}\n`,
    );
  }
  const kind = result.prerelease ? 'prerelease' : 'stable';
  const tag = result.tag ? ` for ${result.tag}` : '';
  console.log(`release-version: ${result.version} (${kind})${tag}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`release-version: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
