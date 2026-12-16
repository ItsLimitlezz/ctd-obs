// CTD OBS Web UX audit (lane W8): screenshots + axe-core (WCAG 2.2 AA) at phone and desktop sizes,
// against the fake obs-websocket. Never touches a real server or a real stream.
//   node ux-audit.mjs [--out DIR] [--strict]
// Writes DIR/<size>-<state>.png and DIR/axe.json. With --strict, exits 1 on any serious/critical violation.
//
// States: sign-in, main, Studio Mode, live (fake stream + recording), then every control with
// aria-haspopup="dialog" (or data-opens) is clicked and the open dialog/sheet is audited, then closed with Esc.

import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { createFakeObs } from './fake-obs.mjs';

const require = createRequire(import.meta.url);
const axeSource = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
const args = process.argv.slice(2);
const outDir = args.includes('--out') ? args[args.indexOf('--out') + 1] : join(dirname(fileURLToPath(import.meta.url)), 'ux-out');
const strict = args.includes('--strict');
const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon',
};
const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1440, height: 900 } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function serve(fake) {
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    const file = join(webRoot, path === '/' || path.endsWith('/') ? join(path, 'index.html') : path);
    if (!file.startsWith(webRoot) || file.startsWith(join(webRoot, 'test'))) return res.writeHead(404).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.on('upgrade', (req, socket, head) => (req.url === '/ws' ? fake.handleUpgrade(req, socket, head) : socket.destroy()));
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

const report = [];
async function audit(page, size, state, scope) {
  const name = `${size}-${state}`.replace(/[^a-z0-9-]+/gi, '_');
  await sleep(300);
  await page.screenshot({ path: join(outDir, `${name}.png`), fullPage: true });
  await page.addScriptTag({ content: axeSource }).catch(() => {});
  const res = await page.evaluate(async (scope) => {
    const r = await window.axe.run(scope ? document.querySelector(scope) || document : document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
    });
    return r.violations.map((v) => ({
      id: v.id, impact: v.impact, help: v.help,
      nodes: v.nodes.slice(0, 8).map((n) => ({ target: n.target.join(' '), summary: (n.failureSummary || '').split('\n').slice(1, 3).join(' ') })),
      count: v.nodes.length,
    }));
  }, scope);
  // layout checks the checklist asks for
  const layout = await page.evaluate(() => {
    const overflowX = document.documentElement.scrollWidth > window.innerWidth + 1;
    const small = [];
    for (const el of document.querySelectorAll('button, a[href], input, select, [role="button"], [role="slider"], summary')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue;
      if (el.type === 'hidden') continue;
      if (r.width < 24 || r.height < 24) small.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} ${Math.round(r.width)}x${Math.round(r.height)} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 24)}"`);
    }
    const fonts = new Set();
    for (const el of document.querySelectorAll('body *')) {
      if (el.children.length || !el.textContent.trim()) continue;
      fonts.add(getComputedStyle(el).fontFamily.split(',')[0].replace(/['"]/g, '').trim());
    }
    return { overflowX, scrollWidth: document.documentElement.scrollWidth, small: small.slice(0, 30), smallCount: small.length, fonts: [...fonts] };
  });
  report.push({ size, state, violations: res, layout });
  const bad = res.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  console.log(`${name.padEnd(36)} axe ${res.length} (${bad.length} serious+)  overflowX=${layout.overflowX}  <24px=${layout.smallCount}  fonts=${layout.fonts.join('/')}`);
}

async function signIn(page) {
  const pw = (await page.$('#password')) || (await page.$('input[type=password]'));
  await pw.fill('test-pass');
  await ((await page.$('#signin-btn')) || (await page.$('button[type=submit]'))).click();
  await page.waitForFunction(() => {
    const app = document.querySelector('#app, [data-app], main:not(#signin)');
    return app && !app.hidden && app.offsetParent !== null;
  }, null, { timeout: 8000 });
  await sleep(800);
}

await mkdir(outDir, { recursive: true });
const browser = await chromium.launch();
const errors = [];
for (const [size, viewport] of Object.entries(SIZES)) {
  const fake = createFakeObs({ password: 'test-pass' }); // a fresh fake per size: nothing live carries over
  const server = await serve(fake);
  const base = `http://127.0.0.1:${server.address().port}/`;
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${size}: ${e.message}`));
  await page.goto(base);
  await audit(page, size, '01-signin');
  await signIn(page);
  await audit(page, size, '02-main');
  const studio = await page.$('#studio-mode, [data-action="studio-mode"]');
  if (studio) {
    await studio.click().catch(() => {});
    await audit(page, size, '03-studio');
    await studio.click().catch(() => {});
  }
  // dialogs and sheets
  const openers = await page.$$('[aria-haspopup="dialog"], [data-opens]');
  let n = 0;
  for (const op of openers) {
    if (!(await op.isVisible().catch(() => false))) continue;
    const label = ((await op.getAttribute('aria-label')) || (await op.textContent()) || 'dialog').trim().slice(0, 24);
    await op.click().catch(() => {});
    await sleep(300);
    const open = await page.$('dialog[open], [role="dialog"]:not([hidden])');
    if (open) await audit(page, size, `10-dialog-${String(++n).padStart(2, '0')}-${label}`, 'dialog[open], [role="dialog"]:not([hidden])');
    await page.keyboard.press('Escape');
    await sleep(150);
  }
  // live state, against the fake only. Starting a stream may need a confirmation: accept it.
  page.on('dialog', (d) => d.accept());
  const streamBtn = await page.$('#stream-btn, [data-action="stream"]');
  if (streamBtn) {
    await streamBtn.click().catch(() => {});
    await sleep(300);
    const confirm = await page.$('dialog[open] button[value="confirm"], dialog[open] [data-confirm], [role="dialog"]:not([hidden]) [data-confirm]');
    if (confirm) {
      await audit(page, size, '20-confirm-stream', 'dialog[open], [role="dialog"]:not([hidden])');
      await confirm.click();
    }
    const rec = await page.$('#record-btn, [data-action="record"]');
    if (rec) await rec.click().catch(() => {});
    await sleep(600);
    await audit(page, size, '21-live');
  }
  await ctx.close();
  server.close();
}
await browser.close();
await writeFile(join(outDir, 'axe.json'), JSON.stringify({ errors, report }, null, 2));
if (errors.length) console.log('page errors:\n  ' + errors.join('\n  '));
const serious = report.flatMap((r) => r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical'));
console.log(`${report.length} states, ${serious.length} serious/critical violation types. Report: ${join(outDir, 'axe.json')}`);
process.exit(strict && (serious.length || report.some((r) => r.layout.overflowX)) ? 1 : 0);
