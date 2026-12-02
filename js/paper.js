// Infinite Paper: point your camera at any blank sheet and draw on it through your screen.
// Pages never run out and are saved on this device.
import { db } from './db.js';
import { HandPen } from './hand.js';
import { recognize } from './words.js';

const FONT = "'Caveat', 'Segoe Print', 'Bradley Hand', cursive";

export const PW = 1000, PH = 1294; // US-letter-ish page in page pixels

// ---------- projective math ----------
function solve(A, b) {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    const d = A[c][c];
    if (Math.abs(d) < 1e-12) return null;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / d;
      if (!f) continue;
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return b.map((v, i) => v / A[i][i]);
}

export function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  return h ? [...h, 1] : null;
}

function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
          B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
          C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

const apply = (H, x, y) => {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
};

const polyArea = q => {
  let s = 0;
  for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return Math.abs(s) / 2;
};

// ---------- paper detection on a small video frame ----------
function detectPaper(data, sw, sh) {
  const N = sw * sh;
  const lum = new Uint8Array(N), ok = new Uint8Array(N);
  const hist = new Uint32Array(256);
  for (let i = 0, p = 0; i < N; i++, p += 4) {
    const r = data[p], g = data[p + 1], b = data[p + 2];
    const l = (r * 77 + g * 150 + b * 29) >> 8;
    lum[i] = l; hist[l]++;
    ok[i] = Math.max(r, g, b) - Math.min(r, g, b) < 75 ? 1 : 0;
  }
  // Otsu threshold
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = N - wB; if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > best) { best = v; t = i; }
  }
  t = Math.max(t, 95);
  const mask = new Uint8Array(N);
  for (let i = 0; i < N; i++) mask[i] = lum[i] > t && ok[i] ? 1 : 0;

  // largest 4-connected bright blob
  const seen = new Uint8Array(N), q = new Int32Array(N);
  let bestStart = -1, bestCount = 0, bestEnd = 0;
  const comp = new Int32Array(N);
  let compLen = 0;
  for (let s = 0; s < N; s++) {
    if (!mask[s] || seen[s]) continue;
    let head = 0, tail = 0;
    q[tail++] = s; seen[s] = 1;
    while (head < tail) {
      const i = q[head++], x = i % sw;
      if (x > 0 && mask[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; q[tail++] = i - 1; }
      if (x < sw - 1 && mask[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; q[tail++] = i + 1; }
      if (i >= sw && mask[i - sw] && !seen[i - sw]) { seen[i - sw] = 1; q[tail++] = i - sw; }
      if (i < N - sw && mask[i + sw] && !seen[i + sw]) { seen[i + sw] = 1; q[tail++] = i + sw; }
    }
    if (tail > bestCount) { bestCount = tail; comp.set(q.subarray(0, tail)); compLen = tail; }
  }
  if (bestCount < N * 0.04) return null;

  // corners: farthest-point construction (works at any rotation)
  let cx = 0, cy = 0;
  for (let k = 0; k < compLen; k++) { cx += comp[k] % sw; cy += (comp[k] / sw) | 0; }
  cx /= compLen; cy /= compLen;
  const P = k => [comp[k] % sw, (comp[k] / sw) | 0];
  let p1 = null, d = -1;
  for (let k = 0; k < compLen; k++) { const [x, y] = P(k); const e = (x - cx) ** 2 + (y - cy) ** 2; if (e > d) { d = e; p1 = [x, y]; } }
  let p3 = null; d = -1;
  for (let k = 0; k < compLen; k++) { const [x, y] = P(k); const e = (x - p1[0]) ** 2 + (y - p1[1]) ** 2; if (e > d) { d = e; p3 = [x, y]; } }
  let p2 = null, p4 = null, dmax = 0, dmin = 0;
  const ax = p3[0] - p1[0], ay = p3[1] - p1[1];
  for (let k = 0; k < compLen; k++) {
    const [x, y] = P(k);
    const cr = ax * (y - p1[1]) - ay * (x - p1[0]);
    if (cr > dmax) { dmax = cr; p2 = [x, y]; }
    if (cr < dmin) { dmin = cr; p4 = [x, y]; }
  }
  if (!p2 || !p4) return null;
  let quad = [p1, p2, p3, p4];
  const area = polyArea(quad);
  if (area < N * 0.04 || compLen / area < 0.78) return null; // not paper-shaped

  // order clockwise (screen coords) starting at top-left
  const mx = quad.reduce((s, p) => s + p[0], 0) / 4, my = quad.reduce((s, p) => s + p[1], 0) / 4;
  quad.sort((a, b) => Math.atan2(a[1] - my, a[0] - mx) - Math.atan2(b[1] - my, b[0] - mx));
  let start = 0, m = 1e9;
  quad.forEach((p, i) => { if (p[0] + p[1] < m) { m = p[0] + p[1]; start = i; } });
  quad = [0, 1, 2, 3].map(i => quad[(start + i) % 4]);
  // expand by half a pixel-ish so edges line up with the sheet
  return quad.map(([x, y]) => [x + 0.5 + (x - mx) * 0.01, y + 0.5 + (y - my) * 0.01]);
}

// ---------- the Infinite Paper controller ----------
export class InfinitePaper {
  constructor(el, { onPop, toast }) {
    this.el = el;
    this.onPop = onPop;
    this.toast = toast || (() => {});
    this.video = el.querySelector('#paperVideo');
    this.page = el.querySelector('#pageCanvas');
    this.page.width = PW; this.page.height = PH;
    this.pctx = this.page.getContext('2d');
    this.ink = document.createElement('canvas');
    this.ink.width = PW; this.ink.height = PH;
    this.ictx = this.ink.getContext('2d');
    this.draw = el.querySelector('#drawLayer');
    this.outline = el.querySelector('#quadOutline polygon');
    this.status = el.querySelector('#paperStatus');
    this.small = document.createElement('canvas');
    this.sctx = this.small.getContext('2d', { willReadFrequently: true });

    this.n = 1; this.maxPage = 1;
    this.strokes = [];
    this.tool = 'pen'; this.color = '#1b1b1f'; this.size = 6;
    this.bg = 'blank';
    this.mode = 'off'; // 'camera' | 'flat' | 'off'
    this.locked = false;
    this.quad = null; this.H = null; this.Hinv = null;
    this.lost = 0;
    this.active = null;
    this.frameNo = 0;
    this.facing = 'environment';
    this.inkMode = 'words'; // 'words' = turn handwriting into neat text, 'draw' = keep ink as drawn
    this.pending = [];      // strokes waiting to be read as a word
    this.sheet = 'virtual'; // 'virtual' = built-in blank sheet, 'real' = track a real sheet of paper
    this.mirror = false;

    this.hand = new HandPen(this, el.querySelector('#handCanvas'));
    this.bindPointer();
    new ResizeObserver(() => {
      if (this.mode === 'flat') this.layoutFlat();
      else if (this.mode === 'camera' && this.sheet === 'virtual') this.setQuad(this.virtualQuad());
    }).observe(el);
  }

  async init() {
    if (this.hand.mode !== 'off') this.hand.load();
    if (/[?&]debug=1/.test(location.search) && !this.dbgEl) {
      this.dbgEl = document.createElement('pre');
      this.dbgEl.style.cssText = 'position:absolute;left:8px;bottom:8px;margin:0;padding:6px 8px;background:rgba(0,0,0,.7);color:#9f9;font:11px/1.3 monospace;border-radius:6px;pointer-events:none;z-index:5;max-width:90%;white-space:pre-wrap';
      this.el.appendChild(this.dbgEl);
      setInterval(() => {
        const h = this.hand, d = h.dbg, v = this.video;
        this.dbgEl.textContent = `hand=${h.mode} model=${h.landmarker ? 'ready' : (h.loading ? 'loading' : 'none')} ${d.delegate}\n` +
          `detect ${d.fps}/s found=${d.found} present=${h.present} down=${h.down}\n` +
          `video ${v.videoWidth}x${v.videoHeight} rs=${v.readyState} mirror=${this.mirror} sheet=${this.sheet}\n` +
          `canvas ${h.canvas.width}x${h.canvas.height} W=${h.W} H=${h.H}` + (d.err ? `\nerr: ${d.err}` : '');
      }, 300);
    }
    const meta = await db.get('meta', 'paper');
    if (meta) { this.n = meta.n || 1; this.maxPage = meta.maxPage || 1; this.bg = meta.bg || 'blank'; }
    await this.loadPage(this.n);
  }

  // ----- pages -----
  async loadPage(n) {
    this.n = Math.max(1, n);
    this.pending = []; clearTimeout(this.wordT);
    const rec = await db.get('pages', this.n);
    this.strokes = rec ? rec.strokes : [];
    this.renderInk();
    this.saveMeta();
    this.el.dispatchEvent(new CustomEvent('pagechange', { detail: { n: this.n, max: this.maxPage } }));
  }

  saveMeta() { db.put('meta', { n: this.n, maxPage: this.maxPage, bg: this.bg }, 'paper'); }

  savePage() {
    clearTimeout(this._saveT);
    this._saveT = setTimeout(() => {
      if (this.strokes.length) {
        this.maxPage = Math.max(this.maxPage, this.n);
        db.put('pages', { n: this.n, strokes: this.strokes, updated: Date.now() });
      } else db.del('pages', this.n);
      this.saveMeta();
      this.el.dispatchEvent(new CustomEvent('pagechange', { detail: { n: this.n, max: this.maxPage } }));
    }, 250);
  }

  next() { return this.loadPage(this.n + 1); }
  prev() { return this.loadPage(this.n - 1); }
  async newPage() {
    const all = await db.all('pages');
    const last = all.reduce((m, p) => Math.max(m, p.n), 0);
    return this.loadPage(Math.max(last + 1, this.strokes.length ? this.n + 1 : this.n));
  }
  undo() {
    const last = this.strokes.pop();
    if (!last) return;
    if (last.text && last.orig) this.strokes.push(...last.orig.map(o => ({ ...o, raw: true })));
    this.pending = this.pending.filter(p => this.strokes.includes(p));
    this.renderInk(); this.savePage();
  }

  // ----- handwriting -> neat words -----
  setInkMode(m) {
    this.inkMode = m;
    if (m !== 'words') { clearTimeout(this.wordT); this.pending = []; }
  }

  strokeDone(st) {
    this.strokes.push(st);
    if (this.inkMode === 'words' && !st.erase) {
      this.pending.push(st);
      this.scheduleRead();
    }
    this.savePage();
  }

  scheduleRead() {
    clearTimeout(this.wordT);
    this.wordT = setTimeout(() => this.readPending(), 1100);
  }

  async readPending() {
    if (this.active) { this.scheduleRead(); return; } // still writing
    const group = this.pending.filter(p => this.strokes.includes(p));
    this.pending = [];
    if (!group.length) return;
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    for (const st of group) for (const [x, y] of st.pts) {
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    const bw = maxX - minX, bh = maxY - minY;
    if (bw < 12 && bh < 12) return; // a dot, leave it
    const page = this.n;
    this.flash('Reading…');
    const text = await recognize(group, PW, PH);
    if (page !== this.n) return;
    if (!text) { this.flash(navigator.onLine ? "Couldn't read that — kept your ink" : 'Offline — kept your ink'); return; }
    await document.fonts.load(`64px ${FONT}`).catch(() => {});
    // size the text so it fills about the same box you wrote in
    const m = this.ictx; m.save();
    m.font = `100px ${FONT}`;
    const tw = m.measureText(text).width || 100;
    m.restore();
    let size = Math.min(bh * 1.15, bw / tw * 100 * 1.08);
    size = Math.max(26, Math.min(220, size));
    const first = this.strokes.indexOf(group[0]);
    const item = { text, x: minX, y: (minY + maxY) / 2 + size * 0.3, size: Math.round(size), color: group[0].color, orig: group };
    this.strokes = this.strokes.filter(st => !group.includes(st));
    this.strokes.splice(Math.max(0, Math.min(first, this.strokes.length)), 0, item);
    this.renderInk(); this.savePage();
    this.flash(`“${text}”`);
  }

  flash(msg) {
    if (!this.flashEl) {
      this.flashEl = document.createElement('div');
      this.flashEl.className = 'word-flash';
      this.el.appendChild(this.flashEl);
    }
    this.flashEl.textContent = msg;
    this.flashEl.classList.add('on');
    clearTimeout(this.flashT);
    this.flashT = setTimeout(() => this.flashEl.classList.remove('on'), msg === 'Reading…' ? 6000 : 1600);
  }
  clear() { this.strokes = []; this.pending = []; this.renderInk(); this.savePage(); }
  setBg(bg) { this.bg = bg; this.composite(); this.saveMeta(); }

  // ----- rendering -----
  drawStroke(ctx, s, from = 0) {
    if (s.text) {
      ctx.save();
      ctx.fillStyle = s.color;
      ctx.font = `${s.size}px ${FONT}`;
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(s.text, s.x, s.y);
      ctx.restore();
      return;
    }
    ctx.save();
    ctx.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over';
    ctx.strokeStyle = s.color; ctx.fillStyle = s.color;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const p = s.pts;
    if (p.length === 1 || (from === 0 && p.length < 2)) {
      ctx.beginPath(); ctx.arc(p[0][0], p[0][1], s.size * (p[0][2] || 1) / 2, 0, Math.PI * 2); ctx.fill();
    }
    for (let i = Math.max(1, from); i < p.length; i++) {
      ctx.lineWidth = s.size * ((p[i][2] || 1) + (p[i - 1][2] || 1)) / 2;
      ctx.beginPath(); ctx.moveTo(p[i - 1][0], p[i - 1][1]); ctx.lineTo(p[i][0], p[i][1]); ctx.stroke();
    }
    ctx.restore();
  }

  renderInk() {
    this.ictx.clearRect(0, 0, PW, PH);
    for (const s of this.strokes) this.drawStroke(this.ictx, s);
    this.composite();
  }

  composite() {
    const x = this.pctx;
    x.clearRect(0, 0, PW, PH);
    const flat = this.mode !== 'camera' || this.sheet === 'virtual';
    if (flat) { x.fillStyle = '#fbf8f1'; x.fillRect(0, 0, PW, PH); }
    const a = flat ? 0.28 : 0.45;
    x.save();
    x.lineWidth = 2;
    if (this.bg === 'lines') {
      x.strokeStyle = `rgba(70,120,210,${a})`;
      for (let y = 150; y < PH - 40; y += 44) { x.beginPath(); x.moveTo(0, y); x.lineTo(PW, y); x.stroke(); }
      x.strokeStyle = `rgba(220,80,90,${a})`;
      x.beginPath(); x.moveTo(110, 0); x.lineTo(110, PH); x.stroke();
    } else if (this.bg === 'grid') {
      x.strokeStyle = `rgba(70,120,210,${a * 0.8})`;
      for (let y = 40; y < PH; y += 40) { x.beginPath(); x.moveTo(0, y); x.lineTo(PW, y); x.stroke(); }
      for (let xx = 40; xx < PW; xx += 40) { x.beginPath(); x.moveTo(xx, 0); x.lineTo(xx, PH); x.stroke(); }
    } else if (this.bg === 'dots') {
      x.fillStyle = `rgba(70,90,140,${a})`;
      for (let y = 40; y < PH; y += 40) for (let xx = 40; xx < PW; xx += 40) { x.beginPath(); x.arc(xx, y, 2.4, 0, 7); x.fill(); }
    }
    x.restore();
    x.drawImage(this.ink, 0, 0);
    if (this.mode === 'camera') {
      // faint page number in the corner so you know which page you're on
      x.fillStyle = 'rgba(40,40,60,0.35)';
      x.font = '600 30px system-ui, sans-serif';
      x.textAlign = 'right';
      x.fillText(String(this.n), PW - 36, PH - 34);
    }
  }

  // ----- placement -----
  setQuad(q) {
    this.quad = q;
    const H = homography([[0, 0], [PW, 0], [PW, PH], [0, PH]], q);
    if (!H) return;
    const inv = invert3(H);
    if (!inv) return;
    this.H = H; this.Hinv = inv;
    this.page.style.transform = `matrix3d(${H[0]},${H[3]},0,${H[6]},${H[1]},${H[4]},0,${H[7]},0,0,1,0,${H[2]},${H[5]},0,${H[8]})`;
    this.outline.setAttribute('points', q.map(p => p.join(',')).join(' '));
  }

  layoutFlat() {
    const W = this.el.clientWidth, Hh = this.el.clientHeight;
    const s = Math.min((W - 24) / PW, (Hh - 24) / PH);
    const w = PW * s, h = PH * s, x = (W - w) / 2, y = (Hh - h) / 2;
    this.setQuad([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
  }

  // The built-in sheet: a page lying on the table in front of the camera.
  virtualQuad() {
    const W = this.el.clientWidth, Hh = this.el.clientHeight;
    let h = Hh * 0.86, w = h * PW / PH * 1.06;
    if (w > W * 0.92) { w = W * 0.92; h = w * PH / PW / 1.06; }
    const cx = W / 2, top = (Hh - h) / 2 + h * 0.02, bot = top + h;
    const tw = w * 0.84; // far edge looks narrower
    return [[cx - tw / 2, top], [cx + tw / 2, top], [cx + w / 2, bot], [cx - w / 2, bot]];
  }

  setSheet(m) {
    this.sheet = m;
    this.el.classList.toggle('virtual', m === 'virtual');
    if (this.mode === 'camera') {
      if (m === 'virtual') {
        this.setLocked(false);
        this.setQuad(this.virtualQuad());
        this._handState = undefined; this.handStatus(null);
      } else {
        this.lost = 0; this.tracking = false;
        this.setQuad(this.fallbackQuad());
        this.setStatus('Looking for paper… point at a blank sheet', 'search');
      }
    }
    this.composite();
  }

  fallbackQuad() {
    const W = this.el.clientWidth, Hh = this.el.clientHeight;
    const h = Hh * 0.72, w = h * PW / PH;
    const x = (W - w) / 2, y = (Hh - h) / 2;
    return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  }

  async startCamera() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: this.facing }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
      });
      this.stream = stream;
      this.video.srcObject = stream;
      await this.video.play();
      this.mode = 'camera';
      this.el.classList.add('camera'); this.el.classList.remove('flat');
      // selfie / laptop cameras are mirrored so moving right moves right
      const fm = stream.getVideoTracks()[0].getSettings().facingMode;
      this.mirror = fm ? fm === 'user' : (this.facing === 'user' || !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent));
      this.el.classList.toggle('mirror', this.mirror);
      this.locked = false;
      this._handState = undefined;
      this.setSheet(this.sheet);
      cancelAnimationFrame(this.raf);
      this.loop();
      if (this.hand.mode !== 'off') this.loadHand();
      return true;
    } catch (e) {
      this.toast('Camera unavailable — using on-screen paper instead.');
      this.startFlat();
      return false;
    }
  }

  async loadHand() {
    const ok = await this.hand.load(t => this.toast(t, 1800));
    if (ok && this.mode === 'camera') this.toast(this.hand.mode === 'point'
      ? 'Hand writing on: point one finger to write ✍️'
      : 'Hand writing on: pinch thumb + finger (like holding a pen) to write ✍️', 4000);
    else if (!ok) this.toast('Hand tracking could not load — you can still draw on the screen.');
  }

  setHandMode(m) {
    this.hand.mode = m;
    if (m === 'off') this.hand.stop();
    else if (this.mode === 'camera') this.loadHand();
  }

  async flipCamera() {
    this.facing = this.facing === 'environment' ? 'user' : 'environment';
    this.stopCamera();
    return this.startCamera();
  }

  handStatus(state) {
    if (this._handState === state) return;
    this._handState = state;
    if (state === 'writing') this.setStatus('Writing…', 'ok');
    else if (state === 'hover') this.setStatus(this.hand.mode === 'point' ? 'Hand found — point one finger to write' : 'Hand found — pinch to write', 'ok');
    else if (this.sheet === 'virtual') this.setStatus(this.hand.mode === 'off' ? 'Draw on the sheet with your finger' : 'Hold your hand over the sheet, then pinch to write', '');
    else this.setStatus(this.locked ? 'Locked in place' : 'Paper found — write with your hand or the screen', 'ok');
  }

  startFlat() {
    this.stopCamera();
    this.mode = 'flat';
    this.el.classList.add('flat'); this.el.classList.remove('camera');
    this.layoutFlat();
    this.composite();
    this.setStatus('', '');
  }

  stopCamera() {
    cancelAnimationFrame(this.raf);
    this.hand.stop();
    if (this.stream) this.stream.getTracks().forEach(t => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  stop() { this.stopCamera(); this.mode = 'off'; }

  setLocked(v) {
    this.locked = v;
    this.el.classList.toggle('locked', v);
    if (this.mode === 'camera') this.setStatus(v ? 'Locked in place — hold your phone steady' : 'Looking for paper…', v ? 'lock' : 'search');
  }

  setStatus(text, kind) {
    this.status.textContent = text;
    this.status.dataset.kind = kind || '';
    this.status.hidden = !text;
  }

  loop() {
    this.raf = requestAnimationFrame(() => this.loop());
    if (this.mode !== 'camera') return;
    if (this.Hinv) this.hand.update(performance.now());
    if (this.sheet === 'virtual') return; // the built-in sheet never moves
    // keep the page still while a hand is over it or a stroke is in progress
    if (this.locked || this.active || this.hand.present) return;
    if (++this.frameNo % 2) return;
    const v = this.video, vw = v.videoWidth, vh = v.videoHeight;
    if (!vw) return;
    const sw = 160, sh = Math.round(sw * vh / vw);
    if (this.small.width !== sw || this.small.height !== sh) { this.small.width = sw; this.small.height = sh; }
    this.sctx.drawImage(v, 0, 0, sw, sh);
    const found = detectPaper(this.sctx.getImageData(0, 0, sw, sh).data, sw, sh);
    if (!found) {
      if (++this.lost === 12) {
        this.setStatus('Looking for paper… point at a blank sheet', 'search');
        this.el.classList.remove('tracking');
      }
      return;
    }
    // video px -> screen px (object-fit: cover)
    const W = this.el.clientWidth, Hh = this.el.clientHeight;
    const s = Math.max(W / vw, Hh / vh), ox = (W - vw * s) / 2, oy = (Hh - vh * s) / 2;
    const k = vw / sw;
    let q = found.map(([x, y]) => [x * k * s + ox, y * k * s + oy]);
    if (this.mirror) { q = q.map(([x, y]) => [W - x, y]); q = [q[1], q[0], q[3], q[2]]; }
    if (this.lost >= 12 || !this.tracking) this.setStatus('Paper found — draw on your screen ✍️', 'ok');
    this.lost = 0; this.tracking = true;
    this.el.classList.add('tracking');
    const prev = this.quad;
    const size = Math.hypot(q[2][0] - q[0][0], q[2][1] - q[0][1]);
    const jump = prev ? Math.max(...q.map((p, i) => Math.hypot(p[0] - prev[i][0], p[1] - prev[i][1]))) : 1e9;
    if (jump > size * 0.35) this.setQuad(q);
    else if (jump > 1.2) this.setQuad(q.map((p, i) => [prev[i][0] + (p[0] - prev[i][0]) * 0.4, prev[i][1] + (p[1] - prev[i][1]) * 0.4]));
  }

  // ----- drawing -----
  toPage(e) {
    const r = this.el.getBoundingClientRect();
    const pr = e.pointerType === 'pen' ? Math.max(0.25, (e.pressure || 0.5) * 2) : 1;
    return this.toPageXY(e.clientX - r.left, e.clientY - r.top, pr);
  }

  toPageXY(sx, sy, pr = 1) {
    const [x, y] = apply(this.Hinv, sx, sy);
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(pr * 100) / 100];
  }

  // Strokes driven by hand tracking (screen coordinates)
  beginStroke(sx, sy) {
    if (this.active || !this.Hinv) return;
    clearTimeout(this.wordT);
    const erase = this.tool === 'eraser';
    this.active = { id: 'hand', s: { color: this.color, size: erase ? this.size * 4 : this.size, erase, pts: [this.toPageXY(sx, sy)] } };
    this.drawStroke(this.ictx, this.active.s);
    this.composite();
  }
  extendStroke(sx, sy) {
    const a = this.active;
    if (!a || a.id !== 'hand') return;
    const p = this.toPageXY(sx, sy), last = a.s.pts[a.s.pts.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1) return;
    a.s.pts.push(p);
    this.drawStroke(this.ictx, a.s, a.s.pts.length - 1);
    this.composite();
  }
  endStroke() {
    const a = this.active;
    if (!a || a.id !== 'hand') return;
    this.active = null;
    this.strokeDone(a.s);
  }

  bindPointer() {
    const L = this.draw;
    L.addEventListener('pointerdown', e => {
      if (this.active || !this.Hinv || this.mode === 'off') return;
      L.setPointerCapture(e.pointerId);
      clearTimeout(this.wordT);
      const erase = this.tool === 'eraser';
      this.active = { id: e.pointerId, s: { color: this.color, size: erase ? this.size * 4 : this.size, erase, pts: [this.toPage(e)] } };
      this.drawStroke(this.ictx, this.active.s);
      this.composite();
      e.preventDefault();
    });
    L.addEventListener('pointermove', e => {
      const a = this.active;
      if (!a || a.id !== e.pointerId) return;
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      const from = a.s.pts.length;
      for (const ev of (evs.length ? evs : [e])) {
        const p = this.toPage(ev), last = a.s.pts[a.s.pts.length - 1];
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.8) a.s.pts.push(p);
      }
      if (a.s.pts.length > from) { this.drawStroke(this.ictx, a.s, from); this.composite(); }
      e.preventDefault();
    });
    const end = e => {
      const a = this.active;
      if (!a || a.id !== e.pointerId) return;
      this.active = null;
      this.strokeDone(a.s);
    };
    L.addEventListener('pointerup', end);
    L.addEventListener('pointercancel', end);
  }

  // Render page ink on white for the 3D popper.
  inkOnWhite() {
    const c = document.createElement('canvas');
    c.width = PW; c.height = PH;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#ffffff'; x.fillRect(0, 0, PW, PH);
    x.drawImage(this.ink, 0, 0);
    return c;
  }

  // Small thumbnails for the page list
  static thumb(strokes, scale = 0.16) {
    const c = document.createElement('canvas');
    c.width = Math.round(PW * scale); c.height = Math.round(PH * scale);
    const x = c.getContext('2d');
    x.fillStyle = '#fbf8f1'; x.fillRect(0, 0, c.width, c.height);
    const ink = document.createElement('canvas');
    ink.width = c.width; ink.height = c.height;
    const ix = ink.getContext('2d');
    ix.scale(scale, scale);
    const tmp = Object.create(InfinitePaper.prototype);
    for (const s of strokes) tmp.drawStroke(ix, s);
    x.drawImage(ink, 0, 0);
    return c;
  }
}
