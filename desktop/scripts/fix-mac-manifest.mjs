#!/usr/bin/env node
// electron-builder 在产物生成时就写好 latest-mac.yml，而 release-mac.sh 之后还要对
// DMG 重签并 notarize 装订，文件字节因此改变，清单里 dmg 的 size/sha512 必然失真。
// 这里按最终文件回写 dmg 条目，保证手工下载可以照清单校验。
// macOS 应用内更新走 zip（MacUpdater 只认 zip），dmg 条目仅供手工下载校验。
// 用法：在 desktop 目录执行 node scripts/fix-mac-manifest.mjs [清单路径]
// 清单路径缺省为 dist/latest-mac.yml；dmg 按清单里的 url 取其同目录文件。

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ENTRY_START = /^\s*-\s+url:\s*(\S+)\s*$/;
// 顶层键（version/path/releaseNotes…）出现在列首，用来判定条目块结束。
const TOP_LEVEL_KEY = /^[A-Za-z][\w-]*:/;

function findEntryRange(lines, predicate) {
  for (let index = 0; index < lines.length; index += 1) {
    const matched = lines[index].match(ENTRY_START);
    if (!matched || !predicate(matched[1])) continue;
    let end = index + 1;
    while (end < lines.length) {
      if (ENTRY_START.test(lines[end]) || TOP_LEVEL_KEY.test(lines[end])) break;
      end += 1;
    }
    return [index, end];
  }
  return null;
}

function setEntryField(lines, [start, end], field, value) {
  const pattern = new RegExp(`^(\\s*)${field}:\\s*\\S*\\s*$`);
  for (let index = start; index < end; index += 1) {
    const matched = lines[index].match(pattern);
    if (!matched) continue;
    lines[index] = `${matched[1]}${field}: ${value}`;
    return;
  }
  throw new Error(`清单条目缺少 ${field} 字段，无法校正`);
}

// 纯函数：返回校正后的文本；changed 为 false 表示本来就一致。
export function patchManifestText(text, dmgPath) {
  const lines = text.split('\n');
  const range = findEntryRange(lines, (url) => url.toLowerCase().endsWith('.dmg'));
  if (!range) return { text, changed: false };
  if (!existsSync(dmgPath)) {
    throw new Error(`找不到 dmg 文件：${dmgPath}`);
  }
  const body = readFileSync(dmgPath);
  const sha512 = createHash('sha512').update(body).digest('base64');
  const before = lines.join('\n');
  setEntryField(lines, range, 'sha512', sha512);
  setEntryField(lines, range, 'size', String(body.length));
  const patched = lines.join('\n');
  return { text: patched, changed: patched !== before };
}

export function patchMacManifest(manifestPath) {
  const text = readFileSync(manifestPath, 'utf8');
  const matched = text.match(/^\s*-\s+url:\s*(\S+\.dmg)\s*$/m);
  if (!matched) return { changed: false };
  const dmgPath = path.join(path.dirname(manifestPath), matched[1]);
  const result = patchManifestText(text, dmgPath);
  if (result.changed) writeFileSync(manifestPath, result.text);
  return { ...result, dmgPath };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const manifestPath = path.resolve(process.argv[2] ?? path.join('dist', 'latest-mac.yml'));
  try {
    const result = patchMacManifest(manifestPath);
    if (!result.changed) {
      console.log(`dmg 条目无需校正：${manifestPath}`);
    } else {
      console.log(`已校正 dmg 条目：${path.basename(result.dmgPath)}（size/sha512 按最终文件回写）`);
    }
  } catch (error) {
    console.error(`错误：${error.message}`);
    process.exit(1);
  }
}
