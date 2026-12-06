// Archive readers for .aumiinst files.
// AUMI iOS accepts .aumiinst made with `tar -czf x.aumiinst dir` (gzip+tar) or with
// Finder's "Compress" (zip). Plain tar is accepted too. Output: [{path, data}]

import { toBytes, startsWith, cString, decompress } from './bytes.js';

export function archiveKind(input) {
  const b = toBytes(input);
  if (b[0] === 0x1f && b[1] === 0x8b) return 'gzip';
  if (startsWith(b, 'PK\x03\x04') || startsWith(b, 'PK\x05\x06')) return 'zip';
  if (b.length > 262 && startsWith(b, 'ustar', 257)) return 'tar';
  return 'unknown';
}

/** Read any supported archive into a flat list of files (directories omitted). */
export async function readArchive(input) {
  const b = toBytes(input);
  const kind = archiveKind(b);
  if (kind === 'gzip') {
    const inner = await decompress(b, 'gzip');
    if (archiveKind(inner) === 'tar' || inner.length % 512 === 0) return readTar(inner);
    throw new Error('Gzip payload is not a tar archive');
  }
  if (kind === 'zip') return readZip(b);
  if (kind === 'tar') return readTar(b);
  throw new Error('Unrecognized archive format');
}

/** Files that are junk in macOS-made archives. */
export function isJunkPath(path) {
  return path.split('/').some((seg) => seg.startsWith('.') || seg === '__MACOSX') ;
}

// ---------------------------------------------------------------- tar

export function readTar(input) {
  const b = toBytes(input);
  const files = [];
  let off = 0;
  let longName = null;
  let paxPath = null;
  const octal = (o, n) => parseInt(cString(b, o, n).trim() || '0', 8);
  while (off + 512 <= b.length) {
    if (b.subarray(off, off + 512).every((x) => x === 0)) break;
    let name = cString(b, off, 100);
    const size = octal(off + 124, 12);
    const type = String.fromCharCode(b[off + 156] || 48);
    const prefix = startsWith(b, 'ustar', off + 257) ? cString(b, off + 345, 155) : '';
    if (prefix) name = `${prefix}/${name}`;
    const dataStart = off + 512;
    const data = b.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;

    if (type === 'L') { longName = cString(data, 0, data.length); continue; }
    if (type === 'x') {
      const text = new TextDecoder().decode(data);
      const m = text.match(/\d+ path=([^\n]*)\n/);
      if (m) paxPath = m[1];
      continue;
    }
    if (type === 'g') continue;
    const path = (paxPath ?? longName ?? name).replace(/^\.\//, '');
    longName = paxPath = null;
    if (type === '0' || type === '\0' || type === '7') files.push({ path, data });
  }
  return files;
}

// ---------------------------------------------------------------- zip

export async function readZip(input) {
  const b = toBytes(input);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // locate End Of Central Directory
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Zip: no central directory');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = [];
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Zip: bad central header');
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const nameBytes = b.subarray(p + 46, p + 46 + nameLen);
    const path = new TextDecoder(flags & 0x800 ? 'utf-8' : 'utf-8').decode(nameBytes);
    p += 46 + nameLen + extraLen + commentLen;
    if (path.endsWith('/')) continue;
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = b.subarray(start, start + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = await decompress(raw, 'deflate-raw');
    else throw new Error(`Zip: unsupported compression method ${method} for ${path}`);
    files.push({ path, data });
  }
  return files;
}
