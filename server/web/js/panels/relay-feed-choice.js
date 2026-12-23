// "Choose camera" for a CTD Relay Feed source that has no feed yet (the Sources dock and the Feeds panel): one click
// opens the cameras the source can show, the ones sending now first, and a second click chooses one. The list is the
// CTD plugin's GetRelayFeedChoices (plugins/ctd-live-source/docs/api.md "Relay feeds"); choosing is obs-websocket's
// own SetInputSettings. In supervised mode the plugin then shows the source and takes the "Waiting for a camera"
// text away (docs/supervised.md, section 5); it never changes a choice made here.

export const RELAY_FEED_KIND = 'ctd_relay_feed_source';

// Opens the menu at `anchor`. onChosen(choice) runs after the feed was set. Resolves false when the engine's plugin
// has no such list (an older one): the caller then offers the source's Properties instead.
export async function chooseCamera(ctx, sourceName, anchor, { onChosen } = {}) {
  const { obs, ui, t } = ctx;
  const r = anchor.getBoundingClientRect();
  const at = { x: r.left, y: r.bottom + 4 };
  let answer;
  try {
    answer = await obs.vendor('GetRelayFeedChoices', { sourceName });
  } catch {
    return false;
  }
  if (!answer || answer.ok === false || !Array.isArray(answer.choices)) {
    if (answer && answer.ok === false && answer.error) ui.toast(`${t('Choose camera')}: ${answer.error}`, 'error');
    return !!answer;
  }
  const choose = (c) => ui.attempt(async () => {
    await obs.call('SetInputSettings', { inputName: sourceName, overlay: true,
      inputSettings: { ...(answer.profile ? { profile: answer.profile } : {}), feed: c.feed, feed_label: c.name } });
    ui.toast(t('“{source}” shows {camera}', { source: sourceName, camera: c.name }), 'ok');
    if (onChosen) await onChosen(c);
  }, t('Choose camera'));
  const choices = answer.choices.filter((c) => c && typeof c.feed === 'string' && c.feed && typeof c.name === 'string');
  const none = answer.connected === false ? t('Not connected to Relay yet')
    : answer.known === false ? t('The cameras are still loading: try again in a moment')
      : t('No cameras yet: add one in Relay first');
  // a menu with nothing to choose can't be left with the keyboard: say it instead
  if (!choices.length) ui.toast(`${t('Choose camera')}: ${none}`, 'info');
  else {
    ui.openMenu(choices.map((c) => ({ label: `${c.name || c.feed} · ${c.online ? t('sending now') : t('not sending')}`,
      checked: answer.feed === c.feed, onselect: () => choose(c) })), { ...at, back: anchor, label: t('Choose camera') });
  }
  return true;
}
