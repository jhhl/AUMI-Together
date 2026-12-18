// SampleCache: lazy loading + two-level caching of instrument samples.
//
//  level 1  decoded AudioBuffers in memory, LRU-bounded by bytes (Float32 * channels * frames)
//  level 2  encoded bytes on disk: Cache Storage for URL sources (survives reloads, works
//           offline), IndexedDB blobs for imported sources
//
// - Requests for the same sample are de-duplicated while in flight.
// - prefetch() queues low-priority loads with bounded concurrency; get() jumps the queue.
// - Pinned keys (the sounds on screen right now) are never evicted.
// The class is environment-agnostic: fetching and decoding are injected so it can be tested in Node.

export const SILENCE = Symbol('silence');

export function srcKey(src) {
  if (!src) return '';
  if (src.silence) return 'silence:';
  if (src.url) return `url:${src.url}`;
  if (src.blob) return `blob:${src.blob}`;
  return JSON.stringify(src);
}

export class SampleCache {
  /**
   * @param {object} o
   * @param {(src:object)=>Promise<ArrayBuffer>} o.loadBytes
   * @param {(bytes:ArrayBuffer)=>Promise<{length:number, numberOfChannels:number}>} o.decode
   * @param {number} [o.maxBytes] decoded-memory budget
   * @param {number} [o.concurrency] parallel background loads
   */
  constructor({ loadBytes, decode, maxBytes = 96 * 1024 * 1024, concurrency = 4 }) {
    this.loadBytes = loadBytes;
    this.decode = decode;
    this.maxBytes = maxBytes;
    this.concurrency = concurrency;
    this.lru = new Map(); // key -> {buffer, bytes}
    this.inflight = new Map(); // key -> Promise
    this.queue = []; // {key, src, priority}
    this.active = 0;
    this.pinned = new Set();
    this.bytes = 0;
    this.stats = { hits: 0, misses: 0, evictions: 0, errors: 0 };
    this.listeners = new Set();
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(ev) { for (const fn of this.listeners) fn(ev, this); }

  has(src) { return this.lru.has(srcKey(src)); }

  /** Peek without loading (for the audio thread hot path). */
  peek(src) {
    const k = srcKey(src);
    const e = this.lru.get(k);
    if (!e) return null;
    this.lru.delete(k); this.lru.set(k, e); // refresh LRU position
    return e.buffer;
  }

  /** Load now (high priority). Resolves to an AudioBuffer (or SILENCE). */
  get(src) {
    if (src?.silence) return Promise.resolve(SILENCE);
    const k = srcKey(src);
    const hit = this.peek(src);
    if (hit) { this.stats.hits++; return Promise.resolve(hit); }
    if (this.inflight.has(k)) return this.inflight.get(k);
    // pull it out of the background queue if it was waiting there
    this.queue = this.queue.filter((q) => q.key !== k);
    return this.#load(k, src);
  }

  /** Queue background loads, in order. priority: lower runs first. */
  prefetch(srcs, priority = 10) {
    for (const src of srcs) {
      if (!src || src.silence) continue;
      const k = srcKey(src);
      if (this.lru.has(k) || this.inflight.has(k) || this.queue.some((q) => q.key === k)) continue;
      this.queue.push({ key: k, src, priority });
    }
    this.queue.sort((a, b) => a.priority - b.priority);
    this.#pump();
  }

  /** Keep these in memory (the current screen). Replaces the previous pin set. */
  pin(srcs) {
    this.pinned = new Set(srcs.map(srcKey));
    this.#evict();
  }

  cancelPrefetch() { this.queue = []; }

  #pump() {
    while (this.active < this.concurrency && this.queue.length) {
      const { key, src } = this.queue.shift();
      this.active++;
      this.#load(key, src).catch(() => {}).finally(() => { this.active--; this.#pump(); });
    }
  }

  #load(key, src) {
    this.stats.misses++;
    this.emit({ type: 'loading', key });
    const p = (async () => {
      try {
        const bytes = await this.loadBytes(src);
        const buffer = await this.decode(bytes);
        const size = buffer.length * buffer.numberOfChannels * 4;
        this.lru.set(key, { buffer, bytes: size });
        this.bytes += size;
        this.#evict();
        this.emit({ type: 'loaded', key });
        return buffer;
      } catch (err) {
        this.stats.errors++;
        this.emit({ type: 'error', key, error: err });
        throw err;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, p);
    return p;
  }

  #evict() {
    if (this.bytes <= this.maxBytes) return;
    for (const [k, e] of this.lru) {
      if (this.bytes <= this.maxBytes) break;
      if (this.pinned.has(k)) continue;
      this.lru.delete(k);
      this.bytes -= e.bytes;
      this.stats.evictions++;
    }
  }

  summary() {
    return { entries: this.lru.size, mb: +(this.bytes / 1048576).toFixed(1), queued: this.queue.length, loading: this.inflight.size, ...this.stats };
  }
}

// ---------------------------------------------------------------- browser wiring

const CACHE_NAME = 'aumi-samples-v1';

/** Byte loader for the browser: Cache Storage for URLs, IndexedDB for imported blobs. */
export function browserByteLoader({ blobStore }) {
  const cachesAvailable = typeof caches !== 'undefined';
  return async (src) => {
    if (src.blob) {
      const blob = await blobStore.get(src.blob);
      if (!blob) throw new Error(`Missing imported sample ${src.blob}`);
      return blob.arrayBuffer();
    }
    if (src.url) {
      const url = new URL(src.url, document.baseURI).href;
      if (cachesAvailable) {
        const cache = await caches.open(CACHE_NAME);
        const hit = await cache.match(url);
        if (hit) return hit.arrayBuffer();
        const res = await fetch(url);
        if (!res.ok) throw new Error(`${res.status} ${url}`);
        await cache.put(url, res.clone());
        return res.arrayBuffer();
      }
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${res.status} ${url}`);
      return res.arrayBuffer();
    }
    throw new Error('Unknown sample source');
  };
}

export async function clearDiskCache() {
  if (typeof caches !== 'undefined') await caches.delete(CACHE_NAME);
}
