import { useEffect, useState } from 'react';
import type { Phrase, PhraseFolder, SessionView } from '../../shared/types';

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
  const [phrases, setPhrases] = useState<Phrase[]>([]);
  const [folders, setFolders] = useState<PhraseFolder[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState('');
  const [folderId, setFolderId] = useState('');
  const [loading, setLoading] = useState(true);
  const [notice, setNoticeText] = useState('');
  const [noticeTone, setNoticeTone] = useState<'ok' | 'error'>('error');
  const setNotice = (text: string, tone: 'ok' | 'error' = 'error') => {
    setNoticeTone(tone);
    setNoticeText(text);
  };
  const [selected, setSelected] = useState<Phrase | null>(null);
  const [cardMessage, setCardMessage] = useState('');
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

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
        .listPhrases({ q: query.trim() || undefined, folderId: folderId || undefined })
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
  }, [query, folderId, reloadKey]);

  async function ensureFolders() {
    const result = await window.quicktalk.listPhraseFolders();
    if (result.ok) setFolders(result.data.folders);
  }

  async function addFolder() {
    const name = window.prompt('新建话术文件夹');
    if (!name?.trim()) return;
    const result = await window.quicktalk.createPhraseFolder(name.trim());
    if (!result.ok) {
      setNotice(result.error.message);
      return;
    }
    await ensureFolders();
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
    setEditor({
      id: phrase?.id,
      title: phrase?.title ?? '',
      content: phrase?.content ?? '',
      folderId: phrase?.folder_id ?? '',
      tags: phrase?.tags.join('，') ?? '',
      favorite: phrase?.is_favorite ?? false
    });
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
        <button onClick={onShowFiles}>素材</button>
        <button className="active" data-guide="phrases">快捷语</button>
        <span className="rootpath">{session.root?.path ?? '未配置目录'}</span>
      </nav>

      <div className="searchrow" data-guide="search">
        <input
          className="searchinput"
          placeholder="搜索话术…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button className="toolbtn uploadbtn" onClick={() => openEditor()}>新建</button>
      </div>

      <div className="chipsrow">
        <button className={`chip ${folderId === '' ? 'on' : ''}`} onClick={() => setFolderId('')}>
          全部
        </button>
        {folders.map((folder) => (
          <button
            className={`chip ${folderId === folder.id ? 'on' : ''}`}
            key={folder.id}
            onClick={() => setFolderId(folder.id)}
          >
            {folder.name}
          </button>
        ))}
        <button className="chipadd" onClick={addFolder}>+ 文件夹</button>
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
              <div className="phraserow" key={phrase.id} onClick={() => { setSelected(phrase); setCardMessage(''); }}>
                <div className="phrasegrow">
                  <div className="phrasetitle">
                    {phrase.is_favorite ? <span className="star">★</span> : null}
                    {phrase.title}
                  </div>
                  <p className="phrasesummary">{phrase.content.replace(/\s+/g, ' ')}</p>
                  <div className="ptags">
                    {phrase.tags.map((tag) => <span className="ptag" key={tag}>{tag}</span>)}
                    <span className="usecount">用过 {phrase.use_count} 次</span>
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
        <span>共 {total} 条话术 · 取用会恢复上次聊天窗口</span>
        <span className="selected">保存时自动转繁</span>
      </footer>

      {selected ? (
        <div className="modaloverlay" onClick={() => setSelected(null)}>
          <div className="phrasecard" onClick={(event) => event.stopPropagation()}>
            <div className="previewhead">
              <b>{selected.title}</b>
              <button className="previewclose" onClick={() => setSelected(null)} aria-label="关闭">×</button>
            </div>
            <div className="phrasebody">
              <p>{selected.content}</p>
              <div className="ptags">
                {selected.tags.map((tag) => <span className="ptag" key={tag}>{tag}</span>)}
                {selected.folder_name ? <span className="usecount">{selected.folder_name}</span> : null}
                <span className="usecount">用过 {selected.use_count} 次</span>
              </div>
              {cardMessage ? <div className="cardmessage">{cardMessage}</div> : null}
            </div>
            <div className="phraseactions">
              <div>
                <button className="textbtn" onClick={() => openEditor(selected)}>编辑</button>
                <button className="textbtn danger" onClick={() => deletePhrase(selected)}>删除</button>
              </div>
              <div className="previewactions">
                <button className="secondary small" onClick={() => copyPhrase(selected)}>仅复制</button>
                <button className="copybtn" onClick={() => takePhrase(selected)}>取用</button>
                <button className="secondary small" onClick={() => toggleFavorite(selected)}>
                  {selected.is_favorite ? '取消收藏' : '收藏'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {editor ? (
        <div className="modaloverlay" onClick={() => setEditor(null)}>
          <div className="editcard" onClick={(event) => event.stopPropagation()}>
            <div className="previewhead">
              <b>{editor.id ? '编辑话术' : '新建话术'}</b>
              <button className="previewclose" onClick={() => setEditor(null)} aria-label="关闭">×</button>
            </div>
            <div className="editbody">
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
                  rows={5}
                  maxLength={5000}
                />
              </label>
              <div className="editrow">
                <label className="field">
                  <span>文件夹</span>
                  <select
                    value={editor.folderId}
                    onChange={(event) => setEditor({ ...editor, folderId: event.target.value })}
                  >
                    <option value="">未分类</option>
                    {folders.map((folder) => (
                      <option value={folder.id} key={folder.id}>{folder.name}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>标签</span>
                  <input
                    value={editor.tags}
                    onChange={(event) => setEditor({ ...editor, tags: event.target.value })}
                    placeholder="用逗号分隔"
                  />
                </label>
              </div>
              <label className="checkrow">
                <input
                  type="checkbox"
                  checked={editor.favorite}
                  onChange={(event) => setEditor({ ...editor, favorite: event.target.checked })}
                />
                收藏
              </label>
            </div>
            <div className="phraseactions">
              <button className="textbtn" onClick={() => setEditor(null)}>取消</button>
              <button className="copybtn" onClick={saveEditor} disabled={saving}>
                {saving ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
