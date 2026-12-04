import * as OpenCC from 'opencc-js';
import { AppError } from '../errors.js';

const toSimplifiedTraditional = OpenCC.Converter({ from: 'cn', to: 't' });
const toTaiwanPhrases = OpenCC.Converter({ from: 'cn', to: 'twp' });

/**
 * 已是繁体的文本跳过二次转换，保留用户手写的品牌词；
 * 简体文本按 s2twp 转换为台湾用词。
 */
export function toTaiwanText(input: string): string {
  try {
    if (toSimplifiedTraditional(input) === input) return input;
    return toTaiwanPhrases(input);
  } catch {
    throw new AppError(500, 'CONVERSION_FAILED', '简繁转换失败');
  }
}

export function normalizeTagName(input: string): { name: string; normalized: string } {
  const name = toTaiwanText(input.trim()).trim();
  if (!name) {
    throw new AppError(400, 'VALIDATION_ERROR', '标签不能为空');
  }
  if (name.length > 20) {
    throw new AppError(400, 'VALIDATION_ERROR', '标签最多 20 个字符');
  }
  return { name, normalized: name.toLocaleLowerCase('zh-Hant') };
}
