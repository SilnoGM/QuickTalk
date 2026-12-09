import { useEffect, useState } from 'react';
import {
  api,
  ApiError,
  clearSession,
  currentSession,
  type AdminPhrase,
  type AdminUser,
  type AuditLog,
  type Dashboard,
  type Device,
  type NasFolder,
  type SessionUser,
  type SystemStatus
} from './api';

type Nav = 'dashboard' | 'users' | 'directories' | 'audit' | 'settings';

const navItems: Array<{ id: Nav; label: string; mark: string }> = [
  { id: 'dashboard', label: '概览', mark: '▦' },
  { id: 'users', label: '用户', mark: '◉' },
  { id: 'directories', label: '目录映射', mark: '▤' },
  { id: 'audit', label: '审计日志', mark: '≡' },
  { id: 'settings', label: '系统设置', mark: '⚙' }
];

const pageTitles: Record<Nav, string> = {
  dashboard: '概览',
  users: '用户',
  directories: '目录映射',
  audit: '审计日志',
  settings: '系统设置'
};

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function formatTime(value: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function Logo() {
  return (
    <span className="adm-logo">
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

function Login({ onLogin }: { onLogin: (user: SessionUser) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const result = await api.login(username, password);
      onLogin(result.user);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '登录失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="adm-login">
      <aside>
        <div className="adm-login-brand"><Logo /><b>QuickTalk</b><span>千树聊单助手 · 管理后台</span></div>
        <div className="adm-login-copy">
          <h1>一个人管理<br />12 人的素材与话术</h1>
          <p>用户、目录、设备、配额与审计集中在这里。桌面端负责聊单，后台负责把边界管清楚。</p>
          <ul>
            <li>12 个账号、每人 2 台设备</li>
            <li>NAS 目录映射与 10G 配额</li>
            <li>180 天审计与话术只读</li>
          </ul>
        </div>
        <div className="adm-login-foot">办公室局域网 · 仅管理员可访问</div>
      </aside>
      <main>
        <form className="adm-login-card" onSubmit={submit}>
          <h2>管理员登录</h2>
          <p>首次登录使用初始密码 123456，登录后需修改。</p>
          <label>用户名<input value={username} onChange={(event) => setUsername(event.target.value)} autoFocus required /></label>
          <label>密码<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
          {error ? <div className="adm-error">{error}</div> : null}
          <button className="adm-primary" disabled={busy}>{busy ? '登录中…' : '登录'}</button>
          <small>忘记密码请联系其他管理员或运维；管理员账号不支持自助注册。</small>
        </form>
      </main>
    </div>
  );
}

function ChangePassword({ user, onDone }: { user: SessionUser; onDone: (user: SessionUser) => void }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (newPassword.length < 8) return setError('新密码至少 8 位');
    if (newPassword === '123456') return setError('新密码不能使用初始密码');
    if (newPassword.toLowerCase() === user.username.toLowerCase()) return setError('新密码不能与用户名相同');
    if (newPassword !== confirm) return setError('两次输入的新密码不一致');
    setBusy(true);
    try {
      onDone(await api.changePassword(currentPassword, newPassword));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : '修改失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="adm-login">
      <aside>
        <div className="adm-login-brand"><Logo /><b>QuickTalk</b><span>千树聊单助手 · 管理后台</span></div>
        <div className="adm-login-copy">
          <h1>首次登录<br />先修改密码</h1>
          <p>初始密码为 123456。修改成功前不能进入后台，其他设备上的登录会被撤销。</p>
        </div>
        <div className="adm-login-foot">办公室局域网 · 仅管理员可访问</div>
      </aside>
      <main>
        <form className="adm-login-card" onSubmit={submit}>
          <h2>修改密码</h2>
          <p>首次登录必须修改初始密码。</p>
          <label>当前密码<input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoFocus required /></label>
          <label>新密码<input type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required /></label>
          <label>确认新密码<input type="password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required /></label>
          {error ? <div className="adm-error">{error}</div> : null}
          <button className="adm-primary" disabled={busy}>{busy ? '保存中…' : '保存并进入后台'}</button>
        </form>
      </main>
    </div>
  );
}

function DashboardPage() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    void api.dashboard().then(setData).catch((caught) => setError(caught.message));
  }, []);
  if (error) return <div className="adm-empty">{error}</div>;
  if (!data) return <div className="adm-empty">正在加载概览…</div>;
  const percent = data.capacity.quota ? Math.round((data.capacity.used / data.capacity.quota) * 100) : 0;
  return (
    <>
      <div className="adm-cards">
        <div className="adm-card"><span>用户</span><b>{data.users.total}</b><small>{data.users.active} 个正常</small></div>
        <div className="adm-card"><span>设备</span><b>{data.devices.active}</b><small>有效绑定</small></div>
        <div className="adm-card"><span>容量</span><b>{formatBytes(data.capacity.used)}</b><small>配额 {formatBytes(data.capacity.quota)} · {percent}%</small></div>
        <div className="adm-card"><span>告警</span><b>{data.alerts}</b><small>超配额 / 设备满 / 7 天未活跃</small></div>
      </div>
      <div className="adm-columns">
        <section className="adm-panel">
          <h3>最近审计</h3>
          {data.recent_audit.map((item) => (
            <div className="adm-audit-row" key={item.id}>
              <span>{formatTime(item.created_at)}</span>
              <b>{item.action}</b>
              <small>{item.target_type}{item.target_id ? ` · ${item.target_id.slice(0, 8)}` : ''}</small>
            </div>
          ))}
        </section>
        <section className="adm-panel">
          <h3>告警用户</h3>
          {data.alert_items.length === 0 ? <p className="adm-muted">暂无告警</p> : data.alert_items.map((item, index) => (
            <div className="adm-audit-row" key={`${item.user}-${index}`}>
              <b>{item.user}</b>
              <span className="adm-tag warn">{item.type === 'quota' ? '超配额' : item.type === 'device' ? '设备满' : '7 天未活跃'}</span>
            </div>
          ))}
        </section>
      </div>
    </>
  );
}

function UserDetail({ user, onClose, onChanged }: { user: AdminUser; onClose: () => void; onChanged: () => void }) {
  const [tab, setTab] = useState<'account' | 'phrases'>('account');
  const [phrases, setPhrases] = useState<AdminPhrase[]>([]);
  const [phraseError, setPhraseError] = useState('');
  const [rootPath, setRootPath] = useState(user.root_path ?? '');
  const [quota, setQuota] = useState(String(Math.round((user.quota_bytes ?? 0) / 1024 / 1024 / 1024)));
  const [devices, setDevices] = useState<Device[]>([]);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    void api.devices(user.id).then((result) => setDevices(result.devices)).catch((caught) => setNotice(caught.message));
  }, [user.id]);

  useEffect(() => {
    if (tab !== 'phrases') return;
    setPhraseError('');
    void api.phrases(user.id)
      .then((result) => setPhrases(result.phrases))
      .catch((caught) => setPhraseError(caught.message));
  }, [tab, user.id]);

  async function saveRoot() {
    try {
      await api.setRoot(user.id, rootPath);
      setNotice('根目录已更新');
      onChanged();
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : '更新失败');
    }
  }

  async function saveQuota() {
    try {
      await api.setQuota(user.id, Number(quota));
      setNotice('配额已更新');
      onChanged();
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : '更新失败');
    }
  }

  async function revoke(device: Device) {
    if (!window.confirm(`解绑「${device.name}」？该设备需要重新登录。`)) return;
    try {
      await api.revokeDevice(user.id, device.id);
      setDevices(await api.devices(user.id).then((result) => result.devices));
      setNotice('设备已解绑');
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : '解绑失败');
    }
  }

  return (
    <div className="adm-drawer-mask" onClick={onClose}>
      <aside className="adm-drawer" onClick={(event) => event.stopPropagation()}>
        <header><div><h2>{user.display_name}</h2><p>@{user.username} · {user.status === 'active' ? '正常' : '已禁用'}</p></div><button onClick={onClose}>×</button></header>
        {notice ? <div className="adm-notice">{notice}</div> : null}
        <div className="adm-tabs">
          <button className={tab === 'account' ? 'on' : ''} onClick={() => setTab('account')}>账号与配额</button>
          <button className={tab === 'phrases' ? 'on' : ''} onClick={() => setTab('phrases')}>话术（只读）</button>
        </div>
        {tab === 'phrases' ? (
          <section>
            <h4>话术只读</h4>
            <p className="adm-muted">管理员查看会写入审计；不显示已删除话术。</p>
            {phraseError ? <div className="adm-notice">{phraseError}</div> : null}
            {phrases.length === 0 && !phraseError ? <p className="adm-muted">该用户还没有话术</p> : null}
            {phrases.map((phrase) => (
              <div className="adm-phrase" key={phrase.id}>
                <b>{phrase.title}</b>
                <p>{phrase.content || (phrase.image_count > 0 ? `含 ${phrase.image_count} 张图片` : '（无文字内容）')}</p>
                <div>
                  {phrase.image_count > 0 ? <span className="adm-tag">图片 {phrase.image_count}</span> : null}
                  {phrase.tags.map((tag) => <span className="adm-tag" key={tag}>{tag}</span>)}
                  <small>用过 {phrase.use_count} 次</small>
                </div>
              </div>
            ))}
          </section>
        ) : (
        <>
        <section>
          <h4>目录与配额</h4>
          <label className="adm-field">根目录<input value={rootPath} onChange={(event) => setRootPath(event.target.value)} placeholder="users/username" /></label>
          <button className="adm-secondary" onClick={saveRoot}>保存根目录</button>
          <label className="adm-field">配额（GB）<input value={quota} onChange={(event) => setQuota(event.target.value)} /></label>
          <button className="adm-secondary" onClick={saveQuota}>保存配额</button>
        </section>
        <section>
          <h4>设备</h4>
          {devices.length === 0 ? <p className="adm-muted">暂无设备</p> : devices.map((device) => (
            <div className="adm-device" key={device.id}>
              <div><b>{device.name}</b><small>{device.platform} · {formatTime(device.last_seen_at)}</small></div>
              {device.revoked_at ? <span className="adm-tag">已解绑</span> : <button className="adm-link danger" onClick={() => revoke(device)}>解绑</button>}
            </div>
          ))}
        </section>
        </>
        )}
      </aside>
    </div>
  );
}

function UsersPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [selected, setSelected] = useState<AdminUser | null>(null);
  const [notice, setNotice] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState({ username: '', display_name: '', root_path: '', quota_gb: '10', status: 'active' });

  useEffect(() => {
    setSelectedIds(new Set());
    void api.users({ q: query || undefined, status: status || undefined })
      .then((result) => setUsers(result.users))
      .catch((caught) => setNotice(caught.message));
  }, [query, status, reload]);

  async function createUser() {
    try {
      await api.createUser({
        username: form.username,
        display_name: form.display_name,
        root_path: form.root_path,
        quota_gb: Number(form.quota_gb),
        status: form.status as 'active' | 'disabled'
      });
      setCreateOpen(false);
      setForm({ username: '', display_name: '', root_path: '', quota_gb: '10', status: 'active' });
      setNotice('用户已创建；初始密码为部署配置的初始密码');
      setReload((value) => value + 1);
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : '创建失败');
    }
  }

  async function toggleStatus(user: AdminUser) {
    try {
      await api.updateUser(user.id, { status: user.status === 'active' ? 'disabled' : 'active' });
      setReload((value) => value + 1);
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : '操作失败');
    }
  }

  function toggleSelect(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelectedIds((current) => current.size === users.length ? new Set() : new Set(users.map((user) => user.id)));
  }

  async function bulk(action: 'disable' | 'enable' | 'reset_password' | 'unbind_devices' | 'quota') {
    if (selectedIds.size === 0) return;
    if (action === 'reset_password' && !window.confirm(`重置 ${selectedIds.size} 个用户的密码？`)) return;
    let quotaGb: number | undefined;
    if (action === 'quota') {
      const value = window.prompt('统一配额（GB）');
      if (!value) return;
      quotaGb = Number(value);
      if (!Number.isFinite(quotaGb) || quotaGb < 1) return;
    }
    try {
      const result = await api.bulkUsers(action, [...selectedIds], quotaGb);
      setNotice(`批量完成：成功 ${result.success.length}，失败 ${result.failed.length}`);
      setSelectedIds(new Set());
      setReload((value) => value + 1);
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : '批量操作失败');
    }
  }

  async function exportUsers() {
    try {
      await api.exportUsers({ q: query || undefined, status: status || undefined });
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : '导出失败');
    }
  }

  async function resetPassword(user: AdminUser) {
    if (!window.confirm(`重置「${user.display_name}」的密码为初始密码？`)) return;
    try {
      await api.resetPassword(user.id);
      setNotice('密码已重置；该用户下次登录必须修改');
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : '重置失败');
    }
  }

  return (
    <>
      <div className="adm-toolbar">
        <input placeholder="搜索姓名、用户名、目录" value={query} onChange={(event) => setQuery(event.target.value)} />
        <select value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">全部状态</option>
          <option value="active">正常</option>
          <option value="disabled">已禁用</option>
        </select>
        <span className="adm-spacer" />
        <button className="adm-secondary" onClick={exportUsers}>导出 CSV</button>
        <button className="adm-primary" onClick={() => setCreateOpen(true)}>+ 新建用户</button>
      </div>
      {selectedIds.size > 0 ? (
        <div className="adm-bulkbar">
          <b>已选 {selectedIds.size} 人</b>
          <button onClick={() => bulk('disable')}>禁用</button>
          <button onClick={() => bulk('enable')}>启用</button>
          <button onClick={() => bulk('reset_password')}>重置密码</button>
          <button onClick={() => bulk('unbind_devices')}>解绑设备</button>
          <button onClick={() => bulk('quota')}>调整配额</button>
          <span className="adm-spacer" />
          <button className="adm-link" onClick={() => setSelectedIds(new Set())}>清除选择</button>
        </div>
      ) : null}
      {notice ? <div className="adm-notice">{notice}</div> : null}
      <div className="adm-table">
        <div className="adm-tr head"><span><input type="checkbox" checked={users.length > 0 && selectedIds.size === users.length} onChange={toggleAll} /></span><span>用户</span><span>状态</span><span>根目录</span><span>设备</span><span>容量</span><span>最近活跃</span><span>操作</span></div>
        {users.map((user) => (
          <div className="adm-tr" key={user.id}>
            <span><input type="checkbox" checked={selectedIds.has(user.id)} onChange={() => toggleSelect(user.id)} /></span>
            <span><b>{user.display_name}</b><small>@{user.username}</small></span>
            <span><i className={`adm-dot ${user.status}`} />{user.status === 'active' ? '正常' : '已禁用'}</span>
            <span className="mono">{user.root_path ?? '—'}</span>
            <span>{user.device_count} / 2</span>
            <span>{formatBytes(user.used_bytes)} / {user.quota_bytes ? formatBytes(user.quota_bytes) : '—'}</span>
            <span>{formatTime(user.last_seen_at)}</span>
            <span className="adm-actions">
              <button className="adm-link" onClick={() => setSelected(user)}>详情</button>
              <button className="adm-link" onClick={() => toggleStatus(user)}>{user.status === 'active' ? '禁用' : '启用'}</button>
              <button className="adm-link" onClick={() => resetPassword(user)}>重置密码</button>
            </span>
          </div>
        ))}
      </div>
      {users.length === 0 ? <div className="adm-empty">没有符合条件的用户</div> : null}

      {createOpen ? (
        <div className="adm-drawer-mask" onClick={() => setCreateOpen(false)}>
          <aside className="adm-drawer" onClick={(event) => event.stopPropagation()}>
            <header><div><h2>新建用户</h2><p>初始密码统一由部署配置；首次登录强制修改。</p></div><button onClick={() => setCreateOpen(false)}>×</button></header>
            <section>
              <label className="adm-field">用户名<input value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} placeholder="英文、数字、下划线" /></label>
              <label className="adm-field">显示名<input value={form.display_name} onChange={(event) => setForm({ ...form, display_name: event.target.value })} /></label>
              <label className="adm-field">根目录<input value={form.root_path} onChange={(event) => setForm({ ...form, root_path: event.target.value })} placeholder="users/zhangsan" /></label>
              <label className="adm-field">配额（GB）<input value={form.quota_gb} onChange={(event) => setForm({ ...form, quota_gb: event.target.value })} /></label>
              <label className="adm-field">初始状态<select value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}><option value="active">启用</option><option value="disabled">禁用</option></select></label>
              <button className="adm-primary full" onClick={createUser}>创建用户</button>
            </section>
          </aside>
        </div>
      ) : null}
      {selected ? <UserDetail user={selected} onClose={() => setSelected(null)} onChanged={() => setReload((value) => value + 1)} /> : null}
    </>
  );
}

function DirectoriesPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [path, setPath] = useState('users');
  const [folders, setFolders] = useState<NasFolder[]>([]);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    void api.users({}).then((result) => {
      setUsers(result.users);
      setSelectedUserId(result.users[0]?.id ?? '');
    });
  }, []);

  useEffect(() => {
    void api.nasTree(path).then((result) => setFolders(result.folders)).catch((caught) => setNotice(caught.message));
  }, [path]);

  async function mapCurrent() {
    if (!selectedUserId) return;
    try {
      await api.setRoot(selectedUserId, path);
      setNotice(`已映射到 ${path}`);
      setFolders(await api.nasTree(path).then((result) => result.folders));
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : '映射失败');
    }
  }

  return (
    <>
      {notice ? <div className="adm-notice">{notice}</div> : null}
      <div className="adm-dir-layout">
        <aside className="adm-panel adm-dir-users">
          <h3>选择用户</h3>
          {users.map((user) => (
            <button className={`adm-dir-user ${selectedUserId === user.id ? 'on' : ''}`} key={user.id} onClick={() => setSelectedUserId(user.id)}>
              <b>{user.display_name}</b><small>{user.root_path ?? '未映射'}</small>
            </button>
          ))}
        </aside>
        <section className="adm-panel">
          <div className="adm-crumbs">
            <button onClick={() => setPath('users')}>users</button>
            {path.replace(/^users\/?/, '').split('/').filter(Boolean).map((part, index, list) => {
              const next = `users/${list.slice(0, index + 1).join('/')}`;
              return <span key={next}>›<button onClick={() => setPath(next)}>{part}</button></span>;
            })}
          </div>
          {folders.map((folder) => (
            <button className="adm-folder-row" key={folder.path} onClick={() => setPath(folder.path)}>
              <span>{folder.name}</span>
              {folder.mapped_user ? <small>已映射 · {folder.mapped_user}</small> : <small>未映射</small>}
              <i>›</i>
            </button>
          ))}
          {folders.length === 0 ? <div className="adm-empty">没有子文件夹</div> : null}
          <button className="adm-primary" onClick={mapCurrent} disabled={!selectedUserId || path === 'users'}>
            映射到当前目录
          </button>
        </section>
      </div>
    </>
  );
}

function AuditPage() {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [action, setAction] = useState('');
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    void api.audit({ action: action || undefined, limit: 50, offset }).then((result) => {
      setLogs(result.logs);
      setTotal(result.total);
    }).catch((caught) => setError(caught.message));
  }, [action, offset]);
  const page = Math.floor(offset / 50) + 1;
  const pages = Math.max(1, Math.ceil(total / 50));
  return (
    <>
      <div className="adm-toolbar">
        <button className="adm-secondary" onClick={() => api.exportAudit(action || undefined).catch((caught) => setError(caught.message))}>导出 CSV</button>
        <select value={action} onChange={(event) => { setAction(event.target.value); setOffset(0); }}>
          <option value="">全部动作</option>
          <option value="login">登录成功</option>
          <option value="login_failed">登录失败</option>
          <option value="admin_user_create">创建用户</option>
          <option value="admin_password_reset">重置密码</option>
          <option value="admin_device_revoke">解绑设备</option>
          <option value="admin_view_phrases">查看话术</option>
        </select>
        <span className="adm-muted">共 {total} 条 · 保留 180 天</span>
      </div>
      {error ? <div className="adm-empty">{error}</div> : null}
      <div className="adm-table audit">
        <div className="adm-tr head"><span>时间</span><span>操作人</span><span>动作</span><span>对象</span><span>详情</span></div>
        {logs.map((log) => (
          <div className="adm-tr" key={log.id}>
            <span>{formatTime(log.created_at)}</span>
            <span className="mono">{log.actor_id?.slice(0, 8) ?? '—'}</span>
            <span>{log.action}</span>
            <span>{log.target_type}{log.target_id ? ` · ${log.target_id.slice(0, 8)}` : ''}</span>
            <span className="mono ellipsis">{JSON.stringify(log.metadata)}</span>
          </div>
        ))}
      </div>
      <div className="adm-pager">
        <span>第 {page} / {pages} 页</span>
        <button className="adm-secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>上一页</button>
        <button className="adm-secondary" disabled={offset + 50 >= total} onClick={() => setOffset(offset + 50)}>下一页</button>
      </div>
    </>
  );
}

function SettingsPage() {
  const [retention, setRetention] = useState(180);
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [channel, setChannel] = useState('stable');
  const [admins, setAdmins] = useState<Array<{ id: string; username: string; display_name: string; status: string }>>([]);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    void Promise.all([api.settings(), api.admins(), api.systemStatus()]).then(([settings, adminResult, systemStatus]) => {
      setRetention(settings.audit_retention_days);
      setChannel(settings.update_channel);
      setAdmins(adminResult.admins);
      setStatus(systemStatus);
    }).catch((caught) => setNotice(caught.message));
  }, []);
  async function save() {
    try {
      await api.updateSettings({ audit_retention_days: retention, update_channel: channel });
      setNotice('设置已保存');
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : '保存失败');
    }
  }
  return (
    <>
      {notice ? <div className="adm-notice">{notice}</div> : null}
      <div className="adm-columns">
        <section className="adm-panel">
          <h3>登录与安全</h3>
          <div className="adm-setting-row"><span>审计保留</span><select value={retention} onChange={(event) => setRetention(Number(event.target.value))}><option value={90}>90 天</option><option value={180}>180 天</option><option value={365}>365 天</option><option value={0}>永久</option></select></div>
          <div className="adm-setting-row"><span>客户端更新通道</span><select value={channel} onChange={(event) => setChannel(event.target.value)}><option value="stable">稳定版</option><option value="beta">内测版</option></select></div>
          <button className="adm-primary" onClick={save}>保存设置</button>
        </section>
        <section className="adm-panel">
          <h3>系统状态（只读）</h3>
          <div className="adm-audit-row"><span>NAS 连接</span><b>{status?.disk ? '正常' : '不可用'}</b></div>
          <div className="adm-audit-row"><span>磁盘占用</span><b>{status?.disk ? `${formatBytes(status.disk.used_bytes)} / ${formatBytes(status.disk.total_bytes)}` : '—'}</b></div>
          <div className="adm-audit-row"><span>Caddy 证书</span><b>{status?.certificate ? ('valid_to' in status.certificate ? `到期 ${formatTime(status.certificate.valid_to)}` : status.certificate.error) : '未配置'}</b></div>
          <div className="adm-audit-row"><span>最近备份</span><b>{status?.backup?.time ? formatTime(status.backup.time) : '暂无记录'}</b></div>
          <div className="adm-audit-row"><span>网关版本</span><b>{status ? `v${status.version} · Node ${status.node}` : '—'}</b></div>
        </section>
        <section className="adm-panel">
          <h3>管理员账号</h3>
          {admins.map((admin) => (
            <div className="adm-audit-row" key={admin.id}>
              <b>{admin.display_name}</b><span>@{admin.username}</span><span className="adm-tag">{admin.status === 'active' ? '正常' : '禁用'}</span>
            </div>
          ))}
          <p className="adm-muted">管理员账号由部署脚本种子创建，页面只读。</p>
        </section>
      </div>
    </>
  );
}

export default function App() {
  const initial = currentSession();
  const [user, setUser] = useState<SessionUser | null>(initial?.user ?? null);
  const [needsPassword, setNeedsPassword] = useState(Boolean(initial?.user.must_change_password));
  const [nav, setNav] = useState<Nav>('dashboard');
  const [checking, setChecking] = useState(Boolean(initial));

  useEffect(() => {
    if (!initial) return;
    void api.me().then((result) => {
      setUser(result.user);
      setNeedsPassword(result.user.must_change_password);
    }).catch(() => {
      clearSession();
      setUser(null);
    }).finally(() => setChecking(false));
  }, []);

  async function logout() {
    await api.logout();
    setUser(null);
  }

  if (checking) return <div className="adm-splash">正在连接网关…</div>;
  if (!user) return <Login onLogin={(next) => { setUser(next); setNeedsPassword(next.must_change_password); }} />;
  if (needsPassword) return <ChangePassword user={user} onDone={(next) => { setUser(next); setNeedsPassword(false); }} />;

  return (
    <div className="adm-shell">
      <aside className="adm-side">
        <div className="adm-brand"><Logo /><div><b>QuickTalk</b><span>管理后台</span></div></div>
        <nav>
          {navItems.map((item) => (
            <button key={item.id} className={nav === item.id ? 'on' : ''} onClick={() => setNav(item.id)}>
              <i>{item.mark}</i>{item.label}
            </button>
          ))}
        </nav>
        <div className="adm-side-foot">
          <div><b>{user.display_name}</b><small>@{user.username}</small></div>
          <button onClick={logout}>退出</button>
        </div>
      </aside>
      <main className="adm-main">
        <header className="adm-top">
          <div><span>管理后台</span><b>{pageTitles[nav]}</b></div>
          <span className="adm-online"><i />网关在线</span>
        </header>
        <div className="adm-content">
          {nav === 'dashboard' ? <DashboardPage /> : null}
          {nav === 'users' ? <UsersPage /> : null}
          {nav === 'directories' ? <DirectoriesPage /> : null}
          {nav === 'audit' ? <AuditPage /> : null}
          {nav === 'settings' ? <SettingsPage /> : null}
        </div>
      </main>
    </div>
  );
}
