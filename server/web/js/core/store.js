// A small shared store: keys hold plain values; set() notifies the key's subscribers when the value changes.
// Shared OBS state (program, scenes, outputs…) lives here so panels don't each ask OBS for it (docs/ctd/web-ui.md).

export function createStore(initial = {}) {
  const values = new Map(Object.entries(initial));
  const subs = new Map(); // key -> Set(fn)

  const store = {
    get: (key) => values.get(key),
    set(key, value) {
      if (values.get(key) === value && (typeof value !== 'object' || value === null)) return;
      values.set(key, value);
      for (const fn of [...(subs.get(key) || [])]) {
        try {
          fn(value, key);
        } catch (err) {
          console.error(err);
        }
      }
    },
    // shallow-merges an object value
    patch(key, partial) {
      store.set(key, { ...(values.get(key) || {}), ...partial });
    },
    // fn(value) now and on every change; returns an unsubscribe function
    on(key, fn, { now = true } = {}) {
      if (!subs.has(key)) subs.set(key, new Set());
      subs.get(key).add(fn);
      if (now && values.has(key)) fn(values.get(key), key);
      return () => subs.get(key).delete(fn);
    },
  };
  return store;
}
