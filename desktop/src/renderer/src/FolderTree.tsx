import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Icon } from './Icons';

type FolderNode = { name: string; path: string };

type FolderTreeProps = {
  onClose: () => void;
  onNavigate: (path: string) => void;
  onAuthError: () => void;
  currentPath: string;
  onCreateFolder: () => void;
  onOpenFileManager: () => void;
};

const ROOT = '';
const MAX_DEPTH = 6;

export default function FolderTree({
  onClose,
  onNavigate,
  onAuthError,
  currentPath,
  onCreateFolder,
  onOpenFileManager
}: FolderTreeProps) {
  const [children, setChildren] = useState<Record<string, FolderNode[] | undefined>>({});
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const loadingRef = useRef(new Set<string>());
  const cardRef = useRef<HTMLDivElement>(null);
  const rootFocused = useRef(false);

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

    try {
      const result = await window.quicktalk.listFiles(path);
      if (!result.ok) {
        if (result.error.code === 'AUTH_REQUIRED' || result.error.code === 'DEVICE_REVOKED') {
          onAuthError();
          onClose();
          return;
        }
        setErrors((current) => ({ ...current, [path]: result.error.message }));
        return;
      }
      setChildren((current) => ({ ...current, [path]: result.data.folders }));
    } catch (error) {
      setErrors((current) => ({
        ...current,
        [path]: error instanceof Error ? error.message : '目录加载失败'
      }));
    } finally {
      loadingRef.current.delete(path);
      setLoading((current) => ({ ...current, [path]: false }));
    }
  }

  useEffect(() => {
    void load(ROOT);
  }, []);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [onClose]);

  useEffect(() => {
    if (!children[ROOT] || rootFocused.current) return;
    rootFocused.current = true;
    const timer = window.setTimeout(() => {
      cardRef.current?.querySelector<HTMLButtonElement>('[data-tree-row]')?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [children]);

  async function toggle(path: string) {
    const willExpand = !expanded.has(path);
    setExpanded((current) => {
      const next = new Set(current);
      if (willExpand) next.add(path);
      else next.delete(path);
      return next;
    });
    if (willExpand) await load(path);
  }

  function navigate(path: string) {
    onNavigate(path);
    onClose();
  }

  function handleRowKeyDown(
    event: ReactKeyboardEvent<HTMLButtonElement>,
    folder: FolderNode,
    parentPath: string,
    canExpand: boolean
  ) {
    const rows = Array.from(
      cardRef.current?.querySelectorAll<HTMLButtonElement>('[data-tree-row]') ?? []
    );
    const index = rows.indexOf(event.currentTarget);

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      rows[Math.min(index + 1, rows.length - 1)]?.focus();
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      rows[Math.max(index - 1, 0)]?.focus();
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      if (canExpand && !expanded.has(folder.path)) {
        void toggle(folder.path);
      } else {
        rows.find((row) => row.dataset.treeParent === folder.path)?.focus();
      }
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (expanded.has(folder.path)) {
        void toggle(folder.path);
      } else if (parentPath) {
        rows.find((row) => row.dataset.treePath === parentPath)?.focus();
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      navigate(folder.path);
    }
  }

  function renderNodes(parentPath: string, depth: number) {
    const list = children[parentPath];
    if (list === undefined) {
      if (loading[parentPath]) return <div className="treehint">加载中…</div>;
      if (errors[parentPath]) {
        return (
          <div className="treehint treeerror">
            <span>{errors[parentPath]}</span>
            <button className="textbtn" onClick={() => void load(parentPath)}>重试</button>
          </div>
        );
      }
      return null;
    }
    if (list.length === 0) {
      return <div className="treehint">{parentPath ? '没有子目录' : '还没有文件夹'}</div>;
    }

    return list.map((folder) => {
      const isExpanded = expanded.has(folder.path);
      const canExpand = depth + 1 < MAX_DEPTH;
      return (
        <div key={folder.path}>
          <div className={`tnode ${folder.path === currentPath ? 'sel' : ''}`} style={{ paddingLeft: 10 + depth * 14 }}>
            {canExpand ? (
              <button
                className={`treechev ${isExpanded ? 'open' : ''}`}
                aria-label={isExpanded ? '收起目录' : '展开目录'}
                aria-expanded={isExpanded}
                onClick={() => void toggle(folder.path)}
              >
                ›
              </button>
            ) : (
              <span className="treechev placeholder" />
            )}
            <span className="fold"><Icon name="folder" /></span>
            <button
              className="treename"
              data-tree-row
              data-tree-path={folder.path}
              data-tree-parent={parentPath}
              onClick={() => navigate(folder.path)}
              onKeyDown={(event) => handleRowKeyDown(event, folder, parentPath, canExpand)}
            >
              {folder.name}
            </button>
          </div>
          {isExpanded ? renderNodes(folder.path, depth + 1) : null}
        </div>
      );
    });
  }

  const segments = currentPath.split('/').filter(Boolean);

  return (
    <>
      <div className="treebackdrop" onMouseDown={onClose} />
      <div className="treecard" ref={cardRef} aria-label="目录树">
        <div className="treehead">
          <button className={`treecrumb ${currentPath ? '' : 'cur'}`} onClick={() => navigate(ROOT)}>全部</button>
          {segments.map((segment, index) => (
            <span key={`${segment}-${index}`}>
              <i>›</i>
              <button
                className={index === segments.length - 1 ? 'cur' : ''}
                onClick={() => navigate(segments.slice(0, index + 1).join('/'))}
              >
                {segment}
              </button>
            </span>
          ))}
        </div>
        <div className="treebody">
          <div className={`tnode ${currentPath === ROOT ? 'sel' : ''}`} style={{ paddingLeft: 10 }}>
            <span className="treechev open">›</span>
            <span className="fold"><Icon name="folder" /></span>
            <button
              className="treename"
              data-tree-row
              data-tree-path=""
              data-tree-parent=""
              onClick={() => navigate(ROOT)}
            >
              全部
            </button>
          </div>
          {renderNodes(ROOT, 1)}
        </div>
        <div className="treefoots">
          <button className="treefoot" onClick={() => { onClose(); onCreateFolder(); }}>
            <Icon name="plus" />
            新建文件夹
          </button>
          <button className="treefoot" onClick={() => { onClose(); onOpenFileManager(); }}>
            <Icon name="manage" />
            打开文件管理器
          </button>
        </div>
      </div>
    </>
  );
}
