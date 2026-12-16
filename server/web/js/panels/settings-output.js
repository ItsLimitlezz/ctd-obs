// Settings → Output: Simple/Advanced mode, streaming encoder, recording, replay buffer.
// Profile values through Get/SetProfileParameter; the recording folder through Get/SetRecordDirectory; the
// Advanced encoders' own settings (rate control, keyframes, preset, profile) through the CTD plugin's
// GetPropertiesSchema / SetPropertiesSettings ({target: "encoder", outputName}) when it has them, drawn by W6's
// properties form when that is there.

import {
  Form, h, note, group, selectField, textField, numberField, checkField, getParams, setParam, bool, maybeVendor, ctdCall,
} from './settings-kit.js';

const PARAMS = [
  ['Output', 'Mode'],
  ['SimpleOutput', 'VBitrate'], ['SimpleOutput', 'StreamEncoder'], ['SimpleOutput', 'ABitrate'],
  ['SimpleOutput', 'Preset'], ['SimpleOutput', 'UseAdvanced'], ['SimpleOutput', 'x264Settings'],
  ['SimpleOutput', 'RecQuality'], ['SimpleOutput', 'RecFormat2'], ['SimpleOutput', 'RecEncoder'],
  ['SimpleOutput', 'RecRB'], ['SimpleOutput', 'RecRBTime'],
  ['AdvOut', 'Encoder'], ['AdvOut', 'TrackIndex'], ['AdvOut', 'ApplyServiceSettings'],
  ['AdvOut', 'RecType'], ['AdvOut', 'RecFormat2'], ['AdvOut', 'RecEncoder'], ['AdvOut', 'RecTracks'],
  ['AdvOut', 'RecRB'], ['AdvOut', 'RecRBTime'], ['AdvOut', 'RecRBSize'],
];

// OBS's Simple-mode encoder names; GPU ones only when the server has the GPU (CTD plugin's GetEncoderList)
const SIMPLE_ENCODERS = [
  ['x264', 'Software (x264)', 'obs_x264'],
  ['x264_lowcpu', 'Software (x264 low CPU usage preset, increases file size)', 'obs_x264'],
  ['nvenc', 'Hardware (NVENC, H.264)', 'jim_nvenc'],
  ['nvenc_hevc', 'Hardware (NVENC, HEVC)', 'jim_hevc_nvenc'],
  ['nvenc_av1', 'Hardware (NVENC, AV1)', 'jim_av1_nvenc'],
  ['qsv', 'Hardware (QSV, H.264)', 'obs_qsv11'],
  ['amd', 'Hardware (AMD, H.264)', 'h264_texture_amf'],
  ['svt_av1', 'Software (SVT-AV1)', 'ffmpeg_svt_av1'],
  ['aom_av1', 'Software (AOM AV1)', 'ffmpeg_aom_av1'],
];
const X264_PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow', 'placebo'];
const FORMATS = [
  ['mkv', 'Matroska Video (.mkv)'], ['hybrid_mp4', 'Hybrid MP4 (.mp4)'], ['mp4', 'MPEG-4 (.mp4)'],
  ['fragmented_mp4', 'Fragmented MP4 (.mp4)'], ['mov', 'QuickTime (.mov)'], ['fragmented_mov', 'Fragmented MOV (.mov)'],
  ['flv', 'Flash Video (.flv)'], ['mpegts', 'MPEG-TS (.ts)'], ['hls', 'HLS (.m3u8 + .ts)'],
];
const QUALITY = [
  ['Stream', 'Same as stream'],
  ['Small', 'High Quality, Medium File Size'],
  ['HQ', 'Indistinguishable Quality, Large File Size'],
  ['Lossless', 'Lossless Quality, Tremendously Large File Size'],
];
const AUDIO_BITRATES = [64, 96, 128, 160, 192, 224, 256, 288, 320].map((b) => [String(b), `${b} kbps`]);

export async function buildOutput(ctx, env) {
  const obs = ctx.obs;
  const [p, dir, encoders, streamEnc, recordEnc] = await Promise.all([
    getParams(obs, PARAMS),
    obs.call('GetRecordDirectory').then((r) => r.recordDirectory || '', () => null),
    maybeVendor(obs, 'GetKinds', { target: 'encoder' }).catch(() => null),
    encoderSchema(obs, 'adv_stream'),
    encoderSchema(obs, 'adv_file_output'),
  ]);
  const videoEncoders = encoders && encoders.ok !== false && Array.isArray(encoders.kinds)
    ? encoders.kinds.filter((e) => e.type !== 'audio').map((e) => ({ id: e.kind, name: e.displayName }))
    : null;
  const hasEncoder = (id) => !videoEncoders || videoEncoders.some((e) => e.id === id);
  const capsAnswer = videoEncoders ? await maybeVendor(obs, 'GetCapabilities').catch(() => null) : null;
  ctx = { ...ctx, webRequests: !!videoEncoders, hooks: (capsAnswer && capsAnswer.ok !== false && capsAnswer.hooks) || {} };

  const form = new Form(env.onChange);
  const body = h('div', { class: 'w4-section-body' });
  const mode = selectField(form, {
    key: 'Output/Mode', label: 'Output mode', value: p['Output/Mode'] || 'Simple', testid: 'output-mode',
    options: [['Simple', 'Simple'], ['Advanced', 'Advanced']],
    help: 'Simple picks good encoder settings from a few choices. Advanced shows every encoder setting and lets the recording use its own encoder.',
  });
  const simple = () => mode.get() === 'Simple';
  const adv = () => mode.get() === 'Advanced';
  body.append(mode.el);

  // ---------------------------------------------------------------- Simple
  const simpleEncoders = SIMPLE_ENCODERS.filter(([, , id], i) => i < 2 || (videoEncoders && hasEncoder(id))).map(([v, l]) => [v, l]);
  const sEnc = selectField(form, {
    key: 'SimpleOutput/StreamEncoder', label: 'Video encoder', value: p['SimpleOutput/StreamEncoder'] || 'x264', show: simple,
    options: simpleEncoders, testid: 'simple-encoder',
    help: videoEncoders ? null : 'Hardware encoders are listed only when the server has a GPU passed in.',
  });
  const isX264 = () => simple() && sEnc.get().startsWith('x264');
  const sBitrate = numberField(form, {
    key: 'SimpleOutput/VBitrate', label: 'Video bitrate', value: p['SimpleOutput/VBitrate'] ?? 2500, min: 200, max: 1000000,
    unit: 'kbps', show: simple, testid: 'simple-vbitrate',
    help: 'How much picture data is sent each second. 6000 kbps suits 1080p30 on most platforms; check your upload speed.',
  });
  const sAudio = selectField(form, {
    key: 'SimpleOutput/ABitrate', label: 'Audio bitrate', value: p['SimpleOutput/ABitrate'] ?? '160', options: AUDIO_BITRATES,
    show: simple, testid: 'simple-abitrate',
  });
  const sPreset = selectField(form, {
    key: 'SimpleOutput/Preset', label: 'Encoder preset', value: p['SimpleOutput/Preset'] || 'veryfast',
    options: X264_PRESETS.map((x) => [x, x]), show: isX264, testid: 'simple-preset',
    help: 'Slower presets give a better picture at the same bitrate but use more CPU. veryfast is the usual choice on a server.',
  });
  const sUseAdv = checkField(form, {
    key: 'SimpleOutput/UseAdvanced', label: 'Enable advanced encoder settings', value: bool(p['SimpleOutput/UseAdvanced']),
    show: isX264, testid: 'simple-useadv',
  });
  const sX264 = textField(form, {
    key: 'SimpleOutput/x264Settings', label: 'Custom encoder settings', value: p['SimpleOutput/x264Settings'] || '',
    show: () => isX264() && sUseAdv.get(), placeholder: 'keyint=60 bframes=2', testid: 'simple-x264opts',
    help: 'x264 options separated by spaces, as in OBS. Leave empty if you are not sure.',
    validate: (v) => (/[;&|`$]/.test(v) ? 'Use only option=value pairs separated by spaces.' : ''),
  });
  const simpleStream = group('Streaming', sEnc.el, sBitrate.el, sAudio.el, sPreset.el, sUseAdv.el, sX264.el);
  body.append(simpleStream);

  // ---------------------------------------------------------------- Advanced: streaming
  const advEncoderOptions = videoEncoders
    ? videoEncoders.map((e) => [e.id, e.name || e.id])
    : [['obs_x264', 'x264']];
  const aEnc = selectField(form, {
    key: 'AdvOut/Encoder', label: 'Video encoder', value: p['AdvOut/Encoder'] || 'obs_x264', options: advEncoderOptions,
    show: adv, testid: 'adv-encoder',
  });
  const aTrack = selectField(form, {
    key: 'AdvOut/TrackIndex', label: 'Audio track', value: p['AdvOut/TrackIndex'] || '1',
    options: [1, 2, 3, 4, 5, 6].map((n) => [String(n), `Track ${n}`]), show: adv, testid: 'adv-track',
    help: 'Which of the six mixer tracks the stream carries.',
  });
  const aEnforce = checkField(form, {
    key: 'AdvOut/ApplyServiceSettings', label: 'Enforce streaming service encoder settings',
    value: p['AdvOut/ApplyServiceSettings'] === null ? true : bool(p['AdvOut/ApplyServiceSettings']), show: adv, testid: 'adv-enforce',
    help: 'Keeps bitrate and keyframes inside what the streaming service allows.',
  });
  const streamEncForm = await encoderFields(ctx, form, 'adv_stream', streamEnc, () => adv() && aEnc.get() === aEnc.initial);
  const advStream = group('Streaming', aEnc.el, aTrack.el, aEnforce.el, streamEncForm.el);
  body.append(advStream);

  // ---------------------------------------------------------------- Recording (both modes)
  const path = textField(form, {
    key: 'recordDirectory', label: 'Recording path', value: dir ?? '', testid: 'rec-path', show: () => dir !== null,
    help: 'A folder on the server. In the server image, /recordings is the volume you mounted for recordings.',
    validate: (v) => (!v.trim() ? 'Type a folder for recordings.' : !v.trim().startsWith('/') ? 'Use a full path on the server, starting with /.' : ''),
  });
  const sQuality = selectField(form, {
    key: 'SimpleOutput/RecQuality', label: 'Recording quality', value: p['SimpleOutput/RecQuality'] || 'Stream',
    options: QUALITY, show: simple, testid: 'rec-quality',
    help: '"Same as stream" uses no extra CPU. The others encode a second, better copy for the file.',
  });
  const sFormat = selectField(form, {
    key: 'SimpleOutput/RecFormat2', label: 'Recording format', value: p['SimpleOutput/RecFormat2'] || 'mkv', options: FORMATS,
    show: simple, testid: 'rec-format', help: FORMAT_HELP,
  });
  const sRecEnc = selectField(form, {
    key: 'SimpleOutput/RecEncoder', label: 'Recording encoder', value: p['SimpleOutput/RecEncoder'] || 'x264',
    options: simpleEncoders, show: () => simple() && !['Stream', 'Lossless'].includes(sQuality.get()), testid: 'rec-encoder',
  });
  const aFormat = selectField(form, {
    key: 'AdvOut/RecFormat2', label: 'Recording format', value: p['AdvOut/RecFormat2'] || 'mkv', options: FORMATS,
    show: adv, testid: 'adv-rec-format', help: FORMAT_HELP,
  });
  const aRecEnc = selectField(form, {
    key: 'AdvOut/RecEncoder', label: 'Recording encoder', value: p['AdvOut/RecEncoder'] || 'none',
    options: [['none', '(Use stream encoder)'], ...advEncoderOptions], show: adv, testid: 'adv-rec-encoder',
  });
  const tracks = Number(p['AdvOut/RecTracks'] ?? 1) || 1;
  const trackBoxes = [1, 2, 3, 4, 5, 6].map((n) => checkField(form, {
    key: `rectrack${n}`, label: `Track ${n}`, value: !!(tracks & (1 << (n - 1))), show: adv, testid: `adv-rectrack-${n}`,
  }));
  const tracksErr = h('p', { class: 'w4-error', role: 'alert' });
  trackBoxes[0].validate = () => (adv() && !trackBoxes.some((t) => t.get()) ? 'Pick at least one audio track to record.' : '');
  trackBoxes[0].setError = (e) => (tracksErr.textContent = e);
  const tracksRow = h('div', { class: 'w4-field' }, h('span', { class: 'w4-label' }, 'Audio tracks'),
    h('div', { class: 'w4-tracks' }, trackBoxes.map((t) => t.el)), tracksErr);
  const recordEncForm = await encoderFields(ctx, form, 'adv_file_output', recordEnc,
    () => adv() && aRecEnc.get() !== 'none' && aRecEnc.get() === aRecEnc.initial);
  const recType = p['AdvOut/RecType'] && p['AdvOut/RecType'] !== 'Standard'
    ? note('This profile records with "Custom Output (FFmpeg)". Its settings aren\'t on the page yet; switch the type in a later update or keep using it as set.', 'warn')
    : null;
  const recGroup = group('Recording', path.el, sQuality.el, sFormat.el, sRecEnc.el, aFormat.el, aRecEnc.el, recType,
    tracksRow, recordEncForm.el);
  body.append(recGroup);
  const syncTracks = () => (tracksRow.hidden = !adv());

  // ---------------------------------------------------------------- Replay buffer
  const sRB = checkField(form, {
    key: 'SimpleOutput/RecRB', label: 'Enable replay buffer', value: bool(p['SimpleOutput/RecRB']), show: simple, testid: 'rb-enable',
    help: 'Keeps the last few seconds in memory so "Save replay" can write them to a file.',
  });
  const sRBTime = numberField(form, {
    key: 'SimpleOutput/RecRBTime', label: 'Maximum replay time', value: p['SimpleOutput/RecRBTime'] ?? 20, min: 1, max: 21600,
    unit: 's', show: () => simple() && sRB.get(), testid: 'rb-time',
  });
  const aRB = checkField(form, {
    key: 'AdvOut/RecRB', label: 'Enable replay buffer', value: bool(p['AdvOut/RecRB']), show: adv, testid: 'adv-rb-enable',
    help: 'Keeps the last few seconds in memory so "Save replay" can write them to a file.',
  });
  const aRBTime = numberField(form, {
    key: 'AdvOut/RecRBTime', label: 'Maximum replay time', value: p['AdvOut/RecRBTime'] ?? 20, min: 1, max: 21600, unit: 's',
    show: () => adv() && aRB.get(), testid: 'adv-rb-time',
  });
  const aRBSize = numberField(form, {
    key: 'AdvOut/RecRBSize', label: 'Maximum memory', value: p['AdvOut/RecRBSize'] ?? 512, min: 1, max: 32768, unit: 'MB',
    show: () => adv() && aRB.get(), testid: 'adv-rb-size', help: 'The buffer stops growing at whichever limit it reaches first.',
  });
  body.append(group('Replay buffer', sRB.el, sRBTime.el, aRB.el, aRBTime.el, aRBSize.el));

  const encChanged = note('Apply to load the new encoder\'s own settings (rate control, keyframes, preset).', 'info');
  advStream.append(encChanged);
  const prevRefresh = form.refresh.bind(form);
  form.refresh = () => {
    syncTracks();
    advStream.hidden = !adv();
    simpleStream.hidden = !simple();
    encChanged.hidden = !(adv() && aEnc.get() !== aEnc.initial);
    prevRefresh();
  };
  form.refresh();

  async function apply() {
    const changed = form.changed().map((f) => f.key);
    for (const key of changed) {
      if (!key.includes('/')) continue;
      const f = form.byKey(key);
      const v = f.get();
      await setParam(obs, key, typeof v === 'boolean' ? (v ? 'true' : 'false') : v);
    }
    if (changed.some((k) => k.startsWith('rectrack'))) {
      const mask = trackBoxes.reduce((m, t, i) => (t.get() ? m | (1 << i) : m), 0);
      await setParam(obs, 'AdvOut/RecTracks', String(mask));
    }
    // a Simple <-> Advanced switch takes effect when OBS rebuilds its outputs (a CTD OBS hook, where it has one)
    if (changed.includes('Output/Mode') && ctx.hooks && ctx.hooks.resetOutputs) await ctdCall(obs, 'ResetOutputs');
    if (changed.includes('recordDirectory')) await obs.call('SetRecordDirectory', { recordDirectory: path.get().trim() });
    await streamEncForm.apply(obs);
    await recordEncForm.apply(obs);
  }

  return {
    form, el: body, apply, lockWhile: (live) => live.any,
    unmount: () => [streamEncForm, recordEncForm].forEach((f) => f.destroy?.()),
  };
}

const FORMAT_HELP = 'MKV and Hybrid MP4 survive a crash or power cut; plain MP4 and MOV can be lost if recording is cut off.';

// ------------------------------------------------------------------ an encoder's own settings

// the encoder of OBS's Advanced-mode stream (adv_stream) or recording (adv_file_output); null when the plugin can't say
async function encoderSchema(obs, outputName) {
  const r = await maybeVendor(obs, 'GetPropertiesSchema', { target: 'encoder', outputName }).catch(() => null);
  return r && r.ok !== false && Array.isArray(r.properties) ? r : null;
}

// The current stream or record encoder's settings (rate control, bitrate, keyframes, preset, profile…), from the
// plugin's schema. Drawn by W6's properties form when it is there (it sends changes as they are made, and Cancel
// reverts them), else by plain fields for the schema's simple properties, sent on Apply. Hidden with a plain note
// when the plugin can't read them, and while another encoder is picked but not applied.
async function encoderFields(ctx, form, outputName, schema, visible) {
  const el = h('div', { class: 'w4-encoder', 'data-encoder': outputName });
  const target = { target: 'encoder', outputName };
  if (!schema) {
    const n = note(ctx.webRequests
      ? ctx.hooks.resetOutputs
        ? 'The encoder\'s own settings (rate control, keyframes, preset) show here once Advanced mode is applied.'
        : 'The encoder\'s own settings (rate control, keyframes, preset) show here once CTD OBS runs in Advanced mode: apply, then restart the server if they don\'t appear.'
      : 'Rate control, keyframe interval, preset and profile for this encoder need a CTD OBS update; until then they stay as set.', 'info');
    el.append(n);
    form.add({ key: `${outputName}-note`, el: n, initial: 0, get: () => 0, set() {}, show: visible });
    return { el, apply: async () => {} };
  }

  // W6's form through the shell (ctx.ui.mountPropertiesForm), or its module directly
  if (ctx.ui && typeof ctx.ui.mountPropertiesForm === 'function') {
    const ctl = await ctx.ui.mountPropertiesForm(el, ctx, target);
    if (ctl) {
      form.add({
        key: `${outputName}-pf`, el, initial: false, get: () => !!ctl.dirty, set: (v) => { if (!v && ctl.dirty) ctl.revert?.(); },
        show: visible, lock: (on) => el.toggleAttribute('inert', on),
      });
      return { el, apply: async () => { await ctl.settle?.(); }, destroy: () => ctl.destroy?.() };
    }
  }
  let pf = null;
  try {
    pf = await import('../ui/properties-form.js');
  } catch {
    pf = null;
  }
  if (pf && typeof pf.createPropertiesForm === 'function') {
    const ctl = pf.createPropertiesForm(ctx.obs, target, { t: ctx.t, onChange: () => form.refresh(), onError: (err) => el.dispatchEvent(new CustomEvent('w4-error', { detail: err, bubbles: true })) });
    el.append(ctl.el);
    await ctl.load?.();
    // it applies as you go; Cancel puts the opening settings back
    form.add({
      key: `${outputName}-pf`, el, initial: false, get: () => !!ctl.dirty, set: (v) => { if (!v && ctl.dirty) ctl.revert?.(); },
      show: visible, lock: (on) => el.toggleAttribute('inert', on),
    });
    return { el, apply: async () => { await ctl.settle?.(); }, destroy: () => ctl.destroy?.() };
  }

  // plain fields for the simple property types
  const fields = [];
  const values = { ...(schema.defaults || {}), ...(schema.settings || {}) };
  for (const p of flatten(schema.properties)) {
    if (!p.visible || !['bool', 'int', 'float', 'list', 'text'].includes(p.type) || (p.type === 'text' && p.textType !== 'default')) continue;
    if (p.type === 'list' && p.listType === 'radio') continue;
    const key = `${outputName}.${p.name}`;
    const label = p.description || p.name;
    const help = p.longDescription || null;
    const testid = `${outputName}-${p.name}`;
    let f;
    if (p.type === 'bool') f = checkField(form, { key, label, help, value: !!values[p.name], show: visible, testid, lockedBy: () => !p.enabled });
    else if (p.type === 'int' || p.type === 'float') {
      f = numberField(form, {
        key, label, help, value: values[p.name] ?? '', min: p.min, max: p.max, step: p.type === 'int' ? 1 : p.step || 'any',
        unit: (p.suffix || '').trim() || undefined, show: visible, testid, lockedBy: () => !p.enabled,
      });
    } else if (p.type === 'list') {
      f = selectField(form, {
        key, label, help, value: values[p.name] ?? '', options: (p.items || []).filter((i) => i.enabled !== false).map((i) => [i.value, i.name]),
        show: visible, testid, lockedBy: () => !p.enabled,
      });
    } else f = textField(form, { key, label, help, value: values[p.name] ?? '', show: visible, testid, lockedBy: () => !p.enabled });
    f.prop = p;
    fields.push(f);
    el.append(f.el);
  }
  return {
    el,
    async apply(obs) {
      const changed = fields.filter((f) => JSON.stringify(f.get()) !== JSON.stringify(f.initial));
      if (!changed.length) return;
      const settings = {};
      for (const f of changed) {
        const v = f.get();
        const p = f.prop;
        settings[p.name] = p.type === 'int' || p.type === 'float' || (p.type === 'list' && (p.format === 'int' || p.format === 'float'))
          ? Number(v) : p.type === 'list' && p.format === 'bool' ? v === 'true' : v;
      }
      await ctdCall(obs, 'SetPropertiesSettings', { ...target, settings });
    },
  };
}

function flatten(props) {
  return (props || []).flatMap((p) => (p.type === 'group' ? flatten(p.properties) : [p]));
}
