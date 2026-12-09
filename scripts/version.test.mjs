import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { checkVersions, readVersion, setVersion } from './version.mjs';

const PACKAGES = ['desktop', 'gateway', 'admin'];
let workdir;

// 构造最小仓库：三端 package.json/lock、VERSION、Compose 模板与更新文案。
function createFixture(version = '0.1.0') {
  const root = mkdtempSync(path.join(os.tmpdir(), 'quicktalk-version-'));
  workdir = root;
  mkdirSync(path.join(root, 'deploy'), { recursive: true });
  mkdirSync(path.join(root, 'desktop', 'resources'), { recursive: true });

  for (const name of PACKAGES) {
    mkdirSync(path.join(root, name), { recursive: true });
    const packageJson = { name: `quicktalk-${name}`, version };
    writeFileSync(
      path.join(root, name, 'package.json'),
      `${JSON.stringify(packageJson, null, 2)}\n`
    );
    const lock = {
      name: `quicktalk-${name}`,
      version,
      lockfileVersion: 3,
      packages: { '': { name: `quicktalk-${name}`, version } }
    };
    writeFileSync(
      path.join(root, name, 'package-lock.json'),
      `${JSON.stringify(lock, null, 2)}\n`
    );
  }

  writeFileSync(path.join(root, 'VERSION'), `${version}\n`);
  writeFileSync(
    path.join(root, 'deploy', 'docker-compose.yml'),
    [
      'services:',
      '  gateway:',
      `    image: quicktalk-gateway:${version}`,
      '  caddy:',
      '    image: quicktalk-caddy:1.0.0',
      ''
    ].join('\n')
  );
  writeFileSync(
    path.join(root, 'desktop', 'resources', 'release-notes.md'),
    '自定义文案\n'
  );
  return root;
}

afterEach(() => {
  if (workdir) rmSync(workdir, { recursive: true, force: true });
  workdir = undefined;
});

describe('version sync', () => {
  it('syncs package manifests, lock roots, compose tag and release notes', () => {
    const root = createFixture();
    setVersion(root, '1.2.3');

    assert.equal(readVersion(root), '1.2.3');
    for (const name of PACKAGES) {
      const pkg = JSON.parse(
        readFileSync(path.join(root, name, 'package.json'), 'utf8')
      );
      assert.equal(pkg.version, '1.2.3');
      const lock = JSON.parse(
        readFileSync(path.join(root, name, 'package-lock.json'), 'utf8')
      );
      assert.equal(lock.version, '1.2.3');
      assert.equal(lock.packages[''].version, '1.2.3');
    }

    const compose = readFileSync(
      path.join(root, 'deploy', 'docker-compose.yml'),
      'utf8'
    );
    assert.match(compose, /quicktalk-gateway:1\.2\.3/);
    assert.match(compose, /quicktalk-caddy:1\.0\.0/);

    const notes = readFileSync(
      path.join(root, 'desktop', 'resources', 'release-notes.md'),
      'utf8'
    ).trim();
    assert.equal(notes, '软件功能常规优化');
    assert.deepEqual(checkVersions(root), []);
  });

  it('keeps custom release notes when requested', () => {
    const root = createFixture();
    setVersion(root, '1.2.3', { keepReleaseNotes: true });
    const notes = readFileSync(
      path.join(root, 'desktop', 'resources', 'release-notes.md'),
      'utf8'
    ).trim();
    assert.equal(notes, '自定义文案');
  });

  it('does not reset custom notes when the version is unchanged', () => {
    const root = createFixture();
    setVersion(root, '1.2.3');

    const notesPath = path.join(root, 'desktop', 'resources', 'release-notes.md');
    writeFileSync(notesPath, '本次改动\n');
    setVersion(root, '1.2.3');

    assert.equal(readFileSync(notesPath, 'utf8').trim(), '本次改动');
  });

  it('reports drift in package.json or lockfile roots', () => {
    const root = createFixture();
    setVersion(root, '1.2.3');

    const gatewayPackagePath = path.join(root, 'gateway', 'package.json');
    const gatewayPackage = JSON.parse(readFileSync(gatewayPackagePath, 'utf8'));
    gatewayPackage.version = '1.2.2';
    writeFileSync(gatewayPackagePath, `${JSON.stringify(gatewayPackage, null, 2)}\n`);

    const adminLockPath = path.join(root, 'admin', 'package-lock.json');
    const adminLock = JSON.parse(readFileSync(adminLockPath, 'utf8'));
    adminLock.version = '1.2.2';
    adminLock.packages[''].version = '1.2.2';
    writeFileSync(adminLockPath, `${JSON.stringify(adminLock, null, 2)}\n`);

    const problems = checkVersions(root);
    assert.ok(problems.some((problem) => problem.includes('gateway/package.json')));
    assert.ok(problems.some((problem) => problem.includes('admin/package-lock.json')));
  });

  it('rejects versions that are not x.y.z', () => {
    const root = createFixture();
    assert.throws(() => setVersion(root, '1.2'), /x\.y\.z/);

    writeFileSync(path.join(root, 'VERSION'), '1.2\n');
    assert.throws(() => readVersion(root), /x\.y\.z/);
  });
});
