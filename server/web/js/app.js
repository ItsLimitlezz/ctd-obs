// CTD OBS Web (CTD OBS F7, docs/ctd/headless.md): runs a headless CTD OBS Server from a browser.
// Every bit of text from OBS goes in with textContent, never as HTML.

import { ObsWs } from './obsws.js';
import { panel as filtersPanel } from './panels/filters.js';

const $ = (id) => document.getElementById(id);
const PASSWORD_KEY = 'ctd-obs-web.password'; // this tab only (sessionStorage)

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

let toastTimer;
function toast(text, bad = false) {
  const t = $('toast');
  t.textContent = text;
  t.classList.toggle('bad', bad);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4000);
}

// runs a request; a failure becomes a toast instead of an unhandled rejection
async function attempt(fn, what) {
  try {
    return await fn();
  } catch (err) {
    toast(`${what}: ${err.message}`, true);
    return undefined;
  }
}

// the Filters window (panels/filters.js); bridge until W0's shell: a Filters button on sources, scenes and mixer strips
const panelCtx = { get obs() { return state.ws; }, store: null, ui: { toast }, t: (text) => text };
function filtersButton(sourceName, sourceType) {
  return h('button', {
    class: 'small filters-btn', 'aria-label': `Filters for ${sourceName}`, title: 'Filters', 'aria-haspopup': 'dialog',
    onclick: (e) => {
      e.stopPropagation();
      document.dispatchEvent(new CustomEvent('ctd:open-filters', { detail: { sourceName, sourceType, returnFocus: e.currentTarget } }));
    },
    onkeydown: (e) => e.stopPropagation(),
  }, 'Filters');
}

const state = {
  supervised: false, // Relay Pro Max: Relay Pro signs people in, and the server answers obs-websocket's challenge
  ws: null,
  studio: false,
  program: '',
  preview: '',
  scenes: [],
  vertical: null, // { scene, sceneUuid }
  inputs: new Map(), // audio inputs: name -> { strip parts }
  timers: [],
  stream: { active: false },
  record: { active: false, paused: false },
};

// ------------------------------------------------------------------ sign in

async function signIn(password) {
  $('signin-error').textContent = '';
  $('signin-btn').disabled = true;
  // ws next to the page: /ws, or /obs/ws under Relay Pro
  const wsUrl = new URL('ws', location.href);
  wsUrl.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  wsUrl.search = '';
  wsUrl.hash = '';
  const ws = new ObsWs(wsUrl.href);
  try {
    await ws.connect(password);
  } catch (err) {
    $('signin-btn').disabled = false;
    sessionStorage.removeItem(PASSWORD_KEY);
    $('app').hidden = true;
    if (state.supervised) {
      // nothing to type here: Relay Pro signs people in; try again shortly
      toast(`CTD OBS isn't answering yet (${err.message}): trying again…`, true);
      setTimeout(() => signIn(''), 3000);
      return;
    }
    $('signin-error').textContent = err.message;
    $('signin').hidden = false;
    return;
  }
  if (!state.supervised) sessionStorage.setItem(PASSWORD_KEY, password);
  $('signin-btn').disabled = false;
  state.ws = ws;
  $('signin').hidden = true;
  $('app').hidden = false;
  $('outputs').hidden = false;
  ws.on('ConnectionClosed', () => {
    stopTimers();
    toast('Connection to CTD OBS lost: reconnecting…', true);
    setTimeout(() => signIn(state.supervised ? '' : sessionStorage.getItem(PASSWORD_KEY) || ''), 2000);
  });
  wireEvents(ws);
  await loadAll();
  startTimers();
}

function signOut() {
  sessionStorage.removeItem(PASSWORD_KEY);
  stopTimers();
  if (state.ws) {
    const ws = state.ws;
    state.ws = null;
    ws.close();
  }
  location.reload();
}

// ------------------------------------------------------------ the whole lot

async function loadAll() {
  filtersPanel.refresh?.();
  await Promise.all([
    loadStudio(),
    loadScenes(),
    loadTransitions(),
    loadOutputs(),
    loadMixer(),
    loadRelay(),
    loadFeeds(),
    loadStreamSettings(),
    loadVertical(),
  ]);
}

function startTimers() {
  stopTimers();
  state.timers.push(setInterval(refreshPictures, 300));
  state.timers.push(setInterval(loadStats, 2000));
  state.timers.push(setInterval(loadOutputs, 1000));
  state.timers.push(setInterval(loadRelay, 2000));
  state.timers.push(setInterval(loadFeeds, 2000));
  state.timers.push(setInterval(loadVertical, 5000));
  loadStats();
}

function stopTimers() {
  for (const t of state.timers) clearInterval(t);
  state.timers = [];
}

function wireEvents(ws) {
  ws.on('CurrentProgramSceneChanged', (d) => {
    state.program = d.sceneName;
    renderScenes();
    loadSources();
  });
  ws.on('CurrentPreviewSceneChanged', (d) => {
    state.preview = d.sceneName;
    renderScenes();
    loadSources();
  });
  for (const e of ['SceneListChanged', 'SceneCreated', 'SceneRemoved', 'SceneNameChanged']) ws.on(e, loadScenes);
  ws.on('StudioModeStateChanged', (d) => setStudio(d.studioModeEnabled));
  for (const e of ['SceneItemEnableStateChanged', 'SceneItemLockStateChanged', 'SceneItemCreated', 'SceneItemRemoved',
    'SceneItemListReindexed'])
    ws.on(e, loadSources);
  for (const e of ['StreamStateChanged', 'RecordStateChanged', 'ReplayBufferStateChanged']) ws.on(e, loadOutputs);
  for (const e of ['InputCreated', 'InputRemoved', 'InputNameChanged']) ws.on(e, loadMixer);
  ws.on('InputVolumeChanged', (d) => {
    const s = state.inputs.get(d.inputName);
    if (s) s.setVolume(d.inputVolumeDb);
  });
  ws.on('InputMuteStateChanged', (d) => {
    const s = state.inputs.get(d.inputName);
    if (s) s.setMuted(d.inputMuted);
  });
  ws.on('InputVolumeMeters', (d) => {
    for (const input of d.inputs || []) {
      const s = state.inputs.get(input.inputName);
      if (s) s.setLevel(input.inputLevelsMul || []);
    }
  });
  ws.on('CurrentSceneTransitionChanged', loadTransitions);
  ws.on('CurrentSceneTransitionDurationChanged', (d) => ($('transition-duration').value = d.transitionDuration));
  ws.on('ctd:ProgramSceneChanged', (d) => {
    if (d.canvas === 'vertical') {
      state.vertical = { scene: d.scene, sceneUuid: d.sceneUuid };
      renderVertical();
    }
  });
  ws.on('ctd:FeedStateChanged', loadFeeds);
  ws.on('ctd:SyncStatusChanged', loadSync);
}

// ------------------------------------------------------------ studio mode

async function loadStudio() {
  const r = await attempt(() => state.ws.call('GetStudioModeEnabled'), 'Studio Mode');
  if (r) setStudio(r.studioModeEnabled);
}

function setStudio(on) {
  state.studio = !!on;
  $('studio-mode').checked = state.studio;
  $('preview-monitor').hidden = !state.studio;
  $('transition-btn').hidden = !state.studio;
    if (state.studio) loadScenes();
  else {
    state.preview = '';
    renderScenes();
    loadSources();
  }
}

// ------------------------------------------------------------ scenes

async function loadScenes() {
  const r = await attempt(() => state.ws.call('GetSceneList'), 'Scenes');
  if (!r) return;
  state.program = r.currentProgramSceneName || '';
  state.preview = state.studio ? r.currentPreviewSceneName || '' : '';
  // OBS lists the top scene last; show it first, as OBS's own Scenes dock does
  state.scenes = [...(r.scenes || [])].sort((a, b) => b.sceneIndex - a.sceneIndex);
  renderScenes();
  loadSources();
}

function renderScenes() {
  const list = $('scenes');
  list.replaceChildren(
    ...state.scenes.map((s) =>
      h(
        'li',
        {
          class: [s.sceneName === state.program ? 'program' : '', s.sceneName === state.preview ? 'preview' : '']
            .join(' ')
            .trim(),
          'data-scene': s.sceneName,
          tabindex: '0',
          onclick: () => pickScene(s.sceneName),
          onkeydown: (e) => e.key === 'Enter' && pickScene(s.sceneName),
        },
        h('span', { class: 'name' }, s.sceneName),
        s.sceneName === state.program ? h('span', { class: 'dim' }, 'program') : null,
        s.sceneName === state.preview && state.studio ? h('span', { class: 'dim' }, 'preview') : null,
        filtersButton(s.sceneName, 'scene'),
      ),
    ),
  );
  $('program-name').textContent = state.program;
  $('preview-name').textContent = state.preview;
}

function pickScene(name) {
  if (state.studio) attempt(() => state.ws.call('SetCurrentPreviewScene', { sceneName: name }), 'Preview');
  else attempt(() => state.ws.call('SetCurrentProgramScene', { sceneName: name }), 'Program');
}

// the scene the sources dock shows: preview in Studio Mode, program otherwise
const sourcesScene = () => (state.studio && state.preview ? state.preview : state.program);

async function loadSources() {
  const sceneName = sourcesScene();
  $('sources-scene').textContent = sceneName ? `· ${sceneName}` : '';
  if (!sceneName) return $('sources').replaceChildren();
  const r = await attempt(() => state.ws.call('GetSceneItemList', { sceneName }), 'Sources');
  if (!r || sceneName !== sourcesScene()) return;
  const items = [...(r.sceneItems || [])].sort((a, b) => b.sceneItemIndex - a.sceneItemIndex);
  $('sources').replaceChildren(
    ...items.map((item) => {
      const visible = item.sceneItemEnabled;
      return h(
        'li',
        { class: visible ? '' : 'hidden-item', 'data-source': item.sourceName },
        h('span', { class: 'name' }, item.sourceName),
        h(
          'button',
          {
            class: `small eye ${visible ? 'on' : ''}`,
            title: visible ? 'Hide' : 'Show',
            'aria-pressed': String(visible),
            onclick: (e) => {
              e.stopPropagation();
              attempt(
                () =>
                  state.ws.call('SetSceneItemEnabled', {
                    sceneName,
                    sceneItemId: item.sceneItemId,
                    sceneItemEnabled: !visible,
                  }),
                'Visibility',
              );
            },
          },
          visible ? 'Shown' : 'Hidden',
        ),
        h(
          'button',
          {
            class: `small lock ${item.sceneItemLocked ? 'on' : ''}`,
            title: item.sceneItemLocked ? 'Unlock' : 'Lock',
            'aria-pressed': String(!!item.sceneItemLocked),
            onclick: (e) => {
              e.stopPropagation();
              attempt(
                () =>
                  state.ws.call('SetSceneItemLocked', {
                    sceneName,
                    sceneItemId: item.sceneItemId,
                    sceneItemLocked: !item.sceneItemLocked,
                  }),
                'Lock',
              );
            },
          },
          item.sceneItemLocked ? 'Locked' : 'Lock',
        ),
        filtersButton(item.sourceName, item.isGroup ? 'scene' : 'input'),
      );
    }),
  );
}

// ------------------------------------------------------------ transitions

async function loadTransitions() {
  const r = await attempt(() => state.ws.call('GetSceneTransitionList'), 'Transitions');
  if (!r) return;
  const select = $('transition-select');
  select.replaceChildren(
    ...(r.transitions || []).map((t) =>
      h('option', { value: t.transitionName, selected: t.transitionName === r.currentSceneTransitionName }, t.transitionName),
    ),
  );
  const cur = await attempt(() => state.ws.call('GetCurrentSceneTransition'), 'Transition');
  if (cur && cur.transitionDuration !== undefined && cur.transitionDuration !== null)
    $('transition-duration').value = cur.transitionDuration;
}

// ------------------------------------------------------------ pictures

const inFlight = new Set();
async function screenshot(img, request) {
  const key = img.id;
  if (inFlight.has(key)) return;
  inFlight.add(key);
  try {
    const r = await state.ws.call('GetSourceScreenshot', { imageFormat: 'jpg', imageCompressionQuality: 70, ...request });
    if (r.imageData) img.src = r.imageData;
  } catch {
    // a scene switch can race a screenshot; the next round asks again
  } finally {
    inFlight.delete(key);
  }
}

function refreshPictures() {
  if (!state.ws || document.hidden) return;
  if (state.program) screenshot($('program-img'), { sourceName: state.program, imageWidth: 640 });
  if (state.studio && state.preview) screenshot($('preview-img'), { sourceName: state.preview, imageWidth: 640 });
  if (state.vertical && state.vertical.sceneUuid)
    screenshot($('vertical-img'), { sourceUuid: state.vertical.sceneUuid, imageHeight: 480 });
}

// ------------------------------------------------------------ vertical (preview only)

async function loadVertical() {
  let r;
  try {
    r = await state.ws.vendor('GetProgramScenes');
  } catch {
    r = null; // no CTD plugin: no vertical tile
  }
  const v = r && (r.scenes || []).find((c) => c.canvas === 'vertical');
  state.vertical = v ? { scene: v.scene, sceneUuid: v.sceneUuid } : null;
  renderVertical();
}

function renderVertical() {
  $('vertical-monitor').hidden = !state.vertical;
  $('vertical-name').textContent = state.vertical ? state.vertical.scene : '';
}

// ------------------------------------------------------------ stats and outputs

async function loadStats() {
  if (!state.ws) return;
  let s;
  try {
    s = await state.ws.call('GetStats');
  } catch {
    return;
  }
  const lagged = s.renderSkippedFrames || 0;
  const missed = s.outputSkippedFrames || 0;
  $('stats').replaceChildren(
    ...[
    h('span', {}, `CPU ${(s.cpuUsage || 0).toFixed(1)}%`),
    h('span', {}, `RAM ${Math.round(s.memoryUsage || 0)} MB`),
    h('span', {}, `${(s.activeFps || 0).toFixed(1)} fps`),
    h('span', { class: lagged ? 'bad' : '' }, `render lag ${lagged}`),
    h('span', { class: missed ? 'bad' : '' }, `encode lag ${missed}`),
    state.stream.active ? h('span', { class: state.stream.skipped ? 'bad' : '' }, state.stream.text) : null,
    ].filter(Boolean),
  );
}

function fmtBytes(n) {
  if (!n) return '0 MB';
  return n > 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`;
}

let lastStreamBytes = null;
async function loadOutputs() {
  if (!state.ws) return;
  const [stream, record, replay] = await Promise.all([
    state.ws.call('GetStreamStatus').catch(() => null),
    state.ws.call('GetRecordStatus').catch(() => null),
    state.ws.call('GetReplayBufferStatus').catch(() => null),
  ]);
  if (stream) {
    state.stream.active = stream.outputActive;
    const btn = $('stream-btn');
    btn.classList.toggle('live', stream.outputActive);
    if (stream.outputActive) {
      const kbps = lastStreamBytes !== null ? Math.max(0, ((stream.outputBytes - lastStreamBytes) * 8) / 1000) : 0;
      lastStreamBytes = stream.outputBytes;
      state.stream.skipped = stream.outputSkippedFrames;
      state.stream.text = `${Math.round(kbps)} kb/s · dropped ${stream.outputSkippedFrames}/${stream.outputTotalFrames}`;
      btn.textContent = `Stop streaming ${(stream.outputTimecode || '').split('.')[0]}`;
    } else {
      lastStreamBytes = null;
      btn.textContent = 'Start streaming';
    }
  }
  if (record) {
    state.record = { active: record.outputActive, paused: record.outputPaused };
    const btn = $('record-btn');
    btn.classList.toggle('rec', record.outputActive);
    btn.textContent = record.outputActive
      ? `Stop recording ${(record.outputTimecode || '').split('.')[0]} · ${fmtBytes(record.outputBytes)}`
      : 'Start recording';
    $('pause-btn').hidden = !record.outputActive;
    $('pause-btn').textContent = record.outputPaused ? 'Resume' : 'Pause';
  }
  $('replay-btn').hidden = !(replay && replay.outputActive);
}

async function toggleStream() {
  const stopping = state.stream.active;
  if (stopping && !confirm('Stop streaming?')) return;
  await attempt(() => state.ws.call(stopping ? 'StopStream' : 'StartStream'), stopping ? 'Stop streaming' : 'Start streaming');
  setTimeout(loadOutputs, 300);
}

async function toggleRecord() {
  const stopping = state.record.active;
  await attempt(() => state.ws.call(stopping ? 'StopRecord' : 'StartRecord'), stopping ? 'Stop recording' : 'Start recording');
  setTimeout(loadOutputs, 300);
}

// ------------------------------------------------------------ audio mixer

function mulToDb(mul) {
  return mul > 0 ? 20 * Math.log10(mul) : -Infinity;
}

async function loadMixer() {
  const r = await attempt(() => state.ws.call('GetInputList'), 'Audio');
  if (!r) return;
  const strips = [];
  state.inputs = new Map();
  const results = await Promise.all(
    (r.inputs || []).map(async (input) => {
      try {
        const [vol, mute] = await Promise.all([
          state.ws.call('GetInputVolume', { inputName: input.inputName }),
          state.ws.call('GetInputMute', { inputName: input.inputName }),
        ]);
        return { input, vol, mute };
      } catch {
        return null; // no audio
      }
    }),
  );
  for (const res of results) {
    if (!res) continue;
    const name = res.input.inputName;
    const fill = h('i');
    const db = h('span', { class: 'db' });
    const slider = h('input', {
      type: 'range',
      min: '-60',
      max: '0',
      step: '0.5',
      'aria-label': `${name} volume`,
      oninput: () => {
        const v = Number(slider.value);
        db.textContent = v <= -60 ? '-inf dB' : `${v.toFixed(1)} dB`;
        state.ws.call('SetInputVolume', { inputName: name, inputVolumeDb: v <= -60 ? -100 : v }).catch(() => {});
      },
    });
    const mute = h(
      'button',
      {
        class: 'small mute',
        'aria-label': `Mute ${name}`,
        onclick: () => attempt(() => state.ws.call('ToggleInputMute', { inputName: name }), 'Mute'),
      },
      'Mute',
    );
    const strip = h('div', { class: 'strip', 'data-input': name }, h('span', { class: 'name', title: name }, name),
      h('div', { class: 'meter' }, fill), mute, db, slider, filtersButton(name, 'input'));
    const api = {
      setVolume(v) {
        slider.value = String(Math.max(-60, Math.min(0, v)));
        db.textContent = v <= -60 ? '-inf dB' : `${Number(v).toFixed(1)} dB`;
      },
      setMuted(m) {
        mute.classList.toggle('on', !!m);
        mute.setAttribute('aria-pressed', String(!!m));
        mute.textContent = m ? 'Muted' : 'Mute';
        strip.classList.toggle('muted', !!m);
      },
      setLevel(levels) {
        // the loudest channel's peak, -60 to 0 dB
        let peak = 0;
        for (const ch of levels) peak = Math.max(peak, ch[1] || 0);
        const dbv = mulToDb(peak);
        const pct = Number.isFinite(dbv) ? Math.max(0, Math.min(100, ((dbv + 60) / 60) * 100)) : 0;
        fill.style.width = `${pct}%`;
      },
    };
    api.setVolume(res.vol.inputVolumeDb);
    api.setMuted(res.mute.inputMuted);
    state.inputs.set(name, api);
    strips.push(strip);
  }
  $('mixer').replaceChildren(...(strips.length ? strips : [h('p', { class: 'dim' }, 'No audio sources.')]));
}

// ------------------------------------------------------------ CTD Relay

let relayBusy = false;
let relayEditing = false;
async function loadRelay() {
  if (!state.ws || relayBusy || relayEditing) return;
  let s;
  try {
    s = await state.ws.vendor('GetRelayStatus');
  } catch {
    $('relay').replaceChildren(h('p', { class: 'dim' }, 'This CTD OBS has no CTD Relay connection to manage.'));
    return;
  }
  const box = $('relay');
  const address = h('input', {
    id: 'relay-server',
    value: s.server || '',
    placeholder: 'relay.example:30080',
    'aria-label': "CTD Relay's address",
    onfocus: () => (relayEditing = true),
    onblur: () => setTimeout(() => (relayEditing = false), 200),
  });
  const rows = [
    h('dl', { class: 'kv' }, h('dt', {}, 'State'), h('dd', { id: 'relay-link', class: `state-${s.link}` }, s.link),
      s.message ? [h('dt', {}, 'Note'), h('dd', {}, s.message)] : null),
    h('div', { class: 'row' }, address,
      h('button', {
        class: 'small',
        id: 'relay-save',
        onclick: () => relayCall('SetRelayServer', { server: address.value.trim() }, 'Address saved'),
      }, 'Save')),
  ];
  if (s.pairingPending) {
    rows.push(h('p', {}, 'Approve this code in CTD Relay:'), h('div', { class: 'code', id: 'relay-code' }, s.pairingCode));
    if (s.approveUrl)
      rows.push(h('a', { href: s.approveUrl, target: '_blank', rel: 'noopener noreferrer', id: 'relay-approve' },
        'Open CTD Relay to approve'));
  }
  const buttons = h('div', { class: 'row' });
  if (s.link !== 'connected' || s.pairingPending)
    buttons.append(h('button', { id: 'relay-pair', onclick: () => relayCall('StartRelayPairing', {}, 'Pairing started') },
      s.pairingPending ? 'New code' : 'Pair'));
  if (s.link === 'connected' || s.link === 'error')
    buttons.append(h('button', {
      class: 'small ghost',
      id: 'relay-disconnect',
      onclick: () => confirm('Forget this CTD Relay pairing?') && relayCall('DisconnectRelay', {}, 'Disconnected'),
    }, 'Disconnect'));
  rows.push(buttons);
  if (s.link === 'connected' && (s.profiles || []).length) {
    const select = h('select', {
      id: 'relay-profile',
      disabled: !!s.profileLocked,
      'aria-label': 'Profile',
      onchange: () => relayCall('SetRelayProfile', { profileId: select.value }, 'Profile chosen'),
    }, h('option', { value: '' }, 'Choose a profile…'),
    ...s.profiles.map((p) => h('option', { value: p.id, selected: p.id === s.profileId },
      `${p.name}${p.status ? ` (${p.status})` : ''}`)));
    rows.push(h('label', { class: 'row' }, 'Profile ', select));
  }
  box.replaceChildren(h('div', { class: 'rows' }, rows));
}

async function relayCall(type, data, done) {
  relayBusy = true;
  relayEditing = false;
  try {
    const r = await state.ws.vendor(type, data);
    if (r.ok === false) toast(r.error || `${type} failed`, true);
    else toast(done);
  } catch (err) {
    toast(`${type}: ${err.message}`, true);
  } finally {
    relayBusy = false;
    loadRelay();
  }
}

// ------------------------------------------------------------ feeds and sync

async function loadFeeds() {
  if (!state.ws) return;
  let r;
  try {
    r = await state.ws.vendor('GetFeeds');
  } catch {
    $('feeds').replaceChildren();
    return;
  }
  const feeds = r.feeds || [];
  if (!feeds.length) {
    $('feeds').replaceChildren(h('p', { class: 'dim' }, 'No CTD Live or CTD Relay Feed sources.'));
  } else {
    $('feeds').replaceChildren(
      h('table', {},
        h('thead', {}, h('tr', {}, ...['Source', 'State', 'Picture', 'Decoder', ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, ...feeds.map((f) => h('tr', { 'data-feed': f.sourceName },
          h('td', {}, f.sourceName),
          h('td', { class: `state-${f.state}` }, f.state),
          h('td', {}, f.width ? `${f.width}×${f.height} ${Number(f.fps || 0).toFixed(2)}` : ''),
          h('td', {}, f.decoder || ''),
          h('td', {}, h('button', {
            class: 'small',
            onclick: () => attempt(() => state.ws.vendor('ReconnectFeed', { sourceName: f.sourceName }), 'Reconnect'),
          }, 'Reconnect')))))),
    );
  }
  loadSync();
}

async function loadSync() {
  let r;
  try {
    r = await state.ws.vendor('GetSyncGroups');
  } catch {
    return;
  }
  const groups = r.groups || [];
  $('sync').replaceChildren(...groups.map((g) => {
    const pending = (g.members || []).filter((m) => m.pendingDelayMs !== undefined).length;
    return h('div', { class: 'rows', 'data-group': g.name },
      h('div', { class: 'row' }, h('strong', {}, `Sync group ${g.name}`),
        h('span', { class: 'dim' }, g.autoSync ? 'auto-sync' : g.live ? 'live: changes wait' : ''),
        h('button', {
          class: 'small',
          disabled: !pending,
          onclick: () => attempt(() => state.ws.vendor('SyncGroupNow', { group: g.name }), 'Sync all'),
        }, `Sync all (${pending})`)),
      h('table', {}, h('tbody', {}, ...(g.members || []).map((m) => h('tr', {},
        h('td', {}, m.sourceName, m.reference ? ' (reference)' : ''),
        h('td', { class: `state-${m.state}` }, m.state || ''),
        h('td', {}, m.timecode || ''),
        h('td', {}, `${Math.round(m.delayMs || 0)} ms`),
        h('td', {}, m.kind === 'local'
          ? [h('button', { class: 'small', onclick: () => nudge(m, -1) }, '−'),
            h('span', { class: 'dim' }, ` ${m.nudgeMs || 0} `),
            h('button', { class: 'small', onclick: () => nudge(m, 1) }, '+')]
          : '')))),
      ));
  }));
}

function nudge(member, dir) {
  const step = 1000 / 30; // about a frame; the plugin clamps to ±5000 ms
  const next = Math.round((member.nudgeMs || 0) + dir * step);
  attempt(() => state.ws.vendor('NudgeSyncSource', { sourceName: member.sourceName, nudgeMs: next }), 'Nudge').then(loadSync);
}

// ------------------------------------------------------------ stream settings

async function loadStreamSettings() {
  const r = await attempt(() => state.ws.call('GetStreamServiceSettings'), 'Stream settings');
  if (!r) return;
  const box = $('stream-settings');
  const settings = r.streamServiceSettings || {};
  const custom = r.streamServiceType === 'rtmp_custom' || r.streamServiceType === 'whip_custom';
  const server = h('input', { id: 'stream-server', value: settings.server || '', 'aria-label': 'Server', placeholder: 'rtmp://…' });
  const key = h('input', { id: 'stream-key', type: 'password', value: settings.key || '', 'aria-label': 'Stream key', autocomplete: 'off' });
  const rows = [
    h('dl', { class: 'kv' }, h('dt', {}, 'Service'), h('dd', {}, settings.service || r.streamServiceType || '')),
  ];
  if (custom) {
    rows.push(h('label', { class: 'rows' }, 'Server', server), h('label', { class: 'rows' }, 'Stream key', key),
      h('div', { class: 'row' },
        h('button', {
          class: 'small',
          onclick: () => {
            key.type = key.type === 'password' ? 'text' : 'password';
          },
        }, 'Show key'),
        h('button', {
          id: 'stream-save',
          onclick: async () => {
            if (state.stream.active) return toast('Stop streaming before changing where it goes', true);
            const ok = await attempt(() => state.ws.call('SetStreamServiceSettings', {
              streamServiceType: r.streamServiceType,
              streamServiceSettings: { ...settings, server: server.value.trim(), key: key.value.trim() },
            }), 'Save');
            if (ok) toast('Stream settings saved');
          },
        }, 'Save')));
  } else {
    rows.push(h('p', { class: 'dim' }, 'Set by the service (for CTD Relay, pick the profile in CTD Relay).'),
      h('button', {
        class: 'small',
        onclick: async () => {
          if (state.stream.active) return toast('Stop streaming first', true);
          if (!confirm('Stream to a custom server instead?')) return;
          await attempt(() => state.ws.call('SetStreamServiceSettings', {
            streamServiceType: 'rtmp_custom',
            streamServiceSettings: { server: '', key: '' },
          }), 'Custom server');
          loadStreamSettings();
        },
      }, 'Use a custom server'));
  }
  box.replaceChildren(h('div', { class: 'rows' }, rows));
}

// ------------------------------------------------------------ start

$('signin-form').addEventListener('submit', (e) => {
  e.preventDefault();
  signIn($('password').value);
});
$('signout-btn').addEventListener('click', signOut);
$('stream-btn').addEventListener('click', toggleStream);
$('record-btn').addEventListener('click', toggleRecord);
$('pause-btn').addEventListener('click', () =>
  attempt(() => state.ws.call(state.record.paused ? 'ResumeRecord' : 'PauseRecord'), 'Pause').then(loadOutputs));
$('replay-btn').addEventListener('click', () =>
  attempt(() => state.ws.call('SaveReplayBuffer'), 'Save replay').then((r) => r && toast('Replay saved')));
$('studio-mode').addEventListener('change', (e) =>
  attempt(() => state.ws.call('SetStudioModeEnabled', { studioModeEnabled: e.target.checked }), 'Studio Mode'));
$('transition-btn').addEventListener('click', () =>
  attempt(() => state.ws.call('TriggerStudioModeTransition'), 'Transition'));
$('transition-select').addEventListener('change', (e) =>
  attempt(() => state.ws.call('SetCurrentSceneTransition', { transitionName: e.target.value }), 'Transition'));
$('transition-duration').addEventListener('change', (e) =>
  attempt(() => state.ws.call('SetCurrentSceneTransitionDuration', { transitionDuration: Number(e.target.value) }),
    'Duration'));
document.addEventListener('visibilitychange', () => !document.hidden && refreshPictures());

// config.json (from CTD OBS Web's server under Relay Pro): supervised means no sign-in here
async function start() {
  try {
    const r = await fetch('config.json', { cache: 'no-store' });
    if (r.ok) state.supervised = !!(await r.json()).supervised;
  } catch {
    // the standalone server (Caddy) has no config.json: sign in with the password
  }
  if (state.supervised) {
    $('signin').hidden = true;
    $('signout-btn').hidden = true;
    signIn('');
    return;
  }
  const saved = sessionStorage.getItem(PASSWORD_KEY);
  if (saved !== null) signIn(saved);
}
filtersPanel.mount(document.getElementById('filters-dock'), panelCtx);
start();
