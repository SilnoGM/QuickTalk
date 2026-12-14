import { useEffect, useRef, useState } from 'react';
import type {
  NetworkDiagnosis,
  SetupHostsInput,
  SetupRunResult
} from '../../shared/types';
import { Icon } from './Icons';

export default function NetworkRepairModal({
  onClose,
  onSaved
}: {
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [domain, setDomain] = useState('');
  const [ip, setIp] = useState('');
  const [port, setPort] = useState('');
  const [loading, setLoading] = useState(true);
  const [diagnosing, setDiagnosing] = useState(false);
  const [repairing, setRepairing] = useState(false);
  const [diagnosis, setDiagnosis] = useState<NetworkDiagnosis | null>(null);
  const [hostsResult, setHostsResult] = useState<SetupRunResult | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const initialGatewayUrl = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      const stateResult = await window.quicktalk.getSetupState();
      if (!active) return;
      if (!stateResult.ok) {
        setLoading(false);
        setError(stateResult.error.message);
        return;
      }
      const defaults = stateResult.data.defaults;
      initialGatewayUrl.current = stateResult.data.gatewayUrl;
      setDomain(defaults.domain);
      setIp(defaults.ip);
      setPort(String(defaults.port));
      setLoading(false);
      setDiagnosing(true);
      const diag = await window.quicktalk.diagnoseNetwork({
        domain: defaults.domain,
        ip: defaults.ip,
        port: defaults.port
      });
      if (!active) return;
      setDiagnosing(false);
      if (diag.ok) setDiagnosis(diag.data);
      else setError(diag.error.message);
    })();
    return () => {
      active = false;
    };
  }, []);

  function clearResults() {
    setDiagnosis(null);
    setHostsResult(null);
    setError('');
    setNotice('');
  }

  function readInput(): SetupHostsInput | null {
    const portNumber = Number(port);
    if (
      !domain.trim() ||
      !ip.trim() ||
      !Number.isInteger(portNumber) ||
      portNumber < 1 ||
      portNumber > 65535
    ) {
      setError('请填写有效的域名、NAS IP 和 1-65535 端口');
      return null;
    }
    setError('');
    return { domain: domain.trim(), ip: ip.trim(), port: portNumber };
  }

  async function runDiagnose() {
    const input = readInput();
    if (!input) return;
    setDiagnosing(true);
    setNotice('');
    const result = await window.quicktalk.diagnoseNetwork(input);
    setDiagnosing(false);
    if (result.ok) {
      setDiagnosis(result.data);
    } else {
      setDiagnosis(null);
      setError(result.error.message);
    }
  }

  async function repairHosts() {
    const input = readInput();
    if (!input) return;
    setRepairing(true);
    setNotice('');
    setHostsResult(null);
    setDiagnosis(null);
    const result = await window.quicktalk.runHostsSetup(input);
    if (!result.ok) {
      setRepairing(false);
      setError(result.error.message);
      return;
    }
    setHostsResult(result.data);
    const wroteHosts =
      result.data.exitCode === 0 || result.data.output.includes('hosts 映射正确');
    if (!wroteHosts) {
      setRepairing(false);
      return;
    }

    const saved = await window.quicktalk.saveGateway(input.domain, input.port, input.ip);
    if (!saved.ok) {
      setRepairing(false);
      setError(saved.error.message);
      return;
    }
    const diag = await window.quicktalk.diagnoseNetwork(input);
    setRepairing(false);
    if (diag.ok) setDiagnosis(diag.data);
    setNotice(
      diag.ok && diag.data.ok
        ? 'hosts 已修复并保存，连接正常。'
        : 'hosts 已修复并保存，请查看剩余问题。'
    );
    if (saved.data.gatewayUrl !== initialGatewayUrl.current) {
      initialGatewayUrl.current = saved.data.gatewayUrl;
      onSaved?.();
    }
  }

  return (
    <div
      className="modaloverlay networkoverlay"
      onClick={() => {
        if (!repairing) onClose();
      }}
    >
      <div className="editcard networkcard" onClick={(event) => event.stopPropagation()}>
        <div className="previewhead">
          <b>网络诊断与修复</b>
          <button
            className="previewclose"
            onClick={() => {
              if (!repairing) onClose();
            }}
            disabled={repairing}
            aria-label="关闭"
          >
            ×
          </button>
        </div>
        <div className="editbody">
          {loading ? (
            <div className="setupmsg">正在读取连接配置…</div>
          ) : (
            <>
              <div className="netfieldrow">
                <label className="field">
                  <span>域名</span>
                  <input
                    value={domain}
                    onChange={(event) => {
                      setDomain(event.target.value);
                      clearResults();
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
                      clearResults();
                    }}
                    inputMode="numeric"
                    placeholder="8443"
                  />
                </label>
              </div>
              <label className="field">
                <span>NAS IP</span>
                <input
                  value={ip}
                  onChange={(event) => {
                    setIp(event.target.value);
                    clearResults();
                  }}
                  placeholder="192.168.1.37"
                  inputMode="numeric"
                  spellCheck={false}
                />
              </label>
              <div className="netactions">
                <button
                  className="btn"
                  disabled={diagnosing || repairing}
                  onClick={() => void runDiagnose()}
                >
                  {diagnosing ? '诊断中…' : '重新诊断'}
                </button>
                <button
                  className="btn pri"
                  disabled={diagnosing || repairing}
                  onClick={() => void repairHosts()}
                >
                  {repairing ? '正在修复…' : '修复 DNS / hosts'}
                </button>
              </div>
              {error ? <div className="setupmsg error">{error}</div> : null}
              {notice ? <div className="setupmsg ok">{notice}</div> : null}
              {diagnosis ? (
                <div className="netdiagnosis">
                  <div className={`setupmsg ${diagnosis.ok ? 'ok' : 'error'}`}>
                    {diagnosis.message}
                  </div>
                  <div className="netchecks">
                    {diagnosis.checks.map((check) => (
                      <div
                        key={check.key}
                        className={`netcheck ${check.ok ? 'ok' : 'bad'}`}
                      >
                        <span className="netcheckicon">
                          <Icon name={check.ok ? 'check' : 'close'} />
                        </span>
                        <span className="netchecklabel">{check.label}</span>
                        <span className="netcheckdetail">{check.detail}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
              {hostsResult ? (
                <>
                  <div className={`setupmsg ${hostsResult.ok ? 'ok' : 'error'}`}>
                    {hostsResult.ok
                      ? 'hosts 映射、域名解析和端口检查均通过'
                      : `hosts 修复验证未完全通过${
                          hostsResult.exitCode === null ? '' : `（退出码 ${hostsResult.exitCode}）`
                        }`}
                  </div>
                  {hostsResult.output ? (
                    <pre className="setupoutput">{hostsResult.output}</pre>
                  ) : null}
                </>
              ) : null}
            </>
          )}
        </div>
        <div className="phraseactions">
          <span className="nethint">修复会修改本机 hosts，需要管理员授权</span>
          <button
            className="copybtn"
            onClick={onClose}
            disabled={repairing}
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
