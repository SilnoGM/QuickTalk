#!/usr/bin/env node
// 把 electron-builder 生成的安装包与更新清单暂存到发布目录，
// 便于整体上传到 NAS 的 /vol1/1000/QuickTalk/updates/。
// 只收集当前版本产物；目标目录保留最近 3 个版本，latest*.yml 不参与清理。

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const distDir = path.join(root, 'dist');
const releaseRoot = process.env.QT_RELEASE_DIR ?? path.join(os.homedir(), 'QuickTalk-releases');
const outDir = path.join(releaseRoot, 'updates');

function fail(message) {
  console.error(`错误：${message}`);
  process.exit(1);
}

if (!/^\d+\.\d+\.\d+$/.test(version)) {
  fail(`package.json 版本号不合法：${version}`);
}
if (!existsSync(distDir)) {
  fail('desktop/dist 不存在，请先运行 npm run release:mac 或 npm run dist:win');
}

const prefix = `QuickTalk-${version}-`;
const versionFiles = readdirSync(distDir).filter((name) => name.startsWith(prefix));
const hasMac = versionFiles.some((name) => name.endsWith('.zip') || name.endsWith('.dmg'));
const hasWindows = versionFiles.some((name) => name.endsWith('-setup.exe'));

if (!hasMac && !hasWindows) {
  fail(`dist 中没有找到 ${version} 的安装包`);
}

const selected = [...versionFiles];
if (hasMac && existsSync(path.join(distDir, 'latest-mac.yml'))) {
  selected.push('latest-mac.yml');
}
if (hasWindows && existsSync(path.join(distDir, 'latest.yml'))) {
  selected.push('latest.yml');
}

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
console.log(`已暂存 ${selected.length} 个文件（${sizeMb} MB）到 ${outDir}`);
for (const name of selected) console.log(`  ${name}`);
console.log(`本次保留版本：${[...keepVersions].join('、')}`);
console.log(checksums.join('\n'));
console.log(`
接下来上传到 NAS：
  /vol1/1000/QuickTalk/updates/

上传后验证：
  curl -sk https://quicktalk.qianshu.ltd:8443/updates/latest-mac.yml
  curl -sk https://quicktalk.qianshu.ltd:8443/updates/latest.yml
`);
