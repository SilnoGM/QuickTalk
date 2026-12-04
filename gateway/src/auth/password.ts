import argon2 from 'argon2';
import { AppError } from '../errors.js';

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export function assertNewPassword(password: string, username: string) {
  if (password.length < 8) {
    throw new AppError(400, 'WEAK_PASSWORD', '新密码至少 8 位');
  }
  if (password === '123456') {
    throw new AppError(400, 'WEAK_PASSWORD', '新密码不能使用初始密码');
  }
  if (password.toLowerCase() === username.toLowerCase()) {
    throw new AppError(400, 'WEAK_PASSWORD', '新密码不能与用户名相同');
  }
}
