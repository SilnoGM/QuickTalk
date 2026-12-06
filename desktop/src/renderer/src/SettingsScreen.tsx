import { useEffect, useState } from 'react';
import type { SessionView } from '../../shared/types';

function Mark() {
  return (
    <span className="mark" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        <path
          d="M5.2 5.6h9.2a2.4 2.4 0 0 1 2.4 2.4v4.2a2.4 2.4 0 0 1-2.4 2.4H9.8l-3.4 2.6v-2.6H5.2a2.4 2.4 0 0 1-2.4-2.4V8a2.4 2.4 0 0 1 2.4-2.4Z"
          fill="#fff"
        />
        <circle cx="7.8" cy="10.2" r="1" fill="#2563EB" />
        <circle cx="10.5" cy="10.2" r="1" fill="#2563EB" />
        <circle cx="13.2" cy="10.2" r="1" fill="#2563EB" />
      </svg>
    </span>
  );
}

export default function SettingsScreen({
  session,
  onClose,
  onSession,
  onLogout,
  onShowGuide
}: {
  session: SessionView;
  onClose: () => void;
  onSession: (session: SessionView) => void;
  onLogout: () => void;
  onShowGuide: () => void;
}) {
  const [launchAtLogin, setLaunchAtLogin] = useState(false);
  const [version, setVersion] = useState('0.1.0');
  const [notice, setNotice] = useState('');
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void window.quicktalk.getPreferences().then((result) => {
      if (!result.ok) {
        setNotice(result.error.message);
        return;
      }
      setLaunchAtLogin(result.data.launchAtLogin);
      setVersion(result.data.version);
    });
  }, []);

  async function toggleLaunchAtLogin() {
    const next = !launchAtLogin;
    const result = await window.quicktalk.setLaunchAtLogin(next);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setLaunchAtLogin(result.data.launchAtLogin);
    setNotice(next ? '已开启开机自启' : '已关闭开机自启');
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
        <button className="backbtn" onClick={onClose} aria-label="返回">‹</button>
        <span>设置</span>
      </div>
      <div className="settingsbody">
        <div className="brandcard">
          <Mark />
          <div>
            <b>QuickTalk-千树聊单助手</b>
            <p>办公室局域网 · v{version}</p>
          </div>
        </div>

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
              关闭窗口时隐藏
              <div className="sub2">应用留在托盘，Alt+Space 可再次打开</div>
            </div>
            <span className="settingtag">已开启</span>
          </div>
          <div className="setrow">
            <div className="grow">
              新手引导
              <div className="sub2">重新查看 7 步功能介绍</div>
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
          </div>
          <div className="setrow">
            <div className="grow">版本</div>
            <span className="settingvalue">v{version}</span>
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
    </div>
  );
}
