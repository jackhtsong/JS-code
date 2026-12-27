import React, { createContext, useContext, useEffect } from 'react';
import {
  Handle,
  Position,
  useUpdateNodeInternals,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { ChevronDown, ChevronRight, CircleSlash, Folder, FolderOpen, LogIn, Pencil, RefreshCcw } from 'lucide-react';
import { CliIcon } from '../../components/CliIcons';
import type { CliKind, GitChangedFile, GraphLanguage, GraphSymbolKind } from '../../types';
import { basename } from '../../paths';
import type { LayoutDirection } from './graphLayout';
import {
  ROOT_FOLDER,
  type FileViewNode,
  type FolderKey,
  type FolderViewNode,
  type GraphSelection,
} from './graphViewModel';

export type FileFlowNode = Node<{ view: FileViewNode; isOpen: boolean; selected: GraphSelection | null }, 'file'>;
export type FolderFlowNode = Node<{ view: FolderViewNode; rootName: string; agents: CliKind[] }, 'folder'>;
export type GroupFlowNode = Node<{ folder: FolderKey; rootName: string; agents: CliKind[] }, 'folderBox'>;
export type GraphFlowNode = FileFlowNode | FolderFlowNode | GroupFlowNode;

export interface GraphNodeActions {
  direction: LayoutDirection;
  onSelect: (selection: GraphSelection) => void;
  onToggleCard: (fileId: string) => void;
  onExpandFolder: (folder: FolderKey) => void;
  onCollapseFolder: (folder: FolderKey) => void;
}
export const GraphNodeActionsContext = createContext<GraphNodeActions | null>(null);

const LANGUAGES: Record<GraphLanguage, { label: string; color: string }> = {
  typescript: { label: 'TS', color: '#60a5fa' },
  javascript: { label: 'JS', color: '#fde047' },
  python: { label: 'PY', color: '#4ade80' },
  go: { label: 'GO', color: '#22d3ee' },
  rust: { label: 'RS', color: '#fb923c' },
  java: { label: 'JAVA', color: '#f87171' },
  kotlin: { label: 'KT', color: '#c084fc' },
  ruby: { label: 'RB', color: '#f87171' },
  php: { label: 'PHP', color: '#a5b4fc' },
  csharp: { label: 'C#', color: '#a78bfa' },
  swift: { label: 'SW', color: '#fb923c' },
  c: { label: 'C', color: '#94a3b8' },
};

const SYMBOL_MARKS: Record<GraphSymbolKind, { label: string; color: string }> = {
  function: { label: 'ƒ', color: '#93c5fd' },
  hook: { label: 'ƒ', color: '#c4b5fd' },
  method: { label: 'm', color: '#93c5fd' },
  component: { label: '◇', color: '#67e8f9' },
  class: { label: 'C', color: '#fcd34d' },
  variable: { label: 'v', color: '#a1a1aa' },
  type: { label: 'T', color: '#86efac' },
  route: { label: '⇄', color: '#fdba74' },
  ipc: { label: '⇄', color: '#f0abfc' },
};

export const SymbolMark: React.FC<{ kind: GraphSymbolKind }> = ({ kind }) => (
  <span className="graph-symbol-mark" style={{ color: SYMBOL_MARKS[kind].color }} title={kind}>
    {SYMBOL_MARKS[kind].label}
  </span>
);

/** Same colors as the dots in the sidebar's file tree. */
export function gitColor(status: GitChangedFile['status']): string {
  if (status === 'A' || status === '?') return '#4ade80';
  return status === 'D' ? '#f87171' : '#fbbf24';
}

function useActions(): GraphNodeActions {
  return useContext(GraphNodeActionsContext)!;
}

const Ends: React.FC<{ direction: LayoutDirection }> = ({ direction }) => (
  <>
    <Handle type="target" position={direction === 'LR' ? Position.Left : Position.Top} isConnectable={false} />
    <Handle type="source" position={direction === 'LR' ? Position.Right : Position.Bottom} isConnectable={false} />
  </>
);

const AgentBadges: React.FC<{ agents: CliKind[] }> = ({ agents }) => (
  <>
    {agents.map((kind) => (
      <span key={kind} className="graph-agent-badge" title={`${kind} is running here`}>
        <CliIcon kind={kind} size={12} />
      </span>
    ))}
  </>
);

const FileNode: React.FC<NodeProps<FileFlowNode>> = ({ id, data }) => {
  const { view, isOpen, selected } = data;
  const { file, symbols } = view;
  const actions = useActions();
  const updateInternals = useUpdateNodeInternals();
  const isExpanded = symbols.length > 0;
  // React Flow caches where handles are, and these move without the card changing size.
  useEffect(() => updateInternals(id), [id, actions.direction, isExpanded, updateInternals]);

  const language = LANGUAGES[file.language];
  const classes = ['graph-card'];
  if (view.dimmed) classes.push('dimmed');
  if (selected) classes.push('selected');
  if (view.inCycle) classes.push('in-cycle');
  if (isOpen) classes.push('open-in-editor');
  return (
    <div className={classes.join(' ')} title={file.relPath}>
      <Ends direction={actions.direction} />
      <div className="graph-card-head">
        <span className="graph-language" style={{ color: language.color }}>
          {language.label}
        </span>
        <span className="graph-card-name">{file.name}</span>
        {file.gitStatus && (
          <span
            className="graph-git-dot"
            style={{ background: gitColor(file.gitStatus) }}
            title={file.gitStatus === 'A' || file.gitStatus === '?' ? 'New / Untracked' : 'Modified'}
          />
        )}
        {file.symbols.length > 0 && (
          <button
            className="graph-chevron nodrag"
            title={isExpanded ? 'Hide symbols' : 'Show symbols'}
            onClick={(e) => {
              e.stopPropagation();
              actions.onToggleCard(file.id);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
        )}
      </div>
      <div className="graph-card-meta">
        <span className={file.loc > 500 ? 'graph-hotspot' : undefined}>{file.loc} lines</span>
        <span>{file.symbols.length} symbols</span>
        <span className="graph-card-badges">
          {isOpen && (
            <span title="Open in an editor pane">
              <Pencil size={11} color="#60a5fa" />
            </span>
          )}
          {file.isEntryPoint && (
            <span title="Entry point">
              <LogIn size={11} color="#4ade80" />
            </span>
          )}
          {file.isUnused && (
            <span title="Unused: nothing refers to this file">
              <CircleSlash size={11} color="#a1a1aa" />
            </span>
          )}
          {view.inCycle && (
            <span title="Part of a circular dependency">
              <RefreshCcw size={11} color="#f87171" />
            </span>
          )}
        </span>
      </div>
      {isExpanded && (
        <div className="graph-symbols">
          {symbols.map((symbol) => (
            <button
              key={symbol.id}
              className={`graph-symbol nodrag${selected?.symbolId === symbol.id ? ' selected' : ''}`}
              title={`${symbol.name}${symbol.signature ?? ''}`}
              onClick={(e) => {
                e.stopPropagation();
                actions.onSelect({ fileId: file.id, symbolId: symbol.id });
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <Handle type="target" id={symbol.id} position={Position.Left} isConnectable={false} />
              <SymbolMark kind={symbol.kind} />
              <span className={`graph-symbol-name${symbol.exported ? '' : ' private'}`}>{symbol.name}</span>
              <Handle type="source" id={symbol.id} position={Position.Right} isConnectable={false} />
            </button>
          ))}
          {view.hiddenSymbolCount > 0 && (
            <span className="graph-symbol-more">{view.hiddenSymbolCount} more in the inspector</span>
          )}
        </div>
      )}
    </div>
  );
};

const FolderNode: React.FC<NodeProps<FolderFlowNode>> = ({ id, data }) => {
  const { view, rootName, agents } = data;
  const name = view.folder === ROOT_FOLDER ? `${rootName} (top level)` : view.folder;
  const actions = useActions();
  const updateInternals = useUpdateNodeInternals();
  useEffect(() => updateInternals(id), [id, actions.direction, updateInternals]);
  return (
    <div
      className={`graph-card graph-folder${view.dimmed ? ' dimmed' : ''}${view.inCycle ? ' in-cycle' : ''}`}
      title={`${name}, double-click to open`}
    >
      <Ends direction={actions.direction} />
      <div className="graph-card-head">
        <Folder size={13} color="#9a9aa8" />
        <span className="graph-card-name">{name}</span>
        <AgentBadges agents={agents} />
        {view.changedCount > 0 && (
          <span
            className="graph-git-dot"
            style={{ background: gitColor('M') }}
            title={`${view.changedCount} changed`}
          />
        )}
        <button
          className="graph-chevron nodrag"
          title="Open folder"
          onClick={(e) => {
            e.stopPropagation();
            actions.onExpandFolder(view.folder);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <ChevronRight size={13} />
        </button>
      </div>
      <div className="graph-card-meta">
        <span>{view.fileCount} files</span>
        <span>{view.loc} lines</span>
        <span>{view.symbolCount} symbols</span>
      </div>
    </div>
  );
};

const GroupNode: React.FC<NodeProps<GroupFlowNode>> = ({ data }) => {
  const { folder, rootName, agents } = data;
  const actions = useActions();
  return (
    <div className="graph-group">
      <div className="graph-group-head">
        <FolderOpen size={12} />
        <span title={folder}>{folder === ROOT_FOLDER ? rootName : folder}</span>
        <AgentBadges agents={agents} />
        <button
          className="graph-chevron nodrag"
          title={`Collapse ${folder === ROOT_FOLDER ? rootName : basename(folder)}`}
          onClick={(e) => {
            e.stopPropagation();
            actions.onCollapseFolder(folder);
          }}
        >
          <ChevronDown size={13} />
        </button>
      </div>
    </div>
  );
};

export const nodeTypes = {
  file: React.memo(FileNode),
  folder: React.memo(FolderNode),
  folderBox: React.memo(GroupNode),
};
