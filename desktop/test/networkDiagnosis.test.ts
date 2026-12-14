import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNetworkDiagnosis,
  classifyGatewayFetchError,
  inspectHostsContent
} from '../src/main/networkDiagnosis.ts';

test('inspectHostsContent 识别有效映射并忽略注释', () => {
  const content = [
    '127.0.0.1 localhost',
    '# 192.168.1.99 quicktalk.qianshu.ltd',
    '192.168.1.37\tquicktalk.qianshu.ltd # office nas'
  ].join('\n');
  assert.deepEqual(inspectHostsContent(content, 'QUICKTALK.qianshu.ltd', '192.168.1.37'), {
    expected: true,
    mappedIps: ['192.168.1.37']
  });
});

test('inspectHostsContent 识别指向错误 IP 的映射', () => {
  const content = '10.0.0.8 quicktalk.qianshu.ltd\n192.168.1.37 other.local\n';
  assert.deepEqual(inspectHostsContent(content, 'quicktalk.qianshu.ltd', '192.168.1.37'), {
    expected: false,
    mappedIps: ['10.0.0.8']
  });
});

test('inspectHostsContent 兼容一行多个域名和重复 IP', () => {
  const content = '192.168.1.37 quicktalk.qianshu.ltd nas.local\n10.0.0.8 quicktalk.qianshu.ltd\n';
  assert.deepEqual(inspectHostsContent(content, 'quicktalk.qianshu.ltd', '192.168.1.37'), {
    expected: true,
    mappedIps: ['192.168.1.37', '10.0.0.8']
  });
});

function baseSignals() {
  return {
    domain: 'quicktalk.qianshu.ltd',
    expectedIp: '192.168.1.37',
    port: 8443,
    hosts: { expected: true, mappedIps: ['192.168.1.37'] },
    resolvedIps: ['192.168.1.37'],
    tcpOk: true,
    gateway: { ok: true, status: 200, version: '2.2.0' }
  };
}

test('buildNetworkDiagnosis 全部正常返回 ok', () => {
  const result = buildNetworkDiagnosis(baseSignals());
  assert.equal(result.ok, true);
  assert.equal(result.category, 'ok');
  assert.equal(result.version, '2.2.0');
  assert.equal(result.checks.length, 4);
  assert.ok(result.checks.every((check) => check.ok));
});

test('buildNetworkDiagnosis hosts 缺失或指向错误时归类 hosts-mismatch', () => {
  const result = buildNetworkDiagnosis({
    ...baseSignals(),
    hosts: { expected: false, mappedIps: [] },
    resolvedIps: [],
    dnsError: 'ENOTFOUND',
    tcpOk: false,
    gateway: { ok: false, status: null, errorKind: 'skipped', detail: '域名解析异常，未执行网关检查' }
  });
  assert.equal(result.ok, false);
  assert.equal(result.category, 'hosts-mismatch');
  assert.equal(result.hostsMatched, false);
  assert.match(result.message, /192\.168\.1\.37/);
});

test('buildNetworkDiagnosis hosts 正确但实际解析错误时归类 dns-mismatch', () => {
  const result = buildNetworkDiagnosis({
    ...baseSignals(),
    resolvedIps: ['127.0.0.1'],
    tcpOk: false,
    gateway: { ok: false, status: null, errorKind: 'skipped' }
  });
  assert.equal(result.category, 'dns-mismatch');
  assert.match(result.message, /127\.0\.0\.1/);
});

test('buildNetworkDiagnosis 解析正确但端口不通时归类 nas-unreachable', () => {
  const result = buildNetworkDiagnosis({
    ...baseSignals(),
    tcpOk: false,
    gateway: { ok: false, status: null, errorKind: 'skipped' }
  });
  assert.equal(result.category, 'nas-unreachable');
  assert.match(result.message, /192\.168\.1\.37:8443/);
});

test('buildNetworkDiagnosis 区分 TLS 与网关 HTTP 错误', () => {
  const tls = buildNetworkDiagnosis({
    ...baseSignals(),
    gateway: { ok: false, status: null, errorKind: 'tls', detail: 'TLS 证书校验失败' }
  });
  assert.equal(tls.category, 'tls-error');

  const gateway = buildNetworkDiagnosis({
    ...baseSignals(),
    gateway: { ok: false, status: 502, errorKind: 'http', detail: '网关返回 HTTP 502' }
  });
  assert.equal(gateway.category, 'gateway-error');
});

test('classifyGatewayFetchError 归类证书、超时和连接错误', () => {
  assert.equal(
    classifyGatewayFetchError({ code: 'ERR_TLS_CERT_ALTNAME_INVALID', message: 'altname' }).kind,
    'tls'
  );
  assert.equal(
    classifyGatewayFetchError({ code: 'UND_ERR_CONNECT_TIMEOUT', message: 'timeout' }).kind,
    'timeout'
  );
  assert.equal(classifyGatewayFetchError({ code: 'ECONNREFUSED', message: 'refused' }).kind, 'connect');
});
