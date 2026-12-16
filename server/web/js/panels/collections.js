// Scene Collections (lane W4): OBS's Scene Collection menu for a server. A collection holds the scenes and sources.
// obs-websocket: GetSceneCollectionList, SetCurrentSceneCollection, CreateSceneCollection. Remove, rename,
// duplicate, import and export come from the CTD plugin's vendor requests when it has them.

import { createNamedList } from './settings-namedlist.js';

let inst = null;

export const panel = {
  id: 'collections',
  title: 'Scene Collections',
  icon: 'collection',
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
      vendor: {
        remove: 'RemoveSceneCollection', rename: 'RenameSceneCollection', duplicate: 'DuplicateSceneCollection',
        export: 'ExportSceneCollection', import: 'ImportSceneCollection',
      },
      // switching swaps every scene on program: never while the show is out
      liveBlock: (live) => live.streaming || live.recording,
      switchHelp: 'Stop streaming and recording before switching scene collections: switching replaces every scene on program.',
    });
  },
  unmount() {
    inst?.destroy();
    inst = null;
  },
};
