// Logs: the current OBS log in the page, with tail, follow, search and copy. Anything that looks like a key,
// token or address is redacted before it is shown or copied. "Upload log" is deliberately absent on a server.
// Needs the CTD vendor request GetCurrentLog { tail, sinceOffset } -> { lines: [string], offset, reset? }.
import { h, ensureCss, owner, redact, toast, savedSetting, saveSetting } from './_w7.js';

const MAX_LINES = 5000;
const levelOf = (line) => (/\b(error|fatal|failed|crash)\b/i.test(line) ? 'error' : /\bwarn(ing)?\b/i.test(line) ? 'warn' : '');
const MARK = { error: '✕ ', warn: '! ' };

export const panel = {
  id: 'logs',
  title: 'Logs',
  icon: 'logs',
  area: 'nav',
  // Relay Max (ONE-APP.md): hidden when supervised; Relay's Settings › Health and logs is the one log view
  when: (store) => !store.get('supervised'),
  order: 70,
  mount(el, ctx) {
    ensureCss();
    const { obs } = ctx;
    const own = owner(ctx);
    const s = { lines: [], offset: null, follow: savedSetting('logFollow', true), tail: savedSetting('logTail', 500), query: '' };

    const search = h('input', { type: 'search', 'aria-label': 'Search the log', placeholder: 'Search', 'data-role': 'search', oninput: () => { s.query = search.value; draw(); } });
    const tail = h('select', { 'aria-label': 'Lines to load', 'data-role': 'tail', onchange: () => { s.tail = Number(tail.value); saveSetting('logTail', s.tail); reload(); } },
      ...[200, 500, 2000].map((n) => h('option', { value: n }, `Last ${n}`)));
    tail.value = String(s.tail);
    const follow = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'follow', 'aria-pressed': String(s.follow), onclick: () => { s.follow = !s.follow; saveSetting('logFollow', s.follow); syncFollow(); if (s.follow) scroll(); } });
    const copy = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'copy', onclick: () => doCopy() }, 'Copy');
    const count = h('span', { class: 'w7-dim', 'data-role': 'count', 'aria-live': 'polite' });
    const view = h('pre', { class: 'w7-log', tabindex: 0, 'aria-label': 'OBS log', 'data-role': 'log' });
    const note = h('p', { class: 'w7-dim' }, 'Keys, tokens and addresses are hidden. Uploading the log is turned off on a server.');
    const body = h('div', { class: 'w7-logs' },
      h('div', { class: 'w7-toolbar wrap' }, search, tail, follow, copy), count, view, note);
    const unavailable = h('p', { class: 'w7-dim', hidden: true, 'data-role': 'unavailable' }, 'The log viewer needs a newer CTD OBS Server (the GetCurrentLog request). Nothing is wrong with your stream.');
    el.replaceChildren(h('div', { class: 'w7 w7-logspanel' }, unavailable, body));

    const syncFollow = () => {
      follow.setAttribute('aria-pressed', String(s.follow));
      follow.textContent = s.follow ? 'Following: on' : 'Following: off';
      follow.classList.toggle('on', s.follow);
    };
    syncFollow();

    const visible = () => {
      const q = s.query.trim().toLowerCase();
      return q ? s.lines.filter((l) => l.text.toLowerCase().includes(q)) : s.lines;
    };
    function draw() {
      const q = s.query.trim().toLowerCase();
      const shown = visible();
      const frag = document.createDocumentFragment();
      for (const l of shown) {
        const div = h('div', { class: `w7-logline ${l.level}` });
        if (l.level) div.append(h('span', { class: 'w7-logmark', 'aria-label': l.level }, MARK[l.level]));
        if (q) {
          let rest = l.text;
          let i;
          while ((i = rest.toLowerCase().indexOf(q)) >= 0) {
            div.append(rest.slice(0, i), h('mark', {}, rest.slice(i, i + q.length)));
            rest = rest.slice(i + q.length);
          }
          div.append(rest);
        } else {
          div.append(l.text);
        }
        frag.append(div);
      }
      view.replaceChildren(frag);
      count.textContent = q ? `${shown.length} of ${s.lines.length} lines match` : `${s.lines.length} lines`;
      if (s.follow) scroll();
    }
    const scroll = () => {
      view.scrollTop = view.scrollHeight;
    };
    const add = (raw) => {
      for (const t of raw) {
        const text = redact(String(t).replace(/\s+$/, ''));
        s.lines.push({ text, level: levelOf(text) });
      }
      if (s.lines.length > MAX_LINES) s.lines.splice(0, s.lines.length - MAX_LINES);
    };

    async function reload() {
      try {
        const r = await obs.vendor('GetCurrentLog', { tail: s.tail });
        s.lines = [];
        add(r.lines || []);
        s.offset = r.offset ?? null;
        unavailable.hidden = true;
        body.hidden = false;
        draw();
      } catch (err) {
        unavailable.hidden = false;
        body.hidden = true;
        own.stop();
      }
    }
    async function more() {
      if (!s.follow || s.offset === null) return;
      const r = await obs.vendor('GetCurrentLog', { sinceOffset: s.offset });
      if (r.reset) {
        s.lines = [];
      }
      if (r.lines && r.lines.length) {
        add(r.lines);
        draw();
      }
      s.offset = r.offset ?? s.offset;
    }
    async function doCopy() {
      const text = visible().map((l) => l.text).join('\n');
      try {
        await navigator.clipboard.writeText(text);
        toast(ctx, 'Log copied');
      } catch {
        // no clipboard permission (plain http): select it so Ctrl+C works
        const range = document.createRange();
        range.selectNodeContents(view);
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        toast(ctx, 'Press Ctrl+C to copy the selected log', true);
      }
    }

    reload().then(() => own.every(2000, more));
  },
};
