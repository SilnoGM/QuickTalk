#!/usr/bin/env node
// 把 electron-builder 生成的安装包与更新清单暂存到发布目录，
// 便于整体上传到 NAS 的 /vol1/1000/QuickTalk/updates/。
// 三端版本以仓库根 VERSION 为准；默认要求 mac + Windows 产物齐全，
// 只发一个平台时显式传 --platform mac|win。
// 目标目录保留最近 3 个版本，latest*.yml 不参与清理。

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkVersions, readVersion } from '../../scripts/version.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(root, '..');
const DEFAULT_RELEASE_NOTES = '软件功能常规优化';
const distDir = process.env.QT_DIST_DIR ?? path.join(root, 'dist');
const notesPath = path.join(root, 'resources', 'release-notes.md');
const releaseRoot = process.env.QT_RELEASE_DIR ?? path.join(os.homedir(), 'QuickTalk-releases');
const outDir = path.join(releaseRoot, 'updates');

function fail(message) {
  console.error(`错误：${message}`);
  process.exit(1);
}

function parsePlatform(argv) {
  let platform = 'all';
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--platform') {
      platform = argv[index + 1] ?? '';
      index += 1;
    } else if (arg.startsWith('--platform=')) {
      platform = arg.slice('--platform='.length);
    } else if (arg === '-h' || arg === '--help') {
      console.log('用法：node desktop/scripts/stage-updates.mjs [--platform mac|win|all]');
      process.exit(0);
    } else {
      fail(`未知参数：${arg}`);
    }
  }
  if (!['mac', 'win', 'all'].includes(platform)) {
    fail('--platform 只支持 mac、win 或 all');
  }
  return platform;
}

function readManifestVersion(file) {
  const matched = readFileSync(file, 'utf8').match(/^version:[ \t]*(\S+)[ \t]*$/m);
  if (!matched) fail(`${path.basename(file)} 缺少 version 字段`);
  return matched[1];
}

// electron-updater 从 latest*.yml 的 releaseNotes 读取更新文案；为空时补默认值。
function ensureReleaseNotes(file, notes) {
  const text = readFileSync(file, 'utf8');
  const block = notes
    .split('\n')
    .map((line) => `  ${line}`)
    .join('\n');
  const existing = text.match(/^releaseNotes:[ \t]*(.*)$/m);
  if (existing) {
    const value = existing[1].trim();
    if (value && value !== 'null' && value !== '~') return;
    writeFileSync(file, text.replace(/^releaseNotes:.*$/m, `releaseNotes: |\n${block}`));
    return;
  }
  writeFileSync(file, `${text.trimEnd()}\nreleaseNotes: |\n${block}\n`);
}

const platform = parsePlatform(process.argv.slice(2));
const problems = checkVersions(repoRoot);
if (problems.length > 0) {
  fail(`版本号不一致：\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
}
const version = readVersion(repoRoot);

if (!existsSync(distDir)) {
  fail('desktop/dist 不存在，请先运行 npm run release:mac 或 npm run dist:win');
}

const prefix = `QuickTalk-${version}-`;
const versionFiles = readdirSync(distDir).filter((name) => name.startsWith(prefix));
const hasMac = versionFiles.some((name) => name.endsWith('.zip') || name.endsWith('.dmg'));
const hasWindows = versionFiles.some((name) => name.endsWith('-setup.exe'));

if ((platform === 'all' || platform === 'mac') && !hasMac) {
  fail(`dist 中没有 ${version} 的 macOS 产物（zip/dmg）；只发 Windows 请加 --platform win`);
}
if ((platform === 'all' || platform === 'win') && !hasWindows) {
  fail(`dist 中没有 ${version} 的 Windows 产物（-setup.exe）；只发 macOS 请加 --platform mac`);
}

const selected = versionFiles.filter((name) => {
  if (platform === 'all') return true;
  if (platform === 'mac') return /\.(zip|dmg)(\.blockmap)?$/.test(name);
  return /-setup\.exe(\.blockmap)?$/.test(name);
});

const manifests = [];
if (platform === 'all' || platform === 'mac') {
  const manifest = path.join(distDir, 'latest-mac.yml');
  if (!existsSync(manifest)) fail('缺少 dist/latest-mac.yml，请先运行 npm run release:mac');
  const manifestVersion = readManifestVersion(manifest);
  if (manifestVersion !== version) {
    fail(`dist/latest-mac.yml 版本 ${manifestVersion} 与 VERSION ${version} 不一致`);
  }
  selected.push('latest-mac.yml');
  manifests.push('latest-mac.yml');
}
if (platform === 'all' || platform === 'win') {
  const manifest = path.join(distDir, 'latest.yml');
  if (!existsSync(manifest)) fail('缺少 dist/latest.yml，请先运行 npm run dist:win');
  const manifestVersion = readManifestVersion(manifest);
  if (manifestVersion !== version) {
    fail(`dist/latest.yml 版本 ${manifestVersion} 与 VERSION ${version} 不一致`);
  }
  selected.push('latest.yml');
  manifests.push('latest.yml');
}

const notes = (() => {
  try {
    return readFileSync(notesPath, 'utf8').trim() || DEFAULT_RELEASE_NOTES;
  } catch {
    return DEFAULT_RELEASE_NOTES;
  }
})();

mkdirSync(outDir, { recursive: true });

const checksums = [];
let totalBytes = 0;
for (const name of selected) {
  const source = path.join(distDir, name);
  if (!existsSync(source)) fail(`缺少文件：${source}`);
  const target = path.join(outDir, name);
  copyFileSync(source, target);
  const size = statSync(target).size;
  totalBytes += size;
  const digest = createHash('sha256').update(readFileSync(target)).digest('hex');
  checksums.push(`${digest}  ${name}`);
}
for (const manifest of manifests) ensureReleaseNotes(path.join(outDir, manifest), notes);

// 只清理本工具暂存的安装包，latest*.yml 始终保留。
const kept = new Set([version]);
const existingVersions = readdirSync(outDir)
  .map((name) => name.match(/^QuickTalk-(\d+\.\d+\.\d+)-/)?.[1])
  .filter(Boolean);
for (const existing of [...new Set(existingVersions)].sort((a, b) =>
  a.localeCompare(b, undefined, { numeric: true })
)) {
  kept.add(existing);
}
const versions = [...kept].sort((a, b) =>
  a.localeCompare(b, undefined, { numeric: true })
);
const keepVersions = new Set(versions.slice(-3));
for (const name of readdirSync(outDir)) {
  const matched = name.match(/^QuickTalk-(\d+\.\d+\.\d+)-/);
  if (!matched || keepVersions.has(matched[1])) continue;
  rmSync(path.join(outDir, name), { force: true });
  console.log(`清理旧版本文件：${name}`);
}

const sizeMb = (totalBytes / 1024 / 1024).toFixed(1);
const notesSummary = notes.replace(/\s+/g, ' ').trim();
console.log(`已暂存 ${selected.length} 个文件（${sizeMb} MB）到 ${outDir}`);
console.log(`版本：${version}；平台：${platform === 'all' ? 'mac + Windows' : platform}`);
console.log(
  `更新文案：${notesSummary.length > 60 ? `${notesSummary.slice(0, 60)}…` : notesSummary}`
);
for (const name of selected) console.log(`  ${name}`);
console.log(`本次保留版本：${[...keepVersions].join('、')}`);
console.log(checksums.join('\n'));
if (platform !== 'all') {
  console.log('提示：本次只暂存一个平台，另一平台清单保持 NAS 原状。');
}
console.log(`
接下来上传到 NAS：
  /vol1/1000/QuickTalk/updates/

上传后验证：
  curl -sk https://quicktalk.qianshu.ltd:8443/updates/latest-mac.yml
  curl -sk https://quicktalk.qianshu.ltd:8443/updates/latest.yml
`);
