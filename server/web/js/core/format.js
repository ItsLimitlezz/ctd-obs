// Number and time formatting shared by panels (always shown in the mono face).

export function fmtBytes(n) {
  if (!n) return '0 MB';
  return n > 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`;
}

export const timecode = (tc) => (tc || '').split('.')[0];

export function mulToDb(mul) {
  return mul > 0 ? 20 * Math.log10(mul) : -Infinity;
}

export const fmtDb = (v) => (v <= -60 ? '-inf dB' : `${Number(v).toFixed(1)} dB`);
