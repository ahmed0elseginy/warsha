import { Fragment, type ReactNode } from 'react';

/**
 * The small part of Markdown that agents write: paragraphs, headings, lists, **bold**,
 * *italic*, `code` and fenced code. It builds elements, never HTML, so nothing an agent
 * writes can run in the page. Anything else is shown as the text it is.
 */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (/^```/.test(line)) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i] ?? '')) body.push(lines[i++] ?? '');
      i += 1;
      blocks.push(<pre key={blocks.length} className="md-code ltr">{body.join('\n')}</pre>);
      continue;
    }
    if (/^\s*([-*•]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const entries: string[] = [];
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i] ?? '')) entries.push((lines[i++] ?? '').replace(/^\s*([-*•]|\d+[.)])\s+/, ''));
      const items = entries.map((entry, k) => <li key={k}>{inline(entry)}</li>);
      blocks.push(ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push(<p key={blocks.length} className="md-h">{inline(heading[1] ?? '')}</p>);
      i += 1;
      continue;
    }
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && (lines[i] ?? '').trim() !== '' && !/^(```|#{1,6}\s|\s*([-*•]|\d+[.)])\s+)/.test(lines[i] ?? '')) para.push(lines[i++] ?? '');
    blocks.push(<p key={blocks.length}>{inline(para.join('\n'))}</p>);
  }
  return <div className="md" dir="auto">{blocks}</div>;
}

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) out.push(<Fragment key={out.length}>{text.slice(last, match.index)}</Fragment>);
    if (match[1] !== undefined) out.push(<code key={out.length}>{match[1]}</code>);
    else if (match[2] !== undefined || match[3] !== undefined) out.push(<b key={out.length}>{match[2] ?? match[3]}</b>);
    else out.push(<em key={out.length}>{match[4]}</em>);
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push(<Fragment key={out.length}>{text.slice(last)}</Fragment>);
  return out;
}
