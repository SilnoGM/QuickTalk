import { app } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);

type StoredGateway = {
  baseUrl: string;
  setupCompleted?: boolean;
};

let gatewayUrl: string | null = null;
let setupCompleted = false;

function configPath() {
  return path.join(app.getPath('userData'), 'gateway.json');
}

function validateShape(value: unknown): StoredGateway | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl.trim() : '';
  if (!baseUrl) return null;
  return {
    baseUrl,
    setupCompleted: record.setupCompleted === true
  };
}

export function normalizeGatewayUrl(input: string): string {
  const raw = input.trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('网关地址不是合法 URL');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('网关地址不能包含凭据、查询参数或锚点');
  }
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error('网关地址不能包含路径');
  }
  if (url.protocol === 'https:') {
    if (!url.hostname) throw new Error('网关地址缺少主机名');
    return url.origin;
  }
  if (!app.isPackaged && url.protocol === 'http:' && loopbackHosts.has(url.hostname)) {
    return url.origin;
  }
  throw new Error('网关地址必须使用 https');
}

export async function loadGatewayConfig(): Promise<void> {
  gatewayUrl = null;
  setupCompleted = false;

  const configured = process.env.QT_GATEWAY_URL?.trim();
  if (configured) {
    gatewayUrl = normalizeGatewayUrl(configured);
    setupCompleted = true;
    return;
  }

  try {
    const raw = await fs.readFile(configPath(), 'utf8');
    const stored = validateShape(JSON.parse(raw));
    if (!stored) return;
    gatewayUrl = normalizeGatewayUrl(stored.baseUrl);
    setupCompleted = stored.setupCompleted === true;
  } catch {
    // 没有配置文件或内容损坏时进入初始化流程。
  }
}

export function getGatewayUrl(): string | null {
  return gatewayUrl;
}

export function isSetupCompleted(): boolean {
  return Boolean(gatewayUrl) && setupCompleted;
}

export async function saveGatewayConfig(baseUrl: string): Promise<void> {
  gatewayUrl = normalizeGatewayUrl(baseUrl);
  setupCompleted = false;
  await fs.writeFile(
    configPath(),
    JSON.stringify({ baseUrl: gatewayUrl, setupCompleted: false }, null, 2),
    'utf8'
  );
}

export async function markSetupCompleted(): Promise<void> {
  if (!gatewayUrl) throw new Error('尚未配置网关地址');
  setupCompleted = true;
  await fs.writeFile(
    configPath(),
    JSON.stringify({ baseUrl: gatewayUrl, setupCompleted: true }, null, 2),
    'utf8'
  );
}
