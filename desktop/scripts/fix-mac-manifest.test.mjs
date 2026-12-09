import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { patchMacManifest, patchManifestText } from './fix-mac-manifest.mjs';

const VERSION = '1.0.6';
let workdir;

function sha512Of(file) {
  return createHash('sha512').update(readFileSync(file)).digest('base64');
}

// 模拟 electron-builder 在重签/装订前写下的清单：dmg 的 size 与 sha512 已经失真。
function createFixture(dmgBody = 'stapled-dmg-body') {
  workdir = mkdtempSync(path.join(os.tmpdir(), 'quicktalk-manifest-'));
  const zip = path.join(workdir, `QuickTalk-${VERSION}-arm64.zip`);
  const dmg = path.join(workdir, `QuickTalk-${VERSION}-arm64.dmg`);
  writeFileSync(zip, 'zip-body');
  writeFileSync(dmg, dmgBody);
  const manifest = path.join(workdir, 'latest-mac.yml');
  writeFileSync(
    manifest,
    [
      `version: ${VERSION}`,
      'files:',
      `  - url: QuickTalk-${VERSION}-arm64.zip`,
      `    sha512: ${sha512Of(zip)}`,
      '    size: 8',
      `  - url: QuickTalk-${VERSION}-arm64.dmg`,
      '    sha512: c3RhbGUtc2hh',
      '    size: 1',
      `path: QuickTalk-${VERSION}-arm64.zip`,
      `sha512: ${sha512Of(zip)}`,
      'releaseNotes: |',
      '  软件功能常规优化',
      ''
    ].join('\n')
  );
  return { manifest, dmg, zip };
}

afterEach(() => {
  if (workdir) rmSync(workdir, { recursive: true, force: true });
  workdir = undefined;
});

describe('patchManifestText', () => {
  it('按最终文件校正 dmg 的 size 与 sha512，其余内容不变', () => {
    const { manifest, dmg, zip } = createFixture();
    const before = readFileSync(manifest, 'utf8');
    const { text, changed } = patchManifestText(before, dmg);

    assert.equal(changed, true);
    assert.match(text, new RegExp(`url: QuickTalk-${VERSION}-arm64\\.dmg`));
    assert.match(text, new RegExp(`sha512: ${sha512Of(dmg).replace(/[+/=]/g, '\\$&')}`));
    assert.match(text, new RegExp(`size: ${readFileSync(dmg).length}\\n`));
    // zip 条目、path、releaseNotes 与版本号保持原样。
    assert.ok(text.includes(`  - url: QuickTalk-${VERSION}-arm64.zip\n    sha512: ${sha512Of(zip)}\n    size: 8\n`));
    assert.ok(text.includes(`path: QuickTalk-${VERSION}-arm64.zip\nsha512: ${sha512Of(zip)}\n`));
    assert.ok(text.includes('releaseNotes: |\n  软件功能常规优化\n'));
  });

  it('值已正确时返回 changed=false，保持幂等', () => {
    const { manifest, dmg } = createFixture();
    const first = patchManifestText(readFileSync(manifest, 'utf8'), dmg);
    const second = patchManifestText(first.text, dmg);
    assert.equal(second.changed, false);
    assert.equal(second.text, first.text);
  });

  it('清单中没有 dmg 条目时原样返回', () => {
    const text = [`version: ${VERSION}`, 'files:', `  - url: QuickTalk-${VERSION}-arm64.zip`, '    sha512: abc', '    size: 8', 'path: QuickTalk-1.0.6-arm64.zip', ''].join('\n');
    const { text: patched, changed } = patchManifestText(text, path.join(os.tmpdir(), 'missing.dmg'));
    assert.equal(changed, false);
    assert.equal(patched, text);
  });
});

describe('patchMacManifest', () => {
  it('就地重写清单并把最终 dmg 的值写入', () => {
    const { manifest, dmg } = createFixture();
    patchMacManifest(manifest);
    const text = readFileSync(manifest, 'utf8');
    assert.ok(text.includes(`sha512: ${sha512Of(dmg)}`));
    assert.ok(text.includes(`size: ${readFileSync(dmg).length}`));
  });

  it('dmg 缺失时报错，避免清单指向不存在的文件', () => {
    const { manifest, dmg } = createFixture();
    rmSync(dmg);
    assert.throws(() => patchMacManifest(manifest), /QuickTalk-1\.0\.6-arm64\.dmg/);
  });
});
