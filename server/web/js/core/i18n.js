// t(text, vars): every user-facing string goes through it. Keys are the English text itself, so a missing
// translation shows English. {name} placeholders are replaced from vars.
const catalog = {};

export function t(text, vars) {
  const s = catalog[text] || text;
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
}

export function addTranslations(entries) {
  Object.assign(catalog, entries);
}
