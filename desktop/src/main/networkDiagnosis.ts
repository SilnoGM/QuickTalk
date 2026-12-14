export type HostsInspection = {
  expected: boolean;
  mappedIps: string[];
};

export type GatewayErrorKind =
  | 'tls'
  | 'timeout'
  | 'dns'
  | 'connect'
  | 'http'
  | 'skipped'
  | 'unknown';

export type GatewayProbe = {
  ok: boolean;
  status: number | null;
  version?: string;
  errorKind?: GatewayErrorKind;
  detail?: string;
};

export type DiagnosisCategory =
  | 'ok'
  | 'hosts-mismatch'
  | 'dns-mismatch'
  | 'nas-unreachable'
  | 'tls-error'
  | 'gateway-error'
  | 'unknown';

export type DiagnosisCheckKey = 'hosts' | 'dns' | 'tcp' | 'gateway';

export type NetworkDiagnosisCheck = {
  key: DiagnosisCheckKey;
  label: string;
  ok: boolean;
  detail: string;
};

export type NetworkDiagnosis = {
  ok: boolean;
  domain: string;
  expectedIp: string;
  port: number;
  resolvedIps: string[];
  hostsMatched: boolean | null;
  tcpOk: boolean;
  gatewayOk: boolean;
  status: number | null;
  version?: string;
  category: DiagnosisCategory;
  message: string;
  checks: NetworkDiagnosisCheck[];
};

export type DiagnosisSignals = {
  domain: string;
  expectedIp: string;
  port: number;
  hosts: HostsInspection | null;
  resolvedIps: string[];
  dnsError?: string;
  tcpOk: boolean;
  gateway: GatewayProbe;
};

export function inspectHostsContent(
  content: string,
  domain: string,
  expectedIp: string
): HostsInspection {
  const target = domain.trim().toLowerCase();
  const expected = expectedIp.trim();
  const mappedIps: string[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const withoutComment = rawLine.split('#', 1)[0]?.trim() ?? '';
    if (!withoutComment) continue;
    const fields = withoutComment.split(/\s+/);
    if (fields.length < 2) continue;
    const ip = fields[0];
    if (!ip) continue;
    const names = fields.slice(1).map((name) => name.toLowerCase());
    if (!names.includes(target)) continue;
    if (!mappedIps.includes(ip)) mappedIps.push(ip);
  }

  return {
    expected: mappedIps.includes(expected),
    mappedIps
  };
}

export function classifyGatewayFetchError(error: {
  code?: string;
  message?: string;
}): { kind: GatewayErrorKind; detail: string } {
  const code = (error.code ?? '').toUpperCase();
  const message = error.message ?? '';
  const text = `${code} ${message}`.toUpperCase();

  if (/CERT|SELF_SIGNED|ALTNAME|UNABLE_TO_VERIFY|ERR_TLS/.test(text)) {
    return { kind: 'tls', detail: 'TLS 证书校验失败，请确认域名与证书匹配' };
  }
  if (/TIMEOUT|ETIMEDOUT|ABORT/.test(text)) {
    return { kind: 'timeout', detail: '连接超时，请检查 NAS 和局域网' };
  }
  if (/ENOTFOUND|EAI_AGAIN|EAI_NONAME/.test(text)) {
    return { kind: 'dns', detail: '域名解析失败' };
  }
  if (/ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ECONNRESET/.test(text)) {
    return { kind: 'connect', detail: '无法连接网关端口' };
  }
  return { kind: 'unknown', detail: message ? `无法连接网关：${message}` : '无法连接网关' };
}

export function buildNetworkDiagnosis(signals: DiagnosisSignals): NetworkDiagnosis {
  const hostsExpected = signals.hosts?.expected === true;
  const resolvedMatches = signals.resolvedIps.includes(signals.expectedIp);
  const resolvedText = signals.resolvedIps.length > 0 ? signals.resolvedIps.join(', ') : '无结果';

  let hostsDetail = `hosts 缺少 ${signals.domain} 映射`;
  if (signals.hosts === null) {
    hostsDetail = '无法读取 hosts 文件';
  } else if (hostsExpected) {
    hostsDetail = `hosts 已指向 ${signals.expectedIp}`;
  } else if (signals.hosts.mappedIps.length > 0) {
    hostsDetail = `hosts 指向 ${signals.hosts.mappedIps.join(', ')}`;
  }

  let dnsDetail = `解析到 ${resolvedText}`;
  if (!resolvedMatches) {
    if (signals.resolvedIps.length > 0) {
      dnsDetail = `解析到 ${resolvedText}，预期 ${signals.expectedIp}`;
    } else if (signals.dnsError) {
      dnsDetail = `解析失败：${signals.dnsError}`;
    } else {
      dnsDetail = '没有解析结果';
    }
  }

  const tcpDetail = signals.tcpOk
    ? `${signals.expectedIp}:${signals.port} 可连接`
    : `${signals.expectedIp}:${signals.port} 无法连接`;

  const gatewayDetail = signals.gateway.ok
    ? `连接正常${signals.gateway.version ? `（网关 ${signals.gateway.version}）` : ''}`
    : signals.gateway.detail ?? '网关检查失败';

  const checks: NetworkDiagnosisCheck[] = [
    { key: 'hosts', label: 'hosts 映射', ok: hostsExpected, detail: hostsDetail },
    { key: 'dns', label: '域名解析', ok: resolvedMatches, detail: dnsDetail },
    { key: 'tcp', label: '端口连通', ok: signals.tcpOk, detail: tcpDetail },
    { key: 'gateway', label: '网关 HTTPS', ok: signals.gateway.ok, detail: gatewayDetail }
  ];

  let category: DiagnosisCategory;
  let message: string;

  if (!resolvedMatches) {
    if (!hostsExpected) {
      category = 'hosts-mismatch';
      message = `域名解析未指向 NAS 地址 ${signals.expectedIp}（${dnsDetail}）。请点击“修复 DNS / hosts”重新写入映射。`;
    } else {
      category = 'dns-mismatch';
      message = `hosts 已指向 ${signals.expectedIp}，但系统实际解析为 ${resolvedText}。请检查代理、VPN、DoH 或刷新 DNS 缓存后重试。`;
    }
  } else if (!signals.tcpOk) {
    category = 'nas-unreachable';
    message = `域名解析正确（${signals.expectedIp}），但 ${signals.expectedIp}:${signals.port} 无法连接。请确认 NAS 已启动、NAS IP 未变化且端口可达。`;
  } else if (!signals.gateway.ok) {
    if (signals.gateway.errorKind === 'tls') {
      category = 'tls-error';
      message = `端口 ${signals.expectedIp}:${signals.port} 可达，但 HTTPS 证书校验失败：${signals.gateway.detail ?? '未知错误'}。请确认域名与证书匹配、NAS IP 未变化。`;
    } else {
      category = 'gateway-error';
      message = `端口可达，但网关健康检查失败：${signals.gateway.detail ?? '未知错误'}。请确认 NAS 网关已启动、NAS IP 未变化。`;
    }
  } else {
    category = 'ok';
    message = `网络正常，已连接网关${signals.gateway.version ? `（版本 ${signals.gateway.version}）` : ''}。`;
  }

  return {
    ok: category === 'ok',
    domain: signals.domain,
    expectedIp: signals.expectedIp,
    port: signals.port,
    resolvedIps: [...signals.resolvedIps],
    hostsMatched: signals.hosts ? signals.hosts.expected : null,
    tcpOk: signals.tcpOk,
    gatewayOk: signals.gateway.ok,
    status: signals.gateway.status,
    ...(signals.gateway.version ? { version: signals.gateway.version } : {}),
    category,
    message,
    checks
  };
}
