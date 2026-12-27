import React from 'react';
import { FileCode2, X } from 'lucide-react';
import { SymbolMark } from './graphNodes';
import type { GraphSelection, Inspection, InspectorLink } from './graphViewModel';

interface GraphInspectorProps {
  inspection: Inspection;
  hops: 1 | 2;
  onHopsChange: (hops: 1 | 2) => void;
  onSelect: (selection: GraphSelection) => void;
  onOpen: (filePath: string, line?: number, column?: number) => void;
  onClose: () => void;
}

const MAX_SITES = 12;

const Links: React.FC<{
  title: string;
  empty: string;
  links: InspectorLink[];
  onSelect: GraphInspectorProps['onSelect'];
  onOpen: GraphInspectorProps['onOpen'];
}> = ({ title, empty, links, onSelect, onOpen }) => (
  <section>
    <h4>
      {title} <span>{links.length}</span>
    </h4>
    {links.length === 0 && <p className="graph-inspector-empty">{empty}</p>}
    {links.map((link) => (
      <div key={link.edgeId} className="graph-link">
        <button
          className="graph-link-head"
          title={`Focus ${link.relPath}`}
          onClick={() => onSelect({ fileId: link.fileId, symbolId: link.symbolId })}
        >
          <span className={`graph-kind ${link.isCycle ? 'cycle' : link.kind}`}>{link.kind}</span>
          <span className="graph-link-label">{link.label}</span>
          <span className="graph-link-path">{link.relPath}</span>
        </button>
        {link.sites.slice(0, MAX_SITES).map((site, i) => (
          <button
            key={i}
            className="graph-site"
            title={`Open at line ${site.line}`}
            onClick={() => onOpen(site.filePath, site.line, site.column)}
          >
            <span>{site.line}</span>
            <code>{site.snippet}</code>
          </button>
        ))}
        {link.sites.length > MAX_SITES && (
          <p className="graph-inspector-empty">{link.sites.length - MAX_SITES} more</p>
        )}
      </div>
    ))}
  </section>
);

export const GraphInspector: React.FC<GraphInspectorProps> = ({
  inspection,
  hops,
  onHopsChange,
  onSelect,
  onOpen,
  onClose,
}) => {
  const { file, symbol, exports, callers, callees } = inspection;
  const internal = file.symbols.filter((s) => !s.exported);
  const symbolList = (title: string, symbols: typeof exports) =>
    symbols.length > 0 && (
      <section>
        <h4>
          {title} <span>{symbols.length}</span>
        </h4>
        {symbols.map((s) => (
          <button
            key={s.id}
            className="graph-inspector-symbol"
            title={`Open at line ${s.line}`}
            onClick={() => {
              onSelect({ fileId: file.id, symbolId: s.id });
              onOpen(file.absPath, s.line, s.column);
            }}
          >
            <SymbolMark kind={s.kind} />
            <span>
              {s.name}
              <em>{s.signature}</em>
            </span>
            <span className="graph-line">{s.line}</span>
          </button>
        ))}
      </section>
    );

  return (
    <aside className="graph-inspector">
      <header>
        <div>
          <strong title={file.relPath}>{symbol ? symbol.name : file.name}</strong>
          <button className="icon-btn" title="Open in editor" onClick={() => onOpen(file.absPath, symbol?.line, symbol?.column)}>
            <FileCode2 size={13} />
          </button>
          <button className="icon-btn" title="Close inspector" onClick={onClose}>
            <X size={13} />
          </button>
        </div>
        {symbol ? (
          <button className="graph-inspector-path" title="Focus the whole file" onClick={() => onSelect({ fileId: file.id })}>
            {file.relPath}
          </button>
        ) : (
          <span className="graph-inspector-path">
            {file.relPath}, {file.loc} lines
          </span>
        )}
        <div className="graph-segments" role="group" aria-label="Neighborhood size">
          {([1, 2] as const).map((n) => (
            <button key={n} className={hops === n ? 'active' : undefined} onClick={() => onHopsChange(n)}>
              {n} hop{n > 1 ? 's' : ''}
            </button>
          ))}
        </div>
      </header>
      <div className="graph-inspector-body">
        <Links title="Called by" empty="Nothing refers to this." links={callers} onSelect={onSelect} onOpen={onOpen} />
        <Links title="Calls" empty="No links to other files." links={callees} onSelect={onSelect} onOpen={onOpen} />
        {!symbol && symbolList('Exports', exports)}
        {!symbol && symbolList('Internal', internal)}
      </div>
    </aside>
  );
};
