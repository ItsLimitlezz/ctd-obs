// Profiles (lane W4): OBS's Profile menu for a server. A profile holds Settings (stream target, output, video).
// obs-websocket: GetProfileList, SetCurrentProfile, CreateProfile, RemoveProfile. Rename, duplicate, import and
// export come from the CTD plugin's vendor requests when it has them.

import { createNamedList } from './settings-namedlist.js';
import { ctdCall } from './settings-kit.js';

const PROFILE_FORMAT = 'ctd-obs-profile';

let inst = null;

export const panel = {
  id: 'profiles',
  title: 'Profiles',
  icon: 'profiles',
  area: 'nav',
  // Relay Max (ONE-APP.md): hidden when supervised; they follow Relay's profiles (the plugin binds them)
  when: (store) => !store.get('supervised'),
  order: 11,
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
      // the CTD plugin's requests (plugins/ctd-live-source/docs/api.md, "Profiles and scene collections")
      extra: {
        rename: (obs, profileName, newProfileName) => ctdCall(obs, 'RenameProfile', { profileName, newProfileName }),
        duplicate: (obs, profileName, newProfileName) => ctdCall(obs, 'DuplicateProfile', { profileName, newProfileName }),
        // the stream key stays masked in the file: a profile file is safe to share
        async export(obs, profileName) {
          const r = await ctdCall(obs, 'ExportProfile', { profileName });
          return {
            fileName: `${profileName}.ctd-profile.json`, mimeType: 'application/json',
            text: JSON.stringify({ format: PROFILE_FORMAT, version: 1, profileName, files: r.files || {} }, null, 2),
          };
        },
        async import(obs, profileName, text) {
          let data;
          try {
            data = JSON.parse(text);
          } catch {
            throw new Error('that file isn\'t a CTD OBS profile');
          }
          if (!data || data.format !== PROFILE_FORMAT || !data.files || !data.files['basic.ini']) throw new Error('that file isn\'t a CTD OBS profile');
          return ctdCall(obs, 'ImportProfile', { profileName, files: data.files });
        },
      },
      exportNote: 'Exported profiles leave the stream key out; type it again after importing.',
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
