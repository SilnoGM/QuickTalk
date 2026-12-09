import { useEffect, useState } from 'react';
import type { BrowseData, FileEntry } from '../../shared/types';
import { Icon } from './Icons';
import { ImageThumb } from './PhraseImageThumb';

export default function PhraseImagePicker({
  open,
  onClose,
  onPick
}: {
  open: boolean;
  onClose: () => void;
  onPick: (file: FileEntry) => void;
}) {
  const [path, setPath] = useState('');
  const [query, setQuery] = useState('');
  const [data, setData] = useState<BrowseData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setPath('');
    setQuery('');
    setData(null);
    setError('');
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      setError('');
      void window.quicktalk.listFiles(path, query.trim() || undefined).then((result) => {
        if (!active) return;
        setLoading(false);
        if (result.ok) {
          setData(result.data);
        } else {
          setError(result.error.message);
        }
      });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, path, query]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open]);

  if (!open) return null;

  const images = (data?.files ?? []).filter((file) => file.kind === 'image');
  const visibleImages = images.slice(0, 60);
  const folders = data?.folders ?? [];
  const segments = path ? path.split('/') : [];
  const parentPath = segments.slice(0, -1).join('/');

  function navigate(target: string) {
    setPath(target);
    setQuery('');
  }

  return (
    <div className="scrim pickeroverlay" onClick={onClose}>
      <div className="card pickercard" onClick={(event) => event.stopPropagation()}>
        <div className="cardhead">
          <div>
            <h4>选择素材图片</h4>
            <div className="cardmeta">只显示图片；引用后仍可在素材中管理</div>
          </div>
          <button className="cardclose" onClick={onClose} aria-label="关闭">
            <Icon name="close" />
          </button>
        </div>

        <div className="pickerbar">
          <label className="search">
            <Icon name="search" />
            <input
              className="searchinput"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索当前目录图片…"
            />
          </label>
          <button className="secondary small" disabled={!path} onClick={() => navigate(parentPath)}>
            上一级
          </button>
        </div>

        <div className="pickercrumb">
          <button className={path ? '' : 'cur'} onClick={() => navigate('')}>
            全部素材
          </button>
          {segments.map((segment, index) => {
            const target = segments.slice(0, index + 1).join('/');
            return (
              <span key={target}>
                <i>›</i>
                <button
                  className={index === segments.length - 1 ? 'cur' : ''}
                  onClick={() => navigate(target)}
                >
                  {segment}
                </button>
              </span>
            );
          })}
        </div>

        <div className="pickerbody">
          {loading ? (
            <div className="pickerempty">正在加载…</div>
          ) : error ? (
            <div className="inlineerror">{error}</div>
          ) : (
            <>
              {folders.length > 0 ? (
                <div className="pickerfolders">
                  {folders.map((folder) => (
                    <button
                      className="pickerfolder"
                      key={folder.path}
                      onClick={() => navigate(folder.path)}
                    >
                      <Icon name="folder" />
                      <span>{folder.name}</span>
                    </button>
                  ))}
                </div>
              ) : null}

              {visibleImages.length > 0 ? (
                <div className="pickergrid">
                  {visibleImages.map((file) => (
                    <button
                      className="pickeritem"
                      key={file.id}
                      onClick={() => {
                        onPick(file);
                        onClose();
                      }}
                      title={file.name}
                    >
                      <ImageThumb
                        fileId={file.id}
                        version={file.mtime}
                        name={file.name}
                        className="picker"
                      />
                      <span>{file.name}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="pickerempty">
                  {query ? '当前目录没有匹配的图片' : '当前目录没有图片'}
                </div>
              )}

              {images.length > visibleImages.length ? (
                <div className="pickerhint">
                  共 {images.length} 张，仅显示前 {visibleImages.length} 张；请用目录或搜索缩小范围。
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
