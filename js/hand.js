// Hand tracking for Infinite Paper.
//  - draws a smooth wireframe of your hand over the page (no camera cut-out)
//  - pinch thumb + index (like holding a pen), or point one finger, to write
const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const BONES = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
const PALM = [0, 1, 5, 9, 13, 17];
const TIPS = [4, 8, 12, 16, 20];

// One Euro filter: steady when the hand is still, responsive when it moves fast
class OneEuro {
  constructor(minCutoff, beta, dCutoff = 1) { this.mc = minCutoff; this.beta = beta; this.dc = dCutoff; this.reset(); }
  reset() { this.x = null; this.dx = 0; this.t = 0; }
  a(c, dt) { const tau = 1 / (2 * Math.PI * c); return 1 / (1 + tau / dt); }
  f(x, t) {
    if (this.x === null) { this.x = x; this.t = t; return x; }
    const dt = Math.max(1e-3, (t - this.t) / 1000); this.t = t;
    this.dx += this.a(this.dc, dt) * ((x - this.x) / dt - this.dx);
    this.x += this.a(this.mc + this.beta * Math.abs(this.dx), dt) * (x - this.x);
    return this.x;
  }
}

export class HandPen {
  constructor(paper, canvas) {
    this.paper = paper;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.mode = 'pinch';      // 'pinch' | 'point' | 'off'
    this.landmarker = null;
    this.loading = null;
    this.present = false;
    this.down = false;
    this.lastDetect = 0;
    this.errors = 0;
    this.dbg = { fps: 0, frames: 0, t0: 0, delegate: '-', err: '', found: false };
    this.lastTs = 0;
    this.lost = 0;
    this.downVotes = 0; this.upVotes = 0;
    this.pinchAmt = 1;
    // per-landmark smoothing for the wireframe, separate (slightly stiffer) filter for the pen tip
    this.lf = Array.from({ length: 21 }, () => [new OneEuro(2.0, 0.012), new OneEuro(2.0, 0.012)]);
    this.pf = [new OneEuro(1.4, 0.008), new OneEuro(1.4, 0.008)];
    this.pts = null;
    new ResizeObserver(() => this.size()).observe(canvas.parentElement);
    this.size();
  }

  size() {
    const el = this.canvas.parentElement, d = Math.min(2, devicePixelRatio || 1);
    this.W = el.clientWidth; this.H = el.clientHeight;
    this.canvas.width = Math.max(1, this.W * d);
    this.canvas.height = Math.max(1, this.H * d);
    this.ctx.setTransform(d, 0, 0, d, 0, 0);
  }

  async load(onStatus) {
    if (this.landmarker) return true;
    if (!this.loading) {
      this.loading = (async () => {
        onStatus && onStatus('Loading hand tracking…');
        const { FilesetResolver, HandLandmarker } = await import(MP + '/vision_bundle.mjs');
        this.files = await FilesetResolver.forVisionTasks(MP + '/wasm');
        this.HL = HandLandmarker;
        try { await this.create('GPU'); }
        catch (e) { this.dbg.err = 'GPU: ' + e.message; await this.create('CPU'); }
        return true;
      })().catch(e => { this.dbg.err = 'load: ' + (e && e.message); this.loading = null; return false; });
    }
    return this.loading;
  }

  async create(delegate) {
    const old = this.landmarker;
    this.landmarker = null;
    try { old && old.close(); } catch (e) { /* ignore */ }
    this.landmarker = await this.HL.createFromOptions(this.files, {
      baseOptions: { modelAssetPath: MODEL, delegate }, runningMode: 'VIDEO', numHands: 1,
      minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
    });
    this.delegate = delegate;
    this.dbg.delegate = delegate;
    this.errors = 0;
    this.lastTs = 0;
  }

  // If the tracker keeps failing (some phones' GPUs), rebuild it on the CPU.
  async recover(e) {
    this.dbg.err = String(e && e.message || e).slice(0, 120);
    if (this.recovering) return;
    this.recovering = true;
    try {
      await this.create('CPU');
      this.paper.toast('Switched hand tracking to compatibility mode');
    } catch (err) { this.dbg.err = 'CPU: ' + err.message; }
    this.recovering = false;
  }

  clear() { this.ctx.clearRect(0, 0, this.W, this.H); }

  resetFilters() {
    this.lf.forEach(([a, b]) => { a.reset(); b.reset(); });
    this.pf.forEach(f => f.reset());
  }

  stop() {
    if (this.down) this.paper.endStroke();
    this.down = false; this.present = false; this.pts = null;
    this.downVotes = this.upVotes = 0;
    this.resetFilters();
    this.clear();
  }

  // Called every animation frame while the camera runs.
  update(now) {
    const v = this.paper.video;
    if (this.mode === 'off' || !this.landmarker || this.recovering || !v.videoWidth || v.readyState < 2) { if (this.present) this.stop(); return; }
    // ~40 detections/sec max (some phones never advance video.currentTime, so don't rely on it)
    if (now - this.lastDetect < 24) { this.draw(); return; }
    this.lastDetect = now;
    const ts = Math.max(Math.round(now), this.lastTs + 1); this.lastTs = ts; // MediaPipe needs increasing timestamps
    let res;
    try { res = this.landmarker.detectForVideo(v, ts); this.errors = 0; }
    catch (e) { if (++this.errors >= 3) this.recover(e); return; }
    const d = this.dbg; d.frames++;
    if (now - d.t0 > 1000) { d.fps = Math.round(d.frames * 1000 / (now - d.t0)); d.frames = 0; d.t0 = now; }
    d.found = !!(res && res.landmarks && res.landmarks.length);
    const lm = res && res.landmarks && res.landmarks[0];
    const world = res && res.worldLandmarks && res.worldLandmarks[0];

    if (!lm) {
      // short dropouts (motion blur) don't end the stroke; longer ones do
      this.lost++;
      if (this.lost === 8 && this.present) { this.stop(); this.paper.handStatus(null); }
      else if (this.lost < 8) this.draw(true);
      return;
    }
    this.lost = 0;
    this.present = true;

    // video -> screen (object-fit: cover, optional mirror)
    const vw = v.videoWidth, vh = v.videoHeight, W = this.W, H = this.H;
    const s = Math.max(W / vw, H / vh), ox = (W - vw * s) / 2, oy = (H - vh * s) / 2;
    const mir = this.paper.mirror;
    const toScreen = p => { const x = p.x * vw * s + ox; return [mir ? W - x : x, p.y * vh * s + oy]; };
    this.pts = lm.map((p, i) => { const [x, y] = toScreen(p); return [this.lf[i][0].f(x, now), this.lf[i][1].f(y, now)]; });

    // ---- gesture (3D world coordinates in metres: independent of distance to camera)
    const wd = (a, b) => world ? Math.hypot(world[a].x - world[b].x, world[a].y - world[b].y, world[a].z - world[b].z)
      : Math.hypot(lm[a].x - lm[b].x, lm[a].y - lm[b].y) * 0.09 / Math.max(1e-3, Math.hypot(lm[0].x - lm[9].x, lm[0].y - lm[9].y));
    let want, tipRaw;
    if (this.mode === 'pinch') {
      const gap = wd(4, 8);                    // thumb tip <-> index tip
      this.pinchAmt = Math.max(0, Math.min(1, (gap - 0.02) / 0.05));
      want = this.down ? gap < 0.05 : gap < 0.032;
      // write at the meeting point, nudged toward the index tip (where a pen nib would be)
      tipRaw = { x: lm[4].x * 0.35 + lm[8].x * 0.65, y: lm[4].y * 0.35 + lm[8].y * 0.65 };
    } else {
      const straight = (a, b, c) => { // angle at b close to 180°
        const ux = world[a].x - world[b].x, uy = world[a].y - world[b].y, uz = world[a].z - world[b].z;
        const vx = world[c].x - world[b].x, vy = world[c].y - world[b].y, vz = world[c].z - world[b].z;
        return (ux * vx + uy * vy + uz * vz) / (Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz) || 1) < -0.8;
      };
      const curled = f => wd(0, f) < wd(0, f - 2) * 1.08;
      want = world ? straight(5, 6, 8) && curled(12) && curled(16) && curled(20) : false;
      this.pinchAmt = want ? 0 : 1;
      tipRaw = lm[8];
    }
    const [rx, ry] = toScreen(tipRaw);
    this.tip = [this.pf[0].f(rx, now), this.pf[1].f(ry, now)];

    // debounce: 2 frames to put the pen down, 3 to lift it
    if (want) { this.downVotes++; this.upVotes = 0; } else { this.upVotes++; this.downVotes = 0; }
    if (!this.down && this.downVotes >= 2) { this.down = true; this.paper.beginStroke(this.tip[0], this.tip[1]); }
    else if (this.down && this.upVotes >= 3) { this.down = false; this.paper.endStroke(); }
    else if (this.down) this.paper.extendStroke(this.tip[0], this.tip[1]);

    this.paper.handStatus(this.down ? 'writing' : 'hover');
    this.draw();
  }

  // ---- wireframe rendering
  draw(fading = false) {
    const c = this.ctx;
    c.clearRect(0, 0, this.W, this.H);
    const P = this.pts;
    if (!P) return;
    const writing = this.down;
    const col = writing ? this.paper.color : '#22c3ff';
    c.save();
    c.globalAlpha = fading ? 0.45 : 1;
    c.lineCap = 'round'; c.lineJoin = 'round';

    const span = Math.hypot(P[0][0] - P[9][0], P[0][1] - P[9][1]) || 60;
    const lw = Math.max(2, Math.min(5, span / 28));

    // palm
    c.beginPath(); PALM.forEach((i, k) => k ? c.lineTo(P[i][0], P[i][1]) : c.moveTo(P[i][0], P[i][1])); c.closePath();
    c.fillStyle = writing ? 'rgba(255,255,255,.10)' : 'rgba(34,195,255,.10)'; c.fill();

    // bones: dark halo so it reads on white paper and on dark tables
    const bones = () => { c.beginPath(); for (const [a, b] of BONES) { c.moveTo(P[a][0], P[a][1]); c.lineTo(P[b][0], P[b][1]); } };
    bones(); c.strokeStyle = 'rgba(10,14,24,.55)'; c.lineWidth = lw + 4; c.stroke();
    bones(); c.strokeStyle = col; c.lineWidth = lw; c.stroke();

    // joints
    for (let i = 0; i < 21; i++) {
      const r = TIPS.includes(i) ? lw * 1.5 : lw * 1.05;
      c.beginPath(); c.arc(P[i][0], P[i][1], r, 0, Math.PI * 2);
      c.fillStyle = '#fff'; c.fill();
      c.lineWidth = 2; c.strokeStyle = col; c.stroke();
    }

    // pen tip: ring shrinks as you pinch, solid dot while writing
    if (this.tip) {
      const [x, y] = this.tip;
      if (writing) {
        c.beginPath(); c.arc(x, y, Math.max(3, this.paper.size * 0.6), 0, Math.PI * 2);
        c.fillStyle = this.paper.color; c.fill();
        c.lineWidth = 2; c.strokeStyle = '#fff'; c.stroke();
      } else {
        const r = 6 + this.pinchAmt * 16;
        c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2);
        c.lineWidth = 2.5; c.strokeStyle = 'rgba(10,14,24,.5)'; c.stroke();
        c.lineWidth = 1.5; c.strokeStyle = '#fff'; c.setLineDash([4, 4]); c.stroke(); c.setLineDash([]);
        c.beginPath(); c.arc(x, y, 2.5, 0, Math.PI * 2); c.fillStyle = col; c.fill();
      }
    }
    c.restore();
  }
}
