// Placeholder for lane W6: the shared properties form, rendered from the plugin's GetPropertiesSchema (lane W5).
// W6 replaces this file and keeps the export. Until then it says so instead of showing a broken form.
//   propertiesForm({ obs, kind: 'input'|'filter'|'transition', name, ... }) → { el, destroy() }

import { empty } from './empty.js';

export function propertiesForm() {
  return { el: empty({ icon: 'settings', title: 'Properties are coming soon' }), destroy() {} };
}
