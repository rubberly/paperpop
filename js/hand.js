// Hand tracking for Infinite Paper:
//  1. your real hand is drawn IN FRONT of the virtual ink (occlusion)
//  2. pinch thumb + index (like holding a pen) — or point one finger — to write on the real sheet
const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

class OneEuro {
  constructor(minCutoff = 1.2, beta = 0.02) { this.mc = minCutoff; this.beta = beta; this.x = null; this.dx = 0; this.t = 0; }
  a(c, dt) { const tau = 1 / (2 * Math.PI * c); return 1 / (1 + tau / dt); }
  f(x, t) {
    if (this.x === null) { this.x = x; this.t = t; return x; }
    const dt = Math.max(1e-3, (t - this.t) / 1000); this.t = t;
    this.dx += this.a(1, dt) * ((x - this.x) / dt - this.dx);
    this.x += this.a(this.mc + this.beta * Math.abs(this.dx), dt) * (x - this.x);
    return this.x;
  }
  reset() { this.x = null; this.dx = 0; }
}

function hull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

export class HandPen {
  constructor(paper, canvas) {
    this.paper = paper;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.mask = document.createElement('canvas');
    this.mctx = this.mask.getContext('2d', { willReadFrequently: true });
    this.mode = 'pinch';      // 'pinch' | 'point' | 'off'
    this.landmarker = null;
    this.loading = null;
    this.present = false;
    this.down = false;
    this.lastT = -1;
    this.lostFrames = 0;
    this.fx = new OneEuro(); this.fy = new OneEuro();
    this.paperLum = 200;
    new ResizeObserver(() => this.size()).observe(canvas.parentElement);
    this.size();
  }

  size() {
    const el = this.canvas.parentElement, d = Math.min(1.5, devicePixelRatio || 1);
    this.canvas.width = Math.max(1, el.clientWidth * d);
    this.canvas.height = Math.max(1, el.clientHeight * d);
    this.ctx.setTransform(d, 0, 0, d, 0, 0);
  }

  async load(onStatus) {
    if (this.landmarker) return true;
    if (!this.loading) {
      this.loading = (async () => {
        onStatus && onStatus('Loading hand tracking…');
        const { FilesetResolver, HandLandmarker } = await import(MP + '/vision_bundle.mjs');
        const files = await FilesetResolver.forVisionTasks(MP + '/wasm');
        const opts = d => ({ baseOptions: { modelAssetPath: MODEL, delegate: d }, runningMode: 'VIDEO', numHands: 1,
          minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5 });
        try { this.landmarker = await HandLandmarker.createFromOptions(files, opts('GPU')); }
        catch (e) { this.landmarker = await HandLandmarker.createFromOptions(files, opts('CPU')); }
        return true;
      })().catch(() => { this.loading = null; return false; });
    }
    return this.loading;
  }

  clear() {
    const el = this.canvas.parentElement;
    this.ctx.clearRect(0, 0, el.clientWidth, el.clientHeight);
  }

  stop() {
    if (this.down) this.paper.endStroke();
    this.down = false; this.present = false;
    this.clear();
  }

  // Called every animation frame while the camera runs.
  update(now) {
    const v = this.paper.video;
    if (this.mode === 'off' || !this.landmarker || !v.videoWidth) { if (this.present) this.stop(); return; }
    if (v.currentTime === this.lastT) return;
    this.lastT = v.currentTime;
    let res;
    try { res = this.landmarker.detectForVideo(v, now); } catch (e) { return; }
    const lm = res && res.landmarks && res.landmarks[0];
    if (!lm) {
      if (++this.lostFrames > 4 && this.present) {
        this.stop();
        this.fx.reset(); this.fy.reset();
        this.paper.handStatus(null);
      }
      return;
    }
    this.lostFrames = 0;
    this.present = true;

    const vw = v.videoWidth, vh = v.videoHeight;
    const el = this.canvas.parentElement, W = el.clientWidth, H = el.clientHeight;
    const s = Math.max(W / vw, H / vh), ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
    const P = lm.map(p => [p.x * vw, p.y * vh]); // video pixels
    const dist = (a, b) => Math.hypot(P[a][0] - P[b][0], P[a][1] - P[b][1]);
    const scale = dist(0, 9) || 1;

    // ---- pen gesture
    let wantDown = false, tip;
    if (this.mode === 'pinch') {
      const pinch = dist(4, 8) / scale;
      wantDown = this.down ? pinch < 0.5 : pinch < 0.32;
      tip = [(P[4][0] + P[8][0]) / 2, (P[4][1] + P[8][1]) / 2];
    } else {
      const ext = f => dist(0, f) > dist(0, f - 2) * 1.12;     // tip further than PIP joint
      const curled = f => dist(0, f) < dist(0, f - 2) * 1.05;
      wantDown = ext(8) && curled(12) && curled(16) && curled(20);
      tip = P[8];
    }
    const sx = this.fx.f(tip[0] * s + ox, now), sy = this.fy.f(tip[1] * s + oy, now);

    if (wantDown && !this.down) { this.down = true; this.paper.beginStroke(sx, sy); }
    else if (wantDown && this.down) this.paper.extendStroke(sx, sy);
    else if (!wantDown && this.down) { this.down = false; this.paper.endStroke(); }
    this.paper.handStatus(this.down ? 'writing' : 'hover');

    // ---- occlusion: paint the real hand back over the ink
    this.drawOcclusion(P, vw, vh, s, ox, oy, W, H);

    // ---- cursor
    const c = this.ctx;
    c.save();
    c.beginPath(); c.arc(sx, sy, this.down ? 7 : 11, 0, Math.PI * 2);
    c.lineWidth = 3;
    c.strokeStyle = this.down ? this.paper.color : 'rgba(255,255,255,.95)';
    c.fillStyle = this.down ? this.paper.color : 'rgba(255,255,255,.15)';
    c.fill(); c.stroke();
    c.restore();
  }

  drawOcclusion(P, vw, vh, s, ox, oy, W, H) {
    const c = this.ctx;
    c.clearRect(0, 0, W, H);
    const mw = 256, mh = Math.round(mw * vh / vw), k = mw / vw;
    if (this.mask.width !== mw || this.mask.height !== mh) { this.mask.width = mw; this.mask.height = mh; }
    const m = this.mctx;
    m.globalCompositeOperation = 'source-over';
    m.drawImage(this.paper.video, 0, 0, mw, mh);
    const img = m.getImageData(0, 0, mw, mh), d = img.data;

    // hand region: convex hull of landmarks, pushed outwards (covers fingers' width + pen)
    const pts = P.map(p => [p[0] * k, p[1] * k]);
    const cx = pts.reduce((a, p) => a + p[0], 0) / 21, cy = pts.reduce((a, p) => a + p[1], 0) / 21;
    const sc = Math.hypot(pts[0][0] - pts[9][0], pts[0][1] - pts[9][1]);
    const pad = sc * 0.28;
    const hl = hull(pts).map(([x, y]) => { const dx = x - cx, dy = y - cy, l = Math.hypot(dx, dy) || 1; return [x + dx / l * pad, y + dy / l * pad]; });
    // the forearm continues past the wrist, away from the fingers
    const ax = pts[0][0] - pts[9][0], ay = pts[0][1] - pts[9][1], al = Math.hypot(ax, ay) || 1;
    const arm = [pts[0][0] + ax / al * mw * 2, pts[0][1] + ay / al * mw * 2];

    const hm = document.createElement('canvas'); // region mask
    hm.width = mw; hm.height = mh;
    const hx = hm.getContext('2d');
    hx.fillStyle = '#fff';
    hx.beginPath(); hl.forEach(([x, y], i) => i ? hx.lineTo(x, y) : hx.moveTo(x, y)); hx.closePath(); hx.fill();
    hx.lineCap = 'round'; hx.strokeStyle = '#fff'; hx.lineWidth = sc * 1.25;
    hx.beginPath(); hx.moveTo(pts[0][0], pts[0][1]); hx.lineTo(arm[0], arm[1]); hx.stroke();
    const region = hx.getImageData(0, 0, mw, mh).data;

    // paper brightness: bright pixels outside the hand region
    const hist = new Uint32Array(256); let n = 0;
    for (let i = 0; i < mw * mh; i += 3) {
      if (region[i * 4 + 3]) continue;
      const p = i * 4; hist[(d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8]++; n++;
    }
    if (n > 50) { let acc = 0; for (let l = 255; l >= 0; l--) { acc += hist[l]; if (acc > n * 0.2) { this.paperLum = this.paperLum * 0.8 + l * 0.2; break; } } }
    const darkT = this.paperLum * 0.86;

    // occluder = inside the hand region AND not blank paper (skin, sleeve, pen)
    for (let i = 0, p = 0; i < mw * mh; i++, p += 4) {
      if (!region[p + 3]) { d[p + 3] = 0; continue; }
      const r = d[p], g = d[p + 1], b = d[p + 2];
      const lum = (r * 77 + g * 150 + b * 29) >> 8;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      d[p + 3] = lum < darkT || chroma > 30 ? 255 : 0;
    }
    m.putImageData(img, 0, 0);

    // composite: full-res video, kept only where the (softened) mask says "hand"
    c.save();
    c.drawImage(this.paper.video, ox, oy, vw * s, vh * s);
    c.globalCompositeOperation = 'destination-in';
    c.filter = 'blur(2px)';
    c.drawImage(this.mask, ox, oy, vw * s, vh * s);
    c.restore();
  }
}
