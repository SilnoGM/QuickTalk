import { useEffect, useState } from 'react';
import type {
  FileEntry,
  Phrase,
  PhraseBlock,
  PhraseBlockInput,
  PhraseFolder,
  SessionView
} from '../../shared/types';
import { usePrompt } from './PromptDialog';
import { Icon } from './Icons';
import Mark from './BrandMark';
import PhraseFolderTree from './PhraseFolderTree';
import PhraseImagePicker from './PhraseImagePicker';
import { ImageThumb } from './PhraseImageThumb';
import {
  buildPhraseFolderTree,
  flattenPhraseFolders,
  phraseFolderAncestors
} from './phraseFolders';

type EditorBlock =
  | { key: string; type: 'text'; text: string }
  | {
      key: string;
      type: 'image';
      fileId: string;
      name: string;
      version: string | null;
      missing: boolean;
    };

type EditorState = {
  id?: string;
  title: string;
  folderId: string;
  tags: string;
  favorite: boolean;
  blocks: EditorBlock[];
};

let blockSequence = 0;

function blockKey() {
  blockSequence += 1;
  return `block-${blockSequence}-${Date.now().toString(36)}`;
}

function editorBlocks(phrase: Phrase): EditorBlock[] {
  if (!phrase.blocks || phrase.blocks.length === 0) {
    return [{ key: blockKey(), type: 'text', text: phrase.content }];
  }
  return phrase.blocks.map((block: PhraseBlock) =>
    block.type === 'text'
      ? { key: blockKey(), type: 'text', text: block.text }
      : {
          key: blockKey(),
          type: 'image',
          fileId: block.file_id,
          name: block.name,
          version: block.version,
          missing: block.missing
        }
  );
}

function phraseBlockInputs(blocks: EditorBlock[]): PhraseBlockInput[] {
  return blocks
    .map((block) =>
      block.type === 'text'
        ? { type: 'text' as const, text: block.text.trim() }
        : { type: 'image' as const, file_id: block.fileId }
    )
    .filter((block) => block.type === 'image' || block.text);
}

function phraseSummary(phrase: Phrase): string {
  if (!phrase.blocks) return phrase.content.replace(/\s+/g, ' ');
  const text = phrase.blocks
    .filter((block): block is Extract<PhraseBlock, { type: 'text' }> => block.type === 'text')
    .map((block) => block.text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  const imageCount = phrase.blocks.filter((block) => block.type === 'image').length;
  if (text) return imageCount ? `${text} · ${imageCount} 张图片` : text;
  return imageCount ? `${imageCount} 张图片` : '';
}

function hasImageBlocks(phrase: Phrase) {
  return Boolean(phrase.blocks?.some((block) => block.type === 'image'));
}

export default function PhraseScreen({
  session,
  onLogout,
  onShowFiles,
  onOpenSettings,
  pinned,
  onTogglePin
}: {
  session: SessionView;
  onLogout: () => void;
  onShowFiles: () => void;
  onOpenSettings: () => void;
  pinned: boolean;
  onTogglePin: () => void;
}) {
  const prompt = usePrompt();
  const [phrases, setPhrases] = useState<Phrase[]>([]);
  const [folders, setFolders] = useState<PhraseFolder[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [folderId, setFolderId] = useState('');
  const [treeOpen, setTreeOpen] = useState(false);
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNoticeText] = useState('');
  const [noticeTone, setNoticeTone] = useState<'ok' | 'error'>('error');
  const setNotice = (text: string, tone: 'ok' | 'error' = 'error') => {
    setNoticeTone(tone);
    setNoticeText(text);
  };
  const [selected, setSelected] = useState<Phrase | null>(null);
  const [phraseMenu, setPhraseMenu] = useState<{ phrase: Phrase; x: number; y: number } | null>(null);
  const [cardMessage, setCardMessage] = useState('');
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [phraseUpload, setPhraseUpload] = useState<{
    name: string;
    percent: number;
    status: 'uploading' | 'done' | 'error';
    error?: string;
  } | null>(null);
  const [activeText, setActiveText] = useState<{ key: string; start: number; end: number } | null>(
    null
  );
  const [tagDraft, setTagDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const activePath = phraseFolderAncestors(folders, folderId);
  const activeFolder = activePath[activePath.length - 1];
  const folderTree = buildPhraseFolderTree(folders);
  const folderOptions = flattenPhraseFolders(folderTree);
  const rootFolders = folders.filter((folder) => !folder.parent_id);
  const activeRootId = activePath[0]?.id;

  useEffect(() => {
    void window.quicktalk.listPhraseFolders().then((result) => {
      if (result.ok) setFolders(result.data.folders);
    });
  }, [reloadKey]);

  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      void window.quicktalk
        .listPhrases({ q: query.trim() || undefined, folderId: folderId || undefined, favorite: favoriteOnly || undefined })
        .then((result) => {
          if (!active) return;
          setLoading(false);
          if (result.ok) {
            setPhrases(result.data.phrases);
            setTotal(result.data.total);
          } else {
            setNotice(result.error.message);
          }
        });
    }, 220);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, folderId, favoriteOnly, reloadKey]);

  useEffect(() => {
    return window.quicktalk.onPhraseUploadProgress((progress) => {
      setPhraseUpload((current) => {
        if (progress.phase === 'start') {
          return { name: progress.name, percent: progress.percent ?? 0, status: 'uploading' };
        }
        if (!current || current.name !== progress.name) return current;
        if (progress.phase === 'progress') {
          return {
            ...current,
            percent: progress.percent ?? current.percent,
            status: 'uploading'
          };
        }
        if (progress.phase === 'done') {
          return { ...current, percent: 100, status: 'done' };
        }
        return { ...current, status: 'error', error: progress.error ?? '上传失败' };
      });
    });
  }, []);

  useEffect(() => {
    if (phraseUpload?.status !== 'done') return undefined;
    const timer = setTimeout(() => setPhraseUpload(null), 2000);
    return () => clearTimeout(timer);
  }, [phraseUpload?.status]);

  async function ensureFolders() {
    const result = await window.quicktalk.listPhraseFolders();
    if (result.ok) setFolders(result.data.folders);
  }

  async function addFolder(parentId: string | null = null) {
    const parent = parentId ? folders.find((folder) => folder.id === parentId) : null;
    const name = await prompt({
      title: parent ? `在「${parent.name}」下新建文件夹` : '新建话术文件夹',
      placeholder: '输入文件夹名称'
    });
    if (!name?.trim()) return;
    const result = await window.quicktalk.createPhraseFolder(name.trim(), parentId);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    await ensureFolders();
    setFolderId(result.data.id);
    setFavoriteOnly(false);
  }

  async function takePhrase(phrase: Phrase) {
    setNotice('');
    setCardMessage('');
    if (hasImageBlocks(phrase)) {
      const payload: PhraseBlockInput[] = (phrase.blocks ?? []).flatMap(
        (block): PhraseBlockInput[] =>
          block.type === 'text'
            ? block.text.trim()
              ? [{ type: 'text', text: block.text }]
              : []
            : [{ type: 'image', file_id: block.file_id }]
      );
      const result = await window.quicktalk.takePhraseBlocks(payload);
      if (!result.ok) {
        setNotice(result.error.message);
        return;
      }
      await window.quicktalk.usePhrase(phrase.id);
      const data = result.data;
      const message = data.pasted
        ? `已按顺序粘贴 ${data.pasted_blocks} 段`
        : data.pasted_blocks > 0
          ? `已粘贴 ${data.pasted_blocks}/${data.total_blocks} 段；${data.message ?? ''}`
          : data.message || (data.copied ? '已复制，请手动粘贴' : '未完成粘贴');
      setCardMessage(message);
      if (!selected) setNotice(message, 'ok');
      setSelected((current) =>
        current && current.id === phrase.id
          ? { ...current, use_count: current.use_count + 1 }
          : current
      );
      setReloadKey((value) => value + 1);
      return;
    }

    const result = await window.quicktalk.takeText(phrase.content);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    await window.quicktalk.usePhrase(phrase.id);
    const message = result.data.pasted
      ? '已粘贴到聊天窗口'
      : `已复制，请手动粘贴${result.data.message ? `：${result.data.message}` : ''}`;
    setCardMessage(message);
    if (!selected) setNotice(message, 'ok');
    setSelected((current) =>
      current && current.id === phrase.id ? { ...current, use_count: current.use_count + 1 } : current
    );
    setReloadKey((value) => value + 1);
  }

  async function copyPhrase(phrase: Phrase) {
    if (!hasImageBlocks(phrase)) {
      const result = await window.quicktalk.copyText(phrase.content);
      setCardMessage(result.ok ? '已复制到剪贴板' : result.error.message);
      return;
    }

    const text = (phrase.blocks ?? [])
      .filter((block): block is Extract<PhraseBlock, { type: 'text' }> => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
      .trim();
    if (text) {
      const result = await window.quicktalk.copyText(text);
      setCardMessage(
        result.ok ? '已复制文字部分；图片请用取用按序粘贴' : result.error.message
      );
      return;
    }

    const firstImage = phrase.blocks?.find((block) => block.type === 'image');
    if (!firstImage) {
      setCardMessage('没有可复制的内容');
      return;
    }
    const result = await window.quicktalk.copyImage(firstImage.file_id);
    setCardMessage(
      result.ok ? '已复制第一张图片；其余内容请用取用按序粘贴' : result.error.message
    );
  }

  async function toggleFavorite(phrase: Phrase) {
    const result = await window.quicktalk.updatePhrase(phrase.id, { is_favorite: !phrase.is_favorite });
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setSelected(result.data);
    setReloadKey((value) => value + 1);
  }

  function openEditor(phrase?: Phrase) {
    setSelected(null);
    setTagDraft('');
    setPickerOpen(false);
    setPhraseUpload(null);
    setActiveText(null);
    setEditor({
      id: phrase?.id,
      title: phrase?.title ?? '',
      folderId: phrase?.folder_id ?? '',
      tags: phrase?.tags.join('，') ?? '',
      favorite: phrase?.is_favorite ?? false,
      blocks: phrase ? editorBlocks(phrase) : [{ key: blockKey(), type: 'text', text: '' }]
    });
  }

  function updateTextBlock(key: string, text: string) {
    setEditor((current) =>
      current
        ? {
            ...current,
            blocks: current.blocks.map((block) =>
              block.key === key && block.type === 'text' ? { ...block, text } : block
            )
          }
        : current
    );
  }

  function moveBlock(key: string, delta: number) {
    setEditor((current) => {
      if (!current) return current;
      const index = current.blocks.findIndex((block) => block.key === key);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= current.blocks.length) return current;
      const blocks = current.blocks.slice();
      const [item] = blocks.splice(index, 1);
      if (!item) return current;
      blocks.splice(target, 0, item);
      return { ...current, blocks };
    });
  }

  function removeBlock(key: string) {
    setEditor((current) => {
      if (!current) return current;
      const blocks = current.blocks.filter((block) => block.key !== key);
      if (blocks.length === 0) {
        blocks.push({ key: blockKey(), type: 'text', text: '' });
      }
      return { ...current, blocks };
    });
  }

  function addTextBlock() {
    setEditor((current) =>
      current
        ? {
            ...current,
            blocks: [...current.blocks, { key: blockKey(), type: 'text', text: '' }]
          }
        : current
    );
  }

  function insertImageBlock(file: { id: string; name: string; mtime: string }) {
    const image: EditorBlock = {
      key: blockKey(),
      type: 'image',
      fileId: file.id,
      name: file.name,
      version: file.mtime,
      missing: false
    };
    const selection = activeText;
    setEditor((current) => {
      if (!current) return current;
      const active = selection
        ? current.blocks.find(
            (block) => block.key === selection.key && block.type === 'text'
          )
        : null;
      if (!active || active.type !== 'text') {
        return { ...current, blocks: [...current.blocks, image] };
      }
      const index = current.blocks.findIndex((block) => block.key === active.key);
      if (index < 0) return { ...current, blocks: [...current.blocks, image] };

      const start = Math.min(Math.max(selection?.start ?? active.text.length, 0), active.text.length);
      const end = Math.min(
        Math.max(selection?.end ?? start, start),
        active.text.length
      );
      const before = active.text.slice(0, start);
      const after = active.text.slice(end);
      const replacement: EditorBlock[] = [];
      if (before.trim()) replacement.push({ ...active, text: before });
      replacement.push(image);
      if (after.trim()) replacement.push({ key: blockKey(), type: 'text', text: after });

      const blocks = current.blocks.slice();
      blocks.splice(index, 1, ...replacement);
      return { ...current, blocks };
    });
    setActiveText(null);
  }

  function trackTextCursor(key: string, element: HTMLTextAreaElement) {
    setActiveText({
      key,
      start: element.selectionStart,
      end: element.selectionEnd
    });
  }

  async function uploadImage() {
    if (!editor || uploading) return;
    const firstText = editor.blocks.find(
      (block): block is Extract<EditorBlock, { type: 'text' }> =>
        block.type === 'text' && Boolean(block.text.trim())
    );
    const hint = (firstText?.text ?? editor.title).trim().slice(0, 120);
    setUploading(true);
    setPhraseUpload(null);
    setNotice('');
    try {
      const result = await window.quicktalk.uploadPhraseImage(hint || '未命名话术');
      if (!result.ok) {
        setNotice(result.error.message);
        setPhraseUpload((current) =>
          current ? { ...current, status: 'error', error: result.error.message } : null
        );
        return;
      }
      if (result.data.cancelled || !result.data.uploaded) {
        setPhraseUpload(null);
        return;
      }
      insertImageBlock(result.data.uploaded);
      setPhraseUpload({
        name: result.data.uploaded.name,
        percent: 100,
        status: 'done'
      });
      setNotice('配图已上传', 'ok');
    } finally {
      setUploading(false);
    }
  }

  function addTag() {
    if (!editor) return;
    const value = tagDraft.trim().replace(/^#/, '');
    if (!value) return;
    const current = editor.tags.split(/[,，\s]+/).map((tag) => tag.trim()).filter(Boolean);
    if (!current.includes(value)) {
      setEditor({ ...editor, tags: [...current, value].join('，') });
    }
    setTagDraft('');
  }

  function removeTag(tag: string) {
    if (!editor) return;
    const current = editor.tags.split(/[,，\s]+/).map((item) => item.trim()).filter(Boolean);
    setEditor({ ...editor, tags: current.filter((item) => item !== tag).join('，') });
  }

  async function saveEditor() {
    if (!editor) return;
    if (!editor.title.trim()) {
      setNotice('标题不能为空');
      return;
    }
    if (editor.blocks.some((block) => block.type === 'image' && block.missing)) {
      setNotice('有失效图片，请先移除后再保存');
      return;
    }
    const blocks = phraseBlockInputs(editor.blocks);
    if (blocks.length === 0) {
      setNotice('正文或配图不能为空');
      return;
    }
    const content = blocks
      .filter((block): block is Extract<PhraseBlockInput, { type: 'text' }> => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    const tags = editor.tags
      .split(/[,，\s]+/)
      .map((tag) => tag.trim())
      .filter(Boolean);
    const input = {
      title: editor.title.trim(),
      content,
      blocks,
      folder_id: editor.folderId || null,
      tags,
      is_favorite: editor.favorite
    };
    setSaving(true);
    const result = editor.id
      ? await window.quicktalk.updatePhrase(editor.id, input)
      : await window.quicktalk.createPhrase(input);
    setSaving(false);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }

    // 新桌面端 + 旧网关时，旧网关会静默丢弃 blocks；保留编辑器并提示先升级网关。
    const savingImages = blocks.some((block) => block.type === 'image');
    const savedImages = result.data.blocks?.some((block) => block.type === 'image') ?? false;
    if (savingImages && !savedImages) {
      if (!editor.id) setEditor({ ...editor, id: result.data.id });
      setNotice('网关版本过低，配图未保存；请先升级网关后重试');
      return;
    }

    setEditor(null);
    setNotice(editor.id ? '话术已更新' : '话术已创建', 'ok');
    setReloadKey((value) => value + 1);
  }

  async function deletePhrase(phrase: Phrase) {
    if (!window.confirm(`删除「${phrase.title}」？`)) return;
    const result = await window.quicktalk.deletePhrase(phrase.id);
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    setSelected(null);
    setNotice('话术已删除', 'ok');
    setReloadKey((value) => value + 1);
  }

  return (
    <div className="main">
      <header className="titlebar">
        <div className="brand">
          <Mark />
          <span>QuickTalk-千树聊单助手</span>
          <span className="net online"><i />在线</span>
        </div>
        <span className="wspacer" />
        <button
          className="wbtn"
          title="素材管理"
          aria-label="素材管理"
          onClick={() =>
            void window.quicktalk.openFilesWindow().then((result) => {
              if (!result.ok) setNotice(result.error.message);
            })
          }
        >
          <Icon name="manage" />
        </button>
        <button
          className={`wbtn ${pinned ? 'on' : ''}`}
          title={pinned ? '取消钉住' : '钉住窗口'}
          aria-pressed={pinned}
          onClick={onTogglePin}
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

      <nav className="tabs" data-guide="tabs" aria-label="内容类型">
        <button className="tab" onClick={onShowFiles}>素材</button>
        <button className="tab on" data-guide="phrases">快捷语</button>
      </nav>

      <div className="searchrow" data-guide="search">
        <label className="search">
          <Icon name="search" />
          <input
            className="searchinput"
            placeholder="搜索话术…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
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
        {treeOpen ? (
          <PhraseFolderTree
            folders={folders}
            activeFolderId={folderId}
            onSelect={(id) => { setFolderId(id); setFavoriteOnly(false); }}
            onClose={() => setTreeOpen(false)}
            onCreateFolder={(parentId) => void addFolder(parentId)}
          />
        ) : null}
      </div>

      <div className="crumb">
        <button className={folderId ? '' : 'cur'} onClick={() => setFolderId('')}>全部</button>
        {activePath.map((folder, index) => (
          <span key={folder.id}>
            <i>›</i>
            <button
              className={index === activePath.length - 1 ? 'cur' : ''}
              onClick={() => setFolderId(folder.id)}
            >
              {folder.name}
            </button>
          </span>
        ))}
      </div>

      <div className="chips">
        <button className={`chip ${folderId === '' && !favoriteOnly ? 'on' : ''}`} onClick={() => { setFolderId(''); setFavoriteOnly(false); }}>
          全部
        </button>
        {rootFolders.map((folder) => (
          <button
            className={`chip ${activeRootId === folder.id ? 'on' : ''}`}
            key={folder.id}
            onClick={() => { setFolderId(folder.id); setFavoriteOnly(false); }}
          >
            {folder.name}
          </button>
        ))}
        <button className={`chip ${favoriteOnly ? 'on' : ''}`} onClick={() => setFavoriteOnly((value) => !value)}>
          <Icon name="star" />
          只看收藏
        </button>
      </div>

      {notice ? <div className={`inlineerror ${noticeTone === 'ok' ? 'ok' : ''}`}>{notice}</div> : null}

      <main className="content phrasecontent" data-guide="content">
        {loading ? (
          <div className="empty"><p>正在加载话术…</p></div>
        ) : phrases.length === 0 ? (
          <div className="empty">
            <b>{query ? '没有找到匹配的话术' : '还没有快捷语'}</b>
            <p>{query ? '换个关键词试试。' : '把常用话术保存下来，聊单时一键取用。'}</p>
            {!query ? <button className="secondary" onClick={() => openEditor()}>新建话术</button> : null}
          </div>
        ) : (
          <div className="phraselist">
            {phrases.map((phrase) => (
              <div className="phraserow" key={phrase.id} onClick={() => { setSelected(phrase); setCardMessage(''); }} onContextMenu={(event) => {
                event.preventDefault();
                setPhraseMenu({
                  phrase,
                  x: Math.min(event.clientX, window.innerWidth - 180),
                  y: Math.min(event.clientY, window.innerHeight - 180)
                });
              }}>
                <div className="phrasegrow">
                  <div className="phrasetitle">
                    {phrase.is_favorite ? <span className="star">★</span> : null}
                    {phrase.title}
                  </div>
                  <p className="phrasesummary">{phraseSummary(phrase)}</p>
                  <div className="ptags">
                    {phrase.tags.map((tag) => <span className="ptag" key={tag}>{tag}</span>)}
                  </div>
                </div>
                <button
                  className="getbtn"
                  onClick={(event) => {
                    event.stopPropagation();
                    void takePhrase(phrase);
                  }}
                >
                  取用
                </button>
              </div>
            ))}
          </div>
        )}
      </main>

      <footer className="actionbar">
        <span className="barhint">共 {total} 条</span>
        <button className="btn" onClick={() => openEditor()}>
          新建话术
        </button>
      </footer>

      {selected ? (
        <div className="scrim" onClick={() => setSelected(null)}>
          <div className="card phrasecard" onClick={(event) => event.stopPropagation()}>
            <div className="cardhead">
              <div>
                <h4>{selected.title}</h4>
                <div className="cardmeta">
                  {selected.folder_name || '未分类'} · 使用 {selected.use_count} 次
                </div>
              </div>
              <button className="cardclose" onClick={() => setSelected(null)} aria-label="关闭">
                <Icon name="close" />
              </button>
            </div>
            <div className="cardbody phraseblocks">
              {selected.blocks ? (
                selected.blocks.map((block, index) =>
                  block.type === 'text' ? (
                    <p className="phraseblocktext" key={`${selected.id}-text-${index}`}>
                      {block.text}
                    </p>
                  ) : (
                    <div className="phraseblockimage" key={`${selected.id}-image-${index}`}>
                      <ImageThumb
                        fileId={block.file_id}
                        version={block.version}
                        missing={block.missing}
                        name={block.name}
                        className="card"
                      />
                      {block.missing ? null : (
                        <span className="phraseimagename">{block.name}</span>
                      )}
                    </div>
                  )
                )
              ) : (
                <p className="phraseblocktext">{selected.content}</p>
              )}
            </div>
            <div className="cardtags">
              {selected.tags.map((tag) => <span className="ptag" key={tag}>#{tag}</span>)}
            </div>
            <div className="cardactions">
              <button className="btn pri" onClick={() => takePhrase(selected)}>取用</button>
              <button className="btn" onClick={() => copyPhrase(selected)}>仅复制</button>
              <button className="btn ghost" onClick={() => openEditor(selected)}>编辑</button>
              <button className="ibtn" style={{ marginLeft: 'auto' }} onClick={() => toggleFavorite(selected)} title={selected.is_favorite ? '取消收藏' : '收藏'}>
                <Icon name="star" />
              </button>
            </div>
            {cardMessage ? <div className="cardmessage">{cardMessage}</div> : null}
          </div>
        </div>
      ) : null}

      {phraseMenu ? (
        <div className="ctxoverlay" onClick={() => setPhraseMenu(null)} onContextMenu={(event) => event.preventDefault()}>
          <div className="menu" style={{ left: phraseMenu.x, top: phraseMenu.y }} onClick={(event) => event.stopPropagation()}>
            <button className="mitem" onClick={() => { void copyPhrase(phraseMenu.phrase); setPhraseMenu(null); }}>
              <Icon name="copy" />
              仅复制
            </button>
            <button className="mitem" onClick={() => { openEditor(phraseMenu.phrase); setPhraseMenu(null); }}>
              <Icon name="edit" />
              编辑
            </button>
            <button className="mitem" onClick={() => { void toggleFavorite(phraseMenu.phrase); setPhraseMenu(null); }}>
              <Icon name="star" />
              {phraseMenu.phrase.is_favorite ? '取消收藏' : '收藏'}
            </button>
            <div className="msep" />
            <button className="mitem danger" onClick={() => { void deletePhrase(phraseMenu.phrase); setPhraseMenu(null); }}>
              <Icon name="trash" />
              删除
            </button>
          </div>
        </div>
      ) : null}

      {editor ? (
        <div className="editpage">
          <header className="editheader">
            <button className="backbtn" onClick={() => setEditor(null)} aria-label="返回">
              <Icon name="chevron" />
            </button>
            <b>{editor.id ? '编辑话术' : '新建话术'}</b>
            <button className="copybtn" onClick={saveEditor} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </button>
            <button className="wbtn" onClick={() => setEditor(null)} aria-label="关闭">
              <Icon name="close" />
            </button>
          </header>
          <div className="editpagebody">
            <label className="field">
              <span>标题</span>
              <input
                value={editor.title}
                onChange={(event) => setEditor({ ...editor, title: event.target.value })}
                maxLength={80}
                autoFocus
              />
            </label>
            <div className="field">
              <span>正文与配图</span>
              <div className="blocklist">
                {editor.blocks.map((block, index) => (
                  <div className={`blockrow ${block.type}`} key={block.key}>
                    {block.type === 'text' ? (
                      <>
                        <textarea
                          className="blocktext"
                          value={block.text}
                          onChange={(event) => updateTextBlock(block.key, event.target.value)}
                          onFocus={(event) => trackTextCursor(block.key, event.currentTarget)}
                          onClick={(event) => trackTextCursor(block.key, event.currentTarget)}
                          onKeyUp={(event) => trackTextCursor(block.key, event.currentTarget)}
                          onSelect={(event) => trackTextCursor(block.key, event.currentTarget)}
                          rows={4}
                          maxLength={5000}
                          placeholder="输入文字段落…"
                        />
                        <div className="blocktools">
                          <button
                            type="button"
                            className="textbtn"
                            onClick={() => moveBlock(block.key, -1)}
                            disabled={index === 0}
                          >
                            ↑ 上移
                          </button>
                          <button
                            type="button"
                            className="textbtn"
                            onClick={() => moveBlock(block.key, 1)}
                            disabled={index === editor.blocks.length - 1}
                          >
                            ↓ 下移
                          </button>
                          <button
                            type="button"
                            className="textbtn danger"
                            onClick={() => removeBlock(block.key)}
                          >
                            删除
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="imageblockmain">
                          <ImageThumb
                            fileId={block.fileId}
                            version={block.version}
                            missing={block.missing}
                            name={block.name}
                            className="editor"
                          />
                          <div className="imageblockinfo">
                            <b>{block.name}</b>
                            {block.missing ? (
                              <span className="danger">图片已删除，请移除后再保存</span>
                            ) : (
                              <span className="muted">引用素材中的图片</span>
                            )}
                          </div>
                        </div>
                        <div className="blocktools">
                          <button
                            type="button"
                            className="textbtn"
                            onClick={() => moveBlock(block.key, -1)}
                            disabled={index === 0}
                          >
                            ↑ 上移
                          </button>
                          <button
                            type="button"
                            className="textbtn"
                            onClick={() => moveBlock(block.key, 1)}
                            disabled={index === editor.blocks.length - 1}
                          >
                            ↓ 下移
                          </button>
                          <button
                            type="button"
                            className="textbtn danger"
                            onClick={() => removeBlock(block.key)}
                          >
                            删除
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
              <div className="blockadd">
                <button type="button" className="secondary small" onClick={addTextBlock}>
                  + 文字段落
                </button>
                <button
                  type="button"
                  className="secondary small"
                  onClick={() => setPickerOpen(true)}
                  disabled={uploading}
                >
                  + 从素材选择
                </button>
                <button
                  type="button"
                  className="secondary small"
                  onClick={() => void uploadImage()}
                  disabled={uploading}
                >
                  {uploading ? '上传中…' : '+ 上传图片'}
                </button>
              </div>
              {phraseUpload ? (
                <div className="phraseupload" role="status" aria-live="polite">
                  <div className="uhead">
                    <b>
                      {phraseUpload.status === 'done'
                        ? '配图已上传'
                        : phraseUpload.status === 'error'
                          ? '配图上传失败'
                          : '正在上传配图'}
                    </b>
                  </div>
                  <div className={`urow ${phraseUpload.status}`}>
                    <Icon name="upload" />
                    <div className="umain">
                      <div className="uname">{phraseUpload.name || '配图'}</div>
                      {phraseUpload.status === 'error' ? (
                        <div className="uerr">{phraseUpload.error ?? '上传失败'}</div>
                      ) : (
                        <div className="ubar">
                          <i style={{ width: `${phraseUpload.percent}%` }} />
                        </div>
                      )}
                    </div>
                    {phraseUpload.status === 'done' ? (
                      <span className="uok">✓</span>
                    ) : phraseUpload.status === 'uploading' ? (
                      <span className="upct">{phraseUpload.percent}%</span>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
            <p className="edithint">保存后自动转为繁体（台湾）；取用时按块顺序逐段粘贴</p>
            <label className="field">
              <span>文件夹</span>
              <select
                value={editor.folderId}
                onChange={(event) => setEditor({ ...editor, folderId: event.target.value })}
              >
                <option value="">未分类</option>
                {folderOptions.map(({ folder, depth }) => (
                  <option value={folder.id} key={folder.id}>
                    {`${'　'.repeat(depth)}${folder.name}`}
                  </option>
                ))}
              </select>
            </label>
            <div className="field">
              <span>标签</span>
              <div className="taglist">
                {editor.tags.split(/[,，\s]+/).map((tag) => tag.trim()).filter(Boolean).map((tag) => (
                  <span className="edittag" key={tag}>
                    #{tag}
                    <button type="button" onClick={() => removeTag(tag)} aria-label={`移除标签 ${tag}`}>×</button>
                  </span>
                ))}
                <input
                  className="tagadd"
                  value={tagDraft}
                  onChange={(event) => setTagDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
                      event.preventDefault();
                      addTag();
                    }
                  }}
                  onBlur={addTag}
                  placeholder="+ 添加标签"
                />
              </div>
            </div>
          </div>
          <PhraseImagePicker
            open={pickerOpen}
            onClose={() => setPickerOpen(false)}
            onPick={(file) => insertImageBlock(file)}
          />
        </div>
      ) : null}
    </div>
  );
}
