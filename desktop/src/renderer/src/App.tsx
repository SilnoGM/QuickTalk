import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';
import type {
  ApiResult,
  BrowseData,
  FileEntry,
  FileUsage,
  NetworkDiagnosis,
  SessionView,
  SetupState,
  UploadBatchResult
} from '../../shared/types';
import PhraseScreen from './PhraseScreen';
import SettingsScreen from './SettingsScreen';
import Onboarding from './Onboarding';
import SetupScreen from './SetupScreen';
import NetworkRepairModal from './NetworkRepairModal';
import { PromptProvider, usePrompt } from './PromptDialog';
import FolderTree from './FolderTree';
import { Icon } from './Icons';
import Mark from './BrandMark';

type Screen = 'loading' | 'setup' | 'login' | 'change-password' | 'main';

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function formatDate(value: string) {
  return new Date(value).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

// 递归「全部」视图里文件夹卡片显示相对当前目录的路径，便于区分不同层级的同名文件夹。
function relativeFolderPath(folderPath: string, currentPath: string) {
  if (!currentPath) return folderPath;
  const prefix = `${currentPath}/`;
  return folderPath.startsWith(prefix) ? folderPath.slice(prefix.length) : folderPath;
}

function folderParentLabel(folderPath: string, currentPath: string) {
  const relative = relativeFolderPath(folderPath, currentPath);
  const index = relative.lastIndexOf('/');
  return index >= 0 ? relative.slice(0, index) : '';
}

type UploadRow = {
  name: string;
  status: 'waiting' | 'uploading' | 'done' | 'error';
  error?: string;
  retryable?: boolean;
  percent?: number;
};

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

function FileThumb({ file, compact = false }: { file: FileEntry; compact?: boolean }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if ((file.kind !== 'image' && file.kind !== 'video') || file.thumb_status === 'failed') {
      return undefined;
    }
    let active = true;
    void window.quicktalk.getThumbnail(file.id, file.mtime).then((result) => {
      if (active && result.ok) setSrc(result.data);
    });
    return () => {
      active = false;
    };
  }, [file.id, file.kind, file.mtime, file.thumb_status]);

  if ((file.kind === 'image' || file.kind === 'video') && src) {
    return (
      <span className={`thumb ${file.kind} ${compact ? 'compact' : ''}`}>
        <img src={src} alt="" draggable={false} />
      </span>
    );
  }
  return (
    <span className={`thumb ${file.kind} ${compact ? 'compact' : ''}`}>
      <FileIcon kind={file.kind} />
    </span>
  );
}

function mediaUrl(file: FileEntry) {
  return `qtmedia://media/${file.id}?v=${encodeURIComponent(file.mtime)}`;
}

// 重命名只允许改主文件名；后缀从原文件名拆出并固定，保留原始大小写。
function splitFileName(name: string) {
  const index = name.lastIndexOf('.');
  return index > 0
    ? { base: name.slice(0, index), suffix: name.slice(index) }
    : { base: name, suffix: '' };
}

function LoginScreen({ onSuccess }: { onSuccess: (session: SessionView) => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState('');
  const [diagnosis, setDiagnosis] = useState<NetworkDiagnosis | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);
  const [repairOpen, setRepairOpen] = useState(false);

  useEffect(() => {
    let active = true;
    void window.quicktalk.getPreferences().then((result) => {
      if (active && result.ok) setVersion(result.data.version);
    });
    return () => {
      active = false;
    };
  }, []);

  async function runDiagnosis() {
    setDiagnosing(true);
    const result = await window.quicktalk.diagnoseNetwork();
    setDiagnosing(false);
    if (result.ok) setDiagnosis(result.data);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setDiagnosis(null);
    setBusy(true);
    const result = await window.quicktalk.login({ username, password });
    setBusy(false);
    if (result.ok) {
      onSuccess(result.data);
      return;
    }
    setError(result.error.message);
    if (result.error.code === 'NETWORK_ERROR') {
      await runDiagnosis();
    }
  }

  return (
    <>
      <div className="auth">
        <div className="authhead">
          <div className="brandline">
            <Mark />
            <span>QuickTalk-千树聊单助手</span>
          </div>
          <span className="authversion">
            办公室局域网{version ? ` · v${version}` : ''}
          </span>
        </div>
        <form className="authbody" onSubmit={submit}>
          <h2>登录</h2>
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
          {diagnosis ? (
            <div className={`logindiag ${diagnosis.ok ? 'ok' : 'error'}`}>
              <div className="logindiagmsg">{diagnosis.message}</div>
              <div className="logindiagchecks">
                {diagnosis.checks.map((check) => (
                  <span
                    key={check.key}
                    className={check.ok ? 'ok' : 'bad'}
                    title={check.detail}
                  >
                    {check.ok ? '✓' : '✕'} {check.label}
                  </span>
                ))}
              </div>
              <div className="logindiactions">
                <button
                  type="button"
                  className="textbtn"
                  disabled={diagnosing}
                  onClick={() => void runDiagnosis()}
                >
                  {diagnosing ? '诊断中…' : '重新诊断'}
                </button>
                <button
                  type="button"
                  className="textbtn"
                  onClick={() => setRepairOpen(true)}
                >
                  修复 DNS
                </button>
              </div>
            </div>
          ) : diagnosing ? (
            <div className="logindiag">
              <div className="logindiagmsg">正在诊断网络…</div>
            </div>
          ) : null}
          <button className="primary" type="submit" disabled={busy}>
            {busy ? '登录中…' : '登录'}
          </button>
          <p className="authhint">
            登录后会绑定本机；每个账号最多 2 台，设备满时需联系管理员解绑。首次登录后必须修改密码。
          </p>
          <button
            type="button"
            className="loginrepairlink"
            onClick={() => setRepairOpen(true)}
          >
            无法连接 NAS？网络诊断 / 修复 DNS
          </button>
        </form>
        <p className="authcopyright">
          © {new Date().getFullYear()} QuickTalk-千树聊单助手 版权所有
        </p>
      </div>
      {repairOpen ? <NetworkRepairModal onClose={() => setRepairOpen(false)} /> : null}
    </>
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
        <span className="subtitle">修改密码</span>
        <span className="wspacer" />
        <button className="btn pri" type="submit" form="change-password-form" disabled={busy}>
          {busy ? '保存中…' : '保存'}
        </button>
      </header>
      <form className="subbody" id="change-password-form" onSubmit={submit}>
        <div className="authbanner">首次登录，请先修改初始密码 123456；修改后才能进入主面板</div>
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
        <div className="authnote">修改成功后，其他设备上的登录会被撤销，需要使用新密码重新登录。</div>
      </form>
    </div>
  );
}

function Breadcrumbs({ path, onNavigate }: { path: string; onNavigate: (path: string) => void }) {
  const segments = path.split('/').filter(Boolean);
  return (
    <div className="crumb">
      <button className={segments.length === 0 ? 'cur' : ''} onClick={() => onNavigate('')}>全部</button>
      {segments.map((segment, index) => (
        <span key={`${segment}-${index}`}>
          <i>›</i>
          <button
            className={index === segments.length - 1 ? 'cur' : ''}
            onClick={() => onNavigate(segments.slice(0, index + 1).join('/'))}
          >
            {segment}
          </button>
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
  const prompt = usePrompt();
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
  const [cancellingUpload, setCancellingUpload] = useState(false);
  const [uploadRows, setUploadRows] = useState<UploadRow[]>([]);
  const [uploadBatchId, setUploadBatchId] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const dragDepth = useRef(0);
  const [menu, setMenu] = useState<{ file: FileEntry; x: number; y: number } | null>(null);
  const [showPhrases, setShowPhrases] = useState(false);
  const [treeOpen, setTreeOpen] = useState(false);
  const [view, setView] = useState<'grid' | 'list'>(() =>
    localStorage.getItem('quicktalk_file_view') === 'list' ? 'list' : 'grid'
  );
  const [filterOpen, setFilterOpen] = useState(false);
  const [kindFilter, setKindFilter] = useState<'all' | 'image' | 'video' | 'document'>('all');
  const [sortBy, setSortBy] = useState<'mtime' | 'name' | 'recent' | 'popular'>('mtime');
  const [query, setQuery] = useState('');
  const [folderMenu, setFolderMenu] = useState<{ folder: { name: string; path: string }; x: number; y: number } | null>(null);
  const [preview, setPreview] = useState<{
    file: FileEntry;
    src: string | null;
    poster: string | null;
    loading: boolean;
    error: string;
  } | null>(null);
  const [zoom, setZoom] = useState(100);
  const [move, setMove] = useState<{
    file: FileEntry;
    path: string;
    folders: Array<{ name: string; path: string }>;
    loading: boolean;
  } | null>(null);
  const [copying, setCopying] = useState(false);
  const [taking, setTaking] = useState(false);
  const [preparingIds, setPreparingIds] = useState<Set<string>>(() => new Set());
  const [previewMessage, setPreviewMessage] = useState('');
  const [pasteTarget, setPasteTarget] = useState<{ name: string } | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [fileUsage, setFileUsage] = useState<FileUsage | null>(null);
  const [offline, setOffline] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false);
  const prefetchTimer = useRef<number | null>(null);
  const draggingOutRef = useRef(false);
  const draggingOutTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (prefetchTimer.current) window.clearTimeout(prefetchTimer.current);
      if (draggingOutTimer.current) window.clearTimeout(draggingOutTimer.current);
    };
  }, []);

  function clearDragOut() {
    draggingOutRef.current = false;
    if (draggingOutTimer.current) {
      window.clearTimeout(draggingOutTimer.current);
      draggingOutTimer.current = null;
    }
  }

  function dragInput(file: FileEntry) {
    return {
      fileId: file.id,
      version: file.mtime,
      name: file.name,
      size: file.size_bytes
    };
  }

  function prepareDragSoon(file: FileEntry) {
    if (offline) return;
    if (prefetchTimer.current) window.clearTimeout(prefetchTimer.current);
    prefetchTimer.current = window.setTimeout(() => {
      prefetchTimer.current = null;
      // 大文件 hover 不预热，避免鼠标扫过列表就下载视频；按下时再预热。
      if (file.size_bytes > 100 * 1024 * 1024) return;
      void window.quicktalk.prepareDrag(dragInput(file));
    }, 300);
  }

  function cancelPrepareDrag() {
    if (prefetchTimer.current) {
      window.clearTimeout(prefetchTimer.current);
      prefetchTimer.current = null;
    }
  }

  function prepareDragNow(file: FileEntry) {
    if (offline) return;
    cancelPrepareDrag();
    setPreparingIds((current) => {
      if (current.has(file.id)) return current;
      const next = new Set(current);
      next.add(file.id);
      return next;
    });
    void window.quicktalk.prepareDrag(dragInput(file)).then(() => {
      setPreparingIds((current) => {
        if (!current.has(file.id)) return current;
        const next = new Set(current);
        next.delete(file.id);
        return next;
      });
    });
  }

  function handleDragStart(event: DragEvent<HTMLElement>, file: FileEntry) {
    // 阻止浏览器默认的网页图片拖拽，改由主进程生成真实文件的原生拖拽。
    event.preventDefault();
    cancelPrepareDrag();
    if (offline) {
      setNotice('当前离线，无法拖拽素材');
      return;
    }
    // 原生拖拽事件同样带 Files 类型，标记“这是自家拖出”，避免面板把它当成外部拖入。
    draggingOutRef.current = true;
    if (draggingOutTimer.current) window.clearTimeout(draggingOutTimer.current);
    draggingOutTimer.current = window.setTimeout(() => {
      draggingOutTimer.current = null;
      draggingOutRef.current = false;
    }, 8000);
    void window.quicktalk.dragFile(dragInput(file)).then((result) => {
      if (!result.ok) {
        clearDragOut();
        setNotice(result.error.message || '拖拽失败');
      }
    });
  }

  useEffect(() => {
    let cancelled = false;
    void window.quicktalk.getPanelPinned().then((result) => {
      if (!cancelled && result.ok) setPinned(result.data.pinned);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    // 素材管理窗口是独立窗口；回到面板时刷新一次，避免继续显示管理前的旧列表。
    const onFocus = () => setReloadKey((value) => value + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  async function togglePinned() {
    const result = await window.quicktalk.setPanelPinned(!pinned);
    if (result.ok) setPinned(result.data.pinned);
  }

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      setError('');
      void window.quicktalk.listFiles(path, query.trim() || undefined, true).then((result) => {
        if (!active) return;
        setLoading(false);
        if (result.ok) {
          setData(result.data);
          setOffline(false);
        } else if (result.error.code === 'AUTH_REQUIRED' || result.error.code === 'DEVICE_REVOKED') {
          onLogout();
        } else {
          setError(result.error.message);
          setOffline(result.error.code === 'NETWORK_ERROR');
        }
      });
    }, 220);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [path, query, reloadKey, onLogout]);

  useEffect(() => {
    let active = true;
    void window.quicktalk.getFileUsage().then((result) => {
      if (active && result.ok) setFileUsage(result.data);
    });
    return () => {
      active = false;
    };
  }, [reloadKey]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'd') {
        event.preventDefault();
        setTreeOpen((value) => !value);
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);

  useEffect(() => {
    return window.quicktalk.onUploadProgress((progress) => {
      if (progress.phase === 'start') {
        setUploadBatchId(progress.batchId);
        setUploadRows(
          progress.items.map((name) => ({ name, status: 'waiting' as const }))
        );
        return;
      }
      if (progress.phase === 'item') {
        setUploadRows((rows) => {
          const next = rows.slice();
          while (next.length < progress.total) {
            next.push({ name: '', status: 'waiting' });
          }
          next[progress.index] = {
            name: progress.name,
            status: progress.status,
            error: progress.error,
            retryable: progress.retryable,
            percent: progress.percent
          };
          return next;
        });
        return;
      }
      setCancellingUpload(false);
    });
  }, []);

  useEffect(() => {
    const resetDrag = () => {
      dragDepth.current = 0;
      setDragActive(false);
      clearDragOut();
    };
    // 不用 dragend：dragstart 被 preventDefault 后它可能立刻触发，会提前清掉“自家拖出”标记。
    window.addEventListener('drop', resetDrag);
    window.addEventListener('pointerdown', resetDrag);
    window.addEventListener('pointerup', resetDrag);
    return () => {
      window.removeEventListener('drop', resetDrag);
      window.removeEventListener('pointerdown', resetDrag);
      window.removeEventListener('pointerup', resetDrag);
    };
  }, []);

  const visibleFiles = (data?.files ?? [])
    .filter((file) => kindFilter === 'all' || file.kind === kindFilter)
    .sort((left, right) => {
      if (sortBy === 'name') return left.name.localeCompare(right.name, 'zh-CN');
      if (sortBy === 'recent') {
        const leftUsed = left.last_used_at ? new Date(left.last_used_at).getTime() : 0;
        const rightUsed = right.last_used_at ? new Date(right.last_used_at).getTime() : 0;
        if (leftUsed !== rightUsed) return rightUsed - leftUsed;
      }
      if (sortBy === 'popular') {
        const diff = (right.use_count ?? 0) - (left.use_count ?? 0);
        if (diff !== 0) return diff;
      }
      return new Date(right.mtime).getTime() - new Date(left.mtime).getTime();
    });
  const visibleFolders = [...(data?.folders ?? [])].sort((left, right) => {
    const byName = left.name.localeCompare(right.name, 'zh-Hant');
    return byName !== 0 ? byName : left.path.localeCompare(right.path, 'zh-Hant');
  });
  // 顶部 chips 只展示当前目录的直属子文件夹；递归响应包含全部后代文件夹。
  const directFolders = visibleFolders.filter((folder) => {
    const index = folder.path.lastIndexOf('/');
    const parent = index >= 0 ? folder.path.slice(0, index) : '';
    return parent === path;
  });
  const isEmpty = data && visibleFolders.length === 0 && visibleFiles.length === 0;
  const netState = offline ? 'offline' : loading && !data ? 'connecting' : 'online';
  const netLabel = netState === 'offline' ? '离线' : netState === 'connecting' ? '连接中' : '在线';
  const selectedFiles = visibleFiles.filter((file) => selectedIds.has(file.id));
  const selectedImages = selectedFiles.filter((file) => file.kind === 'image');
  const selectedNonImages = selectedFiles.length - selectedImages.length;
  const activeUploadIndex = uploadRows.findIndex((row) => row.status === 'uploading');
  const finishedUploads = uploadRows.filter(
    (row) => row.status === 'done' || row.status === 'error'
  ).length;
  const failedUploads = uploadRows.filter((row) => row.status === 'error').length;
  const cancelledUploads = uploadRows.filter(
    (row) => row.status === 'error' && row.error === '已取消'
  ).length;
  const uploadTitle = uploading
    ? `正在上传 ${activeUploadIndex >= 0 ? activeUploadIndex + 1 : finishedUploads}/${uploadRows.length}`
    : cancelledUploads > 0
      ? '已取消上传'
      : failedUploads > 0
        ? `上传完成，${failedUploads} 个失败`
        : '上传完成';

  useEffect(() => {
    setSelectedIds(new Set());
    setAnchorId(null);
  }, [path, query, kindFilter, sortBy]);

  function toggleSelect(fileId: string, additive: boolean) {
    setSelectedIds((current) => {
      const next = new Set(additive ? current : new Set<string>());
      if (additive && current.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
    setAnchorId(fileId);
  }

  function handleFileClick(event: React.MouseEvent, file: FileEntry) {
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      toggleSelect(file.id, true);
      return;
    }
    if (event.shiftKey && anchorId) {
      event.preventDefault();
      const start = visibleFiles.findIndex((item) => item.id === anchorId);
      const end = visibleFiles.findIndex((item) => item.id === file.id);
      if (start >= 0 && end >= 0) {
        const [from, to] = start < end ? [start, end] : [end, start];
        setSelectedIds(new Set(visibleFiles.slice(from, to + 1).map((item) => item.id)));
      }
      return;
    }
    openPreview(file);
  }

  async function takeSelected() {
    const images = selectedImages;
    if (images.length === 0) {
      setNotice('视频/文件请直接拖到聊天窗口发送');
      return;
    }
    const skipped = selectedFiles.length - images.length;
    if (images.length > 1 && !window.confirm(`将依次取用 ${images.length} 张图片，可能只保留最后一次粘贴结果，继续？`)) {
      return;
    }
    setTaking(true);
    setNotice('');
    let pasted = true;
    for (const file of images) {
      const result = await window.quicktalk.takeImage(file.id);
      if (!result.ok) {
        setNotice(result.error.message);
        pasted = false;
        break;
      }
      if (!result.data.pasted) {
        pasted = false;
        setNotice(result.data.message || '已复制，请手动粘贴');
        break;
      }
    }
    setTaking(false);
    setReloadKey((value) => value + 1);
    if (pasted) {
      const base = images.length > 1 ? `已取用 ${images.length} 张图片` : '已粘贴到聊天窗口';
      setNotice(skipped > 0 ? `${base}；另有 ${skipped} 项请拖到聊天窗口` : base, 'ok');
    }
  }

  async function copySelected() {
    const images = selectedImages;
    if (images.length === 0) {
      setNotice('视频/文件请直接拖到聊天窗口发送');
      return;
    }
    const skipped = selectedFiles.length - images.length;
    setCopying(true);
    setNotice('');
    for (const file of images) {
      const result = await window.quicktalk.copyImage(file.id);
      if (!result.ok) {
        setNotice(result.error.message);
        setCopying(false);
        return;
      }
    }
    setCopying(false);
    setReloadKey((value) => value + 1);
    const base = images.length > 1 ? `已复制 ${images.length} 张图片` : '已复制，请手动粘贴';
    setNotice(skipped > 0 ? `${base}；另有 ${skipped} 项请拖到聊天窗口` : base, 'ok');
  }

  async function deleteSelected() {
    if (selectedFiles.length === 0) return;
    if (!window.confirm(`删除选中的 ${selectedFiles.length} 个文件？文件会移入回收目录。`)) return;
    for (const file of selectedFiles) {
      const result = await window.quicktalk.deleteFile(file.id);
      if (!result.ok) {
        setNotice(result.error.message);
        return;
      }
    }
    setNotice(`已删除 ${selectedFiles.length} 个文件`, 'ok');
    setSelectedIds(new Set());
    setAnchorId(null);
    setReloadKey((value) => value + 1);
  }

  function toggleView() {
    setView((current) => {
      const next = current === 'grid' ? 'list' : 'grid';
      localStorage.setItem('quicktalk_file_view', next);
      return next;
    });
  }

  function applyUploadResult(result: ApiResult<UploadBatchResult>) {
    if (!result.ok) {
      if (result.error.code === 'AUTH_REQUIRED' || result.error.code === 'DEVICE_REVOKED') {
        onLogout();
        return;
      }
      setNotice(result.error.message);
      return;
    }
    if (result.data.cancelled) return;
    const results = result.data.results ?? [];
    const done = results.filter((item) => item.ok).length;
    const failed = results.length - done;
    if (failed > 0) {
      setNotice(`${failed} 个文件上传失败，可在上传卡片中重试`);
    } else if (done > 0) {
      setNotice(`已上传 ${done} 个文件`, 'ok');
    }
    if (done > 0) setReloadKey((value) => value + 1);
  }

  function resetUploadCard() {
    setUploadRows([]);
    setUploadBatchId(null);
    setCancellingUpload(false);
  }

  async function uploadFile() {
    if (uploading) return;
    setNotice('');
    resetUploadCard();
    setUploading(true);
    try {
      applyUploadResult(await window.quicktalk.uploadBatch(path));
    } catch {
      setNotice('上传失败，请重试');
    } finally {
      setUploading(false);
      setCancellingUpload(false);
    }
  }

  async function uploadDropped() {
    if (uploading) {
      setNotice('请等待当前上传完成');
      return;
    }
    if (offline) {
      setNotice('网关离线，暂时无法上传');
      return;
    }
    setNotice('');
    resetUploadCard();
    setUploading(true);
    try {
      applyUploadResult(await window.quicktalk.uploadDropped(path));
    } catch {
      setNotice('上传失败，请重试');
    } finally {
      setUploading(false);
      setCancellingUpload(false);
    }
  }

  async function retryUpload() {
    if (!uploadBatchId || uploading) return;
    setUploading(true);
    try {
      applyUploadResult(await window.quicktalk.retryUpload(uploadBatchId));
    } catch {
      setNotice('重试失败，请检查网络后再试');
    } finally {
      setUploading(false);
    }
  }

  async function cancelUpload() {
    if (!uploadBatchId || cancellingUpload) return;
    setCancellingUpload(true);
    try {
      const result = await window.quicktalk.cancelUpload(uploadBatchId);
      if (!result.ok) {
        setCancellingUpload(false);
        setNotice(result.error.message);
        return;
      }
      // 批次已结束或记录已过期时不会再有结果回来，直接恢复按钮，避免一直显示“取消中”。
      if (!result.data.cancelled) setCancellingUpload(false);
    } catch {
      setCancellingUpload(false);
      setNotice('取消失败，请重试');
    }
  }

  function closeUploadCard() {
    if (!uploading) resetUploadCard();
  }

  function hasFileDrag(event: DragEvent<HTMLDivElement>) {
    return Array.from(event.dataTransfer.types).includes('Files');
  }

  function handleDragEnter(event: DragEvent<HTMLDivElement>) {
    // 自家拖出的原生拖拽也会带 Files，不能当成外部文件显示上传层。
    if (!hasFileDrag(event) || draggingOutRef.current) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragActive(true);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    if (!hasFileDrag(event)) return;
    // 无论是否自家拖出都阻止默认文件导航；自家拖出不显示“松开即可上传”。
    event.preventDefault();
    if (draggingOutRef.current) return;
    event.dataTransfer.dropEffect = 'copy';
  }

  function handleDragLeave() {
    // dragleave 的 dataTransfer.types 在部分平台为空，不能再用它判断。
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    if (draggingOutRef.current) {
      clearDragOut();
      return;
    }
    if (hasFileDrag(event)) void uploadDropped();
  }

  function closePreview() {
    setPreview(null);
    setPreviewMessage('');
    setZoom(100);
  }

  async function openPreview(file: FileEntry) {
    if (file.kind !== 'image' && file.kind !== 'video') return;
    setNotice('');
    setPreviewMessage('');
    setZoom(100);
    setPasteTarget(null);

    if (file.kind === 'video') {
      // 视频直接走 Range 流式预览，不预热原文件，避免打开预览就整份下载。
      setPreview({ file, src: mediaUrl(file), poster: null, loading: false, error: '' });
      if (file.thumb_status !== 'failed') {
        void window.quicktalk.getThumbnail(file.id, file.mtime).then((result) => {
          if (!result.ok) return;
          setPreview((current) =>
            current && current.file.id === file.id ? { ...current, poster: result.data } : current
          );
        });
      }
      return;
    }

    void window.quicktalk.getPasteTarget().then((result) => {
      if (result.ok) setPasteTarget(result.data);
    });
    setPreview({ file, src: null, poster: null, loading: true, error: '' });
    // 打开预览通常意味着接下来要取用或拖拽，顺手把原文件预热到缓存。
    prepareDragNow(file);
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
      setReloadKey((value) => value + 1);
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
    setReloadKey((value) => value + 1);
    setPreviewMessage(
      result.data.pasted
        ? '已粘贴到聊天窗口'
        : `已复制，请手动粘贴${result.data.message ? `：${result.data.message}` : ''}`
    );
  }

  async function renameFile(file: FileEntry) {
    setMenu(null);
    const { base, suffix } = splitFileName(file.name);
    const name = await prompt({
      title: '重命名文件',
      initialValue: base,
      lockedSuffix: suffix,
      placeholder: '输入文件名'
    });
    const next = name?.trim();
    if (!next || next === file.name) return;
    if (suffix) {
      if (!next.toLowerCase().endsWith(suffix.toLowerCase())) {
        setNotice('只能修改文件名，不能修改扩展名');
        return;
      }
    } else if (next.includes('.')) {
      setNotice('只能修改文件名，不能添加扩展名');
      return;
    }
    const result = await window.quicktalk.updateFile(file.id, { name: next });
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
    const name = await prompt({ title: '新建文件夹', placeholder: '输入文件夹名称' });
    if (!name?.trim()) return;
    const result = await window.quicktalk.createFolder(path, name.trim());
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setNotice('文件夹已创建', 'ok');
    setReloadKey((value) => value + 1);
  }

  function openFileManager() {
    setTreeOpen(false);
    void window.quicktalk.openFilesWindow().then((result) => {
      if (!result.ok) setNotice(result.error.message);
    });
  }

  function navigateFolder(next: string) {
    setPath(next);
    setQuery('');
  }

  async function renameFolder(folder: { name: string; path: string }) {
    setFolderMenu(null);
    const name = await prompt({ title: '重命名文件夹', initialValue: folder.name, placeholder: '输入文件夹名称' });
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
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closePreview();
        return;
      }
      if (preview.file.kind !== 'image') return;
      if (event.key === '+' || event.key === '=') setZoom((value) => Math.min(200, value + 25));
      else if (event.key === '-') setZoom((value) => Math.max(50, value - 25));
      else if (event.key === '0') setZoom(100);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [preview]);

  if (showPhrases) {
    return (
      <PhraseScreen
        session={session}
        onLogout={onLogout}
        onShowFiles={() => setShowPhrases(false)}
        onOpenSettings={onOpenSettings}
        pinned={pinned}
        onTogglePin={togglePinned}
      />
    );
  }

  return (
    <div
      className={`main ${dragActive ? 'dragging' : ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <header className="titlebar">
        <div className="brand">
          <Mark />
          <span>QuickTalk-千树聊单助手</span>
          <span className={`net ${netState}`}><i />{netLabel}</span>
        </div>
        <span className="wspacer" />
        <button
          className={`wbtn ${pinned ? 'on' : ''}`}
          title={pinned ? '取消钉住' : '钉住窗口'}
          aria-pressed={pinned}
          onClick={() => void togglePinned()}
        >
          <Icon name={pinned ? 'pin-filled' : 'pin'} />
        </button>
        <button className="wbtn" title="设置" data-guide="settings" onClick={onOpenSettings}>
          <Icon name="sliders" />
        </button>
        <button className="wbtn" title="关闭" onClick={() => window.close()}>
          <Icon name="close" />
        </button>
      </header>

      {offline ? (
        <div className="banner">
          <Icon name="cloud-off" />
          网关离线，仅显示缓存内容
          <button className="retry" onClick={() => setReloadKey((value) => value + 1)}>重试</button>
        </div>
      ) : null}

      <nav className="tabs" data-guide="tabs" aria-label="内容类型">
        <button className="tab on">素材</button>
        <button className="tab" data-guide="phrases" onClick={() => { setTreeOpen(false); setShowPhrases(true); }}>快捷语</button>
      </nav>

      <div className="searchrow" data-guide="search">
        <label className="search">
          <Icon name="search" />
          <input
            className="searchinput"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索素材、标签…"
          />
        </label>
        <button
          className={`tool ${treeOpen ? 'on' : ''}`}
          title="目录"
          aria-expanded={treeOpen}
          onClick={() => setTreeOpen((value) => !value)}
        >
          <Icon name="folder" />
        </button>
        <button className="tool" title="切换视图" onClick={toggleView}>
          <Icon name={view === 'grid' ? 'list' : 'grid'} />
        </button>
        {treeOpen ? (
          <FolderTree
            onClose={() => setTreeOpen(false)}
            onNavigate={(next) => {
              setPath(next);
              setQuery('');
            }}
            onAuthError={onLogout}
            currentPath={path}
            onCreateFolder={createFolder}
            onOpenFileManager={openFileManager}
          />
        ) : null}
      </div>
      {notice ? <div className={`inlineerror ${noticeTone === 'ok' ? 'ok' : ''}`}>{notice}</div> : null}

      <Breadcrumbs path={path} onNavigate={(next) => { setPath(next); setQuery(''); }} />

      <div className="chips">
        <button className="chip on">全部</button>
        {directFolders.map((folder) => (
          <button
            className="chip"
            key={folder.path}
            onClick={() => navigateFolder(folder.path)}
          >
            {folder.name}
          </button>
        ))}
        <button
          className={`tool sm ${kindFilter !== 'all' || sortBy !== 'mtime' ? 'on' : ''}`}
          title="筛选"
          onClick={() => setFilterOpen(true)}
        >
          <Icon name="filter" />
        </button>
      </div>

      {filterOpen ? (
        <div className="filterbackdrop" onMouseDown={() => setFilterOpen(false)}>
          <div className="filterpop" onMouseDown={(event) => event.stopPropagation()}>
            <h6>文件类型</h6>
            <div className="fchips">
              {([
                ['all', '全部'],
                ['image', '图片'],
                ['video', '视频'],
                ['document', '文档']
              ] as const).map(([value, label]) => (
                <button
                  className={`chip ${kindFilter === value ? 'on' : ''}`}
                  key={value}
                  onClick={() => setKindFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            <h6>排序</h6>
            <button className="frow" onClick={() => setSortBy('mtime')}>
              <span className={`radio ${sortBy === 'mtime' ? 'on' : ''}`} />
              修改时间
            </button>
            <button className="frow" onClick={() => setSortBy('name')}>
              <span className={`radio ${sortBy === 'name' ? 'on' : ''}`} />
              名称
            </button>
            <button className="frow" onClick={() => setSortBy('recent')}>
              <span className={`radio ${sortBy === 'recent' ? 'on' : ''}`} />
              最近使用
            </button>
            <button className="frow" onClick={() => setSortBy('popular')}>
              <span className={`radio ${sortBy === 'popular' ? 'on' : ''}`} />
              常用
            </button>
            <div className="ffoot">
              <button
                className="btn ghost"
                onClick={() => { setKindFilter('all'); setSortBy('mtime'); }}
              >
                重置
              </button>
              <button className="btn pri" onClick={() => setFilterOpen(false)}>应用</button>
            </div>
          </div>
        </div>
      ) : null}

      {!loading && data?.truncated ? (
        <div className="banner">
          <Icon name="warning" />
          当前目录内容较多，仅显示部分文件夹和素材，请用搜索或进入子文件夹查看
        </div>
      ) : null}

      <main className="content" data-guide="content">
        {loading ? (
          <>
            <div className="skeleton-grid">
              {Array.from({ length: 4 }).map((_, index) => (
                <div className="skeleton-card" key={index}>
                  <span />
                  <i />
                  <b />
                </div>
              ))}
            </div>
            <div className="skhint"><span className="spin" />正在连接 NAS…</div>
          </>
        ) : error && !offline ? (
          <div className="empty">
            <b>读取失败</b>
            <p>{error}</p>
            <button className="secondary" onClick={() => setReloadKey((value) => value + 1)}>重试</button>
          </div>
        ) : !data ? (
          <div className="empty">
            <span className="emptymark"><Mark /></span>
            <h4>{offline ? '网关离线' : '正在准备素材'}</h4>
            <p>{offline ? '恢复网络连接后，把商品图、视频拖进来，或点击上传。' : '稍后再试，或点击重试。'}</p>
            <div className="emptyacts">
              <button className="btn pri" disabled={offline} onClick={uploadFile}>上传素材</button>
              <button className="btn" disabled={offline} onClick={() => void createFolder()}>新建文件夹</button>
            </div>
          </div>
        ) : isEmpty ? (
          <div className="empty">
            <span className="emptymark"><Mark /></span>
            <h4>
              {query.trim() || kindFilter !== 'all'
                ? '没有找到匹配的素材'
                : path
                  ? '这个文件夹下还没有文件夹和素材'
                  : '还没有文件夹和素材'}
            </h4>
            <p>
              {query.trim() || kindFilter !== 'all'
                ? '换个关键词或筛选条件后再试。'
                : offline
                  ? '恢复网络连接后，把商品图、视频拖进来，或点击上传。'
                  : '把商品图、视频拖进来，或点击上传。'}
            </p>
            {query.trim() || kindFilter !== 'all' ? (
              <button className="btn" onClick={() => { setQuery(''); setKindFilter('all'); }}>清除搜索与筛选</button>
            ) : (
              <div className="emptyacts">
                <button className="btn pri" disabled={offline} onClick={uploadFile}>上传素材</button>
                <button className="btn" disabled={offline} onClick={() => void createFolder()}>新建文件夹</button>
              </div>
            )}
          </div>
        ) : (
          <>
            {visibleFolders.length > 0 || visibleFiles.length > 0 ? (
              view === 'grid' ? (
                <div className="grid">
                  {visibleFolders.map((folder) => {
                    const relative = relativeFolderPath(folder.path, path);
                    const parentLabel = folderParentLabel(folder.path, path);
                    return (
                      <figure
                        className="thumbcard foldercard"
                        key={`folder:${folder.path}`}
                        title={`打开文件夹 ${relative}`}
                        onClick={() => navigateFolder(folder.path)}
                      >
                        <span className="thumb folder">
                          <Icon name="folder" />
                        </span>
                        <figcaption title={folder.name}>{folder.name}</figcaption>
                        {parentLabel ? (
                          <span className="foldermeta" title={relative}>{parentLabel}</span>
                        ) : null}
                      </figure>
                    );
                  })}
                  {visibleFiles.map((file) => (
                    <figure
                      className={`thumbcard ${selectedIds.has(file.id) ? 'selected' : ''}`}
                      key={file.id}
                      draggable
                      onDragStart={(event) => handleDragStart(event, file)}
                      onPointerEnter={() => prepareDragSoon(file)}
                      onPointerLeave={cancelPrepareDrag}
                      onPointerDown={(event) => {
                        if (event.button === 0) prepareDragNow(file);
                      }}
                      onClick={(event) => handleFileClick(event, file)}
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
                      {preparingIds.has(file.id) ? (
                        <span className="thumbprep">准备中</span>
                      ) : null}
                      {selectedIds.has(file.id) ? (
                        <span className="thumbcheck"><Icon name="check" /></span>
                      ) : null}
                      <figcaption title={file.name}>{file.name}</figcaption>
                    </figure>
                  ))}
                </div>
              ) : (
                <div className="list">
                  {visibleFolders.map((folder) => {
                    const parentLabel = folderParentLabel(folder.path, path);
                    return (
                      <div
                        className="lrow folderrow"
                        key={`folder:${folder.path}`}
                        onClick={() => navigateFolder(folder.path)}
                      >
                        <span className="thumb folder compact">
                          <Icon name="folder" />
                        </span>
                        <div className="lmain">
                          <div className="lname">{folder.name}</div>
                          <div className="lmeta">
                            文件夹{parentLabel ? ` · ${parentLabel}` : ''}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {visibleFiles.map((file) => (
                    <div
                      className={`lrow ${selectedIds.has(file.id) ? 'sel' : ''}`}
                      key={file.id}
                      draggable
                      onDragStart={(event) => handleDragStart(event, file)}
                      onPointerEnter={() => prepareDragSoon(file)}
                      onPointerLeave={cancelPrepareDrag}
                      onPointerDown={(event) => {
                        if (event.button === 0) prepareDragNow(file);
                      }}
                      onClick={(event) => handleFileClick(event, file)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        setMenu({
                          file,
                          x: Math.min(event.clientX, window.innerWidth - 132),
                          y: Math.min(event.clientY, window.innerHeight - 140)
                        });
                      }}
                    >
                      <FileThumb file={file} compact />
                      <div className="lmain">
                        <div className="lname">{file.name}</div>
                        <div className="lmeta">
                          {formatBytes(file.size_bytes)} · {formatDate(file.mtime)}
                          {preparingIds.has(file.id) ? ' · 准备中' : ''}
                        </div>
                      </div>
                      {selectedIds.has(file.id) ? (
                        <span className="lcheck"><Icon name="check" /></span>
                      ) : null}
                    </div>
                  ))}
                </div>
              )
            ) : null}
          </>
        )}
      </main>

      <footer className="actionbar">
        {selectedFiles.length > 0 ? (
          <>
            {selectedImages.length > 0 ? (
              <>
                <button className="btn pri" onClick={takeSelected} disabled={taking || copying}>
                  {taking ? '取用中…' : selectedImages.length > 1 ? '批量取用' : '取用'}
                </button>
                <button className="btn" onClick={copySelected} disabled={taking || copying}>
                  {copying ? '复制中…' : '仅复制'}
                </button>
              </>
            ) : (
              <span className="barhint">视频/文件请直接拖到聊天窗口发送</span>
            )}
            {selectedFiles.length > 1 ? (
              <button className="btn danger" onClick={deleteSelected}>删除</button>
            ) : null}
            <span className="cnt">
              已选 {selectedFiles.length} 项
              {selectedImages.length > 0 && selectedNonImages > 0
                ? ` · ${selectedNonImages} 项需拖拽`
                : ''}
            </span>
          </>
        ) : (
          <>
            <span className="barhint">{query.trim() ? `搜索「${query.trim()}」` : '拖入文件即可上传'}</span>
            <button className="btn" data-guide="upload" onClick={uploadFile} disabled={uploading || offline}>
              {uploading ? '上传中…' : '上传素材'}
            </button>
          </>
        )}
      </footer>

      {dragActive ? (
        <div className="dropzone">
          <span className="dzicon"><Icon name="upload" /></span>
          <b>松开即可上传</b>
          <span>支持图片、视频与办公文档；不支持文件夹</span>
        </div>
      ) : null}

      {uploadRows.length > 0 ? (
        <div className="uploadcard" role="status" aria-live="polite">
          <div className="uhead">
            <b>{uploadTitle}</b>
            <span className="space">
              {fileUsage
                ? `剩余空间 ${formatBytes(fileUsage.remaining_bytes)}`
                : session.root
                  ? `配额 ${formatBytes(session.root.quota_bytes)}`
                  : ''}
            </span>
            <button
              className="ux"
              title={uploading ? '取消上传' : '关闭'}
              onClick={uploading ? cancelUpload : closeUploadCard}
              disabled={cancellingUpload}
            >
              {uploading ? (cancellingUpload ? '取消中' : '取消') : '×'}
            </button>
          </div>
          {uploadRows.map((row, index) => (
            <div className={`urow ${row.status}`} key={`${index}-${row.name}`}>
              <Icon name="file" />
              <div className="umain">
                <div className="uname">{row.name || '等待上传'}</div>
                {row.status === 'error' ? (
                  <div className="uerr">{row.error ?? '上传失败'}</div>
                ) : (
                  <div className="ubar">
                    <i
                      style={{
                        width:
                          row.status === 'done'
                            ? '100%'
                            : row.status === 'uploading'
                              ? `${row.percent ?? 0}%`
                              : '0%'
                      }}
                    />
                  </div>
                )}
              </div>
              {row.status === 'done' ? (
                <span className="uok">✓</span>
              ) : row.status === 'uploading' ? (
                <span className="upct">{row.percent != null ? `${row.percent}%` : '上传中'}</span>
              ) : row.status === 'error' ? (
                row.retryable ? (
                  <button className="btn sm ghost" onClick={retryUpload} disabled={uploading}>
                    重试
                  </button>
                ) : null
              ) : (
                <span className="upct">等待</span>
              )}
            </div>
          ))}
        </div>
      ) : null}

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
        <div className="scrim" onClick={closePreview}>
          <div className="card previewmodal" onClick={(event) => event.stopPropagation()}>
            <div className="pvimg">
              {preview.loading ? (
                <span className="pvhint">正在加载预览…</span>
              ) : preview.error ? (
                <span className="pvhint">{preview.error}</span>
              ) : preview.file.kind === 'video' && preview.src ? (
                <video
                  className="pvvideo"
                  src={preview.src}
                  poster={preview.poster ?? undefined}
                  controls
                  playsInline
                  preload="metadata"
                  onError={() =>
                    setPreview((current) =>
                      current && current.file.id === preview.file.id
                        ? { ...current, error: '无法在应用内播放（可能是编码不支持），关闭后可拖到聊天窗口发送' }
                        : current
                    )
                  }
                />
              ) : preview.src ? (
                <img
                  className="pvimage"
                  src={preview.src}
                  alt={preview.file.name}
                  draggable
                  onDragStart={(event) => handleDragStart(event, preview.file)}
                  onPointerDown={(event) => {
                    if (event.button === 0) prepareDragNow(preview.file);
                  }}
                  style={{ transform: `scale(${zoom / 100})` }}
                />
              ) : (
                <span className="pvhint">无法预览</span>
              )}
              {preview.file.kind === 'image' && preview.src ? (
                <div className="zoombar" aria-label="预览缩放">
                  <button
                    type="button"
                    onClick={() => setZoom((value) => Math.max(50, value - 25))}
                    disabled={zoom <= 50}
                    title="缩小"
                  >
                    −
                  </button>
                  <button
                    type="button"
                    className="zoomval"
                    onClick={() => setZoom(100)}
                    title="恢复 100%"
                  >
                    {zoom}%
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom((value) => Math.min(200, value + 25))}
                    disabled={zoom >= 200}
                    title="放大"
                  >
                    +
                  </button>
                </div>
              ) : null}
              <button className="pvclose" onClick={closePreview} aria-label="关闭预览">
                <Icon name="close" />
              </button>
            </div>
            <div className="pvinfo">
              <span className="pvname">{preview.file.name}</span>
              <span className="pvmeta">
                {preview.file.ext.toUpperCase()}
                {preview.file.width && preview.file.height
                  ? ` · ${preview.file.width} × ${preview.file.height}`
                  : ''}
                {' · '}
                {formatBytes(preview.file.size_bytes)}
              </span>
            </div>
            <div className="pvacts">
              {preview.file.kind === 'video' ? (
                <span className="pvhint">关闭预览后，把卡片拖到聊天窗口发送</span>
              ) : (
                <>
                  <button
                    className="btn pri"
                    onClick={() => takePreviewImage(preview.file)}
                    disabled={!preview.src || copying || taking}
                  >
                    {taking ? '取用中…' : '取用'}
                  </button>
                  <button
                    className="btn"
                    onClick={() => copyPreviewImage(preview.file)}
                    disabled={!preview.src || copying || taking}
                  >
                    {copying ? '复制中…' : '仅复制'}
                  </button>
                </>
              )}
            </div>
            {previewMessage || pasteTarget ? (
              <div className="cardmessage">
                {previewMessage || `目标：${pasteTarget?.name}；取用会恢复该窗口并粘贴`}
              </div>
            ) : null}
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
  const [setupState, setSetupState] = useState<SetupState | null>(null);

  function applySession(next: SessionView) {
    setSession(next);
    if (!next.authenticated) setScreen('login');
    else if (next.mustChangePassword) setScreen('change-password');
    else setScreen('main');
  }

  async function loadSession() {
    const result = await window.quicktalk.getSession();
    if (result.ok) applySession(result.data);
    else {
      setFatal(result.error.message);
      setScreen('login');
    }
  }

  useEffect(() => {
    if (screen !== 'main' || !session) return;
    if (!localStorage.getItem('quicktalk_onboarding_v1')) setGuideOpen(true);
  }, [screen, session]);

  useEffect(() => {
    const unsubscribe = window.quicktalk.onOpenGuide(() => setGuideOpen(true));
    void window.quicktalk.consumeGuide().then((result) => {
      if (result.ok && result.data.pending) setGuideOpen(true);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    let activePointer: number | null = null;
    let dragRegion: Element | null = null;
    let finishDrag: (() => void) | null = null;

    const findDragRegion = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return null;
      if (
        target.closest(
          'button, input, textarea, select, a, [role="button"], [data-no-window-drag]'
        )
      ) {
        return null;
      }
      return target.closest('.titlebar, .subhead, .authbrand');
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const region = findDragRegion(event.target);
      if (!region) return;
      if (activePointer !== null) finishDrag?.();
      activePointer = event.pointerId;
      dragRegion = region;
      try {
        region.setPointerCapture(event.pointerId);
      } catch {
        // 指针捕获失败不影响主进程跟随鼠标移动。
      }
      void window.quicktalk.windowDragStart().catch(() => undefined);

      const finish = () => {
        if (activePointer === null) return;
        const pointerId = activePointer;
        activePointer = null;
        if (dragRegion?.hasPointerCapture(pointerId)) {
          dragRegion.releasePointerCapture(pointerId);
        }
        dragRegion = null;
        finishDrag = null;
        void window.quicktalk.windowDragEnd().catch(() => undefined);
        window.removeEventListener('pointerup', finish, true);
        window.removeEventListener('pointercancel', finish, true);
        window.removeEventListener('blur', finish);
      };
      finishDrag = finish;
      window.addEventListener('pointerup', finish, true);
      window.addEventListener('pointercancel', finish, true);
      window.addEventListener('blur', finish);
    };

    const onDoubleClick = (event: MouseEvent) => {
      if (findDragRegion(event.target)) event.preventDefault();
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('dblclick', onDoubleClick, true);
    return () => {
      finishDrag?.();
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('dblclick', onDoubleClick, true);
    };
  }, []);

  useEffect(() => {
    let active = true;
    void window.quicktalk.getSetupState().then(async (result) => {
      if (!active) return;
      if (result.ok && !result.data.setupCompleted) {
        setSetupState(result.data);
        setScreen('setup');
        return;
      }
      await loadSession();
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

  if (screen === 'setup' && setupState) {
    return (
      <SetupScreen
        state={setupState}
        onFinished={() => {
          setSetupState(null);
          setScreen('loading');
          void loadSession();
        }}
      />
    );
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
        <PromptProvider>
          <MainScreen session={session} onLogout={logout} onOpenSettings={() => setSettingsOpen(true)} />
        </PromptProvider>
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
            onGatewayChanged={() => {
              setSettingsOpen(false);
              void loadSession();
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
