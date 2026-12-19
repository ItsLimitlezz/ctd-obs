// Relay Max's Recordings page (hub team/plans/RELAY-MAX.md, item V): the files in the recordings folder, by name
// only. Never a path: a name is taken only if it is in the folder's own listing right now (a regular file with a
// recording's extension, not a link), and its real path must stay inside the folder.
//
//   list(dir, { recordingNow })  → { recordings: [{ name, size, duration, created, recording }], freeBytes, totalBytes }
//   resolve(dir, name)           → { file, st } | null      (null: not one of the folder's recordings)
//   range(header, size)          → { start, end } | null (whole file) | 'bad' (416)
//   duration(file)               → seconds | null          (Matroska's Info › Duration, MP4's mvhd; null if unknown)

import { open, readdir, lstat, realpath, statfs } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';

export const TYPES = {
  '.mkv': 'video/x-matroska', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.flv': 'video/x-flv',
  '.ts': 'video/mp2t', '.m4v': 'video/mp4', '.webm': 'video/webm', '.fmp4': 'video/mp4',
};
// a file written to within this long is still being written (OBS finalizing it, or recording)
const BUSY_MS = 5000;

const okName = (name) =>
  typeof name === 'string' && name.length > 0 && name.length <= 255 && name !== '.' && name !== '..' &&
  !/[/\\\0]/.test(name) && Object.hasOwn(TYPES, extname(name).toLowerCase());

async function entries(dir) {
  const out = [];
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return out;
  }
  for (const name of names) {
    if (!okName(name)) continue;
    let st;
    try {
      st = await lstat(join(dir, name));
    } catch {
      continue;
    }
    if (st.isFile()) out.push({ name, st }); // lstat: a symlink is never a file here
  }
  return out;
}

export async function resolve(dir, name) {
  if (!okName(name)) return null;
  const found = (await entries(dir)).find((e) => e.name === name);
  if (!found) return null;
  try {
    const [real, root] = await Promise.all([realpath(join(dir, name)), realpath(dir)]);
    if (!real.startsWith(root + sep)) return null;
  } catch {
    return null;
  }
  return { file: join(dir, name), st: found.st };
}

// which files are still being written: while OBS records, the newest one; and any written in the last few seconds
export function busySet(list, recordingNow, now = Date.now()) {
  const busy = new Set(list.filter((e) => now - e.st.mtimeMs < BUSY_MS).map((e) => e.name));
  if (recordingNow && list.length) busy.add(list.reduce((a, b) => (b.st.mtimeMs > a.st.mtimeMs ? b : a)).name);
  return busy;
}

export async function isBusy(dir, name, recordingNow, now = Date.now()) {
  return busySet(await entries(dir), recordingNow, now).has(name);
}

export async function list(dir, { recordingNow = false, now = Date.now() } = {}) {
  const all = await entries(dir);
  const busy = busySet(all, recordingNow, now);
  const recordings = [];
  for (const { name, st } of all) {
    const recording = busy.has(name);
    recordings.push({
      name, size: st.size, recording,
      duration: recording ? null : await duration(join(dir, name)).catch(() => null),
      created: new Date(st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs).toISOString(),
    });
  }
  recordings.sort((a, b) => (a.created < b.created ? 1 : a.created > b.created ? -1 : 0)); // newest first
  let freeBytes = null;
  let totalBytes = null;
  try {
    const fs = await statfs(dir);
    freeBytes = fs.bavail * fs.bsize;
    totalBytes = fs.blocks * fs.bsize;
  } catch {
    // unknown
  }
  return { recordings, freeBytes, totalBytes };
}

// "bytes=a-b" | "bytes=a-" | "bytes=-n" (one range; several are answered with the whole file)
export function range(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return String(header).includes(',') ? null : 'bad';
  let start;
  let end;
  if (m[1] === '') {
    const n = Number(m[2]);
    if (n === 0) return 'bad';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return 'bad';
  return { start, end };
}

// ------------------------------------------------------------------ duration, from the file itself

async function readAt(fh, pos, len) {
  const buf = Buffer.alloc(len);
  const { bytesRead } = await fh.read(buf, 0, len, pos);
  return buf.subarray(0, bytesRead);
}

// EBML variable-length integers: an element ID keeps its length marker, a size drops it
function vint(buf, pos, keepMarker) {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++;
  if (len > 8 || pos + len > buf.length) return null;
  let value = keepMarker ? first : first & (0xff >> len);
  for (let i = 1; i < len; i++) value = value * 256 + buf[pos + i];
  const unknown = !keepMarker && value === 2 ** (7 * len) - 1;
  return { value, len, unknown };
}

function matroskaDuration(buf) {
  // EBML header, then Segment (0x18538067); inside it, Info (0x1549A966) holds TimecodeScale (0x2AD7B1) and
  // Duration (0x4489, a float in TimecodeScale units, ns by default)
  let pos = 0;
  const id0 = vint(buf, pos, true);
  if (!id0 || id0.value !== 0x1a45dfa3) return null;
  const s0 = vint(buf, pos + id0.len, false);
  pos += id0.len + s0.len + s0.value;
  const seg = vint(buf, pos, true);
  if (!seg || seg.value !== 0x18538067) return null;
  const segSize = vint(buf, pos + seg.len, false);
  pos += seg.len + segSize.len;
  while (pos < buf.length) {
    const id = vint(buf, pos, true);
    const size = id && vint(buf, pos + id.len, false);
    if (!id || !size || size.unknown) return null;
    const body = pos + id.len + size.len;
    if (id.value === 0x1549a966) {
      let scale = 1e6;
      let dur = null;
      for (let p = body; p < Math.min(body + size.value, buf.length);) {
        const cid = vint(buf, p, true);
        const csize = cid && vint(buf, p + cid.len, false);
        if (!cid || !csize) break;
        const cb = p + cid.len + csize.len;
        if (cb + csize.value > buf.length) break;
        if (cid.value === 0x2ad7b1) scale = buf.readUIntBE(cb, Math.min(csize.value, 6));
        if (cid.value === 0x4489) dur = csize.value === 4 ? buf.readFloatBE(cb) : csize.value === 8 ? buf.readDoubleBE(cb) : null;
        p = cb + csize.value;
      }
      return dur !== null && Number.isFinite(dur) && dur > 0 ? (dur * scale) / 1e9 : null;
    }
    pos = body + size.value;
  }
  return null;
}

async function mp4Duration(fh, size) {
  // top-level boxes; moov may be at the end (OBS writes it on stop), so walk by seeking
  let pos = 0;
  for (let n = 0; n < 4096 && pos + 8 <= size; n++) {
    const head = await readAt(fh, pos, 16);
    if (head.length < 8) return null;
    let boxSize = head.readUInt32BE(0);
    const type = head.toString('latin1', 4, 8);
    let headLen = 8;
    if (boxSize === 1) {
      boxSize = Number(head.readBigUInt64BE(8));
      headLen = 16;
    } else if (boxSize === 0) boxSize = size - pos;
    if (boxSize < headLen) return null;
    if (type === 'moov') {
      const moov = await readAt(fh, pos + headLen, Math.min(boxSize - headLen, 1 << 20));
      for (let p = 0; p + 8 <= moov.length;) {
        const bs = moov.readUInt32BE(p);
        if (moov.toString('latin1', p + 4, p + 8) === 'mvhd') {
          const v = moov[p + 8];
          const timescale = v === 1 ? moov.readUInt32BE(p + 28) : moov.readUInt32BE(p + 20);
          const dur = v === 1 ? Number(moov.readBigUInt64BE(p + 32)) : moov.readUInt32BE(p + 24);
          return timescale > 0 && dur > 0 ? dur / timescale : null;
        }
        if (bs < 8) break;
        p += bs;
      }
      return null;
    }
    pos += boxSize;
  }
  return null;
}

export async function duration(file) {
  const ext = extname(file).toLowerCase();
  const fh = await open(file, 'r');
  try {
    if (ext === '.mkv' || ext === '.webm') {
      const d = matroskaDuration(await readAt(fh, 0, 64 * 1024));
      return d === null ? null : Math.round(d * 100) / 100;
    }
    if (ext === '.mp4' || ext === '.mov' || ext === '.m4v' || ext === '.fmp4') {
      const { size } = await fh.stat();
      const d = await mp4Duration(fh, size);
      return d === null ? null : Math.round(d * 100) / 100;
    }
    return null;
  } finally {
    await fh.close();
  }
}
