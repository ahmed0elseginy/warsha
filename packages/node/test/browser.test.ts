import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentBrowsers, webAddress, type BrowserView } from '../src/browser/agentBrowser.js';
import { findBrowser } from '../src/browser/findBrowser.js';
import { networkInterfaces } from 'node:os';
import { canonical, hostDecider, kindOf } from '../src/browser/guard.js';
import { onCleanup, tempDir, waitFor } from './helpers.js';

const PAGE = `<!doctype html><title>Checkout</title>
<h1>Checkout</h1>
<label>Name <input id="name"></label>
<button onclick="document.getElementById('out').textContent = 'Paid by ' + document.getElementById('name').value">Pay</button>
<p id="out">Not paid</p>
<a href="/second" target="_blank">Terms</a>`;

async function site(page = PAGE, seen?: string[]): Promise<string> {
  const server = createServer((req, res) => {
    seen?.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'text/html', 'access-control-allow-origin': '*' });
    res.end(req.url === '/second' ? '<title>Terms</title><h1>Terms of sale</h1>' : page);
  });
  // Every connection counts, a WebSocket's included, not only finished requests.
  server.on('connection', () => seen?.push('connection'));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  onCleanup(() => new Promise<void>((done) => server.close(() => done())));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

describe('the agent browser', () => {
  it('opens only web addresses', () => {
    expect(webAddress('localhost:3000/x')).toBe('http://localhost:3000/x');
    for (const bad of ['file:///etc/passwd', 'chrome://settings', 'javascript:alert(1)', 'data:text/html,hi']) expect(() => webAddress(bad)).toThrow(/http and https|not a web address/);
  });

  it('says plainly when no browser is installed', async () => {
    const browsers = new AgentBrowsers(join(tempDir(), 'b'), hostDecider(() => Promise.resolve(new Set())), () => null);
    onCleanup(() => browsers.closeAll());
    expect(browsers.available()).toBeNull();
    const result = await browsers.tool('p', 'a', 'browser_open', { url: 'http://localhost' });
    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/No Chrome/);
  });

  // Needs Chrome, Chromium, Edge or Brave on the computer running the tests.
  it.skipIf(!findBrowser())('lets an agent read, type and click, and someone watch and click too', { timeout: 150_000 }, async () => {
    const url = await site();
    const browsers = new AgentBrowsers(join(tempDir(), 'b'), hostDecider(() => Promise.resolve(new Set([Number(new URL(url).port)]))));
    onCleanup(() => browsers.closeAll());
    const views: BrowserView[] = [];
    const stop = browsers.watch('p', 'a', (view) => views.push(view));
    expect(views).toEqual([{ open: false }]);

    let result = await browsers.tool('p', 'a', 'browser_open', { url });
    expect(result.ok, result.text).toBe(true);
    expect(result.text).toContain('# Checkout');
    expect(result.text).toContain('Not paid');
    const field = /\[(e\d+)\] textbox "Name"/.exec(result.text)?.[1];
    const pay = /\[(e\d+)\] button "Pay"/.exec(result.text)?.[1];
    expect(field && pay).toBeTruthy();

    await browsers.tool('p', 'a', 'browser_type', { ref: field, text: 'Sara' });
    result = await browsers.tool('p', 'a', 'browser_click', { ref: pay });
    expect(result.text).toContain('Paid by Sara');

    expect((await browsers.tool('p', 'a', 'browser_open', { url: 'file:///etc/passwd' })).ok).toBe(false);
    expect((await browsers.tool('p', 'a', 'browser_click', { ref: 'e999' })).text).toMatch(/browser_read/);

    const shot = await browsers.tool('p', 'a', 'browser_screenshot', {});
    expect(shot.image?.mimeType).toBe('image/jpeg');
    await waitFor(() => views.some((v) => v.frame), 'a live picture for the watcher');
    await waitFor(() => browsers.list()[0]?.title === 'Checkout', 'the page title');
    expect(browsers.list()).toEqual([expect.objectContaining({ projectId: 'p', agentId: 'a', url })]);

    // The person clicks the link that opens a new tab: it opens in the same page instead.
    const link = /\[(e\d+)\] link "Terms"/.exec((await browsers.tool('p', 'a', 'browser_read', {})).text)?.[1];
    expect(link).toBeTruthy();
    result = await browsers.tool('p', 'a', 'browser_click', { ref: link });
    expect(result.ok).toBe(true);
    let text = '';
    for (let i = 0; i < 50 && !text.includes('Terms of sale'); i += 1) {
      await new Promise((done) => setTimeout(done, 100));
      text = (await browsers.tool('p', 'a', 'browser_read', {})).text;
    }
    expect(text).toContain('Terms of sale');

    // The person's own click on the page, given as a share of its width and height.
    await browsers.tool('p', 'a', 'browser_back', {});
    // Where a link goes, and which element the keyboard is on.
    await browsers.input('p', 'a', { kind: 'key', key: 'Tab' });
    await browsers.tool('p', 'a', 'browser_type', { ref: 'e1', text: 'Sara' });
    const outline = (await browsers.tool('p', 'a', 'browser_read', {})).text;
    expect(outline).toMatch(/link "Terms" -> http:\/\/127\.0\.0\.1:\d+\/second/);
    expect(outline).toMatch(/textbox "Name".*\(focused\)/);

    stop();
    await browsers.tool('p', 'a', 'browser_close', {});
    expect(browsers.list()).toEqual([]);
    await browsers.closeAll();
  });

  it('knows loopback, private and link-local addresses, however they are written', () => {
    const kinds = (list: string[]) => list.map(kindOf);
    expect(kinds(['127.0.0.1', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::'])).toEqual(Array(8).fill('loopback'));
    expect(kinds(['10.1.2.3', '192.168.1.1', '172.20.0.1', 'fd00::1', 'fec0::1', '::ffff:c0a8:101', '100.100.100.200'])).toEqual(Array(7).fill('private'));
    expect(kinds(['169.254.169.254', 'fe80::1', '::ffff:a9fe:a9fe', '64:ff9b::a9fe:a9fe'])).toEqual(Array(4).fill('link-local'));
    expect(kinds(['0.0.0.0', '::', 'ff02::1', '224.0.0.1', '255.255.255.255', 'not-an-address', '2001:db8::1', '2001::1'])).toEqual(Array(8).fill('never'));
    expect(kinds(['93.184.216.34', '2606:4700::1'])).toEqual(['public', 'public']);
  });

  it('writes every form of one address the same way', () => {
    for (const form of ['203.0.113.5', '::ffff:203.0.113.5', '::ffff:cb00:7105', '0:0:0:0:0:ffff:cb00:7105', '::203.0.113.5', '64:ff9b::cb00:7105', '2002:cb00:7105::1', '[::FFFF:203.0.113.5]']) {
      expect(canonical(form)).toBe('203.0.113.5');
    }
    expect(canonical('2001:DB8::1')).toBe(canonical('2001:0db8:0:0:0:0:0:1'));
  });

  it('treats this computer\'s own address as this computer, in any form', async () => {
    const own = Object.values(networkInterfaces())
      .flat()
      .find((entry) => entry && entry.family === 'IPv4' && !entry.internal);
    if (!own) return;
    const decide = hostDecider(() => Promise.resolve(new Set([5173])));
    // Refused either way: as a private address, or as a port here that is no dev server.
    expect(await decide(`::ffff:${own.address}`, 9222)).toMatchObject({ ok: false });
    expect(await decide(own.address, 9222)).toMatchObject({ ok: false });

    // A computer with a public address: that address, in any form, is this computer.
    const server = hostDecider(() => Promise.resolve(new Set([5173])), undefined, () => new Set(['203.0.113.5']));
    for (const form of ['203.0.113.5', '::ffff:203.0.113.5', '::ffff:cb00:7105', '64:ff9b::cb00:7105', '2002:cb00:7105::']) {
      expect(await server(form, 9222)).toMatchObject({ ok: false, reason: expect.stringMatching(/dev servers/) as unknown });
    }
    expect(await server('::ffff:203.0.113.5', 5173)).toMatchObject({ ok: true });
    expect(await server('203.0.113.6', 9222)).toMatchObject({ ok: true });
  });

  it('opens the internet and this computer\'s dev servers only, at the address it checked', async () => {
    const decide = hostDecider(
      () => Promise.resolve(new Set([5173])),
      (host) => (host === 'evil.example' ? Promise.resolve(['127.0.0.1']) : host === 'nowhere.example' ? Promise.reject(new Error('ENOTFOUND')) : Promise.resolve(['93.184.216.34'])),
    );
    expect(await decide('example.org', 443)).toEqual({ ok: true, address: '93.184.216.34' });
    expect(await decide('localhost', 5173)).toEqual({ ok: true, address: '127.0.0.1' });
    expect(await decide('127.0.0.1', 9222)).toMatchObject({ ok: false, reason: expect.stringMatching(/dev servers/) as unknown });
    expect(await decide('[::ffff:7f00:1]', 5432)).toMatchObject({ ok: false });
    // A name that points back at this computer is held to the same rule.
    expect(await decide('evil.example', 9222)).toMatchObject({ ok: false });
    expect(await decide('169.254.169.254', 80)).toMatchObject({ ok: false, reason: expect.stringMatching(/link-local/) as unknown });
    expect(await decide('192.168.1.1', 80)).toMatchObject({ ok: false, reason: expect.stringMatching(/private network/) as unknown });
    expect(await decide('nowhere.example', 80)).toMatchObject({ ok: false, reason: expect.stringMatching(/could not be found/) as unknown });
  });

  it.skipIf(!findBrowser())('stops a page from reaching anything else on this computer', { timeout: 150_000 }, async () => {
    const seen: string[] = [];
    const forbidden = await site('<p>secret</p>', seen);
    const page = await site(`<title>Probe</title><p id="r">waiting</p><iframe src="${forbidden}frame"></iframe>
<script>try { new WebSocket('${forbidden.replace('http', 'ws')}socket') } catch {}
fetch('${forbidden}fetch').then(() => r.textContent = 'reached', () => r.textContent = 'blocked'); location.hash = 'x'</script>`);
    const browsers = new AgentBrowsers(join(tempDir(), 'b'), hostDecider(() => Promise.resolve(new Set([Number(new URL(page).port)]))));
    onCleanup(() => browsers.closeAll());
    const opened = await browsers.tool('p', 'a', 'browser_open', { url: forbidden });
    expect(opened.ok).toBe(false);
    expect(opened.text).toMatch(/dev servers/);
    const result = await browsers.tool('p', 'a', 'browser_open', { url: page });
    expect(result.ok).toBe(true);
    let text = result.text;
    for (let i = 0; i < 30 && !text.includes('blocked'); i += 1) {
      await new Promise((done) => setTimeout(done, 100));
      text = (await browsers.tool('p', 'a', 'browser_read', {})).text;
    }
    expect(text).toContain('blocked');
    // Neither the frame, the fetch nor the WebSocket ever reached the other server.
    await new Promise((done) => setTimeout(done, 500));
    expect(seen).toEqual([]);
    await browsers.closeAll();
  });
});
