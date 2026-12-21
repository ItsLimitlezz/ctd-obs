// Logs: the current OBS log in the page, with tail, follow, search and copy. Anything that looks like a key,
// token or address is redacted before it is shown or copied. "Upload log" is deliberately absent on a server.
// Needs the CTD plugin's GetCurrentLog {maxBytes} -> {ok, fileName, text, truncated} (the end of OBS's newest log, from
// a whole line) or {ok: false, error}. It has no offsets, so following re-reads the end and adds the lines after the last
// one shown; a new log file (another fileName) starts the view again.
import { h, ensureCss, owner, redact, toast, savedSetting, saveSetting } from './_w7.js';
import { newFrom } from '../core/log-overlap.js';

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
    const s = { lines: [], short: false, offset: null, follow: savedSetting('logFollow', true), tail: savedSetting('logTail', 500), query: '' };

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
    const OLDER = 'The log viewer needs a newer CTD OBS Server (the GetCurrentLog request). Nothing is wrong with your stream.';
    const unavailable = h('p', { class: 'w7-dim', hidden: true, 'data-role': 'unavailable' }, OLDER);
    // no log file yet (the plugin says why): shown instead of the log, and looked for again on the next round
    const noLog = (err) => {
      unavailable.textContent = `No log to show yet (${err.message}).`;
      unavailable.hidden = false;
      body.hidden = true;
      s.offset = null;
    };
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
      const left = s.short ? ' (the lines are long, so only these fit; older lines are left out)' : '';
      count.textContent = (q ? `${shown.length} of ${s.lines.length} lines match` : `${s.lines.length} lines`) + left;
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

    // the end of the log, as lines (about 400 bytes a line, within the plugin's 1 KiB to 1 MiB)
    async function read(lines) {
      const r = await obs.vendor('GetCurrentLog', { maxBytes: Math.max(1024, Math.min(1024 * 1024, lines * 400)) });
      if (r.ok === false) throw Object.assign(new Error(r.error || 'no log'), { noLog: true });
      const raw = Array.isArray(r.lines) ? r.lines : typeof r.text === 'string' ? r.text.split(/\r?\n/) : [];
      while (raw.length && raw[raw.length - 1] === '') raw.pop();
      // fewer lines than asked AND the plugin cut bytes off: older lines were left out
      const short = r.truncated === true && raw.length < lines;
      return { raw: raw.slice(-lines), file: r.fileName || '', short };
    }
    async function reload() {
      try {
        const { raw, file, short } = await read(s.tail);
        s.lines = [];
        s.short = short;
        add(raw);
        s.file = file;
        s.offset = 0; // following is on
        unavailable.textContent = OLDER;
        unavailable.hidden = true;
        body.hidden = false;
        draw();
      } catch (err) {
        if (err.noLog) return noLog(err); // the plugin answers, but OBS has no log file yet: keep trying
        unavailable.textContent = OLDER;
        unavailable.hidden = false;
        body.hidden = true;
        own.stop();
      }
    }
    async function more() {
      if (!s.follow) return;
      if (s.offset === null) return reload(); // no log yet: look again
      let raw;
      let file;
      let short;
      try {
        ({ raw, file, short } = await read(500));
      } catch (err) {
        if (err.noLog) return noLog(err);
        throw err;
      }
      const fresh = raw.map((t) => redact(String(t).replace(/\s+$/, '')));
      if (file !== s.file) { // a new log file: start again
        s.lines = [];
        s.short = short;
        s.file = file;
        add(raw);
        draw();
        return;
      }
      // the new lines are the ones after the lines shown (core/log-overlap.js: the earliest place the last 50 shown lines
      // appear in this window); if they aren't in it any more, show the window afresh
      const { start, reset } = newFrom(s.lines.map((l) => l.text), fresh);
      if (reset) { s.lines = []; s.short = short; }
      const added = raw.slice(start);
      if (added.length) {
        add(added);
        draw();
      }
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
