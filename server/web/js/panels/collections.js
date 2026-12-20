// Scene Collections (lane W4): OBS's Scene Collection menu for a server. A collection holds the scenes and sources.
// obs-websocket: GetSceneCollectionList, SetCurrentSceneCollection, CreateSceneCollection. Duplicate, import and
// export come from the CTD plugin's requests when it has them. Rename and remove also need CTD OBS's scene collection
// hooks, so they show only where GetCapabilities says the hooks are there.

import { createNamedList } from './settings-namedlist.js';
import { ctdCall } from './settings-kit.js';

let inst = null;

export const panel = {
  id: 'collections',
  title: 'Scene Collections',
  icon: 'scenes',
  area: 'nav',
  // Relay Max (ONE-APP.md): hidden when supervised; they follow Relay's profiles (the plugin binds them)
  when: (store) => !store.get('supervised'),
  order: 12,
  mount(el, ctx) {
    inst = createNamedList(el, ctx, {
      what: 'scene collection',
      title: 'Scene Collections',
      help: 'A scene collection holds every scene and source. Switching swaps the whole show for another one.',
      listEvent: 'SceneCollectionListChanged',
      currentEvent: 'CurrentSceneCollectionChanged',
      async list(obs) {
        const r = await obs.call('GetSceneCollectionList');
        return { current: r.currentSceneCollectionName, names: r.sceneCollections || [] };
      },
      switchTo: (obs, name) => obs.call('SetCurrentSceneCollection', { sceneCollectionName: name }),
      create: (obs, name) => obs.call('CreateSceneCollection', { sceneCollectionName: name }),
      createSwitches: true,
      removeWarning: 'Its scenes and sources are deleted from the server.',
      hooks: { rename: 'sceneCollectionRename', remove: 'sceneCollectionRemove' },
      extra: {
        rename: (obs, sceneCollectionName, newSceneCollectionName) =>
          ctdCall(obs, 'RenameSceneCollection', { sceneCollectionName, newSceneCollectionName }),
        // the plugin refuses the current one; switch to another first
        remove: (obs, sceneCollectionName) => ctdCall(obs, 'DeleteSceneCollection', { sceneCollectionName }),
        duplicate: (obs, sceneCollectionName, newSceneCollectionName) =>
          ctdCall(obs, 'DuplicateSceneCollection', { sceneCollectionName, newSceneCollectionName }),
        async export(obs, sceneCollectionName) {
          const r = await ctdCall(obs, 'ExportSceneCollection', { sceneCollectionName });
          return { fileName: `${sceneCollectionName}.json`, mimeType: 'application/json', text: r.json || '{}' };
        },
        async import(obs, sceneCollectionName, json) {
          try {
            JSON.parse(json);
          } catch {
            throw new Error('that file isn\'t an OBS scene collection');
          }
          return ctdCall(obs, 'ImportSceneCollection', { sceneCollectionName, json });
        },
      },
      // switching swaps every scene on program: never while anything is out (the plugin refuses it then too)
      liveBlock: (live) => live.any,
      switchHelp: 'Stop streaming, recording and the replay buffer before switching scene collections: switching replaces every scene on program.',
    });
  },
  unmount() {
    inst?.destroy();
    inst = null;
  },
};
