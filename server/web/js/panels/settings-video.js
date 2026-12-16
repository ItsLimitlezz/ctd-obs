// Settings → Video (Get/SetVideoSettings, plus Video/ScaleType) and Settings → Advanced (colour, recording file
// names, stream delay, auto-reconnect). OBS refuses video changes while an output is active, so both lock while live.

import { Form, h, note, group, selectField, textField, numberField, checkField, getParams, setParam, bool } from './settings-kit.js';

const RESOLUTIONS = ['3840x2160', '2560x1440', '1920x1080', '1600x900', '1280x720', '1080x1920', '720x1280', '854x480', '640x360'];
const FPS = [
  ['10/1', '10'], ['20/1', '20'], ['24000/1001', '23.976'], ['24/1', '24'], ['25/1', '25 PAL'], ['30000/1001', '29.97'],
  ['30/1', '30'], ['48/1', '48'], ['50/1', '50 PAL'], ['60000/1001', '59.94'], ['60/1', '60'],
];
const SCALE = [
  ['bilinear', 'Bilinear (fastest, blurry when scaling)'], ['area', 'Area'],
  ['bicubic', 'Bicubic (sharpened scaling, 16 samples)'], ['lanczos', 'Lanczos (sharpened scaling, 36 samples)'],
];

function resError(v) {
  const m = /^\s*(\d+)\s*[x×]\s*(\d+)\s*$/i.exec(v);
  if (!m) return 'Type a resolution like 1920x1080.';
  const [w, hh] = [Number(m[1]), Number(m[2])];
  if (w < 8 || hh < 8 || w > 4096 || hh > 4096) return 'Width and height go from 8 to 4096.';
  if (w % 2 || hh % 2) return 'Use even numbers for width and height.';
  return '';
}
const parseRes = (v) => v.toLowerCase().replace('×', 'x').split('x').map((n) => Number(n.trim()));

export async function buildVideo(ctx, env) {
  const obs = ctx.obs;
  const [v, p] = await Promise.all([obs.call('GetVideoSettings'), getParams(obs, [['Video', 'ScaleType']])]);
  const form = new Form(env.onChange);
  const body = h('div', { class: 'w4-section-body' });
  const base = `${v.baseWidth}x${v.baseHeight}`;
  const out = `${v.outputWidth}x${v.outputHeight}`;
  const resOptions = (cur) => (RESOLUTIONS.includes(cur) ? RESOLUTIONS : [cur, ...RESOLUTIONS]).map((r) => [r, r.replace('x', ' × ')]);
  const baseF = textField(form, {
    key: 'base', label: 'Base (canvas) resolution', value: base, testid: 'video-base', validate: resError,
    help: 'The size of the canvas you build scenes on. Usually the size of your main camera.',
  });
  const outF = textField(form, {
    key: 'output', label: 'Output (scaled) resolution', value: out, testid: 'video-output', validate: resError,
    help: 'The size that is streamed and recorded. Smaller than the canvas saves bandwidth and CPU.',
  });
  baseF.el.querySelector('.w4-control').append(presets(resOptions(base), baseF));
  outF.el.querySelector('.w4-control').append(presets(resOptions(out), outF));
  const scale = selectField(form, {
    key: 'Video/ScaleType', label: 'Downscale filter', value: p['Video/ScaleType'] || 'bicubic', options: SCALE, testid: 'video-scale',
    help: 'Used only when the output is smaller than the canvas.',
  });
  const fpsValue = `${v.fpsNumerator}/${v.fpsDenominator}`;
  const fps = selectField(form, {
    key: 'fps', label: 'Frames per second (FPS)', value: fpsValue, options: FPS, testid: 'video-fps',
    help: 'Match your cameras (25 or 50 in PAL countries, 30 or 60 elsewhere).',
  });
  body.append(baseF.el, outF.el, scale.el, fps.el,
    note('Video settings can\'t change while streaming or recording: OBS would have to restart the picture.', 'info'));
  form.refresh();

  async function apply() {
    const changed = form.changed().map((f) => f.key);
    if (changed.includes('Video/ScaleType')) await setParam(obs, 'Video/ScaleType', scale.get());
    if (changed.some((k) => k === 'base' || k === 'output' || k === 'fps')) {
      const [bw, bh] = parseRes(baseF.get());
      const [ow, oh] = parseRes(outF.get());
      const [num, den] = fps.get().split('/').map(Number);
      await obs.call('SetVideoSettings', {
        baseWidth: bw, baseHeight: bh, outputWidth: ow, outputHeight: oh, fpsNumerator: num, fpsDenominator: den,
      });
    }
  }
  return { form, el: body, apply, lockWhile: (live) => live.any };
}

function presets(options, field) {
  const sel = h('select', { class: 'w4-input w4-presets', 'aria-label': 'Common resolutions' },
    h('option', { value: '' }, 'Common…'), options.map(([vv, l]) => h('option', { value: vv }, l)));
  sel.addEventListener('change', () => {
    if (!sel.value) return;
    field.set(sel.value);
    field.el.querySelector('input').dispatchEvent(new Event('input'));
    sel.value = '';
  });
  return sel;
}

// ------------------------------------------------------------------ Advanced

const ADV = [
  ['Video', 'ColorFormat'], ['Video', 'ColorSpace'], ['Video', 'ColorRange'], ['Video', 'SdrWhiteLevel'], ['Video', 'HdrNominalPeakLevel'],
  ['Output', 'FilenameFormatting'], ['Output', 'OverwriteIfExists'],
  ['Output', 'DelayEnable'], ['Output', 'DelaySec'], ['Output', 'DelayPreserve'],
  ['Output', 'Reconnect'], ['Output', 'RetryDelay'], ['Output', 'MaxRetries'],
];

export async function buildAdvanced(ctx, env) {
  const obs = ctx.obs;
  const p = await getParams(obs, ADV);
  const form = new Form(env.onChange);
  const body = h('div', { class: 'w4-section-body' });

  body.append(group('Process priority', note('Not on a server: the container decides how much CPU CTD OBS gets.', 'info')));

  const fmt = selectField(form, {
    key: 'Video/ColorFormat', label: 'Color format', value: p['Video/ColorFormat'] || 'NV12', testid: 'adv-colorformat',
    options: [['NV12', 'NV12 (8-bit, 4:2:0, 2 planes)'], ['I420', 'I420 (8-bit, 4:2:0, 3 planes)'], ['I444', 'I444 (8-bit, 4:4:4, 3 planes)'],
      ['P010', 'P010 (10-bit, 4:2:0, 2 planes)'], ['I010', 'I010 (10-bit, 4:2:0, 3 planes)'], ['P216', 'P216 (16-bit, 4:2:2, 2 planes)'],
      ['P416', 'P416 (16-bit, 4:4:4, 2 planes)'], ['BGRA', 'BGRA (8-bit)']],
    help: 'Keep NV12 unless you know you need another. 10-bit formats are for HDR.',
  });
  const space = selectField(form, {
    key: 'Video/ColorSpace', label: 'Color space', value: p['Video/ColorSpace'] || '709', testid: 'adv-colorspace',
    options: [['sRGB', 'sRGB'], ['601', 'Rec. 601'], ['709', 'Rec. 709'], ['2100PQ', 'Rec. 2100 (PQ)'], ['2100HLG', 'Rec. 2100 (HLG)']],
    validate: (vv) => (vv.startsWith('2100') && !['P010', 'I010', 'P216', 'P416'].includes(fmt.get())
      ? 'Rec. 2100 needs a 10-bit or 16-bit color format (P010, I010, P216 or P416).' : ''),
  });
  const range = selectField(form, {
    key: 'Video/ColorRange', label: 'Color range', value: p['Video/ColorRange'] || 'Partial', testid: 'adv-colorrange',
    options: [['Partial', 'Limited'], ['Full', 'Full']], help: 'Limited is what platforms and TVs expect.',
  });
  const hdr = () => space.get().startsWith('2100');
  const sdr = numberField(form, {
    key: 'Video/SdrWhiteLevel', label: 'SDR white level', value: p['Video/SdrWhiteLevel'] ?? 300, min: 80, max: 480, unit: 'nits',
    show: hdr, testid: 'adv-sdrwhite',
  });
  const peak = numberField(form, {
    key: 'Video/HdrNominalPeakLevel', label: 'HDR nominal peak level', value: p['Video/HdrNominalPeakLevel'] ?? 1000, min: 400,
    max: 10000, unit: 'nits', show: hdr, testid: 'adv-hdrpeak',
  });
  body.append(group('Video', fmt.el, space.el, range.el, sdr.el, peak.el));

  const fname = textField(form, {
    key: 'Output/FilenameFormatting', label: 'Filename formatting', value: p['Output/FilenameFormatting'] || '%CCYY-%MM-%DD %hh-%mm-%ss',
    testid: 'adv-filename', help: '%CCYY year, %MM month, %DD day, %hh hour, %mm minute, %ss second. No / or \\.',
    validate: (vv) => (!vv.trim() ? 'Type a file name pattern.' : /[\\/:*?"<>|]/.test(vv) ? 'A file name can\'t contain \\ / : * ? " < > |' : ''),
  });
  const overwrite = checkField(form, {
    key: 'Output/OverwriteIfExists', label: 'Overwrite if file exists', value: bool(p['Output/OverwriteIfExists']), testid: 'adv-overwrite',
  });
  body.append(group('Recording', fname.el, overwrite.el));

  const delay = checkField(form, {
    key: 'Output/DelayEnable', label: 'Enable stream delay', value: bool(p['Output/DelayEnable']), testid: 'adv-delay',
    help: 'Viewers see the show this many seconds late, so you have time to cut something before it airs.',
  });
  const delaySec = numberField(form, {
    key: 'Output/DelaySec', label: 'Duration', value: p['Output/DelaySec'] ?? 20, min: 1, max: 1800, unit: 's',
    show: () => delay.get(), testid: 'adv-delaysec',
  });
  const preserve = checkField(form, {
    key: 'Output/DelayPreserve', label: 'Preserve cutoff point (increase delay) when reconnecting',
    value: p['Output/DelayPreserve'] === null ? true : bool(p['Output/DelayPreserve']), show: () => delay.get(), testid: 'adv-delaypreserve',
  });
  body.append(group('Stream delay', delay.el, delaySec.el, preserve.el));

  const reconnect = checkField(form, {
    key: 'Output/Reconnect', label: 'Automatically reconnect', value: p['Output/Reconnect'] === null ? true : bool(p['Output/Reconnect']),
    testid: 'adv-reconnect', help: 'If the connection drops, CTD OBS keeps trying to get the stream back.',
  });
  const retry = numberField(form, {
    key: 'Output/RetryDelay', label: 'Retry delay', value: p['Output/RetryDelay'] ?? 2, min: 1, max: 30, unit: 's',
    show: () => reconnect.get(), testid: 'adv-retry',
  });
  const maxRetries = numberField(form, {
    key: 'Output/MaxRetries', label: 'Maximum retries', value: p['Output/MaxRetries'] ?? 25, min: 1, max: 10000,
    show: () => reconnect.get(), testid: 'adv-maxretries',
  });
  body.append(group('Automatically reconnect', reconnect.el, retry.el, maxRetries.el));
  form.refresh();

  async function apply() {
    const changed = form.changed();
    for (const f of changed) {
      const vv = f.get();
      await setParam(obs, f.key, typeof vv === 'boolean' ? (vv ? 'true' : 'false') : vv);
    }
    // OBS reads the colour settings when it resets video; SetVideoSettings with the same values does that
    if (changed.some((f) => f.key.startsWith('Video/'))) {
      const v = await obs.call('GetVideoSettings');
      await obs.call('SetVideoSettings', v);
    }
  }
  return { form, el: body, apply, lockWhile: (live) => live.any };
}
