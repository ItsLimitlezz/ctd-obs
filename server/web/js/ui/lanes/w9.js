// Lane W9's additions to ctx.ui. Only W9 edits this file; js/ui/index.js re-exports it.
// The preview editor and the Edit Transform dialog, for other panels (Sources' menu, the Program monitors):
//   ctx.ui.openTransform(ctx, sceneName, sceneItemId)        the Edit Transform dialog
//   ctx.ui.transformMenuItems(ctx, sceneName, ids)           [{ id, label, disabled, run }] for a Transform submenu
//   ctx.ui.applyTransformAction(ctx, sceneName, ids, action) Reset / Fit / Stretch / Centre / Flip / Rotate / Copy / Paste
//   ctx.ui.editMonitors(ctx, el), ctx.ui.createPreviewEditor(ctx, img, { sceneName })
// The selection is shared through ctx.store 'selectedSceneItem' = { sceneName, sceneItemIds, sceneItemId }; for a
// source inside a group, sceneName is the group's name (as obs-websocket expects).
export { openTransform, transformMenuItems, applyTransformAction } from '../../panels/transform.js';
export { createPreviewEditor, editMonitors } from '../preview-editor.js';
