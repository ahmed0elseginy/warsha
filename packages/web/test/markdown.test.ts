import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown } from '../src/markdown.js';

const html = (text: string): string => renderToStaticMarkup(createElement(Markdown, { text }));

describe('Markdown from agents', () => {
  it('renders headings, quotes, rules and tables', () => {
    const out = html('# Plan\n\n> keep it small\n\n---\n\n| File | Change |\n|---|:-:|\n| a.ts | add |\n| b.ts | remove |');
    expect(out).toContain('role="heading"');
    expect(out).toContain('<blockquote><p>keep it small</p></blockquote>');
    expect(out).toContain('<hr/>');
    expect(out).toContain('<th style="text-align:center">Change</th>');
    expect(out).toContain('<td>b.ts</td>');
  });

  it('renders nested, numbered and task lists', () => {
    const out = html('3. three\n4. four\n   - inner\n\n- [x] done\n- [ ] open');
    expect(out).toContain('<ol start="3">');
    expect(out).toContain('<li>four<ul><li>inner</li></ul></li>');
    expect(out).toContain('checked=""');
    expect(out).toMatch(/<li class="md-task"><input type="checkbox"[^>]*>open<\/li>/);
  });

  it('renders inline marks and code blocks with their language', () => {
    const out = html('**bold** *em* ~~gone~~ `x`\n\n```ts\nconst a = 1;\n```');
    expect(out).toContain('<b>bold</b> <em>em</em> <s>gone</s> <code>x</code>');
    expect(out).toContain('<span>ts</span>');
    expect(out).toContain('<pre class="md-code">const a = 1;</pre>');
  });

  it('links only to the web or to mail, and never writes HTML from the text', () => {
    const out = html('[site](https://example.com) [bad](javascript:alert(1)) see https://example.org/x. <img src=x onerror=alert(1)>');
    expect(out).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer">site</a>');
    expect(out).not.toContain('javascript:');
    expect(out).toContain('<a href="https://example.org/x"');
    expect(out).toContain('&lt;img');
  });
});
