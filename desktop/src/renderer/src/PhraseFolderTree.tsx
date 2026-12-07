import { useEffect } from 'react';
import { Icon } from './Icons';

type PhraseFolder = { id: string; name: string };

type PhraseFolderTreeProps = {
  folders: PhraseFolder[];
  activeFolderId: string;
  onSelect: (id: string) => void;
  onClose: () => void;
  onCreateFolder: () => void;
};

export default function PhraseFolderTree({
  folders,
  activeFolderId,
  onSelect,
  onClose,
  onCreateFolder
}: PhraseFolderTreeProps) {
  const activeFolder = folders.find((folder) => folder.id === activeFolderId);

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

  return (
    <>
      <div className="treebackdrop" onMouseDown={onClose} />
      <div className="treecard phrase-tree" aria-label="话术文件夹">
        <div className="treehead">
          <button className={`treecrumb ${activeFolder ? '' : 'cur'}`} onClick={() => { onSelect(''); onClose(); }}>
            全部
          </button>
          {activeFolder ? (
            <span>
              <i>›</i>
              <span className="cur">{activeFolder.name}</span>
            </span>
          ) : null}
        </div>
        <div className="treebody">
          <div className={`tnode ${activeFolder ? '' : 'sel'}`} style={{ paddingLeft: 10 }}>
            <span className="treechev placeholder" />
            <span className="fold"><Icon name="folder" /></span>
            <button className="treename" onClick={() => { onSelect(''); onClose(); }}>全部</button>
          </div>
          {folders.map((folder) => (
            <div className={`tnode ${folder.id === activeFolderId ? 'sel' : ''}`} key={folder.id} style={{ paddingLeft: 10 }}>
              <span className="treechev placeholder" />
              <span className="fold"><Icon name="folder" /></span>
              <button className="treename" onClick={() => { onSelect(folder.id); onClose(); }}>{folder.name}</button>
            </div>
          ))}
        </div>
        <button className="treefoot" onClick={() => { onClose(); onCreateFolder(); }}>
          <Icon name="plus" />
          新建文件夹
        </button>
      </div>
    </>
  );
}
