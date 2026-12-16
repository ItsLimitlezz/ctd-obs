// Settings → General, Audio and Hotkeys.
// General: the theme (fixed: CTD Night), the page's own confirmations, Studio Mode behaviour.
// The page's preferences live in this browser (localStorage 'ctd-obs-web.prefs'); other panels read them with
// getPrefs() and hear changes as a window 'ctd:prefs' event. OBS's own global settings (user.ini) are reachable only
// through the CTD plugin's GetGlobalConfig/SetGlobalConfig; without them those rows are not shown.

import { Form, h, note, group, selectField, checkField, getParams, setParam, maybeVendor } from './settings-kit.js';

const PREFS_KEY = 'ctd-obs-web.prefs';
const DEFAULT_PREFS = { confirmStartStream: true, confirmStopStream: true, confirmStopRecord: true, studioDoubleClick: false };

export function getPrefs() {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'), confirmStopStream: true };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

function savePrefs(prefs) {
  const next = { ...getPrefs(), ...prefs, confirmStopStream: true };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // private window: the choice lasts for this page only
  }
  window.dispatchEvent(new CustomEvent('ctd:prefs', { detail: next }));
}

const GLOBAL = [
  ['BasicWindow', 'SwapScenesMode', true],
  ['BasicWindow', 'SceneDuplicationMode', true],
  ['BasicWindow', 'EditPropertiesMode', false],
];

export async function buildGeneral(ctx, env) {
  const obs = ctx.obs;
  const prefs = getPrefs();
  const globals = await maybeVendor(obs, 'GetGlobalConfig', { items: GLOBAL.map(([section, name]) => ({ section, name })) }).catch(() => null);
  const form = new Form(env.onChange);
  const body = h('div', { class: 'w4-section-body' });

  body.append(group('Theme',
    h('div', { class: 'w4-field' }, h('span', { class: 'w4-label' }, 'Theme'), h('p', { class: 'w4-readonly', 'data-key': 'theme' }, 'CTD Night')),
    note('CTD OBS Web always uses the CTD Night look.', 'info')));

  const start = checkField(form, {
    key: 'confirmStartStream', label: 'Ask before starting a stream', value: prefs.confirmStartStream, testid: 'pref-start',
  });
  const stop = checkField(form, {
    key: 'confirmStopStream', label: 'Ask before stopping a stream', value: true, testid: 'pref-stop', lockedBy: () => true,
    help: 'Always on: stopping a live show takes a second tap, so nobody cuts it by accident.',
  });
  const stopRec = checkField(form, {
    key: 'confirmStopRecord', label: 'Ask before stopping a recording', value: prefs.confirmStopRecord, testid: 'pref-stoprec',
  });
  body.append(group('Output', start.el, stop.el, stopRec.el));

  const dbl = checkField(form, {
    key: 'studioDoubleClick', label: 'Transition when a scene is double-clicked', value: prefs.studioDoubleClick, testid: 'pref-dblclick',
    help: 'In Studio Mode, a double-click (or double-tap) on a scene sends it straight to program.',
  });
  const studio = group('Studio Mode', dbl.el);
  const globalFields = [];
  if (globals && globals.values) {
    const val = (s, n, d) => {
      const v = globals.values.find((x) => x.section === s && x.name === n);
      return v && v.value !== null && v.value !== undefined ? v.value === true || v.value === 'true' : d;
    };
    const labels = {
      SwapScenesMode: ['Swap preview/program scenes after transitioning', 'After a transition, the old program scene goes back to preview.'],
      SceneDuplicationMode: ['Duplicate scene', 'Preview edits a copy of the scene, so changes don\'t show on program until the transition.'],
      EditPropertiesMode: ['Allow editing of duplicated sources', 'Changes to a source\'s properties show on program straight away.'],
    };
    for (const [section, name, d] of GLOBAL) {
      const f = checkField(form, { key: `global:${section}/${name}`, label: labels[name][0], help: labels[name][1], value: val(section, name, d), testid: `global-${name}` });
      globalFields.push(f);
      studio.append(f.el);
    }
  } else {
    studio.append(note('OBS\'s other Studio Mode options (swap scenes, duplicate scene) need a CTD OBS update to change from here; they stay as set.', 'info'));
  }
  body.append(studio);
  form.refresh();

  async function apply() {
    savePrefs({ confirmStartStream: start.get(), confirmStopRecord: stopRec.get(), studioDoubleClick: dbl.get() });
    const changedGlobals = globalFields.filter((f) => f.get() !== f.initial);
    if (changedGlobals.length) {
      await obs.vendor('SetGlobalConfig', {
        items: changedGlobals.map((f) => {
          const [section, name] = f.key.slice(7).split('/');
          return { section, name, value: f.get() };
        }),
      });
    }
  }
  return { form, el: body, apply, lockWhile: () => false };
}

// ------------------------------------------------------------------ Audio

// W3's Audio settings component (js/panels/advanced-audio.js: mountAudioSettings(el, ctx) -> { destroy }) when it is
// there. It saves each change as it is made (sample rate and channels apply at the next start), so it never holds
// unapplied changes here. Without it: the same two profile values behind Apply.
export async function buildAudio(ctx, env) {
  const body = h('div', { class: 'w4-section-body' });
  let mod = null;
  try {
    mod = await import('./advanced-audio.js');
  } catch {
    mod = null;
  }
  if (mod && typeof mod.mountAudioSettings === 'function') {
    const inner = mod.mountAudioSettings(body, ctx) || {};
    const form = new Form(env.onChange);
    return { form, el: body, apply: async () => {}, unmount: () => inner.destroy?.(), lockWhile: () => false };
  }

  // until then: the profile's sample rate and channels, which take effect when CTD OBS restarts
  const obs = ctx.obs;
  const p = await getParams(obs, [['Audio', 'SampleRate'], ['Audio', 'ChannelSetup']]);
  const form = new Form(env.onChange);
  const rate = selectField(form, {
    key: 'Audio/SampleRate', label: 'Sample rate', value: p['Audio/SampleRate'] || '48000', testid: 'audio-rate',
    options: [['44100', '44.1 kHz'], ['48000', '48 kHz']], help: '48 kHz matches video and most cameras.',
  });
  const channels = selectField(form, {
    key: 'Audio/ChannelSetup', label: 'Channels', value: p['Audio/ChannelSetup'] || 'Stereo', testid: 'audio-channels',
    options: [['Mono', 'Mono'], ['Stereo', 'Stereo'], ['2.1', '2.1'], ['4.0', '4.0'], ['4.1', '4.1'], ['5.1', '5.1'], ['7.1', '7.1']],
  });
  body.append(rate.el, channels.el,
    note('These take effect the next time CTD OBS starts (restart the server). Volumes, tracks and monitoring are in the Audio Mixer.', 'info'),
    note('A server has no speakers or desktop audio, so OBS\'s global audio devices aren\'t here.', 'info'));
  form.refresh();
  async function apply() {
    for (const f of form.changed()) await setParam(obs, f.key, f.get());
  }
  return { form, el: body, apply, lockWhile: (live) => live.any };
}

// ------------------------------------------------------------------ Hotkeys

export async function buildHotkeys(ctx, env) {
  const form = new Form(env.onChange);
  const body = h('div', { class: 'w4-section-body' },
    note('Not on a server: OBS hotkeys are keys pressed on the OBS computer, and a server has no keyboard.', 'info'),
    h('p', { class: 'w4-help' }, 'This page has its own keyboard shortcuts: press ', h('kbd', {}, '?'), ' anywhere to see them.'));
  return { form, el: body, apply: async () => {}, lockWhile: () => false };
}
