import { Fragment, memo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * The Markdown agents write: headings, paragraphs, lists (nested, numbered, task lists), quotes,
 * rules, tables, fenced code with a copy button, and inline code, bold, italic, strikethrough and
 * links. It builds elements, never HTML, so nothing an agent writes can run in the page. A link
 * goes only to the web or to mail; an image is shown as a link, so nothing is loaded from outside
 * without a click. Anything else is shown as the text it is.
 */
// Kept between renders: a conversation is drawn again for every line that arrives, and reading
// the same text again each time is the costly part.
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md" dir="auto">
      {blocks(text.replace(/\r\n?/g, '\n').split('\n'))}
    </div>
  );
});

/** One line of it, for a button: inline code only, as a button cannot hold links. */
export function InlineCode({ text }: { text: string }) {
  return <>{text.split(/`([^`\n]+)`/).map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part))}</>;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
const LIST = /^(\s*)([-*+•]|\d{1,9}[.)])\s+(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const startsBlock = (line: string, next: string | undefined): boolean =>
  FENCE.test(line) || LIST.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || (line.includes('|') && next !== undefined && TABLE_RULE.test(next));

function blocks(lines: string[]): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1] ?? '```';
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trimStart().startsWith(mark)) body.push(lines[i++] ?? '');
      i += 1;
      out.push(<CodeBlock key={out.length} language={fence[2] ?? ''} code={body.join('\n')} />);
      continue;
    }
    if (line.trim() === '') {
      i += 1;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min((heading[1] ?? '#').length, 4);
      out.push(
        <div key={out.length} role="heading" aria-level={level + 1} className={`md-h md-h${level}`}>
          {inline(heading[2] ?? '')}
        </div>,
      );
      i += 1;
      continue;
    }
    if (RULE.test(line)) {
      out.push(<hr key={out.length} />);
      i += 1;
      continue;
    }
    if (QUOTE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim() !== '' && (QUOTE.test(lines[i] ?? '') || !startsBlock(lines[i] ?? '', lines[i + 1]))) {
        const current = lines[i++] ?? '';
        inner.push(QUOTE.exec(current)?.[1] ?? current);
      }
      out.push(<blockquote key={out.length}>{blocks(inner)}</blockquote>);
      continue;
    }
    if (line.includes('|') && TABLE_RULE.test(lines[i + 1] ?? '')) {
      const head = cells(line);
      const align = cells(lines[i + 1] ?? '').map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : undefined));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim() !== '') rows.push(cells(lines[i++] ?? ''));
      out.push(
        <div key={out.length} className="md-table">
          <table>
            <thead>
              <tr>
                {head.map((cell, k) => (
                  <th key={k} style={{ textAlign: align[k] }}>
                    {inline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {head.map((_, k) => (
                    <td key={k} style={{ textAlign: align[k] }}>
                      {inline(row[k] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (LIST.test(line)) {
      const taken: string[] = [];
      while (i < lines.length) {
        const current = lines[i] ?? '';
        if (LIST.test(current) || (current.trim() !== '' && /^\s{2,}/.test(current) && !FENCE.test(current))) {
          taken.push(current);
          i += 1;
        } else if (current.trim() === '' && LIST.test(lines[i + 1] ?? '')) {
          i += 1;
        } else break;
      }
      out.push(<Fragment key={out.length}>{list(taken)}</Fragment>);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && (lines[i] ?? '').trim() !== '' && (para.length === 0 || !startsBlock(lines[i] ?? '', lines[i + 1]))) para.push(lines[i++] ?? '');
    out.push(<p key={out.length}>{inline(para.join('\n'))}</p>);
  }
  return out;
}

const indentOf = (line: string): number => (/^\s*/.exec(line.replace(/\t/g, '    '))?.[0].length ?? 0);

/** A list, with items indented further than the first nested under the item before them. */
function list(lines: string[]): ReactNode {
  const base = indentOf(lines[0] ?? '');
  const first = LIST.exec(lines[0] ?? '');
  const ordered = /\d/.test(first?.[2] ?? '');
  const items: { text: string; rest: string[] }[] = [];
  for (const line of lines) {
    const match = LIST.exec(line);
    if (match && indentOf(line) <= base) items.push({ text: match[3] ?? '', rest: [] });
    else items.at(-1)?.rest.push(line);
  }
  const children = items.map((item, k) => {
    const task = /^\[([ xX])\]\s+(.*)$/.exec(item.text);
    const nestedStart = item.rest.findIndex((l) => LIST.test(l));
    const more = nestedStart === -1 ? item.rest : item.rest.slice(0, nestedStart);
    const nested = nestedStart === -1 ? [] : item.rest.slice(nestedStart);
    const body = [task ? (task[2] ?? '') : item.text, ...more.map((l) => l.trim())].join('\n');
    return (
      <li key={k} className={task ? 'md-task' : undefined}>
        {task ? <input type="checkbox" checked={task[1] !== ' '} readOnly disabled aria-label={task[2]} /> : null}
        {inline(body)}
        {nested.length > 0 ? list(nested) : null}
      </li>
    );
  });
  const start = ordered ? Number.parseInt(first?.[2] ?? '1', 10) : 1;
  return ordered ? <ol start={start === 1 ? undefined : start}>{children}</ol> : <ul>{children}</ul>;
}

function cells(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'));
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return (
    <div className="md-codebox ltr">
      <div className="md-codebar">
        <span>{language || t('md.code')}</span>
        <button type="button" onClick={copy}>
          {copied ? t('md.copied') : t('md.copy')}
        </button>
      </div>
      <pre className="md-code">{code}</pre>
    </div>
  );
}

/** Only addresses that leave for the web or for mail: never `javascript:`, files or the page itself. */
function safeHref(url: string): string | null {
  const trimmed = url.trim().replace(/^<|>$/g, '');
  return /^(https?:\/\/|mailto:)/i.test(trimmed) ? trimmed : null;
}

function link(key: number, href: string | null, label: ReactNode[] | string): ReactNode {
  if (!href) return <Fragment key={key}>{label}</Fragment>;
  return (
    <a key={key} href={href} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}

const INLINE =
  /`([^`\n]+)`|!?\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|~~([^~\n]+?)~~|(?<![\w*])\*(?!\s)([^*\n]+?)\*(?!\*)|(?<![\w_])_(?!\s)([^_\n]+?)_(?![\w_])|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  const pattern = new RegExp(INLINE.source, 'g');
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) out.push(<Fragment key={out.length}>{text.slice(last, match.index)}</Fragment>);
    const [whole, code, label, url, bold, bold2, strike, em, em2, bare] = match;
    if (code !== undefined) out.push(<code key={out.length}>{code}</code>);
    else if (url !== undefined) out.push(link(out.length, safeHref(url), whole.startsWith('!') ? label || url : inline(label ?? '')));
    else if (bold !== undefined || bold2 !== undefined) out.push(<b key={out.length}>{inline(bold ?? bold2 ?? '')}</b>);
    else if (strike !== undefined) out.push(<s key={out.length}>{inline(strike)}</s>);
    else if (em !== undefined || em2 !== undefined) out.push(<em key={out.length}>{inline(em ?? em2 ?? '')}</em>);
    else if (bare !== undefined) out.push(link(out.length, safeHref(bare), bare));
    last = match.index + whole.length;
  }
  if (last < text.length) out.push(<Fragment key={out.length}>{text.slice(last)}</Fragment>);
  return out;
}
