// Going live and recording, with their confirms: shared by the top bar and the Controls dock.
// Starting a stream names the service (never the address or key); stopping one needs a hold or a typed STOP.
// Each takes ctx = { obs, ui, store, t }.

import { words } from './words.js';

// The words for the stream output. Standalone, CTD OBS streams to the audience itself: "Start streaming",
// "LIVE". Supervised (Relay Pro Max, /obs/), it sends Program to Relay, and Relay decides when the show is on
// air (its header's LIVE pill), so the two states can differ: "Send to Relay", "SENDING" (Lester, 2026-12-16).
export function streamWords(store, t) {
  if (store.get('supervised')) {
    return {
      start: t('Send to Relay'), stop: t('Stop sending'), chip: t('SENDING'),
      startTitle: t('Send to Relay?'), startText: () => t('Send Program to CTD Relay now. Going live on your platforms is set in Relay.'),
      startConfirm: t('Send to Relay'),
      stopTitle: t('Stop sending to Relay?'),
      // Relay's header says the profile is live: stopping ends the show everywhere (Lester, 2026-12-16)
      stopText: store.get('relayLive')
        ? t('{profile} is live. Stopping sending ends the show on every platform after about 15 seconds.', { profile: store.get('relayLive').name || t('This profile') })
        : words.relayStops(),
      stopConfirm: t('Stop sending'),
    };
  }
  return {
    start: t('Start streaming'), stop: t('Stop streaming'), chip: t('LIVE'),
    startTitle: t('Go live?'),
    startText: (name) => (name ? t('Start streaming Program on {service} now.', { service: name }) : t('Start streaming Program to your stream service now.')),
    startConfirm: t('Go live'),
    stopTitle: t('Stop streaming?'), stopText: t('Viewers lose the stream until you go live again.'), stopConfirm: t('Stop streaming'),
  };
}

let busy = false;
export async function toggleStream(ctx) {
  if (busy) return;
  busy = true;
  try {
    const { obs, ui, store, t } = ctx;
    const live = (store.get('stream') || {}).active;
    const w = streamWords(store, t);
    let ok;
    if (live) {
      ok = await ui.confirm({ title: w.stopTitle, text: w.stopText, confirmLabel: w.stopConfirm, danger: true, hold: true, word: 'STOP' });
    } else {
      const name = store.get('supervised') ? '' : await serviceName(obs);
      ok = await ui.confirm({ title: w.startTitle, text: w.startText(name), confirmLabel: w.startConfirm });
    }
    if (!ok) return;
    await ui.attempt(() => obs.call(live ? 'StopStream' : 'StartStream'), live ? w.stop : w.start);
  } finally {
    busy = false;
  }
}

export async function toggleRecord(ctx) {
  if (busy) return;
  busy = true;
  try {
    const { obs, ui, store, t } = ctx;
    const on = (store.get('record') || {}).active;
    if (on && !(await ui.confirm({ title: t('Stop recording?'), text: t('The recording file is closed.'), confirmLabel: t('Stop recording'), danger: true }))) return;
    const r = await ui.attempt(() => obs.call(on ? 'StopRecord' : 'StartRecord'), on ? t('Stop recording') : t('Start recording'));
    if (on && r && r.outputPath) ui.toast(t('Recording saved: {file}', { file: r.outputPath.split(/[\\/]/).pop() }), 'ok');
  } finally {
    busy = false;
  }
}

// the service's name ("Twitch"), never the server address or the key
export async function serviceName(obs) {
  try {
    const r = await obs.call('GetStreamServiceSettings');
    const name = String((r.streamServiceSettings || {}).service || '').trim();
    if (name && !/[/:@]/.test(name)) return name;
    return r.streamServiceType === 'rtmp_custom' ? 'your custom server' : '';
  } catch {
    return '';
  }
}
