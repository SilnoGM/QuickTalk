import { useEffect, useMemo, useState } from 'react';
import type {
  AccessibilityStatus,
  GatewayTestResult,
  SetupRunResult,
  SetupState
} from '../../shared/types';
import { Icon } from './Icons';
import Mark from './BrandMark';

export default function SetupScreen({
  state,
  onFinished
}: {
  state: SetupState;
  onFinished: () => void;
}) {
  const steps = useMemo(
    () =>
      state.accessibilityRequired
        ? (['dns', 'gateway', 'accessibility'] as const)
        : (['dns', 'gateway'] as const),
    [state.accessibilityRequired]
  );

  const initialStep = state.configured
    ? state.accessibilityRequired
      ? 2
      : 1
    : 0;
  const savedGateway = state.gatewayUrl ? new URL(state.gatewayUrl) : null;
  const [step, setStep] = useState(initialStep);
  const [hostsRunning, setHostsRunning] = useState(false);
  const [hostsResult, setHostsResult] = useState<SetupRunResult | null>(null);
  const [hostsError, setHostsError] = useState('');
  const [domain, setDomain] = useState(savedGateway?.hostname ?? state.defaults.domain);
  const [ip, setIp] = useState(state.defaults.ip);
  const [port, setPort] = useState(savedGateway?.port || String(state.defaults.port));
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<GatewayTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [gatewayError, setGatewayError] = useState('');
  const [accessibility, setAccessibility] = useState<AccessibilityStatus>({
    required: state.accessibilityRequired,
    trusted: state.accessibilityTrusted
  });
  const [accessibilityBusy, setAccessibilityBusy] = useState(false);
  const [completeError, setCompleteError] = useState('');

  const current = steps[step] ?? steps[0];

  useEffect(() => {
    if (current !== 'accessibility' || !accessibility.required || accessibility.trusted) {
      return undefined;
    }
    let active = true;
    const timer = window.setInterval(() => {
      void window.quicktalk.getAccessibilityStatus().then((result) => {
        if (!active || !result.ok) return;
        setAccessibility(result.data);
      });
    }, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [current, accessibility.required, accessibility.trusted]);

  async function runHosts() {
    const portNumber = Number(port);
    if (
      !domain.trim() ||
      !ip.trim() ||
      !Number.isInteger(portNumber) ||
      portNumber < 1 ||
      portNumber > 65535
    ) {
      setHostsError('请填写有效的域名、NAS IP 和 1-65535 端口');
      setHostsResult(null);
      return;
    }
    setHostsRunning(true);
    setHostsError('');
    setHostsResult(null);
    setTestResult(null);
    const result = await window.quicktalk.runHostsSetup({
      domain: domain.trim(),
      ip: ip.trim(),
      port: portNumber
    });
    setHostsRunning(false);
    if (!result.ok) {
      setHostsError(result.error.message);
      return;
    }
    setHostsResult(result.data);
  }

  async function testGateway() {
    const portNumber = Number(port);
    if (!domain.trim() || !Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      setGatewayError('请返回第 1 步填写有效的域名和端口');
      setTestResult(null);
      return;
    }
    setTesting(true);
    setGatewayError('');
    setTestResult(null);
    const result = await window.quicktalk.testGateway(domain.trim(), portNumber);
    setTesting(false);
    if (!result.ok) {
      setGatewayError(result.error.message);
      return;
    }
    setTestResult(result.data);
  }

  async function saveAndContinue() {
    const portNumber = Number(port);
    if (!testResult?.ok) {
      setGatewayError('请先测试连接；失败时请返回第 1 步修改域名、IP 或端口');
      return;
    }
    setSaving(true);
    setGatewayError('');
    const result = await window.quicktalk.saveGateway(domain.trim(), portNumber);
    setSaving(false);
    if (!result.ok) {
      setGatewayError(result.error.message);
      return;
    }
    if (state.accessibilityRequired) {
      setStep(2);
      return;
    }
    await finishSetup();
  }

  async function requestAccessibility() {
    setAccessibilityBusy(true);
    setCompleteError('');
    const result = await window.quicktalk.requestAccessibility();
    setAccessibilityBusy(false);
    if (result.ok) setAccessibility(result.data);
  }

  async function refreshAccessibility() {
    setAccessibilityBusy(true);
    setCompleteError('');
    const result = await window.quicktalk.getAccessibilityStatus();
    setAccessibilityBusy(false);
    if (result.ok) setAccessibility(result.data);
  }

  async function finishSetup() {
    setCompleteError('');
    const result = await window.quicktalk.completeSetup();
    if (!result.ok) {
      setCompleteError(result.error.message);
      const status = await window.quicktalk.getAccessibilityStatus();
      if (status.ok) setAccessibility(status.data);
      return;
    }
    onFinished();
  }

  const canNext =
    current === 'dns'
      ? Boolean(hostsResult?.ok)
      : current === 'gateway'
        ? Boolean(testResult?.ok)
        : accessibility.required
          ? accessibility.trusted
          : true;

  return (
    <div className="setup">
      <header className="titlebar setuphead">
        <div className="brand">
          <Mark />
          <span>QuickTalk-千树聊单助手</span>
        </div>
        <span className="wspacer" />
        <span className="setupstep">
          第 {step + 1} / {steps.length} 步
        </span>
        <button className="wbtn" title="关闭" onClick={() => window.close()}>
          <Icon name="close" />
        </button>
      </header>

      <div className="setupbody">
        <div className="setupprogress" aria-hidden="true">
          {steps.map((item, index) => (
            <i key={item} className={index === step ? 'on' : index < step ? 'done' : ''} />
          ))}
        </div>

        {current === 'dns' ? (
          <section className="setupcard">
            <h2>配置域名解析</h2>
            <p>
              QuickTalk 通过局域网域名连接 NAS。这一步会修改本机 hosts，并验证域名解析和端口连通性。
              需要管理员授权，脚本会自动备份原 hosts。
            </p>
            <div className="setupfields">
              <label className="field">
                <span>域名</span>
                <input
                  value={domain}
                  onChange={(event) => {
                    setDomain(event.target.value);
                    setHostsResult(null);
                    setTestResult(null);
                    setHostsError('');
                    setGatewayError('');
                  }}
                  placeholder="quicktalk.qianshu.ltd"
                  spellCheck={false}
                />
              </label>
              <label className="field">
                <span>端口</span>
                <input
                  value={port}
                  onChange={(event) => {
                    setPort(event.target.value);
                    setHostsResult(null);
                    setTestResult(null);
                    setHostsError('');
                    setGatewayError('');
                  }}
                  inputMode="numeric"
                  placeholder="8443"
                />
              </label>
              <label className="field">
                <span>NAS IP</span>
                <input
                  value={ip}
                  onChange={(event) => {
                    setIp(event.target.value);
                    setHostsResult(null);
                    setTestResult(null);
                    setHostsError('');
                    setGatewayError('');
                  }}
                  placeholder="192.168.1.37"
                  inputMode="numeric"
                  spellCheck={false}
                />
              </label>
            </div>
            <button className="btn pri setupmainbtn" disabled={hostsRunning} onClick={() => void runHosts()}>
              {hostsRunning ? '正在执行并检测…' : '执行并检测'}
            </button>
            {hostsError ? <div className="setupmsg error">{hostsError}</div> : null}
            {hostsResult ? (
              <>
                <div className={`setupmsg ${hostsResult.ok ? 'ok' : 'error'}`}>
                  {hostsResult.ok
                    ? 'hosts 映射、域名解析和端口检查均通过'
                    : `验证失败${hostsResult.exitCode === null ? '' : `（退出码 ${hostsResult.exitCode}）`}`}
                </div>
                {hostsResult.output ? <pre className="setupoutput">{hostsResult.output}</pre> : null}
              </>
            ) : null}
          </section>
        ) : null}

        {current === 'gateway' ? (
          <section className="setupcard">
            <h2>NAS 连接信息</h2>
            <p>
              以下信息来自第 1 步。请确认无误后测试连接；如果连接失败，请返回第 1 步修改域名、IP 或端口，
              重新执行并检测。
            </p>
            <div className="setupinfo">
              <div><span>域名</span><b>{domain}</b></div>
              <div><span>NAS IP</span><b>{ip}</b></div>
              <div><span>端口</span><b>{port}</b></div>
              <div><span>访问地址</span><b>https://{domain}:{port}</b></div>
            </div>
            <button className="btn setupmainbtn" disabled={testing} onClick={() => void testGateway()}>
              {testing ? '正在测试连接…' : '测试连接'}
            </button>
            {gatewayError ? <div className="setupmsg error">{gatewayError}</div> : null}
            {testResult ? (
              <div className={`setupmsg ${testResult.ok ? 'ok' : 'error'}`}>{testResult.message}</div>
            ) : null}
            {testResult && !testResult.ok ? (
              <div className="setupmsg warn">
                连接失败，请返回第 1 步修改域名、IP 或端口后重新执行并检测。
              </div>
            ) : null}
          </section>
        ) : null}

        {current === 'accessibility' ? (
          <section className="setupcard">
            <h2>授予辅助功能权限</h2>
            <p>
              QuickTalk 需要辅助功能权限来恢复上一个聊天窗口并发送粘贴快捷键。权限仅用于取用素材/话术，
              不会记录键盘内容。
            </p>
            <div className={`setupstatus ${accessibility.trusted ? 'ok' : 'warn'}`}>
              <span className="setupstatusicon">
                {accessibility.trusted ? <Icon name="check" /> : <Icon name="close" />}
              </span>
              <div>
                <b>{accessibility.trusted ? '已授权' : '尚未授权'}</b>
                <span>
                  {accessibility.trusted
                    ? '取用后可以自动粘贴到聊天窗口'
                    : '未授权时取用只会复制，不会自动粘贴'}
                </span>
              </div>
            </div>
            {!accessibility.trusted ? (
              <div className="setupactions">
                <button className="btn pri" disabled={accessibilityBusy} onClick={() => void requestAccessibility()}>
                  {accessibilityBusy ? '正在请求…' : '去授权'}
                </button>
                <button className="btn" onClick={() => void window.quicktalk.openAccessibilitySettings()}>
                  打开系统设置
                </button>
                <button className="btn" disabled={accessibilityBusy} onClick={() => void refreshAccessibility()}>
                  重新检查
                </button>
              </div>
            ) : null}
            {!accessibility.trusted ? (
              <p className="setuphint">
                在“系统设置 → 隐私与安全性 → 辅助功能”中勾选 QuickTalk。若已勾选仍显示未授权，请重启应用后重试。
              </p>
            ) : null}
            {!accessibility.trusted ? (
              <button className="textbtn setuprestart" onClick={() => void window.quicktalk.relaunchApp()}>
                重启应用
              </button>
            ) : null}
            {completeError ? <div className="setupmsg error">{completeError}</div> : null}
          </section>
        ) : null}
      </div>

      <footer className="setupfoot">
        <button
          className="btn"
          disabled={step === 0 || saving}
          onClick={() => {
            setGatewayError('');
            setCompleteError('');
            setStep((value) => Math.max(0, value - 1));
          }}
        >
          上一步
        </button>
        <button
          className="btn pri"
          disabled={!canNext || saving || hostsRunning || testing}
          onClick={() => {
            if (current === 'gateway') void saveAndContinue();
            else if (current === 'accessibility') void finishSetup();
            else setStep((value) => value + 1);
          }}
        >
          {current === 'accessibility' ? '完成' : '下一步'}
        </button>
      </footer>
    </div>
  );
}
