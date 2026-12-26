import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateRelease,
  isPrerelease,
  readCargoPackageVersion,
  readManifestVersions,
  validateManifestVersions,
  validateReleaseTag,
} from '../release-version.mjs';

test('accepts four matching semantic versions', () => {
  assert.equal(validateManifestVersions({
    'package.json': '1.2.3',
    'apps/desktop/package.json': '1.2.3',
    'apps/desktop/src-tauri/Cargo.toml': '1.2.3',
    'apps/desktop/src-tauri/tauri.conf.json': '1.2.3',
  }), '1.2.3');
});

test('names every manifest when versions disagree', () => {
  assert.throws(() => validateManifestVersions({
    'package.json': '1.2.3',
    'apps/desktop/package.json': '1.2.4',
    'apps/desktop/src-tauri/Cargo.toml': '1.2.3',
    'apps/desktop/src-tauri/tauri.conf.json': '1.2.3',
  }), /apps\/desktop\/package\.json=1\.2\.4/);
});

test('rejects non-semantic manifest versions', () => {
  assert.throws(() => validateManifestVersions({ 'package.json': 'v1.2.3' }), /not a semantic version/);
});

test('reads only the package version from Cargo.toml', () => {
  const sample = [
    '[package]',
    'name = "demo"',
    'version = "1.2.3" # release version',
    '',
    '[dependencies]',
    'other = { version = "9.9.9" }',
    '',
  ].join('\r\n');
  assert.equal(readCargoPackageVersion(sample), '1.2.3');
});

test('requires the tag to be v<semver> and match the manifest version', () => {
  assert.deepEqual(validateReleaseTag('v1.2.3', '1.2.3'), {
    version: '1.2.3',
    tag: 'v1.2.3',
    prerelease: false,
  });
  assert.throws(() => validateReleaseTag('1.2.3', '1.2.3'), /must start with "v"/);
  assert.throws(() => validateReleaseTag('v1.2.3-rc.1', '1.2.3'), /does not match manifest version/);
  assert.throws(() => validateReleaseTag('v1.2', '1.2.3'), /must be v<semver>/);
});

test('recognises prerelease suffixes but not build metadata', () => {
  assert.equal(isPrerelease('1.2.3-rc.1'), true);
  assert.equal(isPrerelease('1.2.3+20261226'), false);
  assert.deepEqual(validateReleaseTag('v1.2.3-rc.1', '1.2.3-rc.1').prerelease, true);
});

test('the checked-out manifests are consistent and accept their matching tag', () => {
  const version = validateManifestVersions(readManifestVersions());
  const result = evaluateRelease({ tag: `v${version}` });
  assert.equal(result.version, version);
  assert.equal(result.prerelease, version.split('+')[0].includes('-'));
});
