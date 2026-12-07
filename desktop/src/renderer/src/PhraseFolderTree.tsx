import { Fragment, useEffect, useMemo, useState } from 'react';
import type { PhraseFolder } from '../../shared/types';
import { Icon } from './Icons';
import { buildPhraseFolderTree, phraseFolderAncestors, type PhraseFolderNode } from './phraseFolders';

type PhraseFolderTreeProps = {
  folders: PhraseFolder[];
  activeFolderId: string;
  onSelect: (id: string) => void;
  onClose: () => void;
  onCreateFolder: (parentId: string | null) => void;
};

export default function PhraseFolderTree({
  folders,
  activeFolderId,
  onSelect,
  onClose,
  onCreateFolder
}: PhraseFolderTreeProps) {
  const tree = useMemo(() => buildPhraseFolderTree(folders), [folders]);
  const activePath = useMemo(
    () => phraseFolderAncestors(folders, activeFolderId),
    [folders, activeFolderId]
  );
  const activeFolder = activePath[activePath.length - 1];
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!activeFolderId) return;
    setExpanded((current) => {
      const next = new Set(current);
      for (const folder of activePath) next.add(folder.id);
      return next;
    });
  }, [activeFolderId, activePath]);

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

  function toggle(folderId: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }

  function renderNode(node: PhraseFolderNode, depth: number) {
    const selected = node.id === activeFolderId;
    const open = expanded.has(node.id);
    const hasChildren = node.children.length > 0;
    return (
      <Fragment key={node.id}>
        <div className={`tnode ${selected ? 'sel' : ''}`} style={{ paddingLeft: 10 + depth * 14 }}>
          {hasChildren ? (
            <button
              className={`treechev ${open ? 'open' : ''}`}
              onClick={(event) => {
                event.stopPropagation();
                toggle(node.id);
              }}
              aria-label={open ? `收起 ${node.name}` : `展开 ${node.name}`}
            >
              ›
            </button>
          ) : (
            <span className="treechev placeholder" />
          )}
          <span className="fold"><Icon name="folder" /></span>
          <button
            className="treename"
            onClick={() => {
              onSelect(node.id);
              onClose();
            }}
          >
            {node.name}
          </button>
        </div>
        {hasChildren && open ? node.children.map((child) => renderNode(child, depth + 1)) : null}
      </Fragment>
    );
  }

  return (
    <>
      <div className="treebackdrop" onMouseDown={onClose} />
      <div className="treecard phrase-tree" aria-label="话术文件夹">
        <div className="treehead">
          <button className={activeFolder ? '' : 'cur'} onClick={() => { onSelect(''); onClose(); }}>
            全部
          </button>
          {activePath.map((folder) => (
            <span key={folder.id}>
              <i>›</i>
              <span className={folder.id === activeFolderId ? 'cur' : ''}>{folder.name}</span>
            </span>
          ))}
        </div>
        <div className="treebody">
          <div className={`tnode ${activeFolder ? '' : 'sel'}`} style={{ paddingLeft: 10 }}>
            <span className="treechev placeholder" />
            <span className="fold"><Icon name="folder" /></span>
            <button className="treename" onClick={() => { onSelect(''); onClose(); }}>全部</button>
          </div>
          {tree.map((node) => renderNode(node, 0))}
        </div>
        <button
          className="treefoot"
          onClick={() => {
            onClose();
            onCreateFolder(activeFolder?.id ?? null);
          }}
        >
          <Icon name="plus" />
          {activeFolder ? '新建子文件夹' : '新建文件夹'}
        </button>
      </div>
    </>
  );
}
