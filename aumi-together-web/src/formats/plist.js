// Apple property list reader/writer.
// AUMI iOS writes setups (.aumi) with -[NSDictionary writeToURL:] (XML plist), and
// NSUserDefaults / AirDrop / plutil can produce binary plists ("bplist00"). Both are read here.

import { toBytes, toText, startsWith } from './bytes.js';

/** Parse an XML or binary plist. Returns plain JS values (Date for <date>, Uint8Array for <data>). */
export function parsePlist(input) {
  const bytes = typeof input === 'string' ? null : toBytes(input);
  if (bytes && startsWith(bytes, 'bplist00')) return parseBinaryPlist(bytes);
  return parseXmlPlist(toText(input));
}

export function plistKind(input) {
  if (typeof input !== 'string' && startsWith(toBytes(input), 'bplist00')) return 'binary-plist';
  const t = (typeof input === 'string' ? input : toText(input)).trimStart();
  if (t.startsWith('<?xml') || t.startsWith('<!DOCTYPE plist') || t.startsWith('<plist')) return 'xml-plist';
  if (t.startsWith('{') || t.startsWith('[')) return 'json';
  return 'unknown';
}

// ---------------------------------------------------------------- XML

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? m;
  });
}

/** Minimal tokenizer: yields {type:'open'|'close'|'empty'|'text', name?, text?} */
function* tokens(xml) {
  let i = 0;
  const n = xml.length;
  while (i < n) {
    if (xml[i] === '<') {
      if (xml.startsWith('<!--', i)) { i = xml.indexOf('-->', i) + 3; if (i < 3) break; continue; }
      if (xml.startsWith('<?', i)) { i = xml.indexOf('?>', i) + 2; continue; }
      if (xml.startsWith('<![CDATA[', i)) {
        const e = xml.indexOf(']]>', i);
        yield { type: 'text', text: xml.slice(i + 9, e), raw: true };
        i = e + 3; continue;
      }
      if (xml.startsWith('<!', i)) { i = xml.indexOf('>', i) + 1; continue; }
      const e = xml.indexOf('>', i);
      if (e < 0) throw new Error('Unterminated tag in plist');
      let body = xml.slice(i + 1, e).trim();
      i = e + 1;
      if (body[0] === '/') { yield { type: 'close', name: body.slice(1).trim() }; continue; }
      const empty = body.endsWith('/');
      if (empty) body = body.slice(0, -1).trim();
      const name = body.split(/\s/, 1)[0];
      yield { type: empty ? 'empty' : 'open', name };
    } else {
      const e = xml.indexOf('<', i);
      const text = xml.slice(i, e < 0 ? n : e);
      i = e < 0 ? n : e;
      yield { type: 'text', text };
    }
  }
}

export function parseXmlPlist(xml) {
  const it = tokens(xml);
  let tok = it.next();
  const peek = () => tok.value;
  const advance = () => { const v = tok.value; tok = it.next(); return v; };
  const skipWs = () => { while (!tok.done && peek().type === 'text' && !peek().raw && !peek().text.trim()) advance(); };

  function readText(name) {
    let s = '';
    while (!tok.done && peek().type === 'text') { const t = advance(); s += t.raw ? t.text : decodeEntities(t.text); }
    const c = advance();
    if (!c || c.type !== 'close' || c.name !== name) throw new Error(`Expected </${name}>`);
    return s;
  }

  function readValue() {
    skipWs();
    const t = advance();
    if (!t) throw new Error('Unexpected end of plist');
    if (t.type === 'empty') {
      switch (t.name) {
        case 'true': return true;
        case 'false': return false;
        case 'dict': return {};
        case 'array': return [];
        case 'string': return '';
        case 'data': return new Uint8Array(0);
        default: throw new Error(`Unexpected <${t.name}/>`);
      }
    }
    if (t.type !== 'open') throw new Error(`Unexpected token ${t.type} ${t.name ?? ''}`);
    switch (t.name) {
      case 'plist': {
        skipWs();
        if (peek()?.type === 'close') { advance(); return undefined; }
        const v = readValue(); skipWs(); advance(); return v;
      }
      case 'dict': {
        const out = {};
        for (;;) {
          skipWs();
          if (peek().type === 'close') { advance(); return out; }
          const k = advance();
          if (k.type === 'empty' && k.name === 'key') { out[''] = readValue(); continue; }
          if (k.type !== 'open' || k.name !== 'key') throw new Error('Expected <key> in <dict>');
          const key = readText('key');
          out[key] = readValue();
        }
      }
      case 'array': {
        const out = [];
        for (;;) {
          skipWs();
          if (peek().type === 'close') { advance(); return out; }
          out.push(readValue());
        }
      }
      case 'string': return readText('string');
      case 'integer': return Number.parseInt(readText('integer').trim(), 10);
      case 'real': return Number.parseFloat(readText('real').trim());
      case 'date': return new Date(readText('date').trim());
      case 'data': return base64ToBytes(readText('data').replace(/\s+/g, ''));
      case 'true': readText('true'); return true;
      case 'false': readText('false'); return false;
      default: throw new Error(`Unknown plist element <${t.name}>`);
    }
  }

  // find the <plist> root (or a bare value)
  skipWs();
  return readValue();
}

function base64ToBytes(b64) {
  if (typeof atob === 'function') {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}
function bytesToBase64(bytes) {
  if (typeof btoa === 'function') { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); }
  return Buffer.from(bytes).toString('base64');
}

// ---------------------------------------------------------------- binary

export function parseBinaryPlist(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const t = bytes.length - 32;
  const offsetSize = bytes[t + 6];
  const refSize = bytes[t + 7];
  const numObjects = Number(dv.getBigUint64(t + 8));
  const topObject = Number(dv.getBigUint64(t + 16));
  const tableOffset = Number(dv.getBigUint64(t + 24));

  const readUInt = (off, size) => {
    let v = 0;
    for (let i = 0; i < size; i++) v = v * 256 + bytes[off + i];
    return v;
  };
  const offsets = new Array(numObjects);
  for (let i = 0; i < numObjects; i++) offsets[i] = readUInt(tableOffset + i * offsetSize, offsetSize);

  const cache = new Map();
  function readCount(off, low) {
    if (low !== 0xf) return { count: low, start: off + 1 };
    const marker = bytes[off + 1];
    const size = 1 << (marker & 0xf);
    return { count: readUInt(off + 2, size), start: off + 2 + size };
  }
  function obj(ref) {
    if (cache.has(ref)) return cache.get(ref);
    const off = offsets[ref];
    const m = bytes[off];
    const hi = m >> 4, lo = m & 0xf;
    let v;
    switch (hi) {
      case 0x0: v = lo === 8 ? false : lo === 9 ? true : null; break;
      case 0x1: {
        const size = 1 << lo;
        if (size === 8) v = Number(dv.getBigInt64(off + 1));
        else if (size === 16) v = Number(dv.getBigInt64(off + 9));
        else v = readUInt(off + 1, size);
        break;
      }
      case 0x2: v = lo === 2 ? dv.getFloat32(off + 1) : dv.getFloat64(off + 1); break;
      case 0x3: v = new Date(Date.UTC(2001, 0, 1) + dv.getFloat64(off + 1) * 1000); break;
      case 0x4: { const { count, start } = readCount(off, lo); v = bytes.slice(start, start + count); break; }
      case 0x5: { const { count, start } = readCount(off, lo); v = new TextDecoder('latin1').decode(bytes.subarray(start, start + count)); break; }
      case 0x6: { const { count, start } = readCount(off, lo); v = new TextDecoder('utf-16be').decode(bytes.subarray(start, start + count * 2)); break; }
      case 0x8: v = { UID: readUInt(off + 1, lo + 1) }; break;
      case 0xa: case 0xc: {
        const { count, start } = readCount(off, lo);
        v = [];
        cache.set(ref, v);
        for (let i = 0; i < count; i++) v.push(obj(readUInt(start + i * refSize, refSize)));
        break;
      }
      case 0xd: {
        const { count, start } = readCount(off, lo);
        v = {};
        cache.set(ref, v);
        for (let i = 0; i < count; i++) {
          const k = obj(readUInt(start + i * refSize, refSize));
          v[k] = obj(readUInt(start + (count + i) * refSize, refSize));
        }
        break;
      }
      default: throw new Error(`Unsupported bplist marker 0x${m.toString(16)}`);
    }
    cache.set(ref, v);
    return v;
  }
  return obj(topObject);
}

// ---------------------------------------------------------------- writer (XML)

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Serialize a JS value as an XML plist (for exporting legacy-compatible .aumi files). */
export function writeXmlPlist(value) {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
  ];
  const w = (v, ind) => {
    const p = '\t'.repeat(ind);
    if (v === true) return lines.push(`${p}<true/>`);
    if (v === false) return lines.push(`${p}<false/>`);
    if (typeof v === 'number') return lines.push(Number.isInteger(v) ? `${p}<integer>${v}</integer>` : `${p}<real>${v}</real>`);
    if (typeof v === 'string') return lines.push(`${p}<string>${esc(v)}</string>`);
    if (v instanceof Date) return lines.push(`${p}<date>${v.toISOString().replace(/\.\d+Z$/, 'Z')}</date>`);
    if (v instanceof Uint8Array) return lines.push(`${p}<data>${bytesToBase64(v)}</data>`);
    if (Array.isArray(v)) {
      if (!v.length) return lines.push(`${p}<array/>`);
      lines.push(`${p}<array>`); v.forEach((x) => w(x, ind + 1)); return lines.push(`${p}</array>`);
    }
    if (v && typeof v === 'object') {
      const keys = Object.keys(v).filter((k) => v[k] !== undefined && v[k] !== null);
      if (!keys.length) return lines.push(`${p}<dict/>`);
      lines.push(`${p}<dict>`);
      for (const k of keys) { lines.push(`${p}\t<key>${esc(k)}</key>`); w(v[k], ind + 1); }
      return lines.push(`${p}</dict>`);
    }
    return lines.push(`${p}<string></string>`);
  };
  w(value, 0);
  lines.push('</plist>', '');
  return lines.join('\n');
}
