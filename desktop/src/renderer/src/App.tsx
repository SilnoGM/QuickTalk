import { useEffect, useState } from 'react';
import type { BrowseData, FileEntry, SessionView } from '../../shared/types';
import PhraseScreen from './PhraseScreen';
import SettingsScreen from './SettingsScreen';
import Onboarding from './Onboarding';

type Screen = 'loading' | 'login' | 'change-password' | 'main';

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDate(value: string) {
  return new Date(value).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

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
        <path d="M13.6 8.3h4.2a1.8 1.8 0 0 1 1.8 1.8v2.7a1.8 1.8 0 0 1-1.8 1.8h-.9v1.7l-2.3-1.7h-1a1.8 1.8 0 0 1-1.8-1.8v-.9" fill="#DBEAFE" />
      </svg>
    </span>
  );
}

function FolderIcon() {
  return (
    <svg viewBox="0 0 24 24" className="entry-icon">
      <path d="M3.5 6.8a1.8 1.8 0 0 1 1.8-1.8h4l2 2.2h7.4a1.8 1.8 0 0 1 1.8 1.8v8.4a1.8 1.8 0 0 1-1.8 1.8H5.3a1.8 1.8 0 0 1-1.8-1.8Z" />
    </svg>
  );
}

function FileIcon({ kind }: { kind: FileEntry['kind'] }) {
  if (kind === 'image') {
    return (
      <svg viewBox="0 0 24 24" className="entry-icon">
        <rect x="3.5" y="4.5" width="17" height="15" rx="2.2" />
        <circle cx="9" cy="9.5" r="1.5" />
        <path d="m5.5 17 4.4-4.6 2.9 2.9 2.1-2.1 3.6 3.8" />
      </svg>
    );
  }
  if (kind === 'video') {
    return (
      <svg viewBox="0 0 24 24" className="entry-icon">
        <rect x="3.5" y="5.5" width="17" height="13" rx="2.2" />
        <path d="m10 9.5 5 2.5-5 2.5Z" />
      </svg>
    );
  }
  if (kind === 'document') {
    return (
      <svg viewBox="0 0 24 24" className="entry-icon">
        <path d="M6 3.8h7l5 5v11.4H6Z" />
        <path d="M13 3.8v5h5M9 13h6M9 16.2h4.5" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" className="entry-icon">
      <path d="M6 3.8h7l5 5v11.4H6Z" />
      <path d="M13 3.8v5h5" />
    </svg>
  );
}

function FileThumb({ file }: { file: FileEntry }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (file.kind !== 'image' || file.thumb_status === 'failed') return undefined;
    let active = true;
    void window.quicktalk.getThumbnail(file.id, file.mtime).then((result) => {
      if (active && result.ok) setSrc(result.data);
    });
    return () => {
      active = false;
    };
  }, [file.id, file.kind, file.mtime, file.thumb_status]);

  if (file.kind === 'image' && src) {
    return (
      <span className="thumb image">
        <img src={src} alt="" />
      </span>
    );
  }
  return (
    <span className={`thumb ${file.kind}`}>
      <FileIcon kind={file.kind} />
    </span>
  );
}

function LoginScreen({ onSuccess }: { onSuccess: (session: SessionView) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    const result = await window.quicktalk.login({ username, password });
    setBusy(false);
    if (result.ok) onSuccess(result.data);
    else setError(result.error.message);
  }

  return (
    <div className="auth">
      <div className="brandline">
        <Mark />
        <span>QuickTalk-千树聊单助手</span>
      </div>
      <form className="authbody" onSubmit={submit}>
        <h1>登录</h1>
        <p className="authsub">使用管理员分配的账号登录。首次登录密码为 123456。</p>
        <label className="field">
          <span>用户名</span>
          <input
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoFocus
            autoComplete="username"
            required
          />
        </label>
        <label className="field">
          <span>密码</span>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        {error ? <p className="formerror" role="alert">{error}</p> : null}
        <button className="primary" type="submit" disabled={busy}>
          {busy ? '登录中…' : '登录'}
        </button>
        <p className="authhint">
          登录后会绑定本机；每个账号最多 2 台，设备满时需联系管理员解绑。首次登录后必须修改密码。
        </p>
        <p className="authfoot">办公室局域网 · v0.1.0</p>
      </form>
    </div>
  );
}

function ChangePasswordScreen({
  session,
  onSuccess,
  onLogout
}: {
  session: SessionView;
  onSuccess: (session: SessionView) => void;
  onLogout: () => void;
}) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const username = session.user?.username ?? '';

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');

    if (newPassword.length < 8) return setError('新密码至少 8 位');
    if (newPassword === '123456') return setError('新密码不能使用初始密码');
    if (newPassword.toLowerCase() === username.toLowerCase()) return setError('新密码不能与用户名相同');
    if (newPassword !== confirmPassword) return setError('两次输入的新密码不一致');

    setBusy(true);
    const result = await window.quicktalk.changePassword({ currentPassword, newPassword });
    setBusy(false);
    if (result.ok) onSuccess(result.data);
    else setError(result.error.message);
  }

  return (
    <div className="subpage">
      <header className="subhead">
        <span>修改密码</span>
        <button className="textbtn" onClick={onLogout}>退出登录</button>
      </header>
      <form className="subbody" onSubmit={submit}>
        <div className="banner">首次登录，请先修改初始密码 123456；修改后才能进入主面板</div>
        <label className="field">
          <span>当前密码</span>
          <input
            type="password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            autoFocus
            autoComplete="current-password"
            required
          />
        </label>
        <label className="field">
          <span>新密码</span>
          <input
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            autoComplete="new-password"
            required
          />
          <small>至少 8 位，不能为 123456 或用户名</small>
        </label>
        <label className="field">
          <span>确认新密码</span>
          <input
            type="password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            autoComplete="new-password"
            required
          />
        </label>
        {error ? <p className="formerror" role="alert">{error}</p> : null}
        <button className="primary" type="submit" disabled={busy}>
          {busy ? '保存中…' : '保存'}
        </button>
        <div className="note">修改成功后，其他设备上的登录会被撤销，需要使用新密码重新登录。</div>
      </form>
    </div>
  );
}

function Breadcrumbs({ path, onNavigate }: { path: string; onNavigate: (path: string) => void }) {
  const segments = path.split('/').filter(Boolean);
  return (
    <div className="crumbs">
      <button onClick={() => onNavigate('')}>全部</button>
      {segments.map((segment, index) => (
        <span key={`${segment}-${index}`}>
          <i>›</i>
          <button onClick={() => onNavigate(segments.slice(0, index + 1).join('/'))}>{segment}</button>
        </span>
      ))}
    </div>
  );
}

function MainScreen({
  session,
  onLogout,
  onOpenSettings
}: {
  session: SessionView;
  onLogout: () => void;
  onOpenSettings: () => void;
}) {
  const [path, setPath] = useState('');
  const [data, setData] = useState<BrowseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNoticeText] = useState('');
  const [noticeTone, setNoticeTone] = useState<'ok' | 'error'>('error');
  const setNotice = (text: string, tone: 'ok' | 'error' = 'error') => {
    setNoticeTone(tone);
    setNoticeText(text);
  };
  const [uploading, setUploading] = useState(false);
  const [menu, setMenu] = useState<{ file: FileEntry; x: number; y: number } | null>(null);
  const [showPhrases, setShowPhrases] = useState(false);
  const [query, setQuery] = useState('');
  const [folderMenu, setFolderMenu] = useState<{ folder: { name: string; path: string }; x: number; y: number } | null>(null);
  const [preview, setPreview] = useState<{
    file: FileEntry;
    src: string | null;
    loading: boolean;
    error: string;
  } | null>(null);
  const [move, setMove] = useState<{
    file: FileEntry;
    path: string;
    folders: Array<{ name: string; path: string }>;
    loading: boolean;
  } | null>(null);
  const [copying, setCopying] = useState(false);
  const [taking, setTaking] = useState(false);
  const [previewMessage, setPreviewMessage] = useState('');
  const [pasteTarget, setPasteTarget] = useState<{ name: string } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      setError('');
      void window.quicktalk.listFiles(path, query.trim() || undefined).then((result) => {
        if (!active) return;
        setLoading(false);
        if (result.ok) {
          setData(result.data);
        } else if (result.error.code === 'AUTH_REQUIRED' || result.error.code === 'DEVICE_REVOKED') {
          onLogout();
        } else {
          setError(result.error.message);
        }
      });
    }, 220);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [path, query, reloadKey, onLogout]);

  const isEmpty = data && data.folders.length === 0 && data.files.length === 0;

  async function uploadFile() {
    setNotice('');
    setUploading(true);
    const result = await window.quicktalk.uploadFile(path);
    setUploading(false);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    if (!result.data.cancelled) setReloadKey((value) => value + 1);
  }

  async function openPreview(file: FileEntry) {
    if (file.kind !== 'image') return;
    setNotice('');
    setPreviewMessage('');
    setPasteTarget(null);
    void window.quicktalk.getPasteTarget().then((result) => {
      if (result.ok) setPasteTarget(result.data);
    });
    setPreview({ file, src: null, loading: true, error: '' });
    const result = await window.quicktalk.getPreview(file.id, file.mtime);
    setPreview((current) => {
      if (!current || current.file.id !== file.id) return current;
      return result.ok
        ? { ...current, loading: false, src: result.data }
        : { ...current, loading: false, error: result.error.message };
    });
  }

  async function copyPreviewImage(file: FileEntry) {
    setCopying(true);
    const result = await window.quicktalk.copyImage(file.id);
    setCopying(false);
    if (result.ok) {
      setPreviewMessage('已复制到剪贴板，可手动粘贴');
      return;
    }
    setPreviewMessage(result.error.message);
  }

  async function takePreviewImage(file: FileEntry) {
    setTaking(true);
    setPreviewMessage('');
    const result = await window.quicktalk.takeImage(file.id);
    setTaking(false);
    if (!result.ok) {
      setPreviewMessage(result.error.message);
      return;
    }
    setPreviewMessage(
      result.data.pasted
        ? '已粘贴到聊天窗口'
        : `已复制，请手动粘贴${result.data.message ? `：${result.data.message}` : ''}`
    );
  }

  async function renameFile(file: FileEntry) {
    setMenu(null);
    const name = window.prompt('重命名文件', file.name);
    if (!name?.trim() || name.trim() === file.name) return;
    const result = await window.quicktalk.updateFile(file.id, { name: name.trim() });
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setNotice('文件已重命名', 'ok');
    setReloadKey((value) => value + 1);
  }

  async function openMove(file: FileEntry) {
    setMenu(null);
    setNotice('');
    setMove({ file, path: '', folders: [], loading: true });
    const result = await window.quicktalk.listFolders('');
    setMove((current) =>
      current && current.file.id === file.id
        ? {
            ...current,
            loading: false,
            folders: result.ok ? result.data.folders : []
          }
        : current
    );
    if (!result.ok) setNotice(result.error.message);
  }

  async function navigateMove(path: string, file: FileEntry) {
    setMove((current) => (current ? { ...current, path, loading: true } : current));
    const result = await window.quicktalk.listFolders(path);
    setMove((current) =>
      current && current.file.id === file.id
        ? {
            ...current,
            loading: false,
            folders: result.ok ? result.data.folders : []
          }
        : current
    );
    if (!result.ok) setNotice(result.error.message);
  }

  async function moveToCurrent() {
    if (!move) return;
    const parent = move.file.path.includes('/')
      ? move.file.path.slice(0, move.file.path.lastIndexOf('/'))
      : '';
    if (move.path === parent) {
      setNotice('文件已经在这个文件夹');
      return;
    }
    const result = await window.quicktalk.updateFile(move.file.id, { path: move.path });
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setMove(null);
    setNotice('文件已移动', 'ok');
    setReloadKey((value) => value + 1);
  }

  async function createFolder() {
    const name = window.prompt('新建文件夹');
    if (!name?.trim()) return;
    const result = await window.quicktalk.createFolder(path, name.trim());
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setNotice('文件夹已创建', 'ok');
    setReloadKey((value) => value + 1);
  }

  async function renameFolder(folder: { name: string; path: string }) {
    setFolderMenu(null);
    const name = window.prompt('重命名文件夹', folder.name);
    if (!name?.trim() || name.trim() === folder.name) return;
    const result = await window.quicktalk.renameFolder(folder.path, name.trim());
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setNotice('文件夹已重命名', 'ok');
    setReloadKey((value) => value + 1);
  }

  async function deleteFolder(folder: { name: string; path: string }) {
    setFolderMenu(null);
    if (!window.confirm(`删除文件夹「${folder.name}」？仅支持删除空文件夹。`)) return;
    const result = await window.quicktalk.deleteFolder(folder.path);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setNotice('文件夹已删除', 'ok');
    setReloadKey((value) => value + 1);
  }

  async function deleteFile(file: FileEntry) {
    setMenu(null);
    if (!window.confirm(`删除「${file.name}」？文件会移入回收目录。`)) return;
    setNotice('');
    const result = await window.quicktalk.deleteFile(file.id);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setReloadKey((value) => value + 1);
  }

  useEffect(() => {
    if (!menu && !folderMenu) return undefined;
    const close = () => {
      setMenu(null);
      setFolderMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', escape);
    };
  }, [menu, folderMenu]);

  useEffect(() => {
    if (!preview) return undefined;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPreview(null);
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [preview]);

  if (showPhrases) {
    return (
      <PhraseScreen
        session={session}
        onLogout={onLogout}
        onShowFiles={() => setShowPhrases(false)}
        onOpenSettings={onOpenSettings}
      />
    );
  }

  return (
    <div className="main">
      <header className="topbar">
        <div className="brandline">
          <Mark />
          <span>QuickTalk-千树聊单助手</span>
          <span className="net"><i />在线</span>
        </div>
        <div className="topbaracts">
          <button className="textbtn" data-guide="settings" onClick={onOpenSettings}>设置</button>
          <button className="textbtn" onClick={onLogout}>退出</button>
        </div>
      </header>

      <nav className="tabs" data-guide="tabs" aria-label="内容类型">
        <button className="active">素材</button>
        <button data-guide="phrases" onClick={() => setShowPhrases(true)}>快捷语</button>
        <span className="rootpath">{session.root?.path ?? '未配置目录'}</span>
      </nav>

      <div className="searchrow" data-guide="search">
        <input
          className="searchinput"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索当前文件夹…"
        />
        <button className="toolbtn uploadbtn" data-guide="upload" onClick={uploadFile} disabled={uploading}>
          {uploading ? '上传中…' : '上传'}
        </button>
        <span className="toolbtn">目录</span>
      </div>
      {notice ? <div className={`inlineerror ${noticeTone === 'ok' ? 'ok' : ''}`}>{notice}</div> : null}

      <Breadcrumbs path={path} onNavigate={(next) => { setPath(next); setQuery(''); }} />

      <main className="content" data-guide="content">
        {loading ? (
          <div className="skeleton-grid">
            {Array.from({ length: 4 }).map((_, index) => (
              <div className="skeleton-card" key={index}>
                <span />
                <i />
                <b />
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="empty">
            <b>读取失败</b>
            <p>{error}</p>
            <button className="secondary" onClick={() => setReloadKey((value) => value + 1)}>重试</button>
          </div>
        ) : isEmpty ? (
          <div className="empty">
            <b>{query.trim() ? '没有找到匹配的素材' : '这个文件夹还没有素材'}</b>
            <p>{query.trim() ? '换个关键词，或清除搜索后再试。' : '把商品图、视频拖进来，或点击上传。'}</p>
          </div>
        ) : (
          <>
            {data && data.folders.length > 0 ? (
              <section>
                <h2 className="sectionhead">文件夹</h2>
                <div className="folderlist">
                  {data.folders.map((folder) => (
                    <button
                      className="folderrow"
                      key={folder.path}
                      onClick={() => { setPath(folder.path); setQuery(''); }}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        setFolderMenu({
                          folder,
                          x: Math.min(event.clientX, window.innerWidth - 132),
                          y: Math.min(event.clientY, window.innerHeight - 100)
                        });
                      }}
                    >
                      <span className="foldermini"><FolderIcon /></span>
                      <span className="foldername">{folder.name}</span>
                      <span className="chev">›</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
            {data && data.files.length > 0 ? (
              <section>
                <h2 className="sectionhead">素材</h2>
                <div className="grid">
                  {data.files.map((file) => (
                    <div
                      className={file.kind === 'image' ? 'entry clickable' : 'entry'}
                      key={file.id}
                      onClick={() => openPreview(file)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        setMenu({
                          file,
                          x: Math.min(event.clientX, window.innerWidth - 132),
                          y: Math.min(event.clientY, window.innerHeight - 140)
                        });
                      }}
                    >
                      <FileThumb file={file} />
                      <b title={file.name}>{file.name}</b>
                      <small>{formatBytes(file.size_bytes)} · {formatDate(file.mtime)}</small>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </>
        )}
      </main>

      <footer className="actionbar">
        <span>{query.trim() ? `搜索「${query.trim()}」` : '上传、预览、取用已接入 · 失败自动复制'}</span>
        <span className="actionright">
          <button className="textbtn" onClick={createFolder}>+ 新建文件夹</button>
          <span className="selected">已选 0 项</span>
        </span>
      </footer>

      {menu ? (
        <div className="ctxoverlay" onClick={() => setMenu(null)} onContextMenu={(event) => event.preventDefault()}>
          <div className="ctxmenu" style={{ left: menu.x, top: menu.y }} onClick={(event) => event.stopPropagation()}>
            <button className="neutral" onClick={() => renameFile(menu.file)}>重命名</button>
            <button className="neutral" onClick={() => openMove(menu.file)}>移动到…</button>
            <div className="ctxsep" />
            <button onClick={() => deleteFile(menu.file)}>删除</button>
          </div>
        </div>
      ) : null}

      {folderMenu ? (
        <div className="ctxoverlay" onClick={() => setFolderMenu(null)} onContextMenu={(event) => event.preventDefault()}>
          <div className="ctxmenu" style={{ left: folderMenu.x, top: folderMenu.y }} onClick={(event) => event.stopPropagation()}>
            <button className="neutral" onClick={() => renameFolder(folderMenu.folder)}>重命名</button>
            <div className="ctxsep" />
            <button onClick={() => deleteFolder(folderMenu.folder)}>删除</button>
          </div>
        </div>
      ) : null}

      {move ? (
        <div className="modaloverlay" onClick={() => setMove(null)}>
          <div className="editcard movedialog" onClick={(event) => event.stopPropagation()}>
            <div className="previewhead">
              <b>移动「{move.file.name}」</b>
              <button className="previewclose" onClick={() => setMove(null)} aria-label="关闭">×</button>
            </div>
            <div className="movecrumbs">
              <button onClick={() => navigateMove('', move.file)}>全部</button>
              {move.path.split('/').filter(Boolean).map((segment, index, list) => {
                const path = list.slice(0, index + 1).join('/');
                return (
                  <span key={path}>
                    <i>›</i>
                    <button onClick={() => navigateMove(path, move.file)}>{segment}</button>
                  </span>
                );
              })}
            </div>
            <div className="movebody">
              {move.loading ? (
                <p className="movehint">正在加载文件夹…</p>
              ) : move.folders.length === 0 ? (
                <p className="movehint">没有子文件夹，可直接移动到这里</p>
              ) : (
                move.folders.map((folder) => (
                  <button className="moverow" key={folder.path} onClick={() => navigateMove(folder.path, move.file)}>
                    <span>{folder.name}</span>
                    <span className="chev">›</span>
                  </button>
                ))
              )}
            </div>
            <div className="phraseactions">
              <span className="movehint">目标：{move.path || '全部'}</span>
              <button className="copybtn" onClick={moveToCurrent}>移动到这里</button>
            </div>
          </div>
        </div>
      ) : null}

      {preview ? (
        <div
          className="previewoverlay"
          onClick={() => {
            setPreview(null);
                  }}
        >
          <div className="previewcard" onClick={(event) => event.stopPropagation()}>
            <div className="previewhead">
              <b>{preview.file.name}</b>
              <button
                className="previewclose"
                onClick={() => {
                  setPreview(null);
                                setPreviewMessage('');
                }}
                aria-label="关闭预览"
              >
                ×
              </button>
            </div>
            <div className="previewbody">
              {preview.loading ? (
                <span>正在加载预览…</span>
              ) : preview.src ? (
                <img src={preview.src} alt={preview.file.name} />
              ) : (
                <span>{preview.error || '无法预览'}</span>
              )}
            </div>
            <div className="previewfoot">
              <span>
                {previewMessage ||
                  (pasteTarget
                    ? `目标：${pasteTarget.name}；取用会恢复该窗口并粘贴`
                    : '未记录聊天窗口：先点一下聊天窗口，再回来取用')}
              </span>
              <div className="previewactions">
                <button
                  className="secondary small"
                  onClick={() => copyPreviewImage(preview.file)}
                  disabled={!preview.src || copying || taking}
                >
                  {copying ? '复制中…' : '仅复制'}
                </button>
                <button
                  className="copybtn"
                  onClick={() => takePreviewImage(preview.file)}
                  disabled={!preview.src || copying || taking}
                >
                  {taking ? '取用中…' : '取用'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState<SessionView | null>(null);
  const [screen, setScreen] = useState<Screen>('loading');
  const [fatal, setFatal] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);

  function applySession(next: SessionView) {
    setSession(next);
    if (!next.authenticated) setScreen('login');
    else if (next.mustChangePassword) setScreen('change-password');
    else setScreen('main');
  }

  useEffect(() => {
    if (screen !== 'main' || !session) return;
    if (!localStorage.getItem('quicktalk_onboarding_v1')) setGuideOpen(true);
  }, [screen, session]);

  useEffect(() => {
    let active = true;
    void window.quicktalk.getSession().then((result) => {
      if (!active) return;
      if (result.ok) applySession(result.data);
      else {
        setFatal(result.error.message);
        setScreen('login');
      }
    });
    return () => {
      active = false;
    };
  }, []);

  async function logout() {
    const result = await window.quicktalk.logout();
    if (result.ok) applySession(result.data);
  }

  if (screen === 'loading') {
    return <div className="loading">正在连接网关…</div>;
  }

  if (screen === 'login') {
    return (
      <>
        {fatal ? <div className="fatal">{fatal}</div> : null}
        <LoginScreen onSuccess={applySession} />
      </>
    );
  }

  if (screen === 'change-password' && session) {
    return <ChangePasswordScreen session={session} onSuccess={applySession} onLogout={logout} />;
  }

  if (screen === 'main' && session) {
    return (
      <>
        <MainScreen session={session} onLogout={logout} onOpenSettings={() => setSettingsOpen(true)} />
        {settingsOpen ? (
          <SettingsScreen
            session={session}
            onClose={() => setSettingsOpen(false)}
            onSession={applySession}
            onLogout={logout}
            onShowGuide={() => {
              setSettingsOpen(false);
              setGuideOpen(true);
            }}
          />
        ) : null}
        {guideOpen ? (
          <Onboarding
            onDone={() => {
              localStorage.setItem('quicktalk_onboarding_v1', '1');
              setGuideOpen(false);
            }}
          />
        ) : null}
      </>
    );
  }

  return <div className="loading">正在加载…</div>;
}
