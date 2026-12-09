import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode
} from 'react';
import type {
  ApiResult,
  BrowseData,
  FileEntry,
  FileUsage,
  FolderEntry,
  UploadBatchResult
} from '../../shared/types';
import { usePrompt } from './PromptDialog';
import { Icon } from './Icons';
import Mark from './BrandMark';
import './fileManager.css';

const FILES_MIME = 'application/x-quicktalk-files';
const VIEW_KEY = 'quicktalk_manager_view';
const MAX_TREE_DEPTH = 6;
const MAX_MOVE_FOLDERS = 300;

type ViewMode = 'list' | 'grid';
type SortKey = 'name' | 'type' | 'size' | 'mtime';
type SortDir = 'asc' | 'desc';
type Item = { kind: 'folder'; folder: FolderEntry } | { kind: 'file'; file: FileEntry };
type TreeOption = { name: string; path: string; depth: number };
type UploadRow = {
  name: string;
  status: 'waiting' | 'uploading' | 'done' | 'error';
  error?: string;
  retryable?: boolean;
  percent?: number;
};
type MenuState = {
  x: number;
  y: number;
  target: { kind: 'selection' } | { kind: 'folder'; folder: FolderEntry };
};
type PreviewState = {
  file: FileEntry;
  src: string | null;
  poster: string | null;
  loading: boolean;
  error: string;
};
type MoveState = {
  files: FileEntry[];
  folders: TreeOption[];
  loading: boolean;
  target: string;
};
type DeleteState = { files: FileEntry[]; folders: FolderEntry[] };

const sortOptions: Array<{ key: SortKey; label: string }> = [
  { key: 'mtime', label: '修改时间' },
  { key: 'name', label: '名称' },
  { key: 'type', label: '类型' },
  { key: 'size', label: '大小' }
];

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (number: number) => String(number).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes()
  )}`;
}

function typeLabel(file: FileEntry) {
  if (file.kind === 'image') return '图片';
  if (file.kind === 'video') return '视频';
  if (file.kind === 'document') return '文档';
  return '文件';
}

function splitFileName(name: string) {
  const index = name.lastIndexOf('.');
  return index > 0
    ? { base: name.slice(0, index), suffix: name.slice(index) }
    : { base: name, suffix: '' };
}

function mediaUrl(file: FileEntry) {
  return `qtmedia://media/${file.id}?v=${encodeURIComponent(file.mtime)}`;
}

function fileKey(file: FileEntry) {
  return `file:${file.id}`;
}

function folderKey(folder: FolderEntry) {
  return `folder:${folder.path}`;
}

function itemKey(item: Item) {
  return item.kind === 'file' ? fileKey(item.file) : folderKey(item.folder);
}

function parentPathOf(path: string) {
  const index = path.lastIndexOf('/');
  return index >= 0 ? path.slice(0, index) : '';
}

function isInsidePath(child: string, parent: string) {
  if (!parent) return true;
  return child === parent || child.startsWith(`${parent}/`);
}

function ancestorPaths(path: string) {
  const parts = path.split('/').filter(Boolean);
  const result = [''];
  let current = '';
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    result.push(current);
  }
  return result;
}

function isAuthCode(code: string) {
  return code === 'AUTH_REQUIRED' || code === 'DEVICE_REVOKED';
}

function ManagerThumb({ file, large = false }: { file: FileEntry; large?: boolean }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setSrc(null);
    if ((file.kind !== 'image' && file.kind !== 'video') || file.thumb_status === 'failed') {
      return () => {
        active = false;
      };
    }
    void window.quicktalk.getThumbnail(file.id, file.mtime).then((result) => {
      if (active && result.ok) setSrc(result.data);
    });
    return () => {
      active = false;
    };
  }, [file.id, file.kind, file.mtime, file.thumb_status]);

  if ((file.kind === 'image' || file.kind === 'video') && src) {
    return (
      <span className={`fm-thumb ${large ? 'lg' : ''} ${file.kind}`}>
        <img src={src} alt="" draggable={false} />
        {file.kind === 'video' ? (
          <span className="fm-thumb-play">
            <Icon name="play" />
          </span>
        ) : null}
      </span>
    );
  }

  const icon = file.kind === 'image' ? 'image' : file.kind === 'video' ? 'play' : 'file';
  return (
    <span className={`fm-thumb ${large ? 'lg' : ''} ${file.kind} placeholder`}>
      <Icon name={icon} />
    </span>
  );
}

function ManagerFolderTree({
  currentPath,
  onNavigate,
  onDropFiles,
  onContextMenu,
  onAuthError
}: {
  currentPath: string;
  onNavigate: (path: string) => void;
  onDropFiles: (targetPath: string, fileIds: string[]) => void;
  onContextMenu: (event: ReactMouseEvent, folder: FolderEntry) => void;
  onAuthError: () => void;
}) {
  const [children, setChildren] = useState<Record<string, FolderEntry[] | undefined>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(ancestorPaths(currentPath)));
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const loadingRef = useRef(new Set<string>());

  async function load(path: string) {
    if (children[path] || loadingRef.current.has(path)) return;
    loadingRef.current.add(path);
    setLoading((current) => ({ ...current, [path]: true }));
    setErrors((current) => {
      if (!current[path]) return current;
      const next = { ...current };
      delete next[path];
      return next;
    });

    const result = await window.quicktalk.listFolders(path);
    loadingRef.current.delete(path);
    setLoading((current) => ({ ...current, [path]: false }));

    if (!result.ok) {
      if (isAuthCode(result.error.code)) {
        onAuthError();
        return;
      }
      setErrors((current) => ({ ...current, [path]: result.error.message }));
      return;
    }
    setChildren((current) => ({ ...current, [path]: result.data.folders }));
  }

  useEffect(() => {
    const paths = ancestorPaths(currentPath);
    setExpanded((current) => {
      const next = new Set(current);
      for (const path of paths) next.add(path);
      return next;
    });
    void (async () => {
      for (const path of paths) await load(path);
    })();
    // load 只依赖 ref 与内部状态，路径变化时按祖先链补齐即可。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPath]);

  function toggle(path: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
    if (!expanded.has(path)) void load(path);
  }

  function allowDrop(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes(FILES_MIME)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
  }

  function handleDrop(event: DragEvent<HTMLDivElement>, targetPath: string) {
    // 外部文件拖入交给根节点统一上传，这里只处理窗口内部的文件移动。
    if (!event.dataTransfer.types.includes(FILES_MIME)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropTarget(null);
    const raw = event.dataTransfer.getData(FILES_MIME);
    if (!raw) return;
    try {
      const ids = JSON.parse(raw) as unknown;
      if (Array.isArray(ids)) {
        onDropFiles(
          targetPath,
          ids.filter((id): id is string => typeof id === 'string' && id.length > 0)
        );
      }
    } catch {
      // 非本窗口拖拽的数据直接忽略
    }
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node)) return;
    setDropTarget(null);
  }

  function treeRow(
    folder: FolderEntry,
    depth: number,
    isRoot = false
  ) {
    const isOpen = expanded.has(folder.path);
    const isCurrent = folder.path === currentPath;
    const canExpand = depth < MAX_TREE_DEPTH;
    return (
      <div
        className={`fm-tree-row ${isCurrent ? 'on' : ''} ${dropTarget === folder.path ? 'drop' : ''}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        role="treeitem"
        aria-expanded={canExpand ? isOpen : undefined}
        aria-selected={isCurrent}
        tabIndex={0}
        onClick={() => onNavigate(folder.path)}
        onKeyDown={(event) => {
          if (event.target instanceof Element && event.target.closest('button')) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onNavigate(folder.path);
          }
        }}
        onContextMenu={
          isRoot
            ? undefined
            : (event) => {
                event.preventDefault();
                event.stopPropagation();
                onContextMenu(event, folder);
              }
        }
        onDragOver={allowDrop}
        onDragEnter={(event) => {
          if (event.dataTransfer.types.includes(FILES_MIME)) setDropTarget(folder.path);
        }}
        onDragLeave={handleDragLeave}
        onDrop={(event) => handleDrop(event, folder.path)}
      >
        {canExpand ? (
          <button
            type="button"
            className="fm-tree-chev"
            aria-label={isOpen ? '收起' : '展开'}
            onClick={(event) => {
              event.stopPropagation();
              toggle(folder.path);
            }}
          >
            <Icon name={isOpen ? 'chevron-down' : 'chevron'} />
          </button>
        ) : (
          <span className="fm-tree-chev" />
        )}
        <Icon name="folder" className="ico fm-tree-fold" />
        <span className="fm-tree-name">{folder.name}</span>
      </div>
    );
  }

  function renderLevel(parent: string, depth: number): ReactNode {
    const list = children[parent];
    if (!list) {
      if (errors[parent]) {
        return (
          <div className="fm-tree-error" style={{ paddingLeft: 26 + depth * 14 }}>
            <span>{errors[parent]}</span>
            <button type="button" onClick={() => void load(parent)}>
              重试
            </button>
          </div>
        );
      }
      if (loading[parent]) {
        return (
          <div className="fm-tree-hint" style={{ paddingLeft: 26 + depth * 14 }}>
            加载中…
          </div>
        );
      }
      return null;
    }
    return list.map((folder) => {
      const isOpen = expanded.has(folder.path);
      return (
        <div key={folder.path}>
          {treeRow(folder, depth)}
          {isOpen ? renderLevel(folder.path, depth + 1) : null}
        </div>
      );
    });
  }

  const rootOpen = expanded.has('');

  return (
    <div className="fm-tree" role="tree" aria-label="素材目录">
      {treeRow({ name: '全部素材', path: '' }, 0, true)}
      {rootOpen ? renderLevel('', 1) : null}
    </div>
  );
}

export default function FileManager() {
  const prompt = usePrompt();
  const [authError, setAuthError] = useState(false);
  const [path, setPath] = useState('');
  const [query, setQuery] = useState('');
  const [view, setView] = useState<ViewMode>(() =>
    localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list'
  );
  const [sortKey, setSortKey] = useState<SortKey>('mtime');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [sortOpen, setSortOpen] = useState(false);
  const [data, setData] = useState<BrowseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [netState, setNetState] = useState<'connecting' | 'online' | 'offline'>('connecting');
  const [usage, setUsage] = useState<FileUsage | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [treeVersion, setTreeVersion] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchorKey, setAnchorKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [move, setMove] = useState<MoveState | null>(null);
  const [deletePrompt, setDeletePrompt] = useState<DeleteState | null>(null);
  const [blocked, setBlocked] = useState<{ folder: FolderEntry; message: string } | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'error' } | null>(null);
  const [uploadRows, setUploadRows] = useState<UploadRow[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadBatchId, setUploadBatchId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [moving, setMoving] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const dragDepth = useRef(0);
  const titlebarRef = useRef<HTMLElement>(null);
  const maximizedRef = useRef(false);

  const folders = useMemo(
    () => [...(data?.folders ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant')),
    [data]
  );
  const files = useMemo(() => {
    const list = [...(data?.files ?? [])];
    list.sort((a, b) => {
      let result = 0;
      if (sortKey === 'name') result = a.name.localeCompare(b.name, 'zh-Hant');
      else if (sortKey === 'type') {
        result =
          typeLabel(a).localeCompare(typeLabel(b), 'zh-Hant') ||
          a.name.localeCompare(b.name, 'zh-Hant');
      } else if (sortKey === 'size') result = a.size_bytes - b.size_bytes;
      else result = Date.parse(a.mtime) - Date.parse(b.mtime);
      return sortDir === 'asc' ? result : -result;
    });
    return list;
  }, [data, sortKey, sortDir]);
  const items = useMemo<Item[]>(
    () => [
      ...folders.map((folder) => ({ kind: 'folder' as const, folder })),
      ...files.map((file) => ({ kind: 'file' as const, file }))
    ],
    [folders, files]
  );
  const keys = useMemo(() => items.map(itemKey), [items]);
  const selectedFiles = useMemo(
    () => files.filter((file) => selected.has(fileKey(file))),
    [files, selected]
  );
  const selectedFolders = useMemo(
    () => folders.filter((folder) => selected.has(folderKey(folder))),
    [folders, selected]
  );
  const selectedCount = selectedFiles.length + selectedFolders.length;
  const selectedSize = selectedFiles.reduce((total, file) => total + file.size_bytes, 0);
  const allSelected = keys.length > 0 && keys.every((key) => selected.has(key));
  const someSelected = selected.size > 0 && !allSelected;
  const currentName = path ? path.slice(path.lastIndexOf('/') + 1) : '全部素材';
  const segments = path.split('/').filter(Boolean);
  const sortLabel = `按${sortOptions.find((option) => option.key === sortKey)?.label ?? '修改时间'}${
    sortDir === 'asc' ? ' ↑' : ' ↓'
  }`;
  const netLabel = netState === 'online' ? '在线' : netState === 'offline' ? '离线' : '连接中';
  const uploadTitle = uploading
    ? `正在上传 ${Math.min(
        uploadRows.filter((row) => row.status === 'done' || row.status === 'error').length + 1,
        uploadRows.length || 1
      )}/${uploadRows.length || 1}`
    : `上传完成 ${uploadRows.filter((row) => row.status === 'done').length}/${uploadRows.length}`;
  const targetName =
    move?.folders.find((folder) => folder.path === move.target)?.name ?? '全部素材';

  function showNotice(text: string, tone: 'ok' | 'error' = 'error') {
    setNotice({ text, tone });
  }

  function reload() {
    setReloadKey((value) => value + 1);
  }

  function reloadTree() {
    setTreeVersion((value) => value + 1);
  }

  async function refreshUsage() {
    const result = await window.quicktalk.getFileUsage();
    if (result.ok) setUsage(result.data);
  }

  function handleApiFailure(errorValue: { code: string; message: string }) {
    if (isAuthCode(errorValue.code)) {
      setAuthError(true);
      return true;
    }
    if (errorValue.code === 'NETWORK_ERROR') setNetState('offline');
    return false;
  }

  function navigate(next: string) {
    setPath(next);
    setQuery('');
    setMenu(null);
    setSortOpen(false);
  }

  function selectOnly(key: string) {
    setSelected(new Set([key]));
    setAnchorKey(key);
  }

  function toggleKey(key: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setAnchorKey(key);
  }

  function handleItemClick(event: ReactMouseEvent, key: string) {
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      toggleKey(key);
      return;
    }
    if (event.shiftKey && anchorKey) {
      const start = keys.indexOf(anchorKey);
      const end = keys.indexOf(key);
      if (start >= 0 && end >= 0) {
        const [from, to] = start < end ? [start, end] : [end, start];
        setSelected(new Set(keys.slice(from, to + 1)));
        return;
      }
    }
    selectOnly(key);
  }

  function toggleAll() {
    if (allSelected) {
      setSelected(new Set());
      setAnchorKey(null);
    } else {
      setSelected(new Set(keys));
      setAnchorKey(keys[0] ?? null);
    }
  }

  function openItem(item: Item) {
    if (item.kind === 'folder') navigate(item.folder.path);
    else void openPreview(item.file);
  }

  function focusRow(key: string) {
    const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-fm-key]'));
    rows.find((row) => row.dataset.fmKey === key)?.focus();
  }

  function handleRowKeyDown(event: React.KeyboardEvent<HTMLDivElement>, key: string, item: Item) {
    if (
      event.target instanceof HTMLElement &&
      event.target.closest('button, input, textarea, select')
    ) {
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openItem(item);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const index = keys.indexOf(key);
      const next = keys[index + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) {
        selectOnly(next);
        focusRow(next);
      }
      return;
    }
    if (event.key === 'ArrowRight' && item.kind === 'folder') {
      event.preventDefault();
      navigate(item.folder.path);
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      navigate(parentPathOf(path));
    }
  }

  function clampMenu(x: number, y: number) {
    return {
      x: Math.max(8, Math.min(x, window.innerWidth - 212)),
      y: Math.max(8, Math.min(y, window.innerHeight - 236))
    };
  }

  function openSelectionMenu(event: ReactMouseEvent, key: string) {
    event.preventDefault();
    event.stopPropagation();
    if (!selected.has(key)) selectOnly(key);
    const point = clampMenu(event.clientX, event.clientY);
    setMenu({ ...point, target: { kind: 'selection' } });
  }

  function openTreeMenu(event: ReactMouseEvent, folder: FolderEntry) {
    event.preventDefault();
    event.stopPropagation();
    const point = clampMenu(event.clientX, event.clientY);
    setMenu({ ...point, target: { kind: 'folder', folder } });
  }

  function handleFileDragStart(event: DragEvent<HTMLDivElement>, file: FileEntry) {
    const key = fileKey(file);
    const useSelection = selected.has(key);
    const keysToDrag = useSelection ? Array.from(selected) : [key];
    const fileIds = keysToDrag
      .filter((item) => item.startsWith('file:'))
      .map((item) => item.slice('file:'.length));
    if (fileIds.length === 0) {
      event.preventDefault();
      return;
    }
    if (!useSelection) selectOnly(key);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(FILES_MIME, JSON.stringify(fileIds));
    event.dataTransfer.setData('text/plain', file.name);
  }

  function handleFolderDragOver(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes(FILES_MIME)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
  }

  function handleFolderDragLeave(event: DragEvent<HTMLDivElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node)) return;
    setDropTarget(null);
  }

  function handleFolderDrop(event: DragEvent<HTMLDivElement>, targetPath: string) {
    if (!event.dataTransfer.types.includes(FILES_MIME)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropTarget(null);
    const raw = event.dataTransfer.getData(FILES_MIME);
    if (!raw) return;
    try {
      const ids = JSON.parse(raw) as unknown;
      if (Array.isArray(ids)) {
        const fileIds = ids.filter(
          (id): id is string => typeof id === 'string' && id.length > 0
        );
        if (fileIds.length > 0) void moveFilesTo(targetPath, fileIds);
      }
    } catch {
      // 非本窗口拖拽的数据直接忽略
    }
  }

  function hasExternalFiles(event: DragEvent<HTMLDivElement>) {
    return (
      event.dataTransfer.types.includes('Files') &&
      !event.dataTransfer.types.includes(FILES_MIME)
    );
  }

  function handleRootDragEnter(event: DragEvent<HTMLDivElement>) {
    if (!hasExternalFiles(event)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragActive(true);
  }

  function handleRootDragOver(event: DragEvent<HTMLDivElement>) {
    if (!hasExternalFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }

  function handleRootDragLeave() {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  }

  function handleRootDrop(event: DragEvent<HTMLDivElement>) {
    // 内部拖拽在空白处松手时只取消拖拽，不触发上传。
    if (event.dataTransfer.types.includes(FILES_MIME)) {
      event.preventDefault();
      return;
    }
    if (!hasExternalFiles(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    void uploadDropped();
  }

  function handleFolderDragEnter(event: DragEvent<HTMLDivElement>, targetPath: string) {
    if (!event.dataTransfer.types.includes(FILES_MIME)) return;
    setDropTarget(targetPath);
  }

  async function renameFolderItem(folder: FolderEntry) {
    const name = await prompt({
      title: '重命名文件夹',
      initialValue: folder.name,
      placeholder: '输入文件夹名称'
    });
    const next = name?.trim();
    if (!next || next === folder.name) return;
    const result = await window.quicktalk.renameFolder(folder.path, next);
    if (!result.ok) {
      if (handleApiFailure(result.error)) return;
      showNotice(result.error.message);
      return;
    }
    const newPath = result.data.path;
    if (isInsidePath(path, folder.path)) {
      setPath(`${newPath}${path.slice(folder.path.length)}`);
    }
    showNotice('文件夹已重命名', 'ok');
    reloadTree();
    reload();
  }

  async function renameFileItem(file: FileEntry) {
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
        showNotice('只能修改文件名，不能修改扩展名');
        return;
      }
    } else if (next.includes('.')) {
      showNotice('只能修改文件名，不能添加扩展名');
      return;
    }
    const result = await window.quicktalk.updateFile(file.id, { name: next });
    if (!result.ok) {
      if (handleApiFailure(result.error)) return;
      showNotice(result.error.message);
      return;
    }
    showNotice('文件已重命名', 'ok');
    reload();
  }

  async function renameSelection() {
    setMenu(null);
    if (selectedFiles.length === 1 && selectedFolders.length === 0) {
      await renameFileItem(selectedFiles[0]!);
      return;
    }
    if (selectedFolders.length === 1 && selectedFiles.length === 0) {
      await renameFolderItem(selectedFolders[0]!);
      return;
    }
    showNotice('请选择一个文件或文件夹后再重命名');
  }

  async function renameMenuTarget(target: FolderEntry) {
    setMenu(null);
    await renameFolderItem(target);
  }

  async function createFolder() {
    setMenu(null);
    const name = await prompt({ title: '新建文件夹', placeholder: '输入文件夹名称' });
    const next = name?.trim();
    if (!next) return;
    const result = await window.quicktalk.createFolder(path, next);
    if (!result.ok) {
      if (handleApiFailure(result.error)) return;
      showNotice(result.error.message);
      return;
    }
    showNotice('文件夹已创建', 'ok');
    reloadTree();
    reload();
  }

  function openDeletePrompt(filesToDelete: FileEntry[] = selectedFiles, foldersToDelete: FolderEntry[] = selectedFolders) {
    if (filesToDelete.length === 0 && foldersToDelete.length === 0) return;
    setMenu(null);
    setDeletePrompt({ files: filesToDelete, folders: foldersToDelete });
  }

  async function performDelete() {
    if (!deletePrompt) return;
    const { files: filesToDelete, folders: foldersToDelete } = deletePrompt;
    setDeletePrompt(null);
    let removed = 0;
    let blockedFolder: FolderEntry | null = null;
    const failures: string[] = [];

    for (const file of filesToDelete) {
      const result = await window.quicktalk.deleteFile(file.id);
      if (result.ok) removed += 1;
      else if (handleApiFailure(result.error)) return;
      else failures.push(`${file.name}：${result.error.message}`);
    }

    for (const folder of foldersToDelete) {
      const result = await window.quicktalk.deleteFolder(folder.path);
      if (result.ok) {
        removed += 1;
        if (isInsidePath(path, folder.path)) setPath(parentPathOf(folder.path));
      } else if (handleApiFailure(result.error)) {
        return;
      } else {
        if (result.error.code === 'FOLDER_NOT_EMPTY') blockedFolder = folder;
        failures.push(`${folder.name}：${result.error.message}`);
      }
    }

    if (removed > 0) {
      setSelected(new Set());
      setAnchorKey(null);
      reloadTree();
      reload();
      void refreshUsage();
    }

    if (blockedFolder) {
      setBlocked({
        folder: blockedFolder,
        message: '该文件夹不为空：请先移动或删除其中的内容，当前版本只支持删除空文件夹。'
      });
    }
    if (failures.length > 0 && !blockedFolder) {
      showNotice(`已删除 ${removed} 项，${failures.length} 项未删除`);
    } else if (removed > 0) {
      showNotice(`已删除 ${removed} 项`, 'ok');
    }
  }

  async function collectFolderOptions(): Promise<TreeOption[]> {
    const nodes: TreeOption[] = [{ name: '全部素材', path: '', depth: 0 }];
    // 用先序深度优先展开，保证子目录紧跟父目录，而不是按层交错。
    async function walk(path: string, depth: number) {
      if (depth > MAX_TREE_DEPTH || nodes.length >= MAX_MOVE_FOLDERS) return;
      const result = await window.quicktalk.listFolders(path);
      if (!result.ok) {
        if (isAuthCode(result.error.code)) setAuthError(true);
        return;
      }
      for (const folder of result.data.folders) {
        if (nodes.length >= MAX_MOVE_FOLDERS) return;
        nodes.push({ name: folder.name, path: folder.path, depth });
        await walk(folder.path, depth + 1);
      }
    }
    await walk('', 1);
    return nodes;
  }

  async function openMoveDialog() {
    setMenu(null);
    if (selectedFolders.length > 0) {
      showNotice('文件夹暂不支持移动，请只选择文件');
      return;
    }
    if (selectedFiles.length === 0) return;
    setMove({ files: selectedFiles, folders: [], loading: true, target: '' });
    const foldersToMove = await collectFolderOptions();
    setMove((current) =>
      current ? { ...current, folders: foldersToMove, loading: false } : current
    );
  }

  async function performMove() {
    if (!move || move.loading || moving || move.files.length === 0) return;
    const filesToMove = move.files;
    const targetPath = move.target;
    setMoving(true);
    let moved = 0;
    const failures: string[] = [];
    try {
      for (const file of filesToMove) {
        const result = await window.quicktalk.updateFile(file.id, { path: targetPath });
        if (result.ok) moved += 1;
        else if (handleApiFailure(result.error)) return;
        else failures.push(`${file.name}：${result.error.message}`);
      }
      setSelected(new Set());
      setAnchorKey(null);
      reload();
      if (failures.length > 0) {
        showNotice(`已移动 ${moved} 个，${failures.length} 个失败：${failures[0]}`);
      } else {
        showNotice(`已移动 ${moved} 个文件`, 'ok');
      }
    } finally {
      setMoving(false);
      setMove(null);
    }
  }

  async function moveFilesTo(targetPath: string, fileIds: string[]) {
    if (targetPath === path) {
      showNotice('文件已经在这个文件夹');
      return;
    }
    const knownFiles = data?.files ?? [];
    const filesToMove = fileIds
      .map((id) => knownFiles.find((file) => file.id === id))
      .filter((file): file is FileEntry => Boolean(file));
    if (filesToMove.length === 0) return;

    let moved = 0;
    const failures: string[] = [];
    for (const file of filesToMove) {
      const result = await window.quicktalk.updateFile(file.id, { path: targetPath });
      if (result.ok) moved += 1;
      else if (handleApiFailure(result.error)) return;
      else failures.push(`${file.name}：${result.error.message}`);
    }
    setSelected(new Set());
    setAnchorKey(null);
    reload();
    if (failures.length > 0) {
      showNotice(`已移动 ${moved} 个，${failures.length} 个失败：${failures[0]}`);
    } else {
      showNotice(`已移动 ${moved} 个文件`, 'ok');
    }
  }

  async function openPreview(file: FileEntry) {
    if (file.kind !== 'image' && file.kind !== 'video') {
      showNotice('该类型暂不支持预览');
      return;
    }
    setPreview({
      file,
      src: file.kind === 'video' ? mediaUrl(file) : null,
      poster: null,
      loading: file.kind === 'image',
      error: ''
    });

    if (file.kind === 'video') {
      if (file.thumb_status !== 'failed') {
        void window.quicktalk.getThumbnail(file.id, file.mtime).then((result) => {
          if (result.ok) {
            setPreview((current) =>
              current && current.file.id === file.id ? { ...current, poster: result.data } : current
            );
          }
        });
      }
      return;
    }

    const result = await window.quicktalk.getPreview(file.id, file.mtime);
    setPreview((current) => {
      if (!current || current.file.id !== file.id) return current;
      return result.ok
        ? { ...current, loading: false, src: result.data }
        : { ...current, loading: false, error: result.error.message };
    });
  }

  function closePreview() {
    setPreview(null);
  }

  function applyUploadResult(result: ApiResult<UploadBatchResult>) {
    if (!result.ok) {
      if (handleApiFailure(result.error)) return;
      showNotice(result.error.message);
      return;
    }
    if (result.data.cancelled) return;
    const results = result.data.results ?? [];
    const done = results.filter((item) => item.ok).length;
    const failed = results.length - done;
    if (failed > 0) {
      showNotice(`${failed} 个文件上传失败，可在上传卡片中重试`);
    } else if (done > 0) {
      showNotice(`已上传 ${done} 个文件`, 'ok');
    }
    if (done > 0) {
      reload();
      void refreshUsage();
    }
  }

  async function runUpload(mode: 'dialog' | 'drop') {
    if (uploading) {
      showNotice('请等待当前上传完成');
      return;
    }
    setUploadRows([]);
    setUploadBatchId(null);
    setUploading(true);
    setCancelling(false);
    try {
      const result =
        mode === 'dialog'
          ? await window.quicktalk.uploadBatch(path)
          : await window.quicktalk.uploadDropped(path);
      applyUploadResult(result);
    } catch {
      showNotice('上传失败，请重试');
    } finally {
      setUploading(false);
      setCancelling(false);
    }
  }

  async function uploadDropped() {
    await runUpload('drop');
  }

  async function retryUploadBatch() {
    if (!uploadBatchId || uploading) return;
    setUploading(true);
    try {
      applyUploadResult(await window.quicktalk.retryUpload(uploadBatchId));
    } catch {
      showNotice('重试失败，请检查网络后再试');
    } finally {
      setUploading(false);
    }
  }

  async function cancelUploadBatch() {
    if (!uploadBatchId || cancelling) return;
    setCancelling(true);
    const result = await window.quicktalk.cancelUpload(uploadBatchId);
    if (!result.ok) {
      setCancelling(false);
      showNotice(result.error.message);
      return;
    }
    if (!result.data.cancelled) setCancelling(false);
  }

  function closeUploadCard() {
    if (uploading) return;
    setUploadRows([]);
    setUploadBatchId(null);
  }

  function toggleSort(key: SortKey) {
    if (key === sortKey) {
      setSortDir((current) => (current === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'name' || key === 'type' ? 'asc' : 'desc');
    }
    setSortOpen(false);
  }

  function toggleViewMode(next: ViewMode) {
    setView(next);
    localStorage.setItem(VIEW_KEY, next);
    setMenu(null);
    setSortOpen(false);
  }

  async function toggleMaximize() {
    const result = await window.quicktalk.windowToggleMaximize();
    if (result.ok) {
      setMaximized(result.data.maximized);
      maximizedRef.current = result.data.maximized;
    }
  }

  useEffect(() => {
    void window.quicktalk.getSession().then((result) => {
      if (result.ok && !result.data.authenticated) setAuthError(true);
    });
  }, []);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError('');
      void window.quicktalk.listFiles(path, query.trim() || undefined).then((result) => {
        if (!active) return;
        setLoading(false);
        if (result.ok) {
          setData(result.data);
          setNetState('online');
          // 刷新（包括窗口重新聚焦）时保留仍然存在的选择；切换目录/搜索时旧键自然被过滤掉。
          const nextKeys = new Set([
            ...result.data.folders.map(folderKey),
            ...result.data.files.map(fileKey)
          ]);
          setSelected((current) => new Set(Array.from(current).filter((key) => nextKeys.has(key))));
          setAnchorKey((current) => (current && nextKeys.has(current) ? current : null));
          return;
        }
        if (isAuthCode(result.error.code)) {
          setAuthError(true);
          return;
        }
        setError(result.error.message);
        setNetState(result.error.code === 'NETWORK_ERROR' ? 'offline' : 'online');
      });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [path, query, reloadKey]);

  useEffect(() => {
    void refreshUsage();
    // 只在窗口打开时取一次配额，后续上传/删除后主动刷新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // 主面板也能改素材；回到管理窗口时重新取一次当前目录。
    const onFocus = () => setReloadKey((value) => value + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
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
        setUploadRows((rows) =>
          rows.map((row, index) =>
            index === progress.index
              ? {
                  ...row,
                  name: progress.name,
                  status: progress.status,
                  error: progress.error,
                  retryable: progress.retryable,
                  percent: progress.percent
                }
              : row
          )
        );
        return;
      }
      setUploadRows((rows) =>
        rows.map((row) =>
          row.status === 'uploading' ? { ...row, status: 'waiting' as const } : row
        )
      );
    });
  }, []);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(null), 3600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    maximizedRef.current = maximized;
  }, [maximized]);

  useEffect(() => {
    const bar = titlebarRef.current;
    if (!bar) return undefined;
    let activePointer: number | null = null;

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || maximizedRef.current) return;
      const target = event.target;
      if (target instanceof Element && target.closest('button, input, a, [data-no-drag]')) {
        return;
      }
      activePointer = event.pointerId;
      try {
        bar.setPointerCapture(event.pointerId);
      } catch {
        // 指针捕获失败不影响主进程跟随鼠标移动。
      }
      void window.quicktalk.windowDragStart();
    };

    const finish = () => {
      if (activePointer === null) return;
      const pointerId = activePointer;
      activePointer = null;
      if (bar.hasPointerCapture(pointerId)) bar.releasePointerCapture(pointerId);
      void window.quicktalk.windowDragEnd();
    };

    bar.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', finish, true);
    window.addEventListener('pointercancel', finish, true);
    window.addEventListener('blur', finish);
    return () => {
      bar.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', finish, true);
      window.removeEventListener('pointercancel', finish, true);
      window.removeEventListener('blur', finish);
      finish();
    };
  }, []);

  useEffect(() => {
    if (!menu && !sortOpen) return undefined;
    const close = () => {
      setMenu(null);
      setSortOpen(false);
    };
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [menu, sortOpen]);

  useEffect(() => {
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      return (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable
      );
    };

    const onKeyDown = (event: KeyboardEvent) => {
      // PromptDialog 复用主面板样式，输入框外的按钮在焦点时也要避免触发管理窗口快捷键。
      if (document.querySelector('.promptoverlay')) return;
      if (isEditable(event.target)) return;

      if (menu || sortOpen || preview || move || deletePrompt || blocked) {
        if (event.key === 'Escape') {
          event.preventDefault();
          if (menu) setMenu(null);
          else if (sortOpen) setSortOpen(false);
          else if (preview) closePreview();
          else if (move) setMove(null);
          else if (deletePrompt) setDeletePrompt(null);
          else if (blocked) setBlocked(null);
        }
        return;
      }

      if (event.key === 'Escape') {
        if (selected.size > 0) {
          event.preventDefault();
          setSelected(new Set());
          setAnchorKey(null);
        }
        return;
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault();
        setSelected(new Set(keys));
        setAnchorKey(keys[0] ?? null);
        return;
      }

      if (event.key === 'F2') {
        event.preventDefault();
        void renameSelection();
        return;
      }

      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selected.size === 0) return;
        event.preventDefault();
        openDeletePrompt();
        return;
      }

      if (event.key === 'Enter') {
        if (selectedFiles.length === 1 && selectedFolders.length === 0) {
          event.preventDefault();
          void openPreview(selectedFiles[0]!);
        } else if (selectedFolders.length === 1 && selectedFiles.length === 0) {
          event.preventDefault();
          navigate(selectedFolders[0]!.path);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  function renderList() {
    return (
      <div className="fm-list">
        <div className="fm-thead">
          <button
            type="button"
            className={`fm-cb ${allSelected ? 'on' : ''} ${someSelected ? 'mixed' : ''}`}
            onClick={toggleAll}
            aria-label={allSelected ? '取消全选' : '全选'}
            aria-checked={someSelected ? 'mixed' : allSelected}
            role="checkbox"
          >
            {allSelected ? <Icon name="check" /> : someSelected ? <span className="fm-minus" /> : null}
          </button>
          <span>名称</span>
          <span>类型</span>
          <span className="fm-right">大小</span>
          <span>修改时间</span>
        </div>
        {items.map((item) => {
          const key = itemKey(item);
          const isFolder = item.kind === 'folder';
          const isSelected = selected.has(key);
          const folder = isFolder ? item.folder : null;
          const file = isFolder ? null : item.file;
          return (
            <div
              key={key}
              className={`fm-row ${isFolder ? 'folder' : ''} ${isSelected ? 'sel' : ''} ${
                folder && dropTarget === folder.path ? 'drop' : ''
              }`}
              data-fm-key={key}
              role="row"
              tabIndex={0}
              draggable={!isFolder}
              onDragStart={!isFolder ? (event) => handleFileDragStart(event, item.file) : undefined}
              onDragEnd={() => setDropTarget(null)}
              onClick={(event) => handleItemClick(event, key)}
              onDoubleClick={() => openItem(item)}
              onContextMenu={(event) => openSelectionMenu(event, key)}
              onKeyDown={(event) => handleRowKeyDown(event, key, item)}
              onDragOver={isFolder ? handleFolderDragOver : undefined}
              onDragEnter={
                isFolder ? (event) => handleFolderDragEnter(event, item.folder.path) : undefined
              }
              onDragLeave={isFolder ? handleFolderDragLeave : undefined}
              onDrop={isFolder ? (event) => handleFolderDrop(event, item.folder.path) : undefined}
            >
              <button
                type="button"
                className={`fm-cb ${isSelected ? 'on' : ''}`}
                onClick={(event) => {
                  event.stopPropagation();
                  toggleKey(key);
                }}
                onDoubleClick={(event) => event.stopPropagation()}
                aria-label={isSelected ? '取消选择' : '选择'}
                aria-checked={isSelected}
                role="checkbox"
              >
                {isSelected ? <Icon name="check" /> : null}
              </button>
              <div className="fm-name">
                {folder ? (
                  <span className="fm-folder-tile">
                    <Icon name="folder" />
                  </span>
                ) : (
                  <ManagerThumb file={file!} />
                )}
                <span className="fm-name-text">{folder ? folder.name : file!.name}</span>
              </div>
              <span className="fm-type">{folder ? '文件夹' : typeLabel(file!)}</span>
              <span className="fm-size">{folder ? '—' : formatBytes(file!.size_bytes)}</span>
              <span className="fm-mtime">{folder ? '—' : formatTime(file!.mtime)}</span>
            </div>
          );
        })}
      </div>
    );
  }

  function renderGrid() {
    return (
      <div className="fm-grid">
        {items.map((item) => {
          const key = itemKey(item);
          const isFolder = item.kind === 'folder';
          const isSelected = selected.has(key);
          const folder = isFolder ? item.folder : null;
          const file = isFolder ? null : item.file;
          return (
            <div
              key={key}
              className={`fm-card ${isSelected ? 'sel' : ''} ${
                folder && dropTarget === folder.path ? 'drop' : ''
              }`}
              data-fm-key={key}
              role="listitem"
              tabIndex={0}
              draggable={!isFolder}
              onDragStart={!isFolder ? (event) => handleFileDragStart(event, item.file) : undefined}
              onDragEnd={() => setDropTarget(null)}
              onClick={(event) => handleItemClick(event, key)}
              onDoubleClick={() => openItem(item)}
              onContextMenu={(event) => openSelectionMenu(event, key)}
              onKeyDown={(event) => handleRowKeyDown(event, key, item)}
              onDragOver={isFolder ? handleFolderDragOver : undefined}
              onDragEnter={
                isFolder ? (event) => handleFolderDragEnter(event, item.folder.path) : undefined
              }
              onDragLeave={isFolder ? handleFolderDragLeave : undefined}
              onDrop={isFolder ? (event) => handleFolderDrop(event, item.folder.path) : undefined}
            >
              <div className="fm-card-thumb">
                {folder ? (
                  <span className="fm-folder-card">
                    <Icon name="folder" />
                  </span>
                ) : (
                  <ManagerThumb file={file!} large />
                )}
                <button
                  type="button"
                  className={`fm-cb fm-card-cb ${isSelected ? 'on' : ''}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleKey(key);
                  }}
                  onDoubleClick={(event) => event.stopPropagation()}
                  aria-label={isSelected ? '取消选择' : '选择'}
                  aria-checked={isSelected}
                  role="checkbox"
                >
                  {isSelected ? <Icon name="check" /> : null}
                </button>
              </div>
              <div className="fm-card-name">{folder ? folder.name : file!.name}</div>
              <div className="fm-card-meta">
                {folder ? '文件夹' : `${typeLabel(file!)} · ${formatBytes(file!.size_bytes)}`}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  function renderContent() {
    if (!data) {
      if (error) {
        return (
          <div className="fm-empty">
            <h4>读取失败</h4>
            <p>{error}</p>
            <div className="fm-empty-actions">
              <button className="fm-btn pri" onClick={reload}>
                重试
              </button>
            </div>
          </div>
        );
      }
      return (
        <div className="fm-loading">
          <span className="fm-spinner" />
          {loading ? '正在准备素材…' : '稍后再试'}
        </div>
      );
    }

    if (items.length === 0) {
      const searching = Boolean(query.trim());
      return (
        <div className="fm-empty">
          <span className="fm-empty-mark">
            <Mark />
          </span>
          <h4>{searching ? '没有找到匹配的素材' : '这个文件夹还没有素材'}</h4>
          <p>
            {searching
              ? '换个关键词，或清除搜索后查看当前文件夹。'
              : '把商品图、视频拖进来，或点击上传。'}
          </p>
          <div className="fm-empty-actions">
            {searching ? (
              <button className="fm-btn" onClick={() => setQuery('')}>
                清除搜索
              </button>
            ) : (
              <>
                <button
                  className="fm-btn pri"
                  onClick={() => void runUpload('dialog')}
                  disabled={uploading || netState === 'offline'}
                >
                  <Icon name="upload" />
                  上传素材
                </button>
                <button
                  className="fm-btn"
                  onClick={() => void createFolder()}
                  disabled={netState === 'offline'}
                >
                  <Icon name="plus" />
                  新建文件夹
                </button>
              </>
            )}
          </div>
        </div>
      );
    }

    return view === 'grid' ? renderGrid() : renderList();
  }

  const menuTargetFolder =
    menu?.target.kind === 'folder'
      ? menu.target.folder
      : selectedFiles.length === 0 && selectedFolders.length === 1
        ? selectedFolders[0]
        : null;
  const menuSingleFile =
    !menuTargetFolder && selectedFiles.length === 1 && selectedFolders.length === 0
      ? selectedFiles[0]
      : null;
  const menuSingleSelection = selectedFiles.length + selectedFolders.length === 1;
  const menuOnlyFiles = selectedFiles.length > 0 && selectedFolders.length === 0;

  if (authError) {
    return (
      <div className="fm fm-auth">
        <div className="fm-auth-card">
          <Mark />
          <h2>登录已失效</h2>
          <p>请关闭此窗口，在主面板重新登录后再打开素材管理。</p>
          <button className="fm-btn pri" onClick={() => void window.quicktalk.windowClose()}>
            关闭窗口
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fm"
      onDragEnter={handleRootDragEnter}
      onDragOver={handleRootDragOver}
      onDragLeave={handleRootDragLeave}
      onDrop={handleRootDrop}
    >
      <header
        className="fm-titlebar"
        ref={titlebarRef}
        onDoubleClick={(event) => {
          if (
            event.target instanceof Element &&
            event.target.closest('button, input, a, [data-no-drag]')
          ) {
            return;
          }
          void toggleMaximize();
        }}
      >
        <span className="fm-mark">
          <Mark />
        </span>
        <span className="fm-brand">QuickTalk-千树聊单助手</span>
        <span className="fm-sep" />
        <span className="fm-wintitle">素材管理</span>
        <span className={`fm-net ${netState}`}>
          <i />
          {netLabel}
        </span>
        <span className="fm-spacer" />
        <button
          type="button"
          className="fm-wbtn"
          title="最小化"
          aria-label="最小化"
          onClick={() => void window.quicktalk.windowMinimize()}
        >
          <Icon name="minimize" />
        </button>
        <button
          type="button"
          className="fm-wbtn"
          title={maximized ? '还原' : '最大化'}
          aria-label={maximized ? '还原' : '最大化'}
          onClick={() => void toggleMaximize()}
        >
          <Icon name={maximized ? 'restore' : 'maximize'} />
        </button>
        <button
          type="button"
          className="fm-wbtn close"
          title="关闭"
          aria-label="关闭"
          onClick={() => void window.quicktalk.windowClose()}
        >
          <Icon name="close" />
        </button>
      </header>

      <div className="fm-body">
        <aside className="fm-side">
          <div className="fm-sidehead">
            <span>素材库</span>
            <span>当前 {folders.length + files.length} 项</span>
          </div>
          <ManagerFolderTree
            key={treeVersion}
            currentPath={path}
            onNavigate={navigate}
            onDropFiles={(targetPath, fileIds) => void moveFilesTo(targetPath, fileIds)}
            onContextMenu={openTreeMenu}
            onAuthError={() => setAuthError(true)}
          />
          <div className="fm-quota">
            <div className="fm-quota-top">
              <span>存储空间</span>
              <b>
                {usage
                  ? `${formatBytes(usage.used_bytes)} / ${formatBytes(usage.quota_bytes)}`
                  : '读取中…'}
              </b>
            </div>
            <div className="fm-quota-bar">
              <i
                style={{
                  width: usage && usage.quota_bytes > 0
                    ? `${Math.min(100, Math.round((usage.used_bytes / usage.quota_bytes) * 100))}%`
                    : '0%'
                }}
              />
            </div>
            <div className="fm-quota-hint">
              {usage ? `剩余 ${formatBytes(usage.remaining_bytes)}` : '配额读取中'}
            </div>
          </div>
        </aside>

        <main className="fm-main">
          <div className="fm-toolbar">
            <div className="fm-crumbs">
              <button
                type="button"
                className={segments.length === 0 ? 'cur' : ''}
                onClick={() => navigate('')}
              >
                全部素材
              </button>
              {segments.map((segment, index) => {
                const next = segments.slice(0, index + 1).join('/');
                return (
                  <span key={next}>
                    <i>›</i>
                    <button
                      type="button"
                      className={index === segments.length - 1 ? 'cur' : ''}
                      onClick={() => navigate(next)}
                    >
                      {segment}
                    </button>
                  </span>
                );
              })}
            </div>
            <label className="fm-search">
              <Icon name="search" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索当前目录…"
                aria-label="搜索当前目录"
              />
            </label>
            <button
              type="button"
              className={`fm-tool ${view === 'list' ? 'on' : ''}`}
              title="列表视图"
              aria-label="列表视图"
              aria-pressed={view === 'list'}
              onClick={() => toggleViewMode('list')}
            >
              <Icon name="list" />
            </button>
            <button
              type="button"
              className={`fm-tool ${view === 'grid' ? 'on' : ''}`}
              title="网格视图"
              aria-label="网格视图"
              aria-pressed={view === 'grid'}
              onClick={() => toggleViewMode('grid')}
            >
              <Icon name="grid" />
            </button>
            <button
              type="button"
              className="fm-btn pri"
              onClick={() => void runUpload('dialog')}
              disabled={uploading || netState === 'offline'}
            >
              <Icon name="upload" />
              {uploading ? '上传中…' : '上传素材'}
            </button>
            <button
              type="button"
              className="fm-btn"
              onClick={() => void createFolder()}
              disabled={netState === 'offline'}
            >
              <Icon name="plus" />
              新建文件夹
            </button>
          </div>

          <div className="fm-head">
            <span className="fm-title">{currentName}</span>
            <span className="fm-count">
              {folders.length} 个文件夹 · {files.length} 个文件
            </span>
            <div className="fm-sort-wrap">
              <button
                type="button"
                className="fm-sort-btn"
                aria-expanded={sortOpen}
                onClick={() => setSortOpen((value) => !value)}
              >
                <Icon name="sort" />
                {sortLabel}
              </button>
              {sortOpen ? (
                <>
                  <div className="fm-sort-scrim" onClick={() => setSortOpen(false)} />
                  <div className="fm-sort-menu" role="menu">
                    {sortOptions.map((option) => (
                      <button
                        type="button"
                        key={option.key}
                        className={option.key === sortKey ? 'on' : ''}
                        onClick={() => toggleSort(option.key)}
                      >
                        <span>按{option.label}</span>
                        {option.key === sortKey ? <Icon name="check" /> : null}
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
          </div>

          {netState === 'offline' ? (
            <div className="fm-banner">
              <Icon name="cloud-off" />
              网关离线，仅显示缓存内容
              <button type="button" onClick={reload}>
                重试
              </button>
            </div>
          ) : null}

          <div
            className="fm-content"
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                setSelected(new Set());
                setAnchorKey(null);
              }
            }}
          >
            {renderContent()}
          </div>

          <div className="fm-status">
            <span>
              {selectedCount > 0 ? (
                <>
                  已选 <b>{selectedCount}</b> 项
                  {selectedFiles.length > 0 ? ` · ${formatBytes(selectedSize)}` : ''}
                </>
              ) : (
                '未选中项目'
              )}
            </span>
            <span className="fm-status-hint">拖动到左侧目录可移动</span>
            <span className="fm-status-right">
              共 {folders.length + files.length} 项
              {usage ? ` · 配额 ${formatBytes(usage.used_bytes)} / ${formatBytes(usage.quota_bytes)}` : ''}
            </span>
          </div>
        </main>
      </div>

      {dragActive ? (
        <div className="fm-dropzone">
          <span className="fm-dropicon">
            <Icon name="upload" />
          </span>
          <b>松开即可上传</b>
          <span>支持图片、视频与办公文档；不支持文件夹</span>
        </div>
      ) : null}

      {uploadRows.length > 0 ? (
        <div className="fm-upload" role="status" aria-live="polite">
          <div className="fm-upload-head">
            <b>{uploadTitle}</b>
            <span>{usage ? `剩余 ${formatBytes(usage.remaining_bytes)}` : ''}</span>
            <button
              type="button"
              onClick={() => (uploading ? void cancelUploadBatch() : closeUploadCard())}
              disabled={cancelling}
            >
              {uploading ? (cancelling ? '取消中' : '取消') : '关闭'}
            </button>
          </div>
          {uploadRows.map((row, index) => (
            <div className={`fm-urow ${row.status}`} key={`${index}-${row.name}`}>
              <Icon name="file" />
              <div className="fm-umain">
                <div className="fm-uname">{row.name || '等待上传'}</div>
                {row.status === 'error' ? (
                  <div className="fm-uerr">{row.error ?? '上传失败'}</div>
                ) : (
                  <div className="fm-ubar">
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
                <span className="fm-uok">
                  <Icon name="check" />
                </span>
              ) : row.status === 'uploading' ? (
                <span className="fm-upct">
                  {row.percent != null ? `${row.percent}%` : '上传中'}
                </span>
              ) : row.status === 'error' && row.retryable ? (
                <button
                  type="button"
                  className="fm-btn small"
                  onClick={() => void retryUploadBatch()}
                  disabled={uploading}
                >
                  重试
                </button>
              ) : (
                <span className="fm-upct">等待</span>
              )}
            </div>
          ))}
        </div>
      ) : null}

      {menu ? (
        <>
          <div
            className="fm-menu-scrim"
            onClick={() => setMenu(null)}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenu(null);
            }}
          />
          <div
            className="fm-menu"
            style={{ left: menu.x, top: menu.y }}
            role="menu"
            onClick={(event) => event.stopPropagation()}
          >
            {menuTargetFolder ? (
              <>
                <button
                  type="button"
                  className="fm-menu-item"
                  onClick={() => {
                    setMenu(null);
                    navigate(menuTargetFolder.path);
                  }}
                >
                  <Icon name="folder" />
                  打开
                </button>
                <button
                  type="button"
                  className="fm-menu-item"
                  onClick={() => void renameMenuTarget(menuTargetFolder)}
                >
                  <Icon name="edit" />
                  重命名
                </button>
                <div className="fm-menu-sep" />
                <button
                  type="button"
                  className="fm-menu-item danger"
                  onClick={() => {
                    setMenu(null);
                    openDeletePrompt([], [menuTargetFolder]);
                  }}
                >
                  <Icon name="trash" />
                  删除
                </button>
              </>
            ) : (
              <>
                {menuSingleFile &&
                (menuSingleFile.kind === 'image' || menuSingleFile.kind === 'video') ? (
                  <button
                    type="button"
                    className="fm-menu-item"
                    onClick={() => {
                      setMenu(null);
                      void openPreview(menuSingleFile);
                    }}
                  >
                    <Icon name="eye" />
                    打开预览
                  </button>
                ) : null}
                {menuSingleSelection ? (
                  <button
                    type="button"
                    className="fm-menu-item"
                    onClick={() => void renameSelection()}
                  >
                    <Icon name="edit" />
                    重命名
                  </button>
                ) : null}
                {menuOnlyFiles ? (
                  <button
                    type="button"
                    className="fm-menu-item"
                    onClick={() => void openMoveDialog()}
                  >
                    <Icon name="move" />
                    移动到…
                  </button>
                ) : null}
                <div className="fm-menu-sep" />
                <button
                  type="button"
                  className="fm-menu-item danger"
                  onClick={() => openDeletePrompt()}
                >
                  <Icon name="trash" />
                  删除
                </button>
              </>
            )}
          </div>
        </>
      ) : null}

      {preview ? (
        <div className="fm-overlay preview" onClick={closePreview}>
          <div
            className="fm-preview"
            role="dialog"
            aria-modal="true"
            aria-label="素材预览"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="fm-preview-body">
              {preview.loading ? (
                <span className="fm-preview-hint">正在加载预览…</span>
              ) : preview.error ? (
                <span className="fm-preview-hint">{preview.error}</span>
              ) : preview.file.kind === 'video' && preview.src ? (
                <video
                  src={preview.src}
                  poster={preview.poster ?? undefined}
                  controls
                  playsInline
                  preload="metadata"
                  onError={() =>
                    setPreview((current) =>
                      current && current.file.id === preview.file.id
                        ? { ...current, error: '无法在应用内播放（可能是编码不支持）' }
                        : current
                    )
                  }
                />
              ) : preview.src ? (
                <img src={preview.src} alt={preview.file.name} />
              ) : (
                <span className="fm-preview-hint">无法预览</span>
              )}
              <button
                type="button"
                className="fm-preview-close"
                onClick={closePreview}
                aria-label="关闭预览"
              >
                <Icon name="close" />
              </button>
            </div>
            <div className="fm-preview-info">
              <b>{preview.file.name}</b>
              <span>
                {typeLabel(preview.file)} · {formatBytes(preview.file.size_bytes)}
                {preview.file.width && preview.file.height
                  ? ` · ${preview.file.width} × ${preview.file.height}`
                  : ''}
              </span>
            </div>
          </div>
        </div>
      ) : null}

      {move ? (
        <div className="fm-overlay" onClick={() => setMove(null)}>
          <div
            className="fm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="移动文件"
            onClick={(event) => event.stopPropagation()}
          >
            <h3>移动 {move.files.length} 项</h3>
            <p>选择目标文件夹；移动后原位置不再保留。</p>
            {move.loading ? (
              <div className="fm-dialog-loading">
                <span className="fm-spinner" />
                正在加载文件夹…
              </div>
            ) : (
              <div className="fm-picker" role="listbox" aria-label="目标文件夹">
                {move.folders.map((folder) => (
                  <button
                    type="button"
                    key={folder.path || '__root'}
                    className={`fm-pick-row ${move.target === folder.path ? 'on' : ''}`}
                    style={{ paddingLeft: 12 + folder.depth * 14 }}
                    onClick={() => setMove((current) => (current ? { ...current, target: folder.path } : current))}
                    role="option"
                    aria-selected={move.target === folder.path}
                  >
                    <Icon name="folder" />
                    <span>{folder.name}</span>
                    {folder.path === path ? <span className="fm-here">当前位置</span> : null}
                    {move.target === folder.path ? <span className="fm-radio" /> : null}
                  </button>
                ))}
              </div>
            )}
            <p className="fm-dialog-hint">目标文件夹已有同名文件时将跳过，移动完成后汇总提示。</p>
            <div className="fm-dialog-actions">
              <button type="button" className="fm-btn" onClick={() => setMove(null)}>
                取消
              </button>
              <button
                type="button"
                className="fm-btn pri"
                disabled={move.loading || moving}
                onClick={() => void performMove()}
              >
                {moving ? '移动中…' : `移动到「${targetName}」`}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {deletePrompt ? (
        <div className="fm-overlay" onClick={() => setDeletePrompt(null)}>
          <div
            className="fm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="删除确认"
            onClick={(event) => event.stopPropagation()}
          >
            <h3>删除选中项？</h3>
            <p>
              {deletePrompt.files.length > 0
                ? `${deletePrompt.files.length} 个文件会移入回收目录。`
                : ''}
              {deletePrompt.folders.length > 0
                ? `${deletePrompt.folders.length} 个文件夹将尝试删除，仅支持空文件夹。`
                : ''}
            </p>
            <div className="fm-dialog-actions">
              <button type="button" className="fm-btn" onClick={() => setDeletePrompt(null)}>
                取消
              </button>
              <button type="button" className="fm-btn danger" onClick={() => void performDelete()}>
                删除
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {blocked ? (
        <div className="fm-overlay" onClick={() => setBlocked(null)}>
          <div
            className="fm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="无法删除文件夹"
            onClick={(event) => event.stopPropagation()}
          >
            <span className="fm-warn">
              <Icon name="warning" />
            </span>
            <h3>无法删除「{blocked.folder.name}」</h3>
            <p>{blocked.message}</p>
            <div className="fm-dialog-actions">
              <button type="button" className="fm-btn" onClick={() => setBlocked(null)}>
                取消
              </button>
              <button
                type="button"
                className="fm-btn pri"
                onClick={() => {
                  navigate(blocked.folder.path);
                  setBlocked(null);
                }}
              >
                查看内容
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {notice ? (
        <div className={`fm-toast ${notice.tone}`} role="status">
          {notice.text}
        </div>
      ) : null}
    </div>
  );
}
