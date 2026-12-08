#!/usr/bin/env node
// macOS 交叉打 Windows 包时，npm 只会安装当前平台的 koffi 原生包。
// 本脚本按 lockfile 的版本与 integrity 补入 win32-x64 包，构建后清理，
// 避免后续 macOS 产物混入 win32 二进制；构建后还会校验产物里确有 koffi.node。

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageName = '@koromix/koffi-win32-x64';
const targetDir = path.join(root, 'node_modules', ...packageName.split('/'));
const targetBinary = path.join(targetDir, 'win32_x64', 'koffi.node');
// 只有本脚本注入的副本才带标记，构建后据此清理，避免误删 Windows 上正常安装的包。
const sentinel = path.join(targetDir, '.quicktalk-injected');
const unpackedBinary = path.join(
  root,
  'dist',
  'win-unpacked',
  'resources',
  'app.asar.unpacked',
  'node_modules',
  ...packageName.split('/'),
  'win32_x64',
  'koffi.node'
);

function fail(message) {
  throw new Error(message);
}

function readLockEntry() {
  const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const entry = lock.packages?.[`node_modules/${packageName}`];
  if (!entry?.resolved || !entry?.integrity) {
    fail(`package-lock.json 缺少 ${packageName} 的 resolved/integrity`);
  }
  return entry;
}

async function download(entry) {
  const response = await fetch(entry.resolved);
  if (!response.ok) fail(`下载 ${packageName} 失败：HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  const digest = createHash('sha512').update(buffer).digest('base64');
  const expected = String(entry.integrity).replace(/^sha512-/, '');
  if (digest !== expected) fail(`${packageName} 下载内容校验失败`);
  return buffer;
}

function extract(buffer) {
  const tempDir = mkdtempSync(path.join(tmpdir(), 'quicktalk-koffi-'));
  try {
    const tarball = path.join(tempDir, 'koffi.tgz');
    writeFileSync(tarball, buffer);
    const result = spawnSync('tar', ['-xzf', tarball, '-C', tempDir], { stdio: 'inherit' });
    if (result.error) fail(`解压 koffi 平台包失败：${result.error.message}`);
    if (result.status !== 0) fail(`解压 koffi 平台包失败：exit ${result.status}`);
    const extracted = path.join(tempDir, 'package');
    if (!existsSync(path.join(extracted, 'win32_x64', 'koffi.node'))) {
      fail('平台包内缺少 win32_x64/koffi.node');
    }
    mkdirSync(path.dirname(targetDir), { recursive: true });
    rmSync(targetDir, { recursive: true, force: true });
    cpSync(extracted, targetDir, { recursive: true });
    writeFileSync(sentinel, 'injected by scripts/dist-win.mjs\n');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function ensureWinDeps() {
  if (existsSync(targetBinary)) {
    return existsSync(sentinel);
  }
  console.log(`[dist:win] 补入 ${packageName} ...`);
  await extract(await download(readLockEntry()));
  console.log(`[dist:win] 已补入 ${packageName}`);
  return true;
}

function build() {
  const bin = path.join(
    root,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder'
  );
  const result = spawnSync(bin, ['--win', '--x64', '--publish', 'never'], {
    stdio: 'inherit',
    shell: process.platform === 'win32'
  });
  if (result.error) fail(`启动 electron-builder 失败：${result.error.message}`);
  if (result.status !== 0) fail(`electron-builder 失败：exit ${result.status ?? 'unknown'}`);
}

function verifyArtifact() {
  if (!existsSync(unpackedBinary)) {
    fail(`产物缺少 ${path.relative(root, unpackedBinary)}`);
  }
  console.log('[dist:win] 产物校验通过：含 win32-x64 koffi.node');
}

let injected = false;
try {
  injected = await ensureWinDeps();
  build();
  verifyArtifact();
} catch (error) {
  console.error(`[dist:win] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  if (injected && existsSync(sentinel)) {
    rmSync(targetDir, { recursive: true, force: true });
    console.log(`[dist:win] 已清理临时补入的 ${packageName}`);
  }
}
