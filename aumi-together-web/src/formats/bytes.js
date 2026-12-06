// Small byte helpers shared by the format readers.
// Every reader accepts ArrayBuffer | Uint8Array | DataView | string and works in
// both the browser and Node (no DOM APIs used).

/** @returns {Uint8Array} */
export function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  if (typeof input === 'string') return new TextEncoder().encode(input);
  throw new TypeError('Expected bytes or string');
}

export function toText(input) {
  if (typeof input === 'string') return input;
  const b = toBytes(input);
  // UTF-16 BOMs (old plists sometimes)
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  return new TextDecoder('utf-8').decode(b);
}

export function startsWith(bytes, ascii, offset = 0) {
  for (let i = 0; i < ascii.length; i++) if (bytes[offset + i] !== ascii.charCodeAt(i)) return false;
  return true;
}

/** Read a zero-terminated / zero-padded ASCII-ish string. */
export function cString(bytes, offset, maxLen) {
  let end = offset;
  const lim = Math.min(bytes.length, offset + maxLen);
  while (end < lim && bytes[end] !== 0) end++;
  return new TextDecoder('latin1').decode(bytes.subarray(offset, end));
}

export function fourCC(bytes, offset) {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

/** Decompress with the platform DecompressionStream ('gzip' | 'deflate' | 'deflate-raw'). */
export async function decompress(bytes, format) {
  const ds = new DecompressionStream(format);
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function basename(path) {
  const p = path.replace(/\/+$/, '');
  return p.slice(p.lastIndexOf('/') + 1);
}
export function extname(path) {
  const b = basename(path);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i + 1).toLowerCase() : '';
}
export function stripExt(path) {
  const i = path.lastIndexOf('.');
  const s = path.lastIndexOf('/');
  return i > s + 1 ? path.slice(0, i) : path;
}
