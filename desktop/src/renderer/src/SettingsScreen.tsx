import { useEffect, useState } from 'react';
import type { AppPreferences, PreferenceKey, SessionView, UpdateState } from '../../shared/types';
import { Icon } from './Icons';
import { ONBOARDING_STEP_COUNT } from './Onboarding';
import NetworkRepairModal from './NetworkRepairModal';

export default function SettingsScreen({
  session,
  onClose,
  onSession,
  onLogout,
  onShowGuide,
  onGatewayChanged
}: {
  session: SessionView;
  onClose: () => void;
  onSession: (session: SessionView) => void;
  onLogout: () => void;
  onShowGuide: () => void;
  onGatewayChanged: () => void;
}) {
  const [launchAtLogin, setLaunchAtLogin] = useState(false);
  const [showBall, setShowBall] = useState(true);
  const [showTray, setShowTray] = useState(true);
  const [autoPaste, setAutoPaste] = useState(true);
  const [clickOutsideClose, setClickOutsideClose] = useState(false);
  const [version, setVersion] = useState('');
  const [updateState, setUpdateState] = useState<UpdateState | null>(null);
  const [notice, setNotice] = useState('');
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [repairOpen, setRepairOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);

  function applyPreferences(preferences: AppPreferences) {
    setLaunchAtLogin(preferences.launchAtLogin);
    setShowBall(preferences.showBall);
    setShowTray(preferences.showTray);
    setAutoPaste(preferences.autoPaste);
    setClickOutsideClose(preferences.clickOutsideClose);
    setVersion(preferences.version);
  }

  useEffect(() => {
    void window.quicktalk.getPreferences().then((result) => {
      if (!result.ok) {
        setNotice(result.error.message);
        return;
      }
      applyPreferences(result.data);
    });
    void window.quicktalk.getUpdateState().then((result) => {
      if (result.ok) setUpdateState(result.data);
    });
    return window.quicktalk.onUpdateState(setUpdateState);
  }, []);

  const updateBusy =
    updateState?.status === 'checking' ||
    updateState?.status === 'available' ||
    updateState?.status === 'downloading';

  let updateLabel = '正在读取…';
  if (updateState) {
    switch (updateState.status) {
      case 'disabled':
        updateLabel = updateState.message ?? '当前不可用';
        break;
      case 'idle':
        updateLabel = '自动检查已开启';
        break;
      case 'checking':
        updateLabel = '正在检查更新…';
        break;
      case 'available':
        updateLabel = `发现新版本 v${updateState.version ?? ''}`;
        break;
      case 'downloading':
        updateLabel = `正在下载 v${updateState.version ?? ''}${
          typeof updateState.percent === 'number' ? `（${updateState.percent}%）` : ''
        }`;
        break;
      case 'downloaded':
        updateLabel = `v${updateState.version ?? ''} 已下载，重启后安装`;
        break;
      case 'up-to-date':
        updateLabel = '已是最新版本';
        break;
      case 'error':
        updateLabel = `检查失败：${updateState.message ?? '未知错误'}`;
        break;
    }
  }

  async function checkUpdate() {
    setNotice('');
    const result = await window.quicktalk.checkForUpdates();
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setUpdateState(result.data);
    if (result.data.status === 'up-to-date') {
      setNotice(`当前已是最新版本 v${result.data.currentVersion}`);
    }
  }

  async function installUpdateNow() {
    setNotice('');
    const result = await window.quicktalk.installUpdate();
    if (!result.ok) setNotice(result.error.message);
  }

  async function toggleLaunchAtLogin() {
    const next = !launchAtLogin;
    const result = await window.quicktalk.setLaunchAtLogin(next);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    applyPreferences(result.data);
    setNotice(next ? '已开启开机自启' : '已关闭开机自启');
  }

  async function togglePreference(key: PreferenceKey, label: string) {
    const current = {
      showBall,
      showTray,
      autoPaste,
      clickOutsideClose
    }[key];
    const next = !current;
    const result = await window.quicktalk.setPreference(key, next);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    applyPreferences(result.data);
    setNotice(`${label}${next ? '已开启' : '已关闭'}`);
  }

  async function savePassword() {
    setNotice('');
    if (newPassword.length < 8) return setNotice('新密码至少 8 位');
    if (newPassword === '123456') return setNotice('新密码不能使用初始密码');
    if (newPassword.toLowerCase() === (session.user?.username ?? '').toLowerCase()) {
      return setNotice('新密码不能与用户名相同');
    }
    if (newPassword !== confirmPassword) return setNotice('两次输入的新密码不一致');

    setSaving(true);
    const result = await window.quicktalk.changePassword({ currentPassword, newPassword });
    setSaving(false);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    onSession(result.data);
    setPasswordOpen(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setNotice('密码已修改');
  }

  return (
    <div className="settingsscreen">
      <div className="subhead">
        <button className="backbtn" onClick={onClose} aria-label="返回">
          <Icon name="chevron" />
        </button>
        <span className="subtitle">设置</span>
        <span className="wspacer" />
        <button className="wbtn" onClick={onClose} aria-label="关闭">
          <Icon name="close" />
        </button>
      </div>
      <div className="settingsbody">
        {notice ? <div className="inlineerror ok">{notice}</div> : null}

        <h5>通用</h5>
        <div className="scard">
          <div className="setrow">
            <div className="grow">
              开机自启
              <div className="sub2">登录系统后自动启动 QuickTalk</div>
            </div>
            <button
              className={`toggle ${launchAtLogin ? 'on' : ''}`}
              onClick={toggleLaunchAtLogin}
              aria-label="开机自启"
            >
              <i />
            </button>
          </div>
          <div className="setrow">
            <div className="grow">
              显示悬浮球
              <div className="sub2">关闭后可从托盘或 Alt+Space 打开面板</div>
            </div>
            <button
              className={`toggle ${showBall ? 'on' : ''}`}
              onClick={() => togglePreference('showBall', '悬浮球')}
              aria-label="显示悬浮球"
            >
              <i />
            </button>
          </div>
          <div className="setrow">
            <div className="grow">
              托盘图标
              <div className="sub2">关闭后任务栏 / 菜单栏不显示 QuickTalk 图标</div>
            </div>
            <button
              className={`toggle ${showTray ? 'on' : ''}`}
              onClick={() => togglePreference('showTray', '托盘图标')}
              aria-label="托盘图标"
            >
              <i />
            </button>
          </div>
          <div className="setrow">
            <div className="grow">
              关闭窗口时隐藏
              <div className="sub2">应用保留在后台，Alt+Space 可再次打开</div>
            </div>
            <span className="settingtag">已开启</span>
          </div>
          <div className="setrow">
            <div className="grow">
              新手引导
              <div className="sub2">重新查看 {ONBOARDING_STEP_COUNT} 步功能介绍</div>
            </div>
            <button className="secondary small" onClick={onShowGuide}>查看</button>
          </div>
        </div>

        <h5>快捷键</h5>
        <div className="scard">
          <div className="setrow">
            <div className="grow">打开 / 收起面板</div>
            <kbd>Alt</kbd>
            <kbd>Space</kbd>
          </div>
          <div className="setrow">
            <div className="grow">打开目录树</div>
            <kbd>Ctrl</kbd>
            <kbd>Shift</kbd>
            <kbd>D</kbd>
          </div>
        </div>

        <h5>粘贴行为</h5>
        <div className="scard">
          <div className="setrow">
            <div className="grow">
              自动粘贴到聊天窗口
              <div className="sub2">关闭后只复制，失败时会提示手动粘贴</div>
            </div>
            <button
              className={`toggle ${autoPaste ? 'on' : ''}`}
              onClick={() => togglePreference('autoPaste', '自动粘贴')}
              aria-label="自动粘贴到聊天窗口"
            >
              <i />
            </button>
          </div>
          <div className="setrow">
            <div className="grow">
              点击面板外部关闭
              <div className="sub2">点击其他窗口时自动收起面板</div>
            </div>
            <button
              className={`toggle ${clickOutsideClose ? 'on' : ''}`}
              onClick={() => togglePreference('clickOutsideClose', '点击外部关闭')}
              aria-label="点击面板外部关闭"
            >
              <i />
            </button>
          </div>
        </div>

        <h5>账号</h5>
        <div className="scard">
          <div className="setrow">
            <div className="grow">
              {session.user?.display_name || session.user?.username}
              <div className="sub2">
                @{session.user?.username} · {session.user?.role === 'admin' ? '管理员' : '普通用户'}
              </div>
            </div>
            <button className="secondary small" onClick={() => setPasswordOpen(true)}>修改密码</button>
          </div>
        </div>

        <h5>关于</h5>
        <div className="scard">
          <div className="setrow">
            <div className="grow">网关地址</div>
            <span className="settingvalue">{session.gatewayUrl}</span>
            <button className="secondary small" onClick={() => setRepairOpen(true)}>
              网络诊断
            </button>
          </div>
          <div className="setrow">
            <div className="grow">版本</div>
            <span className="settingvalue">v{version || '—'}</span>
          </div>
          <div className="setrow">
            <div className="grow">
              更新
              <div className="sub2">{updateLabel}</div>
              {updateState?.releaseNotes ? (
                <div className="sub2 releasenotes">
                  更新内容：{updateState.releaseNotes}
                </div>
              ) : null}
            </div>
            {updateState?.status === 'downloaded' ? (
              <button className="secondary small" onClick={installUpdateNow}>
                重启并安装
              </button>
            ) : (
              <button
                className="secondary small"
                onClick={checkUpdate}
                disabled={updateBusy || updateState?.status === 'disabled'}
              >
                {updateBusy ? '处理中…' : '检查更新'}
              </button>
            )}
          </div>
        </div>

        <button className="logoutwide" onClick={onLogout}>退出登录</button>
      </div>

      {passwordOpen ? (
        <div className="modaloverlay" onClick={() => setPasswordOpen(false)}>
          <div className="editcard" onClick={(event) => event.stopPropagation()}>
            <div className="previewhead">
              <b>修改密码</b>
              <button className="previewclose" onClick={() => setPasswordOpen(false)} aria-label="关闭">×</button>
            </div>
            <div className="editbody">
              <label className="field">
                <span>当前密码</span>
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  autoFocus
                />
              </label>
              <label className="field">
                <span>新密码</span>
                <input
                  type="password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                />
                <small>至少 8 位，不能为 123456 或用户名</small>
              </label>
              <label className="field">
                <span>确认新密码</span>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                />
              </label>
              <div className="authnote">
                修改成功后，其他设备上的登录会被撤销，当前设备保持登录。
              </div>
            </div>
            <div className="phraseactions">
              <button className="textbtn" onClick={() => setPasswordOpen(false)}>取消</button>
              <button className="copybtn" onClick={savePassword} disabled={saving}>
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {repairOpen ? (
        <NetworkRepairModal
          onClose={() => setRepairOpen(false)}
          onSaved={onGatewayChanged}
        />
      ) : null}
    </div>
  );
}
