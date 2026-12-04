import path from 'node:path';
import { AppError } from '../errors.js';

export function safeEntryName(input: string): string {
  if (
    !input ||
    input.length > 180 ||
    input.startsWith('.') ||
    input.includes('\\') ||
    input !== path.basename(input) ||
    /[\u0000-\u001f\u007f]/.test(input)
  ) {
    throw new AppError(400, 'INVALID_FILENAME', '名称不合法');
  }
  return input;
}
