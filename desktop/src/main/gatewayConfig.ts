import { app } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  buildGatewayRecord,
  parseStoredGateway,
  resolveGatewayTarget,
  type GatewayTarget
} from './gatewayConfigCore.js';

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);

let gatewayUrl: string | null = null;
let setupCompleted = false;
let gatewayTarget: GatewayTarget | null = null;

function configPath() {
  return path.join(app.getPath('userData'), 'gateway.json');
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
  gatewayTarget = null;

  const configured = process.env.QT_GATEWAY_URL?.trim();
  if (configured) {
    gatewayUrl = normalizeGatewayUrl(configured);
    setupCompleted = true;
    gatewayTarget = resolveGatewayTarget(gatewayUrl, null);
    return;
  }

  try {
    const raw = await fs.readFile(configPath(), 'utf8');
    const stored = parseStoredGateway(JSON.parse(raw));
    if (!stored) return;
    gatewayUrl = normalizeGatewayUrl(stored.baseUrl);
    setupCompleted = stored.setupCompleted;
    gatewayTarget = resolveGatewayTarget(gatewayUrl, stored);
  } catch {
    // 没有配置文件或内容损坏时进入初始化流程。
  }
}

export function getGatewayUrl(): string | null {
  return gatewayUrl;
}

export function getGatewayTarget(): GatewayTarget | null {
  if (!gatewayUrl) return null;
  return gatewayTarget ?? resolveGatewayTarget(gatewayUrl, null);
}

export function isSetupCompleted(): boolean {
  return Boolean(gatewayUrl) && setupCompleted;
}

async function persistGatewayConfig() {
  if (!gatewayUrl) return;
  const record = buildGatewayRecord(gatewayUrl, setupCompleted, gatewayTarget?.ip);
  await fs.writeFile(configPath(), JSON.stringify(record, null, 2), 'utf8');
}

export async function saveGatewayConfig(
  baseUrl: string,
  options: { ip?: string; keepSetupCompleted?: boolean } = {}
): Promise<void> {
  const normalized = normalizeGatewayUrl(baseUrl);
  const sameOrigin = gatewayUrl === normalized;
  const previousIp = gatewayTarget?.ip ?? null;
  gatewayUrl = normalized;
  if (!options.keepSetupCompleted) setupCompleted = false;
  const ip = options.ip?.trim() || (sameOrigin ? previousIp : null);
  gatewayTarget = resolveGatewayTarget(normalized, { ip: ip ?? undefined });
  await persistGatewayConfig();
}

export async function markSetupCompleted(): Promise<void> {
  if (!gatewayUrl) throw new Error('尚未配置网关地址');
  setupCompleted = true;
  await persistGatewayConfig();
}
