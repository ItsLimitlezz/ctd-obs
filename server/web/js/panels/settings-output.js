// Settings → Output: Simple/Advanced mode, streaming encoder, recording, replay buffer.
// Profile values through Get/SetProfileParameter; the recording folder through Get/SetRecordDirectory; the
// Advanced encoders' own settings (rate control, keyframes, preset, profile) through the CTD plugin's
// GetOutputEncoderSettings / SetOutputEncoderSettings when it has them.

import {
  Form, h, note, group, selectField, textField, numberField, checkField, getParams, setParam, bool, maybeVendor,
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
    maybeVendor(obs, 'GetEncoderList').catch(() => null),
    maybeVendor(obs, 'GetOutputEncoderSettings', { output: 'stream' }).catch(() => null),
    maybeVendor(obs, 'GetOutputEncoderSettings', { output: 'record' }).catch(() => null),
  ]);
  const videoEncoders = encoders && Array.isArray(encoders.encoders) ? encoders.encoders.filter((e) => e.type !== 'audio') : null;
  const hasEncoder = (id) => !videoEncoders || videoEncoders.some((e) => e.id === id);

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
  const streamEncForm = encoderFields(form, 'stream', streamEnc, () => adv() && aEnc.get() === aEnc.initial);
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
  const recordEncForm = encoderFields(form, 'record', recordEnc,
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
    if (changed.includes('recordDirectory')) await obs.call('SetRecordDirectory', { recordDirectory: path.get().trim() });
    await streamEncForm.apply(obs);
    await recordEncForm.apply(obs);
  }

  return { form, el: body, apply, lockWhile: (live) => live.any };
}

const FORMAT_HELP = 'MKV and Hybrid MP4 survive a crash or power cut; plain MP4 and MOV can be lost if recording is cut off.';

// ------------------------------------------------------------------ an encoder's own settings

const X264_RC = [['CBR', 'CBR'], ['ABR', 'ABR'], ['VBR', 'VBR'], ['CRF', 'CRF']];
const X264_PROFILES = [['', '(None)'], ['baseline', 'baseline'], ['main', 'main'], ['high', 'high']];
const X264_TUNES = ['', 'film', 'animation', 'grain', 'stillimage', 'psnr', 'ssim', 'fastdecode', 'zerolatency']
  .map((t) => [t, t || '(None)']);

// Fields for the current stream or record encoder's settings. Hidden (with a plain note) when the CTD plugin can't
// read them yet, and while another encoder is picked but not applied.
function encoderFields(form, output, data, visible) {
  const el = h('div', { class: 'w4-encoder' });
  if (!data || !data.encoderId) {
    const n = note('Rate control, keyframe interval, preset and profile for this encoder need a CTD OBS update; until then they stay as set.', 'info');
    el.append(n);
    form.add({ key: `${output}-enc-note`, el: n, initial: 0, get: () => 0, set() {}, show: visible });
    return { el, apply: async () => {} };
  }
  const s = data.settings || {};
  const id = data.encoderId;
  const x264 = id === 'obs_x264';
  const prefix = `${output}.`;
  const fields = [];
  const add = (f) => {
    fields.push(f);
    el.append(f.el);
    return f;
  };
  const rcOptions = x264 ? X264_RC : uniq([s.rate_control || 'CBR', 'CBR', 'VBR', 'CQP']).map((r) => [r, r]);
  const rc = add(selectField(form, {
    key: `${prefix}rate_control`, label: 'Rate control', value: s.rate_control || 'CBR', options: rcOptions, show: visible,
    testid: `${output}-rc`, help: 'CBR keeps the bitrate steady, which is what streaming platforms want. CRF/CQP keep quality steady instead (for recordings).',
  }));
  const usesBitrate = () => !['CRF', 'CQP', 'ICQ', 'lossless'].includes(rc.get());
  add(numberField(form, {
    key: `${prefix}bitrate`, label: 'Bitrate', value: s.bitrate ?? 2500, min: 50, max: 1000000, unit: 'kbps',
    show: () => visible() && usesBitrate(), testid: `${output}-bitrate`,
  }));
  add(numberField(form, {
    key: `${prefix}${x264 ? 'crf' : 'cqp'}`, label: x264 ? 'CRF' : 'CQ level', value: s.crf ?? s.cqp ?? 23, min: 0, max: 51,
    show: () => visible() && !usesBitrate(), testid: `${output}-crf`, help: 'Lower is better quality and bigger files. 18–23 is a good range.',
  }));
  add(numberField(form, {
    key: `${prefix}keyint_sec`, label: 'Keyframe interval', value: s.keyint_sec ?? 0, min: 0, max: 20, unit: 's', show: visible,
    testid: `${output}-keyint`, help: '0 picks it automatically. Most platforms ask for 2 seconds.',
  }));
  add(x264
    ? selectField(form, { key: `${prefix}preset`, label: 'CPU usage preset', value: s.preset || 'veryfast', options: X264_PRESETS.map((x) => [x, x]), show: visible, testid: `${output}-preset` })
    : textField(form, { key: `${prefix}preset`, label: 'Preset', value: s.preset ?? s.preset2 ?? '', show: visible, testid: `${output}-preset` }));
  add(x264
    ? selectField(form, { key: `${prefix}profile`, label: 'Profile', value: s.profile ?? '', options: X264_PROFILES, show: visible, testid: `${output}-profile` })
    : textField(form, { key: `${prefix}profile`, label: 'Profile', value: s.profile ?? '', show: visible, testid: `${output}-profile` }));
  if (x264) add(selectField(form, { key: `${prefix}tune`, label: 'Tune', value: s.tune ?? '', options: X264_TUNES, show: visible, testid: `${output}-tune` }));

  return {
    el,
    async apply(obs) {
      const changed = fields.filter((f) => JSON.stringify(f.get()) !== JSON.stringify(f.initial));
      if (!changed.length) return;
      const next = { ...s };
      for (const f of fields) {
        const k = f.key.slice(prefix.length);
        const v = f.get();
        next[k] = f.el.querySelector('input[type=number]') ? Number(v) : v;
      }
      await obs.vendor('SetOutputEncoderSettings', { output, encoderId: id, settings: next });
    },
  };
}

const uniq = (a) => [...new Set(a)];
