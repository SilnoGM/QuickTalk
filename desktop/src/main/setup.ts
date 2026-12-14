import { app, ipcMain, shell, systemPreferences } from 'electron';
import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { promises as fs } from 'node:fs';
import { Socket } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  getGatewayTarget,
  getGatewayUrl,
  isSetupCompleted,
  markSetupCompleted,
  normalizeGatewayUrl,
  saveGatewayConfig
} from './gatewayConfig.js';
import { isValidIpv4 } from './gatewayConfigCore.js';
import {
  buildNetworkDiagnosis,
  classifyGatewayFetchError,
  inspectHostsContent,
  type GatewayProbe,
  type HostsInspection
} from './networkDiagnosis.js';
import { resetSessionForGatewayChange } from './api.js';
import { checkForUpdates } from './updater.js';
import type {
  GatewayTestResult,
  NetworkDiagnosis,
  SetupDefaults,
  SetupHostsInput,
  SetupRunResult,
  SetupState
} from '../shared/types.js';

const runFile = promisify(execFile);

export const SETUP_DEFAULTS = {
  domain: 'quicktalk.qianshu.ltd',
  ip: '192.168.1.37',
  port: 8443
} as const;

function ok<T>(data: T) {
  return { ok: true as const, data };
}

function fail(message: string) {
  return { ok: false as const, error: { code: 'SETUP_ERROR', message } };
}

function scriptPath() {
  const root = app.isPackaged
    ? path.join(process.resourcesPath, 'deploy')
    : path.resolve(app.getAppPath(), '..', 'deploy');
  return process.platform === 'win32'
    ? path.join(root, 'windows', 'setup-hosts.ps1')
    : path.join(root, 'macos', 'setup-hosts.sh');
}

function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function psQuote(value: string) {
  return value.replace(/'/g, "''");
}

async function readRunResult(file: string): Promise<SetupRunResult | null> {
  try {
    // 去掉 UTF-8 BOM：Windows 侧用 .NET 写 UTF-8 时可能带 BOM。
    const text = (await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '');
    const match = [...text.matchAll(/QT_EXIT:(\d+)/g)].pop();
    const exitCode = match ? Number(match[1]) : null;
    const output = text.replace(/\r?\n?QT_EXIT:\d+\s*$/g, '').trim();
    return { ok: exitCode === 0, exitCode, output };
  } catch {
    return null;
  }
}

function validateHostsInput(input: SetupHostsInput) {
  const domain = String(input?.domain ?? '').trim();
  const ip = String(input?.ip ?? '').trim();
  const port = Number(input?.port);
  if (!/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(domain)) {
    throw new Error('域名格式不正确');
  }
  if (!/^([0-9]{1,3}\.){3}[0-9]{1,3}$/.test(ip)) {
    throw new Error('NAS IP 格式不正确');
  }
  if (ip.split('.').some((part) => Number(part) > 255)) {
    throw new Error('NAS IP 格式不正确');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('端口必须在 1-65535 之间');
  }
  return { domain, ip, port };
}

async function runMacHostsSetup(script: string, input: SetupHostsInput): Promise<SetupRunResult> {
  const stamp = `${process.pid}-${Date.now()}`;
  const wrapper = path.join(app.getPath('temp'), `quicktalk-hosts-${stamp}.sh`);
  const resultFile = path.join(app.getPath('temp'), `quicktalk-hosts-${stamp}.log`);
  const staged = path.join(app.getPath('temp'), `quicktalk-setup-hosts-${stamp}.sh`);
  // 提权子进程可能因为 macOS TCC 无法读取用户目录（如 ~/Documents）下的脚本，
  // 先复制到临时目录再执行。
  await fs.copyFile(script, staged);
  await fs.chmod(staged, 0o700);
  const command = [
    '/bin/bash',
    shellQuote(staged),
    '--install',
    '--non-interactive',
    '--strict',
    '--domain',
    shellQuote(input.domain),
    '--ip',
    shellQuote(input.ip),
    '--port',
    String(input.port)
  ].join(' ');

  await fs.writeFile(
    wrapper,
    `#!/bin/bash\n${command} > ${shellQuote(resultFile)} 2>&1\ncode=$?\nprintf '\\nQT_EXIT:%s\\n' "$code" >> ${shellQuote(resultFile)}\nexit 0\n`,
    { mode: 0o700 }
  );

  const appleScript = `do shell script "/bin/bash " & quoted form of ${JSON.stringify(wrapper)} with administrator privileges`;
  try {
    await runFile('osascript', ['-e', appleScript], { timeout: 120_000, maxBuffer: 2 * 1024 * 1024 });
    const result = await readRunResult(resultFile);
    return result ?? { ok: false, exitCode: null, output: '未读取到 hosts 脚本的执行结果' };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const result = await readRunResult(resultFile);
    if (result) return { ...result, ok: false, output: result.output || detail };
    return {
      ok: false,
      exitCode: null,
      output: /user cancel/i.test(detail) ? '已取消管理员授权' : `执行 hosts 脚本失败：${detail}`
    };
  } finally {
    await Promise.all([
      fs.rm(wrapper, { force: true }).catch(() => undefined),
      fs.rm(resultFile, { force: true }).catch(() => undefined),
      fs.rm(staged, { force: true }).catch(() => undefined)
    ]);
  }
}

async function runWindowsHostsSetup(script: string, input: SetupHostsInput): Promise<SetupRunResult> {
  const stamp = `${process.pid}-${Date.now()}`;
  const wrapper = path.join(app.getPath('temp'), `quicktalk-hosts-${stamp}.ps1`);
  const resultFile = path.join(app.getPath('temp'), `quicktalk-hosts-${stamp}.log`);
  const staged = path.join(app.getPath('temp'), `quicktalk-setup-hosts-${stamp}.ps1`);
  // Windows PowerShell 5.1 读取无 BOM 的 .ps1 时按系统 ANSI 代码页解码，
  // 安装路径含中文会被读成乱码导致“无法将 ... 项识别为 cmdlet”。
  // 这里把脚本复制到纯 ASCII 的临时目录执行，同时包装脚本自身写成带 BOM 的 UTF-8。
  await fs.copyFile(script, staged);

  // 用 *>&1 汇总所有输出流（含 Write-Host 的信息流）后以 UTF-8 落盘，
  // 避免重定向默认写 UTF-16LE、Node 按 utf8 读取出现乱码或匹配不到 QT_EXIT。
  const body = [
    `$ErrorActionPreference = 'Continue'`,
    `$code = 1`,
    `$out = ''`,
    `try {`,
    `  $out = & '${psQuote(staged)}' -Domain '${psQuote(input.domain)}' -Address '${psQuote(input.ip)}' -Port ${input.port} -NonInteractive -Strict *>&1 | Out-String -Width 4096`,
    `  if ($null -ne $LASTEXITCODE) { $code = $LASTEXITCODE }`,
    `} catch {`,
    `  $out = $out + ($_ | Out-String -Width 4096)`,
    `  $code = 1`,
    `}`,
    `$utf8 = New-Object System.Text.UTF8Encoding($false)`,
    `[System.IO.File]::WriteAllText('${psQuote(resultFile)}', $out + "\`r\`nQT_EXIT:$code\`r\`n", $utf8)`,
    `exit 0`
  ].join('\r\n');
  await fs.writeFile(wrapper, `\uFEFF${body}`, 'utf8');

  const launcher = [
    `$p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -PassThru -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','${psQuote(wrapper)}')`,
    `if (-not $p) { exit 1 }`,
    `exit $p.ExitCode`
  ].join('; ');

  try {
    await runFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', launcher],
      { timeout: 120_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true }
    );
    const result = await readRunResult(resultFile);
    return result ?? { ok: false, exitCode: null, output: '未读取到 hosts 脚本的执行结果' };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const result = await readRunResult(resultFile);
    if (result) return { ...result, ok: false, output: result.output || detail };
    return { ok: false, exitCode: null, output: `执行 hosts 脚本失败：${detail}` };
  } finally {
    await Promise.all([
      fs.rm(wrapper, { force: true }).catch(() => undefined),
      fs.rm(resultFile, { force: true }).catch(() => undefined),
      fs.rm(staged, { force: true }).catch(() => undefined)
    ]);
  }
}

async function runHostsSetup(input: SetupHostsInput): Promise<SetupRunResult> {
  const values = validateHostsInput(input);
  const script = scriptPath();
  try {
    await fs.access(script);
  } catch {
    return { ok: false, exitCode: null, output: `未找到 hosts 脚本：${script}` };
  }
  if (process.platform === 'darwin') return runMacHostsSetup(script, values);
  if (process.platform === 'win32') return runWindowsHostsSetup(script, values);
  return { ok: false, exitCode: null, output: '当前平台不支持自动配置 hosts' };
}

function accessibilityRequired() {
  return process.platform === 'darwin';
}

function accessibilityTrusted() {
  if (!accessibilityRequired()) return true;
  return systemPreferences.isTrustedAccessibilityClient(false);
}

function currentSetupDefaults(): SetupDefaults {
  const target = getGatewayTarget();
  if (target) {
    return {
      domain: target.domain,
      ip: target.ip ?? SETUP_DEFAULTS.ip,
      port: target.port
    };
  }
  return {
    domain: SETUP_DEFAULTS.domain,
    ip: SETUP_DEFAULTS.ip,
    port: SETUP_DEFAULTS.port
  };
}

export function setupState(): SetupState {
  const gatewayUrl = getGatewayUrl();
  return {
    configured: Boolean(gatewayUrl),
    setupCompleted: isSetupCompleted(),
    gatewayUrl,
    platform: process.platform,
    accessibilityRequired: accessibilityRequired(),
    accessibilityTrusted: accessibilityTrusted(),
    defaults: currentSetupDefaults()
  };
}

function parseTarget(address: string, port: number) {
  const host = address.trim();
  if (!host || /[\s/\\]/.test(host)) throw new Error('访问地址格式不正确');
  if (!/^[A-Za-z0-9.-]+$/.test(host) && !/^[0-9a-fA-F:]+$/.test(host)) {
    throw new Error('访问地址只支持域名或 IP');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('端口必须在 1-65535 之间');
  }
  return normalizeGatewayUrl(`https://${host}:${port}`);
}

function hostsFilePath() {
  if (process.platform === 'win32') {
    return path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts');
  }
  return '/etc/hosts';
}

async function inspectHosts(domain: string, ip: string): Promise<HostsInspection | null> {
  try {
    const content = await fs.readFile(hostsFilePath(), 'utf8');
    return inspectHostsContent(content, domain, ip);
  } catch {
    return null;
  }
}

async function resolveHostIps(domain: string): Promise<{ ips: string[]; error?: string }> {
  try {
    const results = await lookup(domain, { all: true, verbatim: true });
    const ips = [...new Set(results.map((item) => item.address))];
    return { ips };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    return {
      ips: [],
      error: code ?? (error instanceof Error ? error.message : 'DNS 解析失败')
    };
  }
}

function testTcpPort(host: string, port: number, timeoutMs = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new Socket();
    let settled = false;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

async function probeGateway(domain: string, port: number): Promise<GatewayProbe> {
  try {
    const baseUrl = parseTarget(domain, port);
    const response = await fetch(new URL('/health', baseUrl), {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(6_000)
    });
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        errorKind: 'http',
        detail: `网关返回 HTTP ${response.status}`
      };
    }
    let version: string | undefined;
    try {
      const body = (await response.json()) as { version?: unknown };
      if (typeof body?.version === 'string' && body.version) version = body.version;
    } catch {
      // /health 非 JSON 时仍按 HTTP 成功处理。
    }
    return {
      ok: true,
      status: response.status,
      ...(version ? { version } : {})
    };
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } })?.cause;
    const code = cause?.code ?? (error as { code?: string })?.code ?? '';
    const message = error instanceof Error ? error.message : String(error);
    const classified = classifyGatewayFetchError({
      code,
      message: cause?.message ? `${message} ${cause.message}` : message
    });
    return {
      ok: false,
      status: null,
      errorKind: classified.kind,
      detail: classified.detail
    };
  }
}

async function diagnoseNetwork(input?: SetupHostsInput): Promise<NetworkDiagnosis> {
  const fallback = input ? null : currentSetupDefaults();
  const values = validateHostsInput(
    input ?? {
      domain: fallback?.domain ?? SETUP_DEFAULTS.domain,
      ip: fallback?.ip ?? SETUP_DEFAULTS.ip,
      port: fallback?.port ?? SETUP_DEFAULTS.port
    }
  );
  const [hosts, dns, tcpOk] = await Promise.all([
    inspectHosts(values.domain, values.ip),
    resolveHostIps(values.domain),
    testTcpPort(values.ip, values.port)
  ]);

  const resolvedMatches = dns.ips.includes(values.ip);
  let gateway: GatewayProbe;
  if (!resolvedMatches) {
    gateway = {
      ok: false,
      status: null,
      errorKind: 'skipped',
      detail: '域名解析异常，未执行网关检查'
    };
  } else if (!tcpOk) {
    gateway = {
      ok: false,
      status: null,
      errorKind: 'skipped',
      detail: '端口无法连接，未执行网关检查'
    };
  } else {
    gateway = await probeGateway(values.domain, values.port);
  }

  return buildNetworkDiagnosis({
    domain: values.domain,
    expectedIp: values.ip,
    port: values.port,
    hosts,
    resolvedIps: dns.ips,
    dnsError: dns.error,
    tcpOk,
    gateway
  });
}

async function testGateway(address: string, port: number): Promise<GatewayTestResult> {
  let baseUrl: string;
  try {
    baseUrl = parseTarget(address, port);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '地址不合法' };
  }

  try {
    const response = await fetch(new URL('/health', baseUrl), {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(8_000)
    });
    if (!response.ok) {
      return { ok: false, status: response.status, message: `网关返回 HTTP ${response.status}` };
    }
    return { ok: true, status: response.status, message: '连接正常，证书校验通过' };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const code =
      (error as { cause?: { code?: string } })?.cause?.code ??
      (error as { code?: string })?.code ??
      '';
    if (/CERT|SELF_SIGNED|ALTNAME|UNABLE_TO_VERIFY/i.test(`${code} ${detail}`)) {
      return { ok: false, message: 'TLS 证书校验失败，请确认使用与证书匹配的域名' };
    }
    if (/TIMEOUT|ABORT/i.test(`${code} ${detail}`)) {
      return { ok: false, message: '连接超时，请检查 NAS、端口和局域网' };
    }
    return { ok: false, message: `无法连接网关：${detail}` };
  }
}

export function registerSetupIpc() {
  ipcMain.handle('setup:get-state', async () => ok(setupState()));

  ipcMain.handle('setup:run-hosts', async (_event, input: SetupHostsInput) => {
    try {
      return ok(await runHostsSetup(input));
    } catch (error) {
      return fail(error instanceof Error ? error.message : '执行 hosts 脚本失败');
    }
  });

  ipcMain.handle('setup:test-gateway', async (_event, address: string, port: number) => {
    return ok(await testGateway(address, port));
  });

  ipcMain.handle('setup:diagnose', async (_event, input?: SetupHostsInput) => {
    try {
      return ok(await diagnoseNetwork(input));
    } catch (error) {
      return fail(error instanceof Error ? error.message : '网络诊断失败');
    }
  });

  ipcMain.handle(
    'setup:save-gateway',
    async (_event, address: string, port: number, ip?: string) => {
      try {
        const baseUrl = parseTarget(address, port);
        let normalizedIp: string | undefined;
        if (ip !== undefined) {
          const value = String(ip).trim();
          if (!isValidIpv4(value)) throw new Error('NAS IP 格式不正确');
          normalizedIp = value;
        }
        const previousUrl = getGatewayUrl();
        const sameGateway = previousUrl === baseUrl;
        await saveGatewayConfig(baseUrl, {
          ip: normalizedIp,
          // 已完成初始化的机器只修复/更换连接地址，不应退回首次初始化向导。
          keepSetupCompleted: isSetupCompleted()
        });
        if (!sameGateway) await resetSessionForGatewayChange();
        return ok(setupState());
      } catch (error) {
        return fail(error instanceof Error ? error.message : '保存网关地址失败');
      }
    }
  );

  ipcMain.handle('setup:complete', async () => {
    try {
      if (!getGatewayUrl()) return fail('尚未配置网关地址');
      if (accessibilityRequired() && !accessibilityTrusted()) {
        return fail('请先授予辅助功能权限');
      }
      await markSetupCompleted();
      // 首次初始化完成后再触发一次检查：此前没有网关地址，自动检查会跳过。
      void checkForUpdates(false);
      return ok(setupState());
    } catch (error) {
      return fail(error instanceof Error ? error.message : '完成初始化失败');
    }
  });

  ipcMain.handle('setup:accessibility-status', async () => {
    return ok({
      required: accessibilityRequired(),
      trusted: accessibilityTrusted()
    });
  });

  ipcMain.handle('setup:accessibility-request', async () => {
    if (accessibilityRequired()) systemPreferences.isTrustedAccessibilityClient(true);
    return ok({
      required: accessibilityRequired(),
      trusted: accessibilityTrusted()
    });
  });

  ipcMain.handle('setup:open-accessibility-settings', async () => {
    try {
      if (process.platform === 'darwin') {
        await shell.openExternal(
          'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
        );
      }
      return ok(true);
    } catch (error) {
      return fail(error instanceof Error ? error.message : '打开系统设置失败');
    }
  });

  ipcMain.handle('setup:relaunch', async () => {
    app.relaunch();
    app.exit(0);
    return ok(true);
  });
}
