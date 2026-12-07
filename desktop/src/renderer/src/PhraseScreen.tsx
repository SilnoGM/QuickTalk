import { useEffect, useState } from 'react';
import type { Phrase, PhraseFolder, SessionView } from '../../shared/types';
import { usePrompt } from './PromptDialog';
import { Icon } from './Icons';
import PhraseFolderTree from './PhraseFolderTree';
import {
  buildPhraseFolderTree,
  flattenPhraseFolders,
  phraseFolderAncestors
} from './phraseFolders';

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

type EditorState = {
  id?: string;
  title: string;
  content: string;
  folderId: string;
  tags: string;
  favorite: boolean;
};

export default function PhraseScreen({
  session,
  onLogout,
  onShowFiles,
  onOpenSettings
}: {
  session: SessionView;
  onLogout: () => void;
  onShowFiles: () => void;
  onOpenSettings: () => void;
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
    setSelected((current) =>
      current && current.id === phrase.id ? { ...current, use_count: current.use_count + 1 } : current
    );
    setReloadKey((value) => value + 1);
  }

  async function copyPhrase(phrase: Phrase) {
    const result = await window.quicktalk.copyText(phrase.content);
    setCardMessage(result.ok ? '已复制到剪贴板' : result.error.message);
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
    setEditor({
      id: phrase?.id,
      title: phrase?.title ?? '',
      content: phrase?.content ?? '',
      folderId: phrase?.folder_id ?? '',
      tags: phrase?.tags.join('，') ?? '',
      favorite: phrase?.is_favorite ?? false
    });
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
    if (!editor.title.trim() || !editor.content.trim()) {
      setNotice('标题和正文不能为空');
      return;
    }
    setSaving(true);
    const tags = editor.tags
      .split(/[,，\s]+/)
      .map((tag) => tag.trim())
      .filter(Boolean);
    const input = {
      title: editor.title.trim(),
      content: editor.content.trim(),
      folder_id: editor.folderId || null,
      tags,
      is_favorite: editor.favorite
    };
    const result = editor.id
      ? await window.quicktalk.updatePhrase(editor.id, input)
      : await window.quicktalk.createPhrase(input);
    setSaving(false);
    if (!result.ok) {
      setNotice(result.error.message);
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
                  <p className="phrasesummary">{phrase.content.replace(/\s+/g, ' ')}</p>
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
        <button className="btn" onClick={() => openEditor()}>
          <Icon name="plus" />
          新建话术
        </button>
        <span className="cnt">共 {total} 条</span>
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
            <div className="cardbody">{selected.content}</div>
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
            <label className="field">
              <span>正文</span>
              <textarea
                value={editor.content}
                onChange={(event) => setEditor({ ...editor, content: event.target.value })}
                rows={8}
                maxLength={5000}
              />
            </label>
            <p className="edithint">保存后自动转为繁体（台湾）</p>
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
        </div>
      ) : null}
    </div>
  );
}
