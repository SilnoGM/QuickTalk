export type StoredGatewayRecord = {
  baseUrl: string;
  setupCompleted: boolean;
  domain?: string;
  ip?: string;
  port?: number;
};

export type GatewayTarget = {
  domain: string;
  ip: string | null;
  port: number;
};

export function isValidIpv4(value: string): boolean {
  if (!/^([0-9]{1,3}\.){3}[0-9]{1,3}$/.test(value)) return false;
  return value.split('.').every((part) => Number(part) <= 255);
}

export function parseStoredGateway(value: unknown): StoredGatewayRecord | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl.trim() : '';
  if (!baseUrl) return null;

  const result: StoredGatewayRecord = {
    baseUrl,
    setupCompleted: record.setupCompleted === true
  };
  if (typeof record.domain === 'string' && record.domain.trim()) {
    result.domain = record.domain.trim();
  }
  const ip = typeof record.ip === 'string' ? record.ip.trim() : '';
  if (ip && isValidIpv4(ip)) result.ip = ip;
  if (
    typeof record.port === 'number' &&
    Number.isInteger(record.port) &&
    record.port >= 1 &&
    record.port <= 65535
  ) {
    result.port = record.port;
  }
  return result;
}

export function resolveGatewayTarget(
  baseUrl: string,
  stored?: Pick<StoredGatewayRecord, 'domain' | 'ip' | 'port'> | null
): GatewayTarget {
  const url = new URL(baseUrl);
  const storedDomain = stored?.domain?.trim();
  const storedIp = stored?.ip?.trim();
  const storedPort = stored?.port;
  const portFromUrl = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  return {
    domain: storedDomain || url.hostname,
    ip: storedIp && isValidIpv4(storedIp) ? storedIp : null,
    port:
      typeof storedPort === 'number' &&
      Number.isInteger(storedPort) &&
      storedPort >= 1 &&
      storedPort <= 65535
        ? storedPort
        : portFromUrl
  };
}

export function buildGatewayRecord(
  baseUrl: string,
  setupCompleted: boolean,
  ip?: string | null
): StoredGatewayRecord {
  const url = new URL(baseUrl);
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  const record: StoredGatewayRecord = {
    baseUrl,
    setupCompleted,
    domain: url.hostname,
    port
  };
  const trimmedIp = ip?.trim();
  if (trimmedIp && isValidIpv4(trimmedIp)) record.ip = trimmedIp;
  return record;
}
