// NDI: send this OBS's program (or vertical) canvas over the network with the CTD NDI module. "Turn NDI on" is
// SetNdiMode {mode:"off"|"send", program, vertical}; SetupNdi installs the library; SetNdiPaused stops or starts every
// sender; GetNdiStatus reports what is running now; GetNdiFilters lists the NDI® Output filters per source. Every
// answer has ok, failures also error. A server without the module answers 600 ("No vendor was found by that name."),
// so obs.call rejects: then the panel says there is no NDI and asks again only now and then. Any other failure (CTD OBS
// is busy: {ok:false, error}, or the connection went) keeps the panel as it is and asks again on the next round.
// Relay Max (ONE-APP.md): Relay controls NDI from its own web app, so this panel is hidden when supervised.
// The vendor "ctd-ndi" answers under obs-websocket's CallVendorRequest:
//   GetNdiStatus  {}  -> {ok, mode:"off"|"send", configured, paused, launchDisabled, loaded, version, installed,
//                          message, senders, maxSenders, dropped, program, vertical, sendProgram, sendVertical,
//                          systemPieces}
//   SetNdiMode    {mode, program?, vertical?}  -> {ok, error?, ...status fields}
//   SetupNdi      {}  -> {ok, message, ...status fields}
//   SetNdiPaused  {paused}  -> {ok, ...status fields}
//   GetNdiFilters {}  -> {ok, filters:[{sourceName, filterName, enabled, state}]}
// `program` and `vertical` in the status say whether that sender is RUNNING now; `sendProgram` and `sendVertical` are
// the saved choices, which the checkboxes show (an older module without them: program checked, vertical unchecked).
// Every SetNdiMode sends both; changing one while NDI is off saves it with mode "off", which starts nothing.
import { h, ensureCss, owner, toast } from './_w7.js';

export const panel = {
  id: 'ndi',
  title: 'NDI',
  icon: 'link',
  area: 'nav',
  // Relay Max (ONE-APP.md): hidden when supervised; Relay's own web app controls NDI
  when: (store) => !store.get('supervised'),
  order: 66,
  mount(el, ctx) {
    ensureCss();
    const { obs } = ctx;
    const own = owner(ctx);

    async function ndi(requestType, requestData = {}) {
      const r = await obs.call('CallVendorRequest', { vendorName: 'ctd-ndi', requestType, requestData });
      return (r && r.responseData) || {};
    }

    const s = { program: true, vertical: false, busy: false };
    let status = null;
    let changes = 0; // counts the panel's own requests: a status read from before one is out of date
    let missing = 0; // rounds since obs-websocket said there is no such vendor (0: there is)

    const stateLine = h('p', { 'data-role': 'state', 'aria-live': 'polite' });
    const modeBtn = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'mode', onclick: () => setMode(status && status.configured === 'send' ? 'off' : 'send') }, 'Turn NDI on');
    const programBox = h('input', { type: 'checkbox', 'data-role': 'program', onchange: () => { s.program = programBox.checked; saveChoices(); } });
    const verticalBox = h('input', { type: 'checkbox', 'data-role': 'vertical', onchange: () => { s.vertical = verticalBox.checked; saveChoices(); } });
    const pauseBtn = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'pause', onclick: () => call('SetNdiPaused', { paused: !(status && status.paused) }) }, 'Pause every sender');
    const setupBtn = h('button', { type: 'button', class: 'w7-btn', 'data-act': 'setup', onclick: async () => { const r = await call('SetupNdi'); if (r) toast(ctx, r.message || 'Set up done', !r.ok); } }, 'Set up from the NDI library');
    const toolbar = h('div', { class: 'w7-toolbar wrap' },
      modeBtn,
      h('label', {}, programBox, ' Program'),
      h('label', {}, verticalBox, ' Vertical'),
      pauseBtn, setupBtn);
    const message = h('p', { class: 'w7-dim', 'data-role': 'message', hidden: true });
    const launch = h('p', { class: 'w7-warn', 'data-role': 'launch', hidden: true }, 'NDI is off for this launch (--ctd-no-ndi or safe mode).');
    const filters = h('table', { 'data-role': 'filters' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Source'), h('th', {}, 'Filter'), h('th', {}, 'State'))),
      h('tbody'));
    const body = h('div', { class: 'w7 w7-ndi' },
      stateLine, toolbar, message, launch,
      h('h3', {}, 'Per-source senders'), filters,
      h('p', { class: 'w7-dim' }, 'NDI® is a registered trademark of Vizrt NDI AB.'));
    const unavailable = h('p', { class: 'w7-dim', 'data-role': 'unavailable', hidden: true },
      'This CTD OBS Server has no NDI. It needs a build with the CTD NDI module (Linux x86_64, macOS or Windows).');
    el.replaceChildren(h('div', { class: 'w7 w7-ndipanel' }, unavailable, body));

    const buttons = [modeBtn, pauseBtn, setupBtn, programBox, verticalBox];
    // the pause switch is only meaningful while NDI sends
    const syncButtons = () => {
      for (const b of [modeBtn, setupBtn, programBox, verticalBox]) b.disabled = !status; // nothing to change yet
      pauseBtn.disabled = !status || status.mode !== 'send';
    };

    async function call(type, data = {}) {
      if (s.busy) return undefined;
      s.busy = true;
      changes++;
      for (const b of buttons) b.disabled = true;
      try {
        const r = await ndi(type, data);
        if (r.ok === false && r.error) toast(ctx, r.error, true);
        if (r.mode) render(r);
        return r;
      } catch (err) {
        failed(err);
        toast(ctx, err.message, true);
      } finally {
        s.busy = false;
        syncButtons();
      }
    }

    function setMode(mode) {
      return call('SetNdiMode', { mode, program: s.program, vertical: s.vertical });
    }

    // a checkbox was changed: saved at once, on or off, so the next status doesn't put it back
    const saveChoices = () => setMode(status.configured === 'send' ? 'send' : 'off');

    function drawFilters(list) {
      if (!list.length) {
        filters.lastChild.replaceChildren(h('tr', {}, h('td', { colspan: 3 }, 'No NDI® Output filters. Add one to a source in Filters.')));
        return;
      }
      filters.lastChild.replaceChildren(...list.map((f) => h('tr', { 'data-row': `${f.sourceName}/${f.filterName}` },
        h('td', {}, f.sourceName || ''), h('td', {}, f.filterName || ''), h('td', {}, f.state || ''))));
    }

    function render(st) {
      status = st;
      let text;
      if (st.mode === 'off') text = 'NDI is off.';
      else if (st.paused) text = 'NDI is paused: every sender is stopped.';
      else if (!st.loaded) text = "NDI is on but the NDI library isn't set up.";
      else {
        text = `NDI is on: ${st.senders} of ${st.maxSenders} senders running${st.program ? ', program' : ''}${st.vertical ? ', vertical' : ''}.`;
        if (st.dropped > 0) text += ` ${st.dropped} frames dropped.`;
      }
      if (st.loaded && st.version) text += ` (NDI ${st.version})`;
      stateLine.textContent = text;

      const send = st.configured === 'send';
      modeBtn.textContent = send ? 'Turn NDI off' : 'Turn NDI on';
      modeBtn.setAttribute('data-on', String(send));
      // the checkboxes show the saved choices, not what is running now
      if (typeof st.sendProgram === 'boolean') s.program = st.sendProgram;
      if (typeof st.sendVertical === 'boolean') s.vertical = st.sendVertical;
      programBox.checked = s.program;
      verticalBox.checked = s.vertical;
      pauseBtn.textContent = st.paused ? 'Resume' : 'Pause every sender';
      if (!s.busy) syncButtons();

      message.textContent = st.message || '';
      message.hidden = !(st.message && st.message.length);
      launch.hidden = !st.launchDisabled;
      unavailable.hidden = true;
      body.hidden = false;
    }

    // no such vendor (600): this server has no NDI. Anything else passes: say so and ask again.
    function failed(err) {
      if (err.code === 600) {
        missing = 1;
        unavailable.hidden = false;
        body.hidden = true;
      } else {
        stateLine.textContent = "NDI isn't answering. Trying again…";
      }
    }

    async function refresh() {
      if (s.busy || (missing && missing++ % 5)) return; // without NDI: every fifth round
      const before = changes;
      try {
        const st = await ndi('GetNdiStatus');
        if (changes !== before) return;
        if (st.ok === false) throw new Error(st.error);
        missing = 0;
        render(st);
        const f = await ndi('GetNdiFilters');
        if (f.ok !== false) drawFilters(f.filters || []);
      } catch (err) {
        if (changes === before) failed(err);
      }
    }

    syncButtons();
    own.every(2000, refresh);
  },
};
