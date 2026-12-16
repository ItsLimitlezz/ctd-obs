// Lane W2's additions to ctx.ui. Only W2 edits this file; js/ui/index.js re-exports it.
// For the Sources, Scenes and Mixer context menus (OBS's Filters / Copy Filters / Paste Filters):
//   ...ctx.ui.filterMenuItems(ctx, { sourceName, sourceType: 'input' | 'scene' })
// or ctx.ui.openFilters / copyFilters / pasteFilters / hasCopiedFilters.
export { openFilters, copyFilters, pasteFilters, hasCopiedFilters, filterMenuItems } from '../../panels/filters.js';
