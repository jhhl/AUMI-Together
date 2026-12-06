// Camera object (wiki: "Camera object"): chooses a video source (camera or test video file),
// mirrors/zooms it, and delivers small frames to the tracker plus a full-size element for display.

export class Camera {
  constructor({ video, trackWidth = 128 }) {
    this.video = video;
    this.trackWidth = trackWidth;
    this.canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    this.ctx2d = this.canvas.getContext('2d', { willReadFrequently: true });
    this.stream = null;
    this.mirrored = true;
    this.zoom = 1;
  }

  static async listCameras() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs.filter((d) => d.kind === 'videoinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
  }

  async startCamera({ facing = 'user', deviceId } = {}) {
    this.stop();
    const video = deviceId ? { deviceId: { exact: deviceId } } : { facingMode: facing };
    this.stream = await navigator.mediaDevices.getUserMedia({ video: { ...video, width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
    this.video.srcObject = this.stream;
    this.video.loop = false;
    this.mirrored = facing === 'user';
    await this.video.play();
  }

  /** Test video file or URL (like AUMI Sings' built-in test videos). */
  async startFile(fileOrUrl) {
    this.stop();
    this.video.srcObject = null;
    this.video.src = typeof fileOrUrl === 'string' ? fileOrUrl : URL.createObjectURL(fileOrUrl);
    this.video.loop = true;
    this.video.muted = true;
    this.mirrored = false;
    await this.video.play();
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.video.src?.startsWith('blob:')) URL.revokeObjectURL(this.video.src);
    this.video.removeAttribute('src');
    this.video.srcObject = null;
  }

  get running() { return this.video.readyState >= 2 && !this.video.paused; }

  /** Downscaled, mirrored, zoomed frame for trackers. */
  grab(time = performance.now()) {
    const v = this.video;
    if (!this.running || !v.videoWidth) return null;
    const w = this.trackWidth;
    const h = Math.round((w * v.videoHeight) / v.videoWidth);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    const sw = v.videoWidth / this.zoom; const sh = v.videoHeight / this.zoom;
    const c = this.ctx2d;
    c.save();
    if (this.mirrored) { c.translate(w, 0); c.scale(-1, 1); }
    c.drawImage(v, (v.videoWidth - sw) / 2, (v.videoHeight - sh) / 2, sw, sh, 0, 0, w, h);
    c.restore();
    const img = c.getImageData(0, 0, w, h);
    return { data: img.data, width: w, height: h, time, source: v, mirrored: this.mirrored };
  }
}
