import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 版本号以 package.json 为唯一来源：源码与构建产物到 package.json 都只差一级目录。
const packageJsonPath = fileURLToPath(new URL('../package.json', import.meta.url));

export const APP_VERSION = (
  JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version: string }
).version;
