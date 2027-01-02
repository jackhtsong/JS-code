import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

export type MarkdownBlock =
  | { kind: 'code'; lang?: string; content: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'hr' }
  | { kind: 'blockquote'; lines: string[] }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'list'; ordered: boolean; items: { text: string; checked?: boolean }[] }
  | { kind: 'paragraph'; text: string };

const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

/** Parses common Markdown / GFM blocks into a structured AST without external dependencies. */
export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Fenced code block (also handles an unclosed fence while streaming)
    const fence = /^```([a-zA-Z0-9_+-]*)\s*$/.exec(line.trimStart());
    if (fence) {
      const lang = fence[1] || undefined;
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trimStart())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing fence
      blocks.push({ kind: 'code', lang, content: codeLines.join('\n') });
      continue;
    }

    // Heading
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2] });
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'blockquote', lines: quoteLines });
      continue;
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    // Unordered / task list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: { text: string; checked?: boolean }[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        const body = lines[i].replace(/^\s*[-*+]\s+/, '');
        const task = /^\[([ xX])\]\s+(.*)$/.exec(body);
        if (task) {
          items.push({ text: task[2], checked: task[1].toLowerCase() === 'x' });
        } else {
          items.push({ text: body });
        }
        i += 1;
      }
      blocks.push({ kind: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: { text: string }[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push({ text: lines[i].replace(/^\s*\d+\.\s+/, '') });
        i += 1;
      }
      blocks.push({ kind: 'list', ordered: true, items });
      continue;
    }

    // Paragraph: collect until blank line or next block opener
    const paraLines: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^```/.test(lines[i].trimStart()) &&
      !/^#{1,6}\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

const INLINE_RE =
  /(`[^`]+`|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*\n]+\*)/g;

function resolveLinkTarget(href: string, cwd?: string): { kind: 'url' | 'file'; target: string } {
  if (/^https?:\/\//i.test(href)) return { kind: 'url', target: href };
  if (href.startsWith('file://')) {
    const clean = decodeURIComponent(href.slice('file://'.length)).replace(/#L\d+(?:-L\d+)?$/, '');
    return { kind: 'file', target: clean };
  }
  const clean = href.replace(/#L\d+(?:-L\d+)?$/, '');
  if (clean.startsWith('/')) return { kind: 'file', target: clean };
  if (cwd) return { kind: 'file', target: `${cwd.replace(/\/$/, '')}/${clean.replace(/^\.\//, '')}` };
  return { kind: 'file', target: clean };
}

function renderInline(
  text: string,
  cwd: string | undefined,
  onOpenFile?: (path: string) => void,
  onOpenUrl?: (url: string) => void
): React.ReactNode[] {
  const parts = text.split(INLINE_RE);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={idx} className="chat-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('~~') && part.endsWith('~~') && part.length > 4) {
      return <del key={idx}>{part.slice(2, -2)}</del>;
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return <em key={idx}>{part.slice(1, -1)}</em>;
    }
    // Images are shown under the message, and linked here.
    const link = /^!?\[([^\]]*)\]\(([^)]+)\)$/.exec(part);
    if (link) {
      const href = link[2];
      const label = link[1] || href;
      const resolved = resolveLinkTarget(href, cwd);
      return (
        <a
          key={idx}
          href={href}
          className="chat-link"
          title={resolved.target}
          onClick={(e) => {
            e.preventDefault();
            if (resolved.kind === 'url') onOpenUrl?.(resolved.target);
            else onOpenFile?.(resolved.target);
          }}
        >
          {label}
        </a>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

const CodeBlock: React.FC<{
  lang?: string;
  content: string;
  onCopy?: (text: string) => void;
}> = ({ lang, content, onCopy }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (onCopy) onCopy(content);
    else void navigator.clipboard?.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="chat-code-wrap">
      <div className="chat-code-bar">
        <span className="chat-code-lang">{lang || 'code'}</span>
        <button
          type="button"
          className="chat-code-copy"
          onClick={handleCopy}
          title="Copy code"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="chat-code-block">
        <code>{content}</code>
      </pre>
    </div>
  );
};

export interface MarkdownContentProps {
  text: string;
  cwd?: string;
  onCopy?: (text: string) => void;
  onOpenFile?: (path: string) => void;
  onOpenUrl?: (url: string) => void;
}

export const MarkdownContent: React.FC<MarkdownContentProps> = ({
  text,
  cwd,
  onCopy,
  onOpenFile,
  onOpenUrl,
}) => {
  const blocks = parseMarkdownBlocks(text);
  const inline = (s: string) => renderInline(s, cwd, onOpenFile, onOpenUrl);

  return (
    <div className="chat-prose">
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case 'code':
            return <CodeBlock key={idx} lang={block.lang} content={block.content} onCopy={onCopy} />;
          case 'heading': {
            const Tag = `h${Math.min(6, Math.max(1, block.level))}` as
              | 'h1'
              | 'h2'
              | 'h3'
              | 'h4'
              | 'h5'
              | 'h6';
            return (
              <Tag key={idx} className={`chat-heading chat-h${block.level}`}>
                {inline(block.text)}
              </Tag>
            );
          }
          case 'hr':
            return <hr key={idx} className="chat-hr" />;
          case 'blockquote':
            return (
              <blockquote key={idx} className="chat-blockquote">
                {block.lines.map((line, li) => (
                  <p key={li} className="chat-paragraph">
                    {inline(line)}
                  </p>
                ))}
              </blockquote>
            );
          case 'table':
            return (
              <div key={idx} className="chat-table-wrap">
                <table className="chat-table">
                  <thead>
                    <tr>
                      {block.headers.map((h, hi) => (
                        <th key={hi}>{inline(h)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, ri) => (
                      <tr key={ri}>
                        {row.map((cell, ci) => (
                          <td key={ci}>{inline(cell)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'list': {
            const ListTag = block.ordered ? 'ol' : 'ul';
            return (
              <ListTag key={idx} className={`chat-list${block.ordered ? ' ordered' : ''}`}>
                {block.items.map((item, ii) => (
                  <li key={ii} className={item.checked !== undefined ? 'chat-task-item' : undefined}>
                    {item.checked !== undefined && (
                      <input type="checkbox" checked={item.checked} readOnly className="chat-task-box" />
                    )}
                    <span>{inline(item.text)}</span>
                  </li>
                ))}
              </ListTag>
            );
          }
          case 'paragraph':
            return (
              <p key={idx} className="chat-paragraph">
                {block.text.split('\n').map((line, li) => (
                  <React.Fragment key={li}>
                    {li > 0 && <br />}
                    {inline(line)}
                  </React.Fragment>
                ))}
              </p>
            );
        }
      })}
    </div>
  );
};
