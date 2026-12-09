import { useEffect, useState } from 'react';

const cache = new Map<string, string>();

export function ImageThumb({
  fileId,
  version,
  name,
  missing = false,
  className = ''
}: {
  fileId: string;
  version: string | null;
  name: string;
  missing?: boolean;
  className?: string;
}) {
  const cacheKey = `${fileId}:${version ?? ''}`;
  const [src, setSrc] = useState(() => cache.get(cacheKey) ?? '');
  const [failed, setFailed] = useState(false);

  // 同一位置换了图片时组件实例可能复用，必须按新 key 重置，避免显示旧缩略图。
  useEffect(() => {
    setSrc(cache.get(cacheKey) ?? '');
    setFailed(false);
  }, [cacheKey]);

  useEffect(() => {
    if (missing || src) return undefined;
    let active = true;
    void window.quicktalk.getThumbnail(fileId, version ?? '').then((result) => {
      if (!active) return;
      if (result.ok) {
        if (cache.size >= 200) {
          const oldest = cache.keys().next().value;
          if (oldest) cache.delete(oldest);
        }
        cache.set(cacheKey, result.data);
        setSrc(result.data);
      } else {
        setFailed(true);
      }
    });
    return () => {
      active = false;
    };
  }, [cacheKey, fileId, missing, src, version]);

  if (missing) {
    return <div className={`phraseimgthumb missing ${className}`.trim()}>图片已删除</div>;
  }
  if (!src) {
    return (
      <div className={`phraseimgthumb pending ${className}`.trim()}>
        {failed ? '缩略图不可用' : '加载中…'}
      </div>
    );
  }
  return <img className={`phraseimgthumb ${className}`.trim()} src={src} alt={name} />;
}
