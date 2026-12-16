// The CTD plugin's GetSupervisedState (Relay Pro Max): per output, what it is doing and why.
//   { outputs: { landscape: { state, reason, paused_by_user, set }, vertical: { … } } }
//   state: live | reconnecting | starting | stopped | unset | error
//   "stopped" means stopped by a person (paused_by_user) and stays stopped after a restart.
// The words match Relay's own card for these outputs: Sending / Reconnecting / Starting / Stopped / Not set up / Error.

const STATES = new Set(['live', 'reconnecting', 'starting', 'stopped', 'unset', 'error']);

function readOne(raw) {
  if (!raw || typeof raw !== 'object' || !STATES.has(raw.state)) return null;
  return {
    state: raw.state,
    reason: typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 200) : '',
    pausedByUser: raw.paused_by_user === true,
    set: raw.set === undefined ? undefined : !!raw.set,
  };
}

// { landscape, vertical } (each null when the answer has no usable state for it), or null for no answer at all
export function readSupervisedState(body) {
  const outputs = body && typeof body === 'object' ? body.outputs : null;
  if (!outputs || typeof outputs !== 'object') return null;
  return { landscape: readOne(outputs.landscape), vertical: readOne(outputs.vertical) };
}

// how the page shows one output's state: { kind (statusPill), word, detail }
export function supervisedView(s, t) {
  switch (s.state) {
    case 'live':
      return { kind: 'live', word: t('Sending'), detail: '' };
    case 'reconnecting':
      return { kind: 'warn', word: t('Reconnecting'), detail: s.reason };
    case 'starting':
      return { kind: 'warn', word: t('Starting'), detail: s.reason };
    case 'stopped':
      return { kind: 'idle', word: t('Stopped'),
        detail: s.pausedByUser ? t('Stopped by a person: it stays off after a restart until someone sends again.') : s.reason };
    case 'unset':
      return { kind: 'idle', word: t('Not set up'), detail: s.reason || t('Relay has not set this output up yet.') };
    default:
      return { kind: 'error', word: t('Error'), detail: s.reason || t('The output reported an error.') };
  }
}

// asks the plugin; null when it has no such request (an older plugin) or isn't there
export async function fetchSupervisedState(obs) {
  try {
    return readSupervisedState(await obs.vendor('GetSupervisedState'));
  } catch {
    return null;
  }
}
