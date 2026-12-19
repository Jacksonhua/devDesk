#!/usr/bin/env node
// Verifies the Windows installer configuration and the produced NSIS artifact.
// Usage: node scripts/verify-windows-bundle.mjs [--target-dir <cargo target dir>] [--config-only]
//
// Target dir resolution: --target-dir, then CARGO_TARGET_DIR, then <src-tauri>/target.
// The script never installs, uninstalls, or touches the user's app data.

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tauriRoot = path.join(desktopRoot, 'src-tauri');
const configPath = path.join(tauriRoot, 'tauri.conf.json');
const failures = [];

function check(condition, message) {
  if (!condition) failures.push(message);
  else console.log(`[verify-installer] ok: ${message}`);
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function parseArgs(argv) {
  let targetDir = process.env.CARGO_TARGET_DIR || path.join(tauriRoot, 'target');
  let configOnly = false;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--target-dir') {
      index += 1;
      if (!argv[index]) throw new Error('--target-dir needs a value');
      targetDir = argv[index];
    } else if (argv[index] === '--config-only') {
      configOnly = true;
    } else {
      throw new Error(`unknown argument: ${argv[index]}`);
    }
  }
  return { targetDir: path.resolve(targetDir), configOnly };
}

function collectFiles(target, files) {
  let entries;
  try {
    entries = readdirSync(target, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) collectFiles(full, files);
    else if (entry.isFile()) files.push(full);
  }
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function main() {
  const { targetDir, configOnly } = parseArgs(process.argv.slice(2));
  const config = readJson(configPath);
  const packageJson = readJson(path.join(desktopRoot, 'package.json'));
  const version = config.version;
  const bundle = config.bundle ?? {};
  const windows = bundle.windows ?? {};
  const nsis = windows.nsis ?? {};
  const targets = Array.isArray(bundle.targets) ? bundle.targets : [bundle.targets];

  console.log(`[verify-installer] DevDesk ${version}`);
  console.log(`[verify-installer] config: ${configPath}`);
  console.log(`[verify-installer] target dir: ${targetDir}`);

  check(bundle.active === true, 'bundle.active is true');
  check(targets.length === 1 && targets[0] === 'nsis', `bundle.targets is exactly ["nsis"] (got ${JSON.stringify(targets)})`);
  check(nsis.installMode === 'currentUser', 'NSIS installMode is currentUser (per-user, no admin needed)');
  check(windows.allowDowngrades === false, 'bundle.windows.allowDowngrades is false');
  check(nsis.installerHooks === undefined, 'no installerHooks that could delete user data');
  check(nsis.template === undefined, 'stock NSIS template (no custom data deletion)');
  check(typeof windows.webviewInstallMode?.type === 'string', 'WebView2 install mode is declared');
  check(packageJson.version === version, 'package.json version matches tauri.conf.json');
  const rawConfig = readFileSync(configPath, 'utf8');
  check(!/deleteAppData|delete_app_data/i.test(rawConfig), 'no delete-app-data option in tauri.conf.json');
  check(!config.plugins?.updater, 'no updater plugin configuration');

  if (configOnly) {
    if (failures.length > 0) {
      console.error(`[verify-installer] FAILED (${failures.length}):\n - ${failures.join('\n - ')}`);
      process.exitCode = 1;
    } else {
      console.log('[verify-installer] config-only verification passed');
    }
    return;
  }

  const bundleDir = path.join(targetDir, 'release', 'bundle', 'nsis');
  let candidates = [];
  try {
    candidates = readdirSync(bundleDir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => name.startsWith(`DevDesk_`) && name.endsWith('-setup.exe') && name.includes(`_${version}_`));
  } catch {
    failures.push(`bundle directory not found: ${bundleDir}`);
  }

  if (candidates.length !== 1) {
    failures.push(
      `expected exactly one DevDesk_${version}_*-setup.exe in ${bundleDir}, found ${JSON.stringify(candidates)}`,
    );
  }

  let installer = null;
  if (candidates.length === 1) {
    installer = path.join(bundleDir, candidates[0]);
    const bytes = readFileSync(installer);
    check(bytes.length > 1_000_000, `installer is a real package (${bytes.length} bytes)`);
    check(bytes[0] === 0x4d && bytes[1] === 0x5a, 'installer starts with the PE/executable MZ signature');

    // Refuse a stale artifact that predates the sources it claims to package.
    const sourceRoots = [
      path.join(tauriRoot, 'src'),
      path.join(tauriRoot, 'migrations'),
      path.join(tauriRoot, 'capabilities'),
      path.join(desktopRoot, 'src'),
      path.join(desktopRoot, 'dist'),
    ];
    const sourceFiles = [
      configPath,
      path.join(tauriRoot, 'Cargo.toml'),
      path.join(tauriRoot, 'Cargo.lock'),
      path.join(desktopRoot, 'package.json'),
      path.join(desktopRoot, 'pnpm-lock.yaml'),
      path.join(desktopRoot, 'index.html'),
    ];
    for (const root of sourceRoots) collectFiles(root, sourceFiles);
    const installerTime = statSync(installer).mtimeMs;
    const newest = sourceFiles
      .map((file) => ({ file, time: statSync(file).mtimeMs }))
      .filter(({ time }) => time > installerTime + 2_000)
      .sort((left, right) => right.time - left.time)[0];
    check(!newest, newest ? `installer is stale; newer source: ${newest.file}` : 'installer is newer than all packaged sources');
  }

  console.log(`[verify-installer] installer dir: ${bundleDir}`);
  if (installer) {
    console.log(`[verify-installer] installer: ${installer}`);
    console.log(`[verify-installer] size: ${statSync(installer).size} bytes`);
    console.log(`[verify-installer] sha256: ${sha256(installer)}`);
    console.log('[verify-installer] signature: unsigned (code signing is not configured in this slice)');
  }

  if (failures.length > 0) {
    console.error(`[verify-installer] FAILED (${failures.length}):\n - ${failures.join('\n - ')}`);
    process.exitCode = 1;
  } else {
    console.log('[verify-installer] Windows installer verification passed');
  }
}

try {
  main();
} catch (error) {
  console.error(`[verify-installer] ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
