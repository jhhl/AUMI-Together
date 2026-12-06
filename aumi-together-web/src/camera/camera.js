// Camera object (wiki: "Camera object"): chooses a video source (any camera the browser can see,
// or a test video file) and turns it into images with one shared transform:
//   rotate (0/90/180/270) → digital zoom (crop to the center) → fit to the screen's shape
//   → mirror → brightness/contrast.
// The same transform makes the small frames the trackers see and the picture drawn on the
// play screen, so tracker positions line up with what is shown.

/** AUMI iOS camera presets (cameraPreset index). */
export const RESOLUTIONS = [
  { id: 0, label: '192×144', width: 192, height: 144 },
  { id: 1, label: '352×288', width: 352, height: 288 },
  { id: 2, label: '640×480', width: 640, height: 480 },
  { id: 3, label: '1280×720', width: 1280, height: 720 },
];

export class Camera {
  constructor({ video }) {
    this.video = video;
    this.canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    this.ctx2d = this.canvas.getContext('2d', { willReadFrequently: true });
    this.stream = null;
    this.source = null; // { kind: 'camera', deviceId, facing } | { kind: 'file', name }
    this.opts = { rotate: 0, mirror: true, zoom: 1, brightness: 1, contrast: 1, preset: 1 };
  }

  /** rotate, mirror, zoom, brightness, contrast, preset (resolution index) */
  configure(o) { Object.assign(this.opts, Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))); }
  set zoom(z) { this.opts.zoom = z; }
  get zoom() { return this.opts.zoom; }

  static async listCameras() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs.filter((d) => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
  }

  /** Start a camera: a specific device, or the front ('user') / back ('environment') camera. */
  async startCamera({ facing = 'user', deviceId = '', preset = this.opts.preset } = {}) {
    this.stop();
    const r = RESOLUTIONS[preset] ?? RESOLUTIONS[1];
    const which = deviceId ? { deviceId: { exact: deviceId } } : { facingMode: facing };
    this.stream = await navigator.mediaDevices.getUserMedia({ video: { ...which, width: { ideal: r.width }, height: { ideal: r.height } }, audio: false });
    this.video.srcObject = this.stream;
    this.video.loop = false;
    const settings = this.stream.getVideoTracks()[0]?.getSettings?.() ?? {};
    this.source = { kind: 'camera', deviceId: settings.deviceId ?? deviceId, facing: settings.facingMode ?? facing };
    this.opts.preset = preset;
    await this.video.play();
  }

  /** Test video file or URL (like AUMI Sings' built-in test videos). */
  async startFile(fileOrUrl) {
    this.stop();
    this.video.srcObject = null;
    this.video.src = typeof fileOrUrl === 'string' ? fileOrUrl : URL.createObjectURL(fileOrUrl);
    this.video.loop = true;
    this.video.muted = true;
    this.source = { kind: 'file', name: typeof fileOrUrl === 'string' ? fileOrUrl : fileOrUrl.name };
    await this.video.play();
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.source = null;
    if (this.video.src?.startsWith('blob:')) URL.revokeObjectURL(this.video.src);
    this.video.removeAttribute('src');
    this.video.srcObject = null;
  }

  get running() { return this.video.readyState >= 2 && !this.video.paused; }

  /** Size the camera delivers (after rotation), or null. */
  get size() {
    const v = this.video;
    if (!v.videoWidth) return null;
    return this.opts.rotate % 180 ? { width: v.videoHeight, height: v.videoWidth } : { width: v.videoWidth, height: v.videoHeight };
  }

  /**
   * Draw the transformed image into a 2D context, filling w×h (cover fit).
   * @returns {boolean} false if there is no image yet
   */
  render(ctx, w, h) {
    const v = this.video;
    const sz = this.size;
    if (!sz || !this.running) return false;
    const { rotate, mirror, zoom, brightness, contrast } = this.opts;
    // crop in rotated space: zoom into the center, then match the target's shape
    let cw = sz.width / zoom; let ch = sz.height / zoom;
    if (cw / ch > w / h) cw = ch * (w / h); else ch = cw / (w / h);
    ctx.save();
    if (brightness !== 1 || contrast !== 1) ctx.filter = `brightness(${brightness}) contrast(${contrast})`;
    ctx.translate(w / 2, h / 2);
    ctx.scale(w / cw, h / ch);
    if (mirror) ctx.scale(-1, 1);
    ctx.rotate((rotate * Math.PI) / 180);
    ctx.drawImage(v, -v.videoWidth / 2, -v.videoHeight / 2);
    ctx.restore();
    return true;
  }

  /**
   * Small transformed frame for trackers, shaped like the play screen (aspect = width/height).
   * Its width follows the resolution and zoom like AUMI (zooming in tracks fewer pixels, so it
   * is faster), between 96 and 320 pixels.
   */
  grab(time = performance.now(), aspect = 4 / 3) {
    const sz = this.size;
    if (!sz || !this.running) return null;
    const res = RESOLUTIONS[this.opts.preset] ?? RESOLUTIONS[1];
    const w = Math.max(96, Math.min(320, Math.round(res.width / this.opts.zoom)));
    const h = Math.max(8, Math.round(w / aspect));
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    const c = this.ctx2d;
    c.clearRect(0, 0, w, h);
    this.render(c, w, h);
    const image = c.getImageData(0, 0, w, h);
    return { data: image.data, image, width: w, height: h, time };
  }
}
