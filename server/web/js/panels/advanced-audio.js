// Advanced Audio Properties (CTD OBS Web, lane W3): one table row per audio input with
// volume (dB and %), mono, balance, sync offset, audio tracks 1-6 and (read-only) monitoring.
// Also exports the Audio part of Settings for W4: mountAudioSettings(el, ctx) / audioSettings.

import {
  DB_MIN, DB_MAX, fmtDb, parseDb, dbToMul, mulToDb, h, listen, prefs, translator, isNoAudio,
} from './mixer.js';

const TRACKS = [1, 2, 3, 4, 5, 6];
const MONITOR = {
  OBS_MONITORING_TYPE_NONE: 'Monitor Off',
  OBS_MONITORING_TYPE_MONITOR_ONLY: 'Monitor Only (mute output)',
  OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT: 'Monitor and Output',
};

const pctOf = (db) => (db <= DB_MIN + 0.5 ? 0 : Math.round(dbToMul(db) * 1000) / 10);
const balanceText = (b) => `L ${Math.round((1 - b) * 100)}% · R ${Math.round(b * 100)}%`;

let current = null;

// A cell value that failed to load shows as "n/a" instead of a control that can't work.
const na = (label) => h('span', { class: 'aa-na', title: label }, 'n/a');

function mount(el, ctx) {
  if (current) current.destroy();
  const tr = translator(ctx);
  const obs = ctx.obs;
  const rows = new Map(); // input name -> { el, set… }
  let monoSupported = false;
  let seq = 0;

  const status = h('p', { class: 'mx-status', role: 'status', 'aria-live': 'polite' });
  const say = (message, bad = false) => {
    status.textContent = message;
    status.classList.toggle('is-bad', bad);
  };
  const act = async (fn, what) => {
    try {
      await fn();
      return true;
    } catch (err) {
      say(`${what}: ${err.message}`, true);
      return false;
    }
  };

  const body = h('tbody');
  const head = h('tr', {}, ...[
    ['Name', 'aa-c-name'], ['Volume', 'aa-c-vol'], ['Mono', 'aa-c-mono'], ['Balance', 'aa-c-bal'],
    ['Sync offset', 'aa-c-sync'], ['Audio tracks', 'aa-c-tracks'], ['Monitoring', 'aa-c-mon'],
  ].map(([text, cls]) => h('th', { scope: 'col', class: cls }, tr(text))));
  const table = h('table', { class: 'aa-table' }, h('thead', {}, head), body);
  const empty = h('p', { class: 'mx-empty', hidden: true }, tr('No audio sources yet. Add one in Sources and it appears here.'));
  const note = h('p', { class: 'aa-note' },
    tr('No speakers on a server: monitoring is off.'));
  // volume in dB or in percent, one at a time (the choice is kept in this browser)
  const unitBtns = [['db', 'dB'], ['pct', '%']].map(([unit, text]) =>
    h('button', { type: 'button', class: 'mx-seg', 'data-unit': unit, onclick: () => setUnit(unit) }, text));
  const unitBar = h('div', { class: 'aa-unitbar' },
    h('span', { class: 'aa-unitlabel', id: 'aa-unit-label' }, tr('Volume in')),
    h('div', { class: 'mx-seggroup', role: 'group', 'aria-labelledby': 'aa-unit-label' }, unitBtns));
  const root = h('div', { class: 'aa', 'data-mono': 'no', 'data-unit': 'db' }, unitBar, note, h('div', { class: 'aa-scroll' }, table), empty, status);
  function setUnit(unit) {
    root.dataset.unit = unit;
    prefs.set('volunit', unit);
    for (const b of unitBtns) b.setAttribute('aria-pressed', String(b.dataset.unit === unit));
  }
  setUnit(prefs.get('volunit', 'db') === 'pct' ? 'pct' : 'db');
  el.replaceChildren(root);

  // ---- one row
  function makeRow(name) {
    const r = { name, el: h('tr', { 'data-input': name }) };
    const label = (text) => `${text} — ${name}`;

    // volume: dB and %
    r.db = h('input', {
      class: 'aa-in', type: 'text', inputmode: 'decimal', 'aria-label': label(tr('Volume in dB')), autocomplete: 'off',
    });
    r.pct = h('input', {
      class: 'aa-in', type: 'number', min: '0', max: '1995', step: '0.1', inputmode: 'decimal',
      'aria-label': label(tr('Volume in percent')),
    });
    const sendDb = (db) => {
      r.setVolume(db);
      act(() => obs.call('SetInputVolume', { inputName: r.name, inputVolumeDb: db }), tr('Volume'));
    };
    r.db.addEventListener('change', () => {
      const db = parseDb(r.db.value);
      if (db == null) {
        say(`${tr('Not a level:')} “${r.db.value}”. ${tr('Type dB, like -6, or -inf.')}`, true);
        r.setVolume(r.volume);
      } else sendDb(db);
    });
    r.pct.addEventListener('change', () => {
      const p = Number(r.pct.value);
      if (!Number.isFinite(p) || p < 0) return r.setVolume(r.volume);
      sendDb(p === 0 ? DB_MIN : Math.min(DB_MAX, mulToDb(p / 100)));
    });
    r.setVolume = (db) => {
      r.volume = db;
      if (document.activeElement !== r.db) r.db.value = fmtDb(db);
      if (document.activeElement !== r.pct) r.pct.value = String(pctOf(db));
    };
    const volCell = h('td', { class: 'aa-c-vol', 'data-label': tr('Volume') },
      h('span', { class: 'aa-pair aa-pair-db' }, r.db, h('span', { class: 'aa-unit' }, 'dB')),
      h('span', { class: 'aa-pair aa-pair-pct' }, r.pct, h('span', { class: 'aa-unit' }, '%')));

    // mono (a CTD plugin request: obs-websocket itself has none)
    r.mono = h('input', { type: 'checkbox', class: 'aa-check', 'aria-label': label(tr('Mono')) });
    r.mono.addEventListener('change', () => {
      const want = r.mono.checked;
      act(() => obs.vendor('SetInputMono', { inputName: r.name, mono: want }), tr('Mono')).then((ok) => {
        if (!ok) r.mono.checked = !want;
      });
    });
    const monoCell = h('td', { class: 'aa-c-mono', 'data-label': tr('Mono') }, h('label', { class: 'aa-box' }, r.mono));

    // balance
    r.bal = h('input', {
      class: 'aa-range', type: 'range', min: '0', max: '1', step: '0.01', 'aria-label': label(tr('Balance')),
    });
    r.balText = h('span', { class: 'aa-bal-text' });
    r.setBalance = (b) => {
      r.bal.value = String(b);
      r.balText.textContent = balanceText(b);
      r.bal.setAttribute('aria-valuetext', balanceText(b));
    };
    let balTimer = 0;
    r.bal.addEventListener('input', () => {
      const b = Number(r.bal.value);
      r.balText.textContent = balanceText(b);
      r.bal.setAttribute('aria-valuetext', balanceText(b));
      clearTimeout(balTimer);
      balTimer = setTimeout(() => act(() => obs.call('SetInputAudioBalance', { inputName: r.name, inputAudioBalance: b }), tr('Balance')), 50);
    });
    r.bal.addEventListener('dblclick', () => {
      r.setBalance(0.5);
      act(() => obs.call('SetInputAudioBalance', { inputName: r.name, inputAudioBalance: 0.5 }), tr('Balance'));
    });
    const balCell = h('td', { class: 'aa-c-bal', 'data-label': tr('Balance') }, r.bal, r.balText);

    // sync offset
    r.sync = h('input', {
      class: 'aa-in', type: 'number', min: '-950', max: '20000', step: '1', inputmode: 'numeric', 'aria-label': label(tr('Sync offset in ms')),
    });
    r.sync.addEventListener('change', () => {
      const ms = Math.round(Number(r.sync.value));
      if (!Number.isFinite(ms) || ms < -950 || ms > 20000) {
        say(`${tr('Sync offset must be from -950 to 20000 ms.')}`, true);
        return r.setSync(r.syncMs, true);
      }
      r.setSync(ms);
      act(() => obs.call('SetInputAudioSyncOffset', { inputName: r.name, inputAudioSyncOffset: ms }), tr('Sync offset'));
    });
    r.setSync = (ms, force = false) => {
      r.syncMs = ms;
      if (force || document.activeElement !== r.sync) r.sync.value = String(ms);
    };
    const syncCell = h('td', { class: 'aa-c-sync', 'data-label': tr('Sync offset') },
      h('span', { class: 'aa-pair' }, r.sync, h('span', { class: 'aa-unit' }, 'ms')));

    // tracks 1-6
    r.tracks = {};
    const trackBox = h('div', { class: 'aa-tracks', role: 'group', 'aria-label': label(tr('Audio tracks')) });
    for (const n of TRACKS) {
      const box = h('input', { type: 'checkbox', class: 'aa-chip-in', 'aria-label': `${tr('Track')} ${n} — ${name}` });
      box.addEventListener('change', () => {
        const want = box.checked;
        act(() => obs.call('SetInputAudioTracks', { inputName: r.name, inputAudioTracks: { [n]: want } }), `${tr('Track')} ${n}`)
          .then((ok) => !ok && (box.checked = !want));
      });
      r.tracks[n] = box;
      trackBox.append(h('label', { class: 'aa-chip' }, box, h('span', {}, String(n))));
    }
    r.setTracks = (obj) => {
      for (const n of TRACKS) r.tracks[n].checked = !!obj[String(n)];
    };
    const trackCell = h('td', { class: 'aa-c-tracks', 'data-label': tr('Audio tracks') }, trackBox);

    // monitoring: read-only
    r.monText = h('span', { class: 'aa-mon' });
    r.setMonitor = (type) => {
      r.monText.textContent = tr(MONITOR[type] || String(type));
    };
    const monCell = h('td', { class: 'aa-c-mon', 'data-label': tr('Monitoring') }, r.monText);

    const nameCell = h('th', { scope: 'row', class: 'aa-c-name' }, h('span', { class: 'aa-name', title: name }, name));
    r.nameEl = nameCell.firstChild;
    r.cells = { volCell, monoCell, balCell, syncCell, trackCell, monCell };
    r.el.append(nameCell, volCell, monoCell, balCell, syncCell, trackCell, monCell);
    r.rename = (next) => {
      r.name = next;
      r.el.dataset.input = next;
      r.nameEl.textContent = next;
      r.nameEl.title = next;
    };
    return r;
  }

  // fill a row from OBS; a property OBS can't give shows "n/a" in its place
  async function fill(r) {
    const name = r.name;
    const get = (type, data = {}) => obs.call(type, { inputName: name, ...data }).catch((err) => (isNoAudio(err) ? 'gone' : null));
    const [vol, bal, sync, tracks, mon] = await Promise.all([
      get('GetInputVolume'), get('GetInputAudioBalance'), get('GetInputAudioSyncOffset'),
      get('GetInputAudioTracks'), get('GetInputAudioMonitorType'),
    ]);
    if (vol === 'gone') return false;
    const swap = (cell, fn, data) => {
      if (data && data !== 'gone') fn(data);
      else cell.replaceChildren(na(tr('Not available from OBS')));
    };
    swap(r.cells.volCell, (d) => r.setVolume(d.inputVolumeDb), vol);
    swap(r.cells.balCell, (d) => r.setBalance(d.inputAudioBalance), bal);
    swap(r.cells.syncCell, (d) => r.setSync(d.inputAudioSyncOffset), sync);
    swap(r.cells.trackCell, (d) => r.setTracks(d.inputAudioTracks || {}), tracks);
    swap(r.cells.monCell, (d) => r.setMonitor(d.monitorType), mon);
    if (monoSupported) {
      try {
        const m = await obs.vendor('GetInputMono', { inputName: name });
        r.mono.checked = !!m.mono;
      } catch {
        r.cells.monoCell.replaceChildren(na(tr('Not available from OBS')));
      }
    }
    return true;
  }

  async function load() {
    const mine = ++seq;
    let inputs;
    try {
      inputs = (await obs.call('GetInputList')).inputs || [];
    } catch (err) {
      say(`${tr('Audio')}: ${err.message}`, true);
      return;
    }
    // Is mono available? Only the CTD plugin can say; if it can't, the column is left out.
    try {
      const probe = inputs[0] ? await obs.vendor('GetInputMono', { inputName: inputs[0].inputName }) : {};
      monoSupported = typeof probe.mono === 'boolean';
    } catch {
      monoSupported = false;
    }
    if (mine !== seq) return;
    root.dataset.mono = monoSupported ? 'yes' : 'no';
    const next = new Map();
    const made = await Promise.all(inputs.map(async ({ inputName }) => {
      const r = rows.get(inputName) || makeRow(inputName);
      return (await fill(r)) ? r : null;
    }));
    if (mine !== seq) return;
    for (const r of made.filter(Boolean)) next.set(r.name, r);
    rows.clear();
    for (const [k, v] of next) rows.set(k, v);
    body.replaceChildren(...[...rows.values()].map((r) => r.el));
    empty.hidden = rows.size > 0;
    table.hidden = rows.size === 0;
  }

  let timer = 0;
  const reload = () => {
    clearTimeout(timer);
    timer = setTimeout(load, 80);
  };
  const row = (d, fn) => {
    const r = rows.get(d.inputName);
    if (r) fn(r, d);
  };
  const offs = [
    listen(obs, 'InputCreated', reload),
    listen(obs, 'InputRemoved', reload),
    listen(obs, 'InputNameChanged', (d) => {
      const r = rows.get(d.oldInputName);
      if (!r) return reload();
      r.rename(d.inputName);
      const keep = [...rows.values()];
      rows.clear();
      for (const x of keep) rows.set(x.name, x);
    }),
    listen(obs, 'InputVolumeChanged', (d) => row(d, (r) => r.setVolume(d.inputVolumeDb))),
    listen(obs, 'InputAudioBalanceChanged', (d) => row(d, (r) => r.setBalance(d.inputAudioBalance))),
    listen(obs, 'InputAudioSyncOffsetChanged', (d) => row(d, (r) => r.setSync(d.inputAudioSyncOffset))),
    listen(obs, 'InputAudioTracksChanged', (d) => row(d, (r) => r.setTracks(d.inputAudioTracks || {}))),
    listen(obs, 'InputAudioMonitorTypeChanged', (d) => row(d, (r) => r.setMonitor(d.monitorType))),
    listen(obs, 'ctd:InputMonoChanged', (d) => row(d, (r) => (r.mono.checked = !!d.mono))),
  ];

  const self = {
    destroy() {
      offs.forEach((off) => off());
      clearTimeout(timer);
      root.remove();
      if (current === self) current = null;
    },
  };
  current = self;
  obs.onConnect(load);
  return self;
}

export const panel = {
  id: 'advanced-audio',
  title: 'Advanced Audio Properties',
  shortTitle: 'Audio',
  icon: 'mixer',
  area: 'nav',
  order: 35,
  mount,
  unmount() {
    if (current) current.destroy();
  },
};

// ------------------------------------------------------------------ Audio settings (embedded by W4's Settings)

const SAMPLE_RATES = ['44100', '48000'];
const CHANNELS = ['Mono', 'Stereo', '2.1', '4.0', '4.1', '5.1', '7.1'];
const CHANNEL_NAMES = { Mono: 'Mono', Stereo: 'Stereo', '2.1': '2.1', '4.0': '4.0 Quad', '4.1': '4.1', '5.1': '5.1', '7.1': '7.1' };
const DECAY_LABEL = { fast: 'Fast (20 dB/s)', medium: 'Medium (11.76 dB/s)', slow: 'Slow (8.57 dB/s)' };

export function mountAudioSettings(el, ctx) {
  const tr = translator(ctx);
  const obs = ctx.obs;
  const status = h('p', { class: 'mx-status', role: 'status', 'aria-live': 'polite' });
  const say = (message, bad = false) => {
    status.textContent = message;
    status.classList.toggle('is-bad', bad);
  };
  const root = h('div', { class: 'as' });
  el.replaceChildren(root);
  let alive = true;

  const field = (labelText, control, hint) =>
    h('label', { class: 'as-field' }, h('span', { class: 'as-label' }, labelText), control, hint && h('span', { class: 'as-hint' }, hint));

  const param = async (name) => {
    const r = await obs.call('GetProfileParameter', { parameterCategory: 'Audio', parameterName: name });
    return r.parameterValue ?? r.defaultParameterValue ?? '';
  };
  const select = (options, value, labelOf, onChange, aria, key) => {
    const list = options.includes(value) || !value ? options : [...options, value];
    // data-key: the same hook W4's Settings fields carry, so its tests and tooling find these two
    const sel = h('select', { class: 'mx-select', 'aria-label': aria, 'data-key': key },
      list.map((o) => h('option', { value: o, selected: o === value }, labelOf(o))));
    sel.addEventListener('change', () => onChange(sel));
    return sel;
  };

  (async () => {
    let rate;
    let channels;
    try {
      [rate, channels] = await Promise.all([param('SampleRate'), param('ChannelSetup')]);
    } catch (err) {
      if (alive) root.replaceChildren(h('p', { class: 'mx-status is-bad' }, `${tr('Audio settings')}: ${err.message}`));
      return;
    }
    if (!alive) return;
    const save = async (name, sel, previous) => {
      try {
        await obs.call('SetProfileParameter', { parameterCategory: 'Audio', parameterName: name, parameterValue: sel.value });
        say(tr('Saved. Audio changes apply the next time CTD OBS starts.'));
      } catch (err) {
        sel.value = previous();
        say(`${tr('Audio settings')}: ${err.message}`, true);
      }
    };
    let rateNow = rate;
    let chNow = channels;
    const rateSel = select(SAMPLE_RATES, rate, (v) => `${(Number(v) / 1000).toFixed(v === '44100' ? 1 : 0)} kHz`,
      (sel) => save('SampleRate', sel, () => rateNow).then(() => (rateNow = sel.value)), tr('Sample rate'), 'audio-rate');
    const chSel = select(CHANNELS, channels, (v) => CHANNEL_NAMES[v] || v,
      (sel) => save('ChannelSetup', sel, () => chNow).then(() => (chNow = sel.value)), tr('Channels'), 'audio-channels');
    const decaySel = select(Object.keys(DECAY_LABEL), prefs.get('decay', 'medium'), (v) => tr(DECAY_LABEL[v]), (sel) => {
      prefs.set('decay', sel.value);
      window.dispatchEvent(new Event('ctd-audio-prefs'));
    }, tr('Meter decay rate'));

    const devices = h('section', { class: 'as-devices', 'aria-labelledby': 'as-dev-title' },
      h('h3', { id: 'as-dev-title', class: 'as-sub' }, tr('Global audio devices')),
      h('p', { class: 'as-hint' },
        tr('Not on a server. A server has no sound card, so there is no desktop or microphone device to choose. Bring sound in as a source instead (a CTD live feed, a media source or a browser source) and it shows up in the Audio Mixer.')),
      h('dl', { class: 'as-dl' },
        ...['Desktop Audio', 'Mic/Auxiliary Audio', 'Monitoring Device'].flatMap((name) => [
          h('dt', {}, tr(name)), h('dd', {}, tr('Not on a server'))])));

    root.replaceChildren(
      h('div', { class: 'as-grid' },
        field(tr('Sample rate'), rateSel),
        field(tr('Channels'), chSel),
        field(tr('Meter decay rate'), decaySel, tr('How fast the mixer meters fall. Stored in this browser only.'))),
      h('p', { class: 'as-hint' }, tr('Sample rate and channels are saved to the profile and apply the next time CTD OBS starts.')),
      devices, status);
  })();

  return {
    destroy() {
      alive = false;
      root.remove();
    },
  };
}

export const audioSettings = {
  id: 'settings-audio',
  title: 'Audio',
  icon: 'volume',
  mount(el, ctx) {
    audioSettings.inst = mountAudioSettings(el, ctx);
  },
  unmount() {
    if (audioSettings.inst) audioSettings.inst.destroy();
    audioSettings.inst = null;
  },
};
