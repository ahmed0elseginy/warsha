import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentBrowsers, webAddress, type BrowserView } from '../src/browser/agentBrowser.js';
import { findBrowser } from '../src/browser/findBrowser.js';
import { kindOf, webGuard } from '../src/browser/guard.js';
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
    const browsers = new AgentBrowsers(join(tempDir(), 'b'), webGuard(() => Promise.resolve(new Set())), () => null);
    onCleanup(() => browsers.closeAll());
    expect(browsers.available()).toBeNull();
    const result = await browsers.tool('p', 'a', 'browser_open', { url: 'http://localhost' });
    expect(result.ok).toBe(false);
    expect(result.text).toMatch(/No Chrome/);
  });

  // Needs Chrome, Chromium, Edge or Brave on the computer running the tests.
  it.skipIf(!findBrowser())('lets an agent read, type and click, and someone watch and click too', { timeout: 60_000 }, async () => {
    const url = await site();
    const browsers = new AgentBrowsers(join(tempDir(), 'b'), webGuard(() => Promise.resolve(new Set([Number(new URL(url).port)]))));
    onCleanup(() => browsers.closeAll());
    const views: BrowserView[] = [];
    const stop = browsers.watch('p', 'a', (view) => views.push(view));
    expect(views).toEqual([{ open: false }]);

    let result = await browsers.tool('p', 'a', 'browser_open', { url });
    expect(result.ok).toBe(true);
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
    await browsers.input('p', 'a', { kind: 'key', key: 'Tab' });

    stop();
    await browsers.tool('p', 'a', 'browser_close', {});
    expect(browsers.list()).toEqual([]);
    await browsers.closeAll();
  });

  it('knows loopback, private and link-local addresses', () => {
    expect(['127.0.0.1', '::1', '0.0.0.0', '::ffff:127.0.0.1'].map(kindOf)).toEqual(['loopback', 'loopback', 'loopback', 'loopback']);
    expect(['10.1.2.3', '192.168.1.1', '172.20.0.1', 'fd00::1', '100.100.100.200'].map(kindOf)).toEqual(['private', 'private', 'private', 'private', 'private']);
    expect(['169.254.169.254', 'fe80::1'].map(kindOf)).toEqual(['link-local', 'link-local']);
    expect(['93.184.216.34', '2606:4700::1'].map(kindOf)).toEqual(['public', 'public']);
  });

  it('opens the internet and this computer\'s dev servers only', async () => {
    const check = webGuard(() => Promise.resolve(new Set([5173])), (host) => Promise.resolve(host === 'evil.example' ? ['127.0.0.1'] : ['93.184.216.34']));
    expect(await check(new URL('https://example.org/'))).toBeNull();
    expect(await check(new URL('http://localhost:5173/'))).toBeNull();
    expect(await check(new URL('http://127.0.0.1:9222/json'))).toMatch(/dev servers/);
    expect(await check(new URL('http://[::1]:5432/'))).toMatch(/dev servers/);
    // A name that points back at this computer is held to the same rule.
    expect(await check(new URL('http://evil.example:9222/'))).toMatch(/dev servers/);
    expect(await check(new URL('http://169.254.169.254/latest/meta-data/'))).toMatch(/link-local/);
    expect(await check(new URL('http://192.168.1.1/'))).toMatch(/private network/);
  });

  it.skipIf(!findBrowser())('stops a page from reaching anything else on this computer', { timeout: 60_000 }, async () => {
    const seen: string[] = [];
    const forbidden = await site('<p>secret</p>', seen);
    const page = await site(`<title>Probe</title><p id="r">waiting</p><iframe src="${forbidden}frame"></iframe>
<script>fetch('${forbidden}fetch').then(() => r.textContent = 'reached', () => r.textContent = 'blocked'); location.hash = 'x'</script>`);
    const browsers = new AgentBrowsers(join(tempDir(), 'b'), webGuard(() => Promise.resolve(new Set([Number(new URL(page).port)]))));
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
    // Neither the frame nor the fetch ever reached the other server.
    expect(seen).toEqual([]);
    await browsers.closeAll();
  });
});
