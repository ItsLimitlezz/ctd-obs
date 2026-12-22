// Fake obs-websocket plugin (lane W6, loaded by ../fake-obs.mjs): the CTD plugin's GetPropertiesSchema /
// SetPropertiesSettings / PressPropertiesButton / ListDirectory / RevealStreamKey (plugins/ctd-live-source/docs/api.md, #81/#82),
// with schemas modelled on OBS's own sources, filters, transitions, x264 and the custom RTMP service. Visibility and
// enabled flags change with the settings, as in OBS. Objects it doesn't know (W4's Settings encoders and services)
// go to the next handler. Helpers: fake.plugins['w6-properties'].{ user, pressed, reset() }.

const MEDIA_FILTER =
  'Media Files (*.mp4 *.ts *.mov *.flv *.mkv *.avi *.mp3 *.ogg *.aac *.wav *.gif *.webm);;' +
  'Video Files (*.mp4 *.ts *.mov *.flv *.mkv *.avi *.gif *.webm);;Audio Files (*.mp3 *.aac *.ogg *.wav);;All Files (*.*)';
const IMAGE_FILTER = 'All formats (*.bmp *.tga *.png *.jpeg *.jpg *.gif *.psd *.webp);;PNG Files (*.png);;All Files (*.*)';

const P = {
  bool: (name, description, more = {}) => ({ name, type: 'bool', description, ...more }),
  int: (name, description, min, max, step = 1, more = {}) => ({ name, type: 'int', description, min, max, step, numberType: 'scroller', ...more }),
  float: (name, description, min, max, step = 0.01, more = {}) => ({ name, type: 'float', description, min, max, step, numberType: 'slider', ...more }),
  text: (name, description, more = {}) => ({ name, type: 'text', description, textType: 'default', ...more }),
  info: (name, infoType, text) => ({ name, type: 'text', textType: 'info', infoType, description: text, longDescription: '' }),
  path: (name, description, pathType, filter, more = {}) => ({ name, type: 'path', description, pathType, filter, defaultPath: '/media', ...more }),
  list: (name, description, format, items, more = {}) => ({
    name, type: 'list', description, listType: 'combo', format, items: items.map(([value, n]) => ({ value, name: n, enabled: true })), ...more,
  }),
  color: (name, description, alpha = false) => ({ name, type: alpha ? 'color_alpha' : 'color', description }),
  button: (name, description, more = {}) => ({ name, type: 'button', description, buttonType: 'default', ...more }),
  group: (name, description, groupType, properties, more = {}) => ({ name, type: 'group', description, groupType, properties, ...more }),
};

const KINDS = {
  ffmpeg_source: {
    defaults: {
      is_local_file: true, local_file: '', looping: false, restart_on_activate: true, input: '', input_format: '',
      reconnect_delay_sec: 10, buffering_mb: 2, hw_decode: false, clear_on_media_end: true, close_when_inactive: false,
      speed_percent: 100, color_range: 0, linear_alpha: false, seekable: false,
    },
    build: (s) => [
      P.bool('is_local_file', 'Local File'),
      P.path('local_file', 'Local File', 'file', MEDIA_FILTER, { visible: s.is_local_file }),
      ...(s.is_local_file && !s.local_file ? [P.info('no_file', 'warning', 'Choose a file to play.')] : []),
      P.bool('looping', 'Loop', { visible: s.is_local_file }),
      P.bool('restart_on_activate', 'Restart playback when source becomes active', { visible: s.is_local_file }),
      P.text('input', 'Input', { visible: !s.is_local_file, longDescription: 'A URL such as rtmp://, srt:// or https://' }),
      P.text('input_format', 'Input Format', { visible: !s.is_local_file }),
      { ...P.int('reconnect_delay_sec', 'Reconnect Delay', 1, 60), numberType: 'slider', suffix: ' S', visible: !s.is_local_file },
      { ...P.int('buffering_mb', 'Network Buffering', 0, 16), numberType: 'slider', suffix: ' MB', visible: !s.is_local_file },
      { ...P.int('speed_percent', 'Speed', 1, 200), numberType: 'slider', suffix: '%', visible: s.is_local_file },
      P.bool('hw_decode', 'Use hardware decoding when available'),
      P.bool('clear_on_media_end', 'Show nothing when playback ends'),
      P.bool('close_when_inactive', 'Close file when inactive', {
        longDescription: "When the source isn't showing in the stream or recording, close the file so it can be changed.",
      }),
      P.list('color_range', 'YUV Color Range', 'int', [[0, 'Auto'], [1, 'Partial'], [2, 'Full']]),
      P.bool('linear_alpha', 'Apply alpha in linear space'),
      P.bool('seekable', 'Seekable', { visible: !s.is_local_file }),
    ],
  },
  browser_source: {
    deferUpdate: true,
    defaults: {
      is_local_file: false, local_file: '', url: 'https://obsproject.com/browser-source', width: 800, height: 600,
      fps_custom: false, fps: 30, reroute_audio: false,
      css: 'body { background-color: rgba(0, 0, 0, 0); margin: 0px auto; overflow: hidden; }',
      shutdown: false, restart_when_active: false, webpage_control_level: 1,
    },
    build: (s) => [
      P.bool('is_local_file', 'Local file'),
      P.path('local_file', 'Local file', 'file', 'HTML Files (*.html *.htm);;All Files (*.*)', { visible: s.is_local_file }),
      ...(s.is_local_file && !s.local_file ? [P.info('no_file', 'warning', 'No file chosen: choose an HTML file, or turn off "Local file" to use a URL.')] : []),
      P.text('url', 'URL', { visible: !s.is_local_file }),
      { ...P.int('width', 'Width', 1, 8192), suffix: ' px' },
      { ...P.int('height', 'Height', 1, 8192), suffix: ' px' },
      P.bool('fps_custom', 'Use custom frame rate'),
      { ...P.int('fps', 'FPS', 1, 60), visible: s.fps_custom },
      P.bool('reroute_audio', 'Control audio via OBS'),
      P.text('css', 'Custom CSS', { textType: 'multiline', monospace: true }),
      P.bool('shutdown', 'Shutdown source when not visible'),
      P.bool('restart_when_active', 'Refresh browser when scene becomes active'),
      P.list('webpage_control_level', 'Page permissions', 'int', [
        [0, 'No access to OBS'], [1, 'Read access to OBS status information'], [2, 'Read access to user information (current Scene Collection, Transitions)'],
        [3, 'Basic access to OBS (Save replay buffer, etc.)'], [4, 'Advanced access to OBS (Change scenes, Start/Stop replay buffer, etc.)'],
        [5, 'Full access to OBS (Start/Stop streaming without warning, etc.)'],
      ]),
      P.button('refreshnocache', 'Refresh cache of current page'),
    ],
  },
  image_source: {
    defaults: { file: '/media/images/lower-third.png', unload: false, linear_alpha: false },
    build: () => [
      P.path('file', 'Image File', 'file', IMAGE_FILTER),
      P.bool('unload', 'Unload image when not showing'),
      P.bool('linear_alpha', 'Apply alpha in linear space'),
    ],
  },
  color_source_v3: {
    defaults: { color: 0xffd1d1d1, width: 1920, height: 1080 },
    build: () => [
      P.color('color', 'Color', true),
      { ...P.int('width', 'Width', 1, 16384), suffix: ' px' },
      { ...P.int('height', 'Height', 1, 16384), suffix: ' px' },
    ],
  },
  text_ft2_source_v2: {
    defaults: {
      font: { face: 'Sans Serif', style: 'Regular', size: 256, flags: 0 }, text: 'Sunday Service', from_file: false,
      text_file: '', antialiasing: true, log_mode: false, log_lines: 6, color1: 0xffffffff, color2: 0xffffffff,
      outline: false, drop_shadow: false, custom_width: 0, word_wrap: false,
    },
    build: (s) => [
      { name: 'font', type: 'font', description: 'Font' },
      P.text('text', 'Text', { textType: 'multiline', visible: !s.from_file }),
      P.bool('from_file', 'Read from file'),
      P.path('text_file', 'Text File', 'file', 'Text Files (*.txt);;All Files (*.*)', { visible: s.from_file }),
      P.bool('antialiasing', 'Enable Antialiasing'),
      P.bool('log_mode', 'Chat log mode'),
      { ...P.int('log_lines', 'Chat log lines', 1, 1000), visible: s.log_mode },
      P.color('color1', 'Color 1'),
      P.color('color2', 'Color 2'),
      P.bool('outline', 'Outline'),
      P.bool('drop_shadow', 'Drop Shadow'),
      { ...P.int('custom_width', 'Custom text width', 0, 4096), suffix: ' px' },
      P.bool('word_wrap', 'Word Wrap', { enabled: s.custom_width > 0, longDescription: 'Needs a custom text width.' }),
    ],
  },
  vlc_source: {
    defaults: {
      playlist: [], loop: true, shuffle: false, playback_behavior: 'stop_restart', network_caching: 400, track: 1,
      subtitle_enable: false, subtitle: 1,
    },
    build: (s) => [
      P.bool('loop', 'Loop Playlist'),
      P.bool('shuffle', 'Shuffle Playlist'),
      P.list('playback_behavior', 'Visibility behavior', 'string', [
        ['stop_restart', 'Stop when not visible, restart when visible'], ['pause_unpause', 'Pause when not visible, unpause when visible'],
        ['always_play', 'Always play even when not visible'],
      ]),
      { name: 'playlist', type: 'editable_list', description: 'Playlist', listType: 'files_and_urls', filter: MEDIA_FILTER, defaultPath: '/media' },
      ...(!(s.playlist || []).length ? [P.info('empty', 'normal', 'Add files, folders or URLs to the playlist.')] : []),
      { ...P.int('network_caching', 'Network Caching', 100, 60000, 10), suffix: ' ms' },
      P.int('track', 'Audio Track', 1, 100),
      P.bool('subtitle_enable', 'Subtitles Enable'),
      { ...P.int('subtitle', 'Subtitle Track', 1, 1000), visible: s.subtitle_enable },
    ],
  },
  slideshow_v2: {
    defaults: {
      playback_behavior: 'always_play', slide_mode: 'mode_auto', transition: 'fade', slide_time: 8000,
      transition_speed: 700, loop: true, hide: false, randomize: false, use_custom_size: 'Automatic', files: [],
    },
    build: (s) => [
      P.list('playback_behavior', 'Visibility Behavior', 'string', [
        ['always_play', 'Always play even when not visible'], ['stop_restart', 'Stop when not visible, restart when visible'],
        ['pause_unpause', 'Pause when not visible, unpause when visible'],
      ]),
      P.list('slide_mode', 'Slide Mode', 'string', [['mode_auto', 'Automatic'], ['mode_manual', 'Manual (Use hotkeys to control slideshow)']]),
      P.list('transition', 'Transition', 'string', [['cut', 'Cut'], ['fade', 'Fade'], ['swipe', 'Swipe'], ['slide', 'Slide']]),
      { ...P.int('slide_time', 'Time Between Slides', 50, 3600000, 50), suffix: ' ms', visible: s.slide_mode === 'mode_auto' },
      { ...P.int('transition_speed', 'Transition Speed', 0, 3600000, 50), suffix: ' ms', visible: s.transition !== 'cut' },
      P.bool('loop', 'Loop'),
      P.bool('hide', 'Hide when slideshow is done'),
      P.bool('randomize', 'Randomize Playback'),
      {
        ...P.list('use_custom_size', 'Bounding Size / Aspect Ratio', 'string', [
          ['Automatic', 'Automatic'], ['16:9', '16:9'], ['16:10', '16:10'], ['4:3', '4:3'], ['1:1', '1:1'], ['1920x1080', '1920x1080'], ['1280x720', '1280x720'],
        ]),
        listType: 'editable',
      },
      { name: 'files', type: 'editable_list', description: 'Image Files', listType: 'files', filter: IMAGE_FILTER, defaultPath: '/media/images' },
      ...(!(s.files || []).length ? [P.info('no_images', 'error', 'No images: add at least one for the slideshow to show.')] : []),
    ],
  },
  v4l2_input: {
    defaults: {
      device_id: '/dev/video0', input: 0, resolution: '1920x1080', framerate: { option: 'match' }, buffering: true,
      camera_controls: false, brightness: 0, contrast: 32, white_balance_automatic: true, white_balance: 4600,
    },
    build: (s) => [
      P.list('device_id', 'Device', 'string', [['/dev/video0', 'CTD USB Camera'], ['/dev/video2', 'HDMI Capture Card']]),
      P.list('input', 'Input', 'int', [[0, 'Camera 1']]),
      P.list('resolution', 'Resolution', 'string', [['1920x1080', '1920x1080'], ['1280x720', '1280x720'], ['640x480', '640x480']]),
      {
        name: 'framerate', type: 'frame_rate', description: 'Frame Rate',
        options: [{ name: 'match', description: 'Match output FPS' }, { name: 'highest', description: 'Highest FPS' }],
        ranges: [{ min: { num: 1, den: 1 }, max: { num: 60, den: 1 } }],
      },
      P.bool('buffering', 'Use Buffering', { longDescription: 'Smooths out the picture at the cost of a little latency.' }),
      P.group('camera_controls', 'Camera Controls', 'checkable', [
        { ...P.int('brightness', 'Brightness', -64, 64), numberType: 'slider' },
        { ...P.int('contrast', 'Contrast', 0, 64), numberType: 'slider' },
        P.bool('white_balance_automatic', 'White Balance, Automatic'),
        { ...P.int('white_balance', 'White Balance Temperature', 2800, 6500, 10), numberType: 'slider', suffix: ' K', enabled: !s.white_balance_automatic },
      ]),
    ],
  },
  pulse_input_capture: {
    defaults: { device_id: 'default' },
    build: () => [P.list('device_id', 'Device', 'string', [['default', 'Default'], ['alsa_input.usb-ctd', 'USB Audio Interface']])],
  },
  color_filter_v2: {
    defaults: { gamma: 0, contrast: 0, brightness: 0, saturation: 0, hue_shift: 0, opacity: 1, color_multiply: 0xffffffff, color_add: 0xff000000 },
    build: () => [
      P.float('gamma', 'Gamma', -3, 3),
      P.float('contrast', 'Contrast', -4, 4),
      P.float('brightness', 'Brightness', -1, 1),
      P.float('saturation', 'Saturation', -1, 5),
      { ...P.float('hue_shift', 'Hue Shift', -180, 180), suffix: '°' },
      P.float('opacity', 'Opacity', 0, 1),
      P.color('color_multiply', 'Color Multiply'),
      P.color('color_add', 'Color Add'),
    ],
  },
  chroma_key_filter_v2: {
    defaults: {
      key_color_type: 'green', key_color: 0xff00ff00, similarity: 400, smoothness: 80, key_color_spill: 100,
      opacity: 1, contrast: 0, brightness: 0, gamma: 0,
    },
    build: (s) => [
      P.list('key_color_type', 'Key Color Type', 'string', [['green', 'Green'], ['blue', 'Blue'], ['magenta', 'Magenta'], ['custom', 'Custom']]),
      { ...P.color('key_color', 'Key Color'), visible: s.key_color_type === 'custom' },
      { ...P.int('similarity', 'Similarity', 1, 1000), numberType: 'slider' },
      { ...P.int('smoothness', 'Smoothness', 1, 1000), numberType: 'slider' },
      { ...P.int('key_color_spill', 'Key Color Spill Reduction', 1, 1000), numberType: 'slider' },
      P.float('opacity', 'Opacity', 0, 1),
      P.float('contrast', 'Contrast', -4, 4),
      P.float('brightness', 'Brightness', -1, 1),
      P.float('gamma', 'Gamma', -1, 1),
    ],
  },
  // named w6_x264 so kind-mode requests for W4's encoders (obs_x264) go on to W4's fake
  w6_x264: {
    defaults: {
      rate_control: 'CBR', bitrate: 2500, use_bufsize: false, buffer_size: 2500, crf: 23, keyint_sec: 0,
      preset: 'veryfast', profile: '', tune: '', advanced: false, x264opts: '', threads: 0,
    },
    build: (s) => [
      P.group('rate_group', 'Rate Control', 'normal', [
        P.list('rate_control', 'Rate Control', 'string', [['CBR', 'CBR'], ['ABR', 'ABR'], ['VBR', 'VBR'], ['CRF', 'CRF']]),
        { ...P.int('bitrate', 'Bitrate', 50, 10000000, 50), suffix: ' Kbps', visible: s.rate_control !== 'CRF' },
        P.bool('use_bufsize', 'Use Custom Buffer Size', { visible: s.rate_control !== 'CRF' }),
        { ...P.int('buffer_size', 'Buffer Size', 0, 10000000), suffix: ' Kbps', visible: s.rate_control !== 'CRF' && s.use_bufsize },
        { ...P.int('crf', 'CRF', 0, 51), numberType: 'slider', visible: s.rate_control === 'CRF' },
      ]),
      { ...P.int('keyint_sec', 'Keyframe Interval (0=auto)', 0, 20), suffix: ' s' },
      P.list('preset', 'CPU Usage Preset (higher = less CPU)', 'string',
        ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow', 'placebo'].map((x) => [x, x])),
      P.list('profile', 'Profile', 'string', [['', '(None)'], ['baseline', 'baseline'], ['main', 'main'], ['high', 'high']]),
      P.list('tune', 'Tune', 'string', [['', '(None)'], ['film', 'film'], ['animation', 'animation'], ['grain', 'grain'],
        ['stillimage', 'stillimage'], ['psnr', 'psnr'], ['ssim', 'ssim'], ['fastdecode', 'fastdecode'], ['zerolatency', 'zerolatency']]),
      P.group('advanced', 'Advanced', 'checkable', [
        P.text('x264opts', 'x264 Options (separated by space)', { monospace: true, longDescription: 'For example: keyint=120 bframes=2' }),
        P.group('threads_group', 'Threads', 'normal', [P.int('threads', 'Threads (0 = auto)', 0, 64)]),
      ]),
    ],
  },
  rtmp_custom: {
    defaults: { server: '', key: '', use_auth: false, username: '', password: '' },
    build: () => [
      P.text('server', 'Server', { longDescription: 'rtmp://, rtmps:// or srt:// address of the ingest server' }),
      P.text('key', 'Stream Key', { textType: 'password' }),
      P.button('get_key', 'Get Stream Key', { buttonType: 'url', url: 'https://example.invalid/stream-key' }),
      P.group('use_auth', 'Use authentication', 'checkable', [
        P.text('username', 'Username'),
        P.text('password', 'Password', { textType: 'password' }),
      ]),
    ],
  },
  fade_transition: { defaults: {}, build: () => [] },
  slide_transition: {
    defaults: { direction: 'left' },
    build: () => [P.list('direction', 'Direction', 'string', [['left', 'Left'], ['right', 'Right'], ['up', 'Up'], ['down', 'Down']], { listType: 'radio' })],
  },
  obs_stinger_transition: {
    defaults: { path: '', tp_type: 0, transition_point: 0, audio_fade_style: 0 },
    build: (s) => [
      P.path('path', 'Video File', 'file', MEDIA_FILTER),
      P.list('tp_type', 'Transition Point Type', 'int', [[0, 'Time (milliseconds)'], [1, 'Frame']]),
      { ...P.int('transition_point', s.tp_type === 1 ? 'Transition Point (frame)' : 'Transition Point', 0, 120000), suffix: s.tp_type === 1 ? '' : ' ms' },
      P.list('audio_fade_style', 'Audio Fade Style', 'int', [[0, 'Fade out to transition point then fade in'], [1, 'Crossfade']]),
    ],
  },
};

// which object a request names → kind (W5's selectors: input/filter by source name, the rest by name)
const OBJECTS = {
  'input:Lower third': 'image_source',
  'input:Intro video': 'ffmpeg_source',
  'input:Overlay': 'browser_source',
  'input:Background': 'color_source_v3',
  'input:Title': 'text_ft2_source_v2',
  'input:Playlist': 'vlc_source',
  'input:Slides': 'slideshow_v2',
  'input:Webcam': 'v4l2_input',
  'input:Mic': 'pulse_input_capture',
  'input:CTD cam A': null,
  'filter:CTD cam A/Color Correction': 'color_filter_v2',
  'filter:CTD cam A/Chroma Key': 'chroma_key_filter_v2',
  'transition:Fade': 'fade_transition',
  'transition:Cut': 'fade_transition',
  'transition:Slide': 'slide_transition',
  'transition:Stinger': 'obs_stinger_transition',
  'encoder:w6_stream/0': 'w6_x264',
  'service:w6-rtmp': 'rtmp_custom',
};

function keyOf(d) {
  switch (d.target) {
    case 'input': return `input:${d.sourceName}`;
    case 'filter': return `filter:${d.sourceName}/${d.filterName}`;
    case 'transition': return `transition:${d.name}`;
    case 'encoder': return `encoder:${d.outputName}/${d.audioTrack ?? 0}`;
    case 'service': return `service:${d.name || ''}`;
    default: return '';
  }
}

// a sandboxed folder tree: only /media and /recordings can be seen
const FILES = {
  '/media': ['videos/', 'images/', 'music/', 'overlays/', 'readme.txt'],
  '/media/videos': ['intro.mp4', 'loop.mov', 'countdown.webm'],
  '/media/images': ['lower-third.png', 'logo.png', 'background.jpg', 'slide-1.png', 'slide-2.png'],
  '/media/music': ['walk-in.mp3'],
  '/media/overlays': ['index.html', 'style.css'],
  '/recordings': ['test.mkv'],
};
const ROOTS = [{ name: 'Media', path: '/media' }, { name: 'Recordings', path: '/recordings' }];
const MASK = '\u2022'.repeat(8);
const SECRETS = ['key', 'password'];
const underRoots = (p) => ROOTS.some((r) => p === r.path || p.startsWith(`${r.path}/`));

export default function w6Properties(api) {
  const user = {}; // key → the object's user settings (secrets in the clear, as OBS keeps them)
  const pressed = [];
  const edits = new Map(); // editId → { key, snapshot } (ctd-obs-plugin #82)
  let nextEdit = 1;

  const resolve = (d) => {
    const key = keyOf(d);
    if (!(key in OBJECTS)) return null;
    return { key, kindName: OBJECTS[key], kind: KINDS[OBJECTS[key]] || { defaults: {}, build: () => [] } };
  };
  const pathProps = (props, out = []) => {
    for (const p of props) {
      if (p.type === 'path') out.push(p.name);
      if (p.type === 'group') pathProps(p.properties, out);
    }
    return out;
  };
  // GetPropertiesSchema's answer: settings are defaults merged with user values, with secrets masked
  const schema = (kind, kindName, effective, extra = {}) => {
    const settings = JSON.parse(JSON.stringify(effective));
    const maskedKeys = [];
    for (const k of SECRETS) {
      if (k in settings) {
        maskedKeys.push({ name: k });
        if (settings[k]) settings[k] = MASK;
      }
    }
    return {
      ok: true, kind: kindName, deferUpdate: !!kind.deferUpdate, properties: kind.build(effective), settings,
      defaults: kind.defaults, maskedKeys, roots: ROOTS, ...extra,
    };
  };
  const current = (o) => ({ ...o.kind.defaults, ...(user[o.key] || (user[o.key] = {})) });

  const vendor = {
    GetPropertiesSchema: (d, _api, next) => {
      if (d.kind && !d.sourceName && !d.name) {
        // kind mode: a schema for these settings without touching any object
        const kind = KINDS[d.kind];
        if (!kind) return next(d);
        return schema(kind, d.kind, { ...kind.defaults, ...(d.settings || {}) });
      }
      const o = resolve(d);
      if (!o) return next(d);
      if (d.beginEdit) {
        const editId = `edit-${nextEdit++}`;
        edits.set(editId, { key: o.key, snapshot: JSON.parse(JSON.stringify(user[o.key] || {})) });
        return schema(o.kind, o.kindName, current(o), { editId });
      }
      return schema(o.kind, o.kindName, current(o));
    },
    SetPropertiesSettings: (d, _api, next) => {
      const o = resolve(d);
      if (!o) return next(d);
      if (d.revertEdit) {
        const e = edits.get(d.revertEdit);
        if (!e || e.key !== o.key) return { ok: false, error: 'That edit has expired' };
        edits.delete(d.revertEdit);
        user[o.key] = JSON.parse(JSON.stringify(e.snapshot));
        return schema(o.kind, o.kindName, current(o), { reverted: true });
      }
      if (d.endEdit) edits.delete(d.endEdit);
      if (!d.settings || typeof d.settings !== 'object') return { ok: false, error: 'settings is missing' };
      const paths = pathProps(o.kind.build(current(o)));
      for (const [k, v] of Object.entries(d.settings)) {
        if (paths.includes(k) && typeof v === 'string' && v && !underRoots(v)) {
          return { ok: false, error: `${k} is outside the server's folders` };
        }
      }
      const prev = user[o.key] || {};
      if (d.replace) user[o.key] = {};
      const s = user[o.key] || (user[o.key] = {});
      for (const [k, v] of Object.entries(d.settings)) {
        if (v === MASK) {
          if (d.replace && k in prev) s[k] = prev[k]; // a secret sent back masked is kept
          continue; // otherwise the mask is ignored
        }
        if (v === null) delete s[k]; // null: back to the default
        else s[k] = v;
      }
      for (const r of d.remove || []) delete s[r.name];
      return schema(o.kind, o.kindName, current(o));
    },
    PressPropertiesButton: (d, _api, next) => {
      const o = resolve(d);
      if (!o) return next(d);
      const find = (props) => props.flatMap((p) => (p.type === 'group' ? find(p.properties) : [p]));
      const prop = find(o.kind.build(current(o))).find((p) => p.name === d.property && p.type === 'button');
      if (!prop) return { ok: false, error: 'No such button' };
      pressed.push({ key: o.key, property: d.property });
      if (prop.buttonType === 'url') return { ok: true, url: prop.url };
      return schema(o.kind, o.kindName, current(o), { refresh: true });
    },
    ListDirectory: (d) => {
      if (!d.path) {
        return { ok: true, path: '', parent: null, roots: ROOTS, entries: ROOTS.map((r) => ({ name: r.name, path: r.path, dir: true })) };
      }
      const path = d.path.replace(/\/+$/, '') || '/';
      if (path.split('/').includes('..') || !underRoots(path)) return { ok: false, error: "That folder is outside the server's folders" };
      const names = FILES[path];
      if (!names) return { ok: false, error: 'No such folder' };
      const root = ROOTS.find((r) => path === r.path || path.startsWith(`${r.path}/`));
      // the Qt filter verbatim: every *.ext in it; *.* matches all
      const exts = d.filter ? [...d.filter.matchAll(/\*(\.[^\s;)]+)/g)].map((m) => m[1].toLowerCase()) : [];
      const patterns = exts.length && !exts.includes('.*') ? exts : null;
      return {
        ok: true,
        path,
        parent: path === root.path ? null : path.slice(0, path.lastIndexOf('/')),
        roots: ROOTS,
        entries: names
          .map((n) => {
            const dir = n.endsWith('/');
            const name = dir ? n.slice(0, -1) : n;
            return { name, path: `${path}/${name}`, dir, size: dir ? 0 : 1024 * (name.length * 37), mtime: 1765843200 };
          })
          .filter((e) => (d.dirsOnly ? e.dir : e.dir || !patterns || patterns.some((p) => e.name.toLowerCase().endsWith(p)))),
      };
    },
    RevealStreamKey: (d, _api, next) => {
      if (!(`service:${d.name || ''}` in OBJECTS)) return next(d);
      const s = user[`service:${d.name || ''}`] || {};
      return { ok: true, key: s.key || '' };
    },
  };

  return {
    // audio-only sources have no picture, as in OBS
    requests: {
      GetSourceScreenshot: (d, _api, next) => {
        const i = (api.state.inputs || []).find((x) => x.inputName === d.sourceName);
        if (i && i.inputKind === 'pulse_input_capture') throw [702, 'Failed to render screenshot'];
        return next(d);
      },
    },
    vendor,
    helpers: {
      user,
      pressed,
      reset() {
        for (const k of Object.keys(user)) delete user[k];
        pressed.length = 0;
        edits.clear();
      },
    },
  };
}
