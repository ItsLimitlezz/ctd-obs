// Profiles (lane W4): OBS's Profile menu for a server. A profile holds Settings (stream target, output, video).
// obs-websocket: GetProfileList, SetCurrentProfile, CreateProfile, RemoveProfile. Rename, duplicate, import and
// export come from the CTD plugin's vendor requests when it has them.

import { createNamedList } from './settings-namedlist.js';

let inst = null;

export const panel = {
  id: 'profiles',
  title: 'Profiles',
  icon: 'profile',
  mount(el, ctx) {
    inst = createNamedList(el, ctx, {
      what: 'profile',
      title: 'Profiles',
      help: 'A profile holds the settings: where the stream goes, the encoder, the video size. Switch to change them all at once.',
      listEvent: 'ProfileListChanged',
      currentEvent: 'CurrentProfileChanged',
      async list(obs) {
        const r = await obs.call('GetProfileList');
        return { current: r.currentProfileName, names: r.profiles || [] };
      },
      switchTo: (obs, name) => obs.call('SetCurrentProfile', { profileName: name }),
      create: (obs, name) => obs.call('CreateProfile', { profileName: name }),
      createSwitches: true,
      remove: (obs, name) => obs.call('RemoveProfile', { profileName: name }),
      removeWarning: 'Its settings, stream key included, are deleted from the server.',
      vendor: { rename: 'RenameProfile', duplicate: 'DuplicateProfile', export: 'ExportProfile', import: 'ImportProfile' },
      // OBS itself won't switch profiles while an output is running
      liveBlock: (live) => live.any,
      switchHelp: 'Stop streaming, recording and the replay buffer before switching profiles: the outputs use this profile\'s settings.',
      beforeSwitch: async () => {
        const settings = await import('./settings.js');
        return settings.panel.beforeLeave();
      },
    });
  },
  unmount() {
    inst?.destroy();
    inst = null;
  },
};
