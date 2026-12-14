import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGatewayRecord,
  isValidIpv4,
  parseStoredGateway,
  resolveGatewayTarget
} from '../src/main/gatewayConfigCore.ts';

test('parseStoredGateway 兼容旧版仅含 baseUrl/setupCompleted 的配置', () => {
  assert.deepEqual(
    parseStoredGateway({
      baseUrl: 'https://quicktalk.qianshu.ltd:8443',
      setupCompleted: true
    }),
    {
      baseUrl: 'https://quicktalk.qianshu.ltd:8443',
      setupCompleted: true
    }
  );
});

test('parseStoredGateway 保留合法的 domain/ip/port 并忽略非法字段', () => {
  assert.deepEqual(
    parseStoredGateway({
      baseUrl: 'https://quicktalk.qianshu.ltd:8443',
      setupCompleted: true,
      domain: 'quicktalk.qianshu.ltd',
      ip: '192.168.1.37',
      port: 8443
    }),
    {
      baseUrl: 'https://quicktalk.qianshu.ltd:8443',
      setupCompleted: true,
      domain: 'quicktalk.qianshu.ltd',
      ip: '192.168.1.37',
      port: 8443
    }
  );

  const parsed = parseStoredGateway({
    baseUrl: 'https://quicktalk.qianshu.ltd:8443',
    setupCompleted: false,
    ip: '999.1.1.1',
    port: 70000
  });
  assert.deepEqual(parsed, {
    baseUrl: 'https://quicktalk.qianshu.ltd:8443',
    setupCompleted: false
  });
});

test('parseStoredGateway 拒绝无效结构', () => {
  assert.equal(parseStoredGateway(null), null);
  assert.equal(parseStoredGateway({}), null);
  assert.equal(parseStoredGateway({ baseUrl: '   ' }), null);
});

test('resolveGatewayTarget 从旧配置的 URL 推导域名和端口', () => {
  assert.deepEqual(resolveGatewayTarget('https://quicktalk.qianshu.ltd:8443', {}), {
    domain: 'quicktalk.qianshu.ltd',
    ip: null,
    port: 8443
  });
});

test('resolveGatewayTarget 优先使用已保存的字段', () => {
  assert.deepEqual(
    resolveGatewayTarget('https://quicktalk.qianshu.ltd:8443', {
      domain: 'nas.office.local',
      ip: '192.168.1.88',
      port: 9443
    }),
    {
      domain: 'nas.office.local',
      ip: '192.168.1.88',
      port: 9443
    }
  );
});

test('buildGatewayRecord 写入完整连接信息并跳过非法 IP', () => {
  assert.deepEqual(
    buildGatewayRecord('https://quicktalk.qianshu.ltd:8443', true, '192.168.1.37'),
    {
      baseUrl: 'https://quicktalk.qianshu.ltd:8443',
      setupCompleted: true,
      domain: 'quicktalk.qianshu.ltd',
      ip: '192.168.1.37',
      port: 8443
    }
  );

  assert.deepEqual(
    buildGatewayRecord('https://quicktalk.qianshu.ltd:8443', false, 'not-an-ip'),
    {
      baseUrl: 'https://quicktalk.qianshu.ltd:8443',
      setupCompleted: false,
      domain: 'quicktalk.qianshu.ltd',
      port: 8443
    }
  );
});

test('isValidIpv4 校验地址范围', () => {
  assert.equal(isValidIpv4('192.168.1.37'), true);
  assert.equal(isValidIpv4('255.255.255.255'), true);
  assert.equal(isValidIpv4('256.1.1.1'), false);
  assert.equal(isValidIpv4('192.168.1'), false);
  assert.equal(isValidIpv4('quicktalk.qianshu.ltd'), false);
});
