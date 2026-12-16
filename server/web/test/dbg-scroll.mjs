import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createFakeObs } from './fake-obs.mjs';

const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const fake = createFakeObs({ password: 'test-pass' });
const server = createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const path = normalize(decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname));
  try {
    const body = await readFile(join(webRoot, path));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' }).end(body);
  } catch {
    res.writeHead(404).end();
  }
});
server.on('upgrade', (req, s, h) => fake.handleUpgrade(req, s, h));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`http://127.0.0.1:${server.address().port}/`);
await page.fill('#password', 'test-pass');
await page.click('#signin-btn');
await page.waitForSelector('#app:not([hidden])');
fake.state.streaming = true;
fake.emit('StreamStateChanged', { outputActive: true });
await new Promise((r) => setTimeout(r, 2500));
console.log(await page.evaluate(() => {
  const body = document.querySelector('.w7-controls').closest('.dock-body');
  const chips = document.querySelector('.w7-controls .w7-chips');
  const cs = getComputedStyle(body);
  return JSON.stringify({ scrollTop: body.scrollTop, scrollH: body.scrollHeight, clientH: body.clientHeight, display: cs.display, jc: cs.justifyContent, chipsTop: chips.getBoundingClientRect().top, bodyTop: body.getBoundingClientRect().top });
}));
await browser.close();
fake.close();
server.close();
