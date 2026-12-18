// Minimal WAV encoder used when converting embedded PCM (SoundFont) into
// stand-alone sample blobs the SampleCache can store and decode like any other file.

/**
 * @param {Int16Array|Float32Array[]} channels mono Int16Array or array of channel arrays
 * @param {number} sampleRate
 * @param {{loopStart?:number, loopEnd?:number, rootNote?:number}} [smpl] optional 'smpl' chunk
 */
export function encodeWav(channels, sampleRate, smpl) {
  const chans = Array.isArray(channels) ? channels : [channels];
  const n = chans[0].length;
  const nc = chans.length;
  const dataBytes = n * nc * 2;
  const smplBytes = smpl ? 8 + 36 + 24 : 0;
  const buf = new ArrayBuffer(44 + dataBytes + smplBytes);
  const dv = new DataView(buf);
  let o = 0;
  const str = (s) => { for (const c of s) dv.setUint8(o++, c.charCodeAt(0)); };
  const u32 = (v) => { dv.setUint32(o, v, true); o += 4; };
  const u16 = (v) => { dv.setUint16(o, v, true); o += 2; };
  str('RIFF'); u32(36 + dataBytes + smplBytes); str('WAVE');
  str('fmt '); u32(16); u16(1); u16(nc); u32(sampleRate); u32(sampleRate * nc * 2); u16(nc * 2); u16(16);
  str('data'); u32(dataBytes);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nc; c++) {
      const v = chans[c][i];
      const s = chans[c] instanceof Int16Array ? v : Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
      dv.setInt16(o, s, true); o += 2;
    }
  }
  if (smpl) {
    str('smpl'); u32(36 + 24);
    u32(0); u32(0); u32(Math.round(1e9 / sampleRate)); u32(smpl.rootNote ?? 60); u32(0); u32(0); u32(0);
    u32(smpl.loopStart !== undefined ? 1 : 0); u32(0);
    u32(0); u32(0); u32(smpl.loopStart ?? 0); u32(Math.max(0, (smpl.loopEnd ?? 0) - 1)); u32(0); u32(0);
  }
  return new Uint8Array(buf);
}
