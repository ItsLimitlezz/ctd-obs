// Going live and recording, with their confirms: shared by the top bar and the Controls dock.
// Starting a stream names the service (never the address or key); stopping one needs a hold or a typed STOP.
// Each takes ctx = { obs, ui, store, t }.

let busy = false;
export async function toggleStream(ctx) {
  if (busy) return;
  busy = true;
  try {
    const { obs, ui, store, t } = ctx;
    const live = (store.get('stream') || {}).active;
    let ok;
    if (live) {
      ok = await ui.confirm({ title: t('Stop streaming?'), text: t('Viewers lose the stream until you go live again.'),
        confirmLabel: t('Stop streaming'), danger: true, hold: true, word: 'STOP' });
    } else {
      const name = await serviceName(obs);
      ok = await ui.confirm({ title: t('Go live?'),
        text: name ? t('Start streaming Program on {service} now.', { service: name }) : t('Start streaming Program to your stream service now.'),
        confirmLabel: t('Go live') });
    }
    if (!ok) return;
    await ui.attempt(() => obs.call(live ? 'StopStream' : 'StartStream'), live ? t('Stop streaming') : t('Start streaming'));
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
