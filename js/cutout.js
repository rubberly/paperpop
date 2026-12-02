// Turn a photo of ink on paper into a transparent cut-out.

export async function loadImage(src) {
  if (src instanceof Blob) {
    try { return await createImageBitmap(src, { imageOrientation: 'from-image' }); } catch (e) { /* fall through */ }
    const url = URL.createObjectURL(src);
    try { return await imgEl(url); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  return imgEl(src);
}

function imgEl(url) {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('Could not read that image'));
    i.src = url;
  });
}

// Downscale any image source into a working canvas.
export function normalize(img, max = 1100) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const s = Math.min(1, max / Math.max(iw, ih));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(iw * s));
  c.height = Math.max(1, Math.round(ih * s));
  const x = c.getContext('2d', { willReadFrequently: true });
  x.fillStyle = '#fff';
  x.fillRect(0, 0, c.width, c.height);
  x.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;

function hexToRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hslToRgb(h, s, l) {
  const k = n => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
}

/**
 * options: sensitivity 0..1, fill bool, border bool,
 *          colorMode 'original' | 'solid' | 'rainbow', solid '#rrggbb'
 * returns a canvas (transparent background) or null if no ink was found.
 */
export function cutout(src, o = {}) {
  const sens = o.sensitivity ?? 0.5;
  const w = src.width, h = src.height, N = w * h;
  const d = src.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;

  const lum = new Float32Array(N), chr = new Float32Array(N);
  for (let i = 0, p = 0; i < N; i++, p += 4) {
    const r = d[p], g = d[p + 1], b = d[p + 2];
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    chr[i] = Math.max(r, g, b) - Math.min(r, g, b);
  }

  // --- Estimate the paper brightness everywhere (handles shadows & gradients)
  const cs = Math.max(16, Math.round(Math.max(w, h) / 22));
  const gx = Math.ceil(w / cs), gy = Math.ceil(h / cs);
  let cell = new Float32Array(gx * gy);
  const tmp = [];
  for (let cy = 0; cy < gy; cy++) for (let cx = 0; cx < gx; cx++) {
    tmp.length = 0;
    const y1 = Math.min(h, (cy + 1) * cs), x1 = Math.min(w, (cx + 1) * cs);
    for (let y = cy * cs; y < y1; y += 2) for (let x = cx * cs; x < x1; x += 2) tmp.push(lum[y * w + x]);
    tmp.sort((a, b) => a - b);
    cell[cy * gx + cx] = tmp.length ? tmp[Math.floor(tmp.length * 0.9)] : 255;
  }
  const sorted = Float32Array.from(cell).sort();
  const paper = sorted[Math.floor(sorted.length * 0.75)] || 255;
  let ok = new Uint8Array(gx * gy);
  for (let i = 0; i < cell.length; i++) ok[i] = cell[i] >= paper * 0.72 ? 1 : 0;
  // Cells fully covered by ink: borrow from good neighbours.
  for (let pass = 0; pass < gx + gy; pass++) {
    let changed = false;
    const nc = cell.slice(), nok = ok.slice();
    for (let cy = 0; cy < gy; cy++) for (let cx = 0; cx < gx; cx++) {
      const i = cy * gx + cx;
      if (ok[i]) continue;
      let sum = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= gx || ny >= gy) continue;
        const j = ny * gx + nx;
        if (ok[j]) { sum += cell[j]; n++; }
      }
      if (n) { nc[i] = sum / n; nok[i] = 1; changed = true; }
    }
    cell = nc; ok = nok;
    if (!changed) break;
  }
  for (let i = 0; i < cell.length; i++) if (!ok[i]) cell[i] = paper;

  const bgAt = (x, y) => {
    let fx = (x + 0.5) / cs - 0.5, fy = (y + 0.5) / cs - 0.5;
    fx = Math.max(0, Math.min(gx - 1, fx)); fy = Math.max(0, Math.min(gy - 1, fy));
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(gx - 1, x0 + 1), y1 = Math.min(gy - 1, y0 + 1);
    const tx = fx - x0, ty = fy - y0;
    const a = cell[y0 * gx + x0], b = cell[y0 * gx + x1], c = cell[y1 * gx + x0], e = cell[y1 * gx + x1];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + e * tx) * ty;
  };

  // --- Ink score -> alpha
  const t = 0.30 - 0.22 * sens, soft = 0.07;
  const alpha = new Float32Array(N), bg = new Float32Array(N);
  const mask = new Uint8Array(N);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const b = bgAt(x, y);
    bg[i] = b;
    const dark = (b - lum[i]) / Math.max(b, 30);
    const score = Math.max(dark, chr[i] / 255 * 1.1 - 0.1);
    const a = clamp01((score - t) / soft);
    alpha[i] = a;
    mask[i] = a > 0.5 ? 1 : 0;
  }

  // --- Remove specks (small connected blobs)
  const keep = new Uint8Array(N);
  const seen = new Uint8Array(N);
  const queue = new Int32Array(N);
  const minArea = Math.max(10, N * 0.00005);
  for (let s = 0; s < N; s++) {
    if (!mask[s] || seen[s]) continue;
    let head = 0, tail = 0;
    queue[tail++] = s; seen[s] = 1;
    while (head < tail) {
      const i = queue[head++], x = i % w;
      if (x > 0 && mask[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; queue[tail++] = i - 1; }
      if (x < w - 1 && mask[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; queue[tail++] = i + 1; }
      if (i >= w && mask[i - w] && !seen[i - w]) { seen[i - w] = 1; queue[tail++] = i - w; }
      if (i < N - w && mask[i + w] && !seen[i + w]) { seen[i + w] = 1; queue[tail++] = i + w; }
    }
    if (tail >= minArea) for (let k = 0; k < tail; k++) keep[queue[k]] = 1;
  }

  // --- Optional: fill the inside of closed shapes (turns outlines into solid objects)
  const fill = new Uint8Array(N);
  if (o.fill) {
    const r = Math.max(2, Math.round(Math.max(w, h) / 300));
    const dil = dilate(keep, w, h, r);
    const outside = new Uint8Array(N);
    let head = 0, tail = 0;
    const push = i => { if (!dil[i] && !outside[i]) { outside[i] = 1; queue[tail++] = i; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (head < tail) {
      const i = queue[head++], x = i % w;
      if (x > 0) push(i - 1);
      if (x < w - 1) push(i + 1);
      if (i >= w) push(i - w);
      if (i < N - w) push(i + w);
    }
    for (let i = 0; i < N; i++) if (!outside[i] && !keep[i]) fill[i] = 1;
  }

  // --- Bounding box
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (keep[i] || fill[i]) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;

  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  const borderR = o.border ? Math.max(3, Math.round(Math.max(bw, bh) * 0.018)) : 0;
  const pad = Math.round(Math.max(bw, bh) * 0.02) + borderR * 2 + 2;
  const out = document.createElement('canvas');
  out.width = bw + pad * 2; out.height = bh + pad * 2;
  const ox = out.getContext('2d');
  const img = ox.createImageData(out.width, out.height);
  const od = img.data;
  const solid = hexToRgb(o.solid || '#2b59ff');
  const fillCol = [250, 248, 243];
  const mode = o.colorMode || 'original';

  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const i = y * w + x;
    let a = alpha[i];
    if (!keep[i]) {
      // keep soft anti-aliased edges only next to real strokes
      if (a >= 0.5) a = 0;
      else {
        const x0 = i % w;
        const near = (x0 > 0 && keep[i - 1]) || (x0 < w - 1 && keep[i + 1]) || (i >= w && keep[i - w]) || (i < N - w && keep[i + w]);
        if (!near) a = 0;
      }
    }
    if (a <= 0 && !fill[i]) continue;

    let ink;
    if (mode === 'solid') ink = solid;
    else if (mode === 'rainbow') ink = hslToRgb(((x - minX) / bw * 0.7 + (y - minY) / bh * 0.3) * 330, 0.85, 0.52);
    else {
      // white-balance against the paper, deepen and saturate the ink
      const p = i * 4, b = Math.max(bg[i], 40);
      let r = Math.min(255, d[p] / b * 255), g = Math.min(255, d[p + 1] / b * 255), bl = Math.min(255, d[p + 2] / b * 255);
      r = 255 * Math.pow(r / 255, 1.7); g = 255 * Math.pow(g / 255, 1.7); bl = 255 * Math.pow(bl / 255, 1.7);
      const m = (r + g + bl) / 3, sat = 1.45;
      ink = [m + (r - m) * sat, m + (g - m) * sat, m + (bl - m) * sat];
    }

    const q = ((y - minY + pad) * out.width + (x - minX + pad)) * 4;
    if (fill[i]) {
      od[q] = fillCol[0] * (1 - a) + ink[0] * a;
      od[q + 1] = fillCol[1] * (1 - a) + ink[1] * a;
      od[q + 2] = fillCol[2] * (1 - a) + ink[2] * a;
      od[q + 3] = 255;
    } else {
      od[q] = ink[0]; od[q + 1] = ink[1]; od[q + 2] = ink[2];
      od[q + 3] = a * 255;
    }
  }
  ox.putImageData(img, 0, 0);
  return borderR ? addBorder(out, borderR) : out;
}

function dilate(m, w, h, r) {
  // separable square dilation
  const a = new Uint8Array(w * h), b = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = -1e9;
    for (let x = 0; x < w; x++) { if (m[y * w + x]) run = x; if (x - run <= r) a[y * w + x] = 1; }
    run = 1e9;
    for (let x = w - 1; x >= 0; x--) { if (m[y * w + x]) run = x; if (run - x <= r) a[y * w + x] = 1; }
  }
  for (let x = 0; x < w; x++) {
    let run = -1e9;
    for (let y = 0; y < h; y++) { if (a[y * w + x]) run = y; if (y - run <= r) b[y * w + x] = 1; }
    run = 1e9;
    for (let y = h - 1; y >= 0; y--) { if (a[y * w + x]) run = y; if (run - y <= r) b[y * w + x] = 1; }
  }
  return b;
}

function addBorder(c, r) {
  const s = document.createElement('canvas');
  s.width = c.width; s.height = c.height;
  const sx = s.getContext('2d');
  sx.drawImage(c, 0, 0);
  sx.globalCompositeOperation = 'source-in';
  sx.fillStyle = '#ffffff';
  sx.fillRect(0, 0, s.width, s.height);

  const o = document.createElement('canvas');
  o.width = c.width; o.height = c.height;
  const x = o.getContext('2d');
  for (const rr of [r, r * 0.55]) {
    for (let k = 0; k < 20; k++) {
      const a = k / 20 * Math.PI * 2;
      x.drawImage(s, Math.cos(a) * rr, Math.sin(a) * rr);
    }
  }
  // harden the white outline so alpha testing keeps it
  const id = x.getImageData(0, 0, o.width, o.height), dd = id.data;
  for (let i = 3; i < dd.length; i += 4) dd[i] = dd[i] > 60 ? 255 : 0;
  x.putImageData(id, 0, 0);
  x.drawImage(c, 0, 0);
  return o;
}

// Content-only crop of an already transparent canvas (used for Infinite Paper pages)
export function trimTransparent(c, pad = 16) {
  const x = c.getContext('2d', { willReadFrequently: true });
  const { data } = x.getImageData(0, 0, c.width, c.height);
  let minX = c.width, minY = c.height, maxX = -1, maxY = -1;
  for (let y = 0; y < c.height; y++) for (let xx = 0; xx < c.width; xx++) {
    if (data[(y * c.width + xx) * 4 + 3] > 20) {
      if (xx < minX) minX = xx; if (xx > maxX) maxX = xx;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  const o = document.createElement('canvas');
  o.width = maxX - minX + 1 + pad * 2; o.height = maxY - minY + 1 + pad * 2;
  o.getContext('2d').drawImage(c, minX - pad, minY - pad, o.width, o.height, 0, 0, o.width, o.height);
  return o;
}

// A sample "photo" of a doodle, so people can try it without paper.
export function sampleDrawing() {
  const c = document.createElement('canvas');
  c.width = 1000; c.height = 760;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 1000, 760);
  g.addColorStop(0, '#f4f1ea'); g.addColorStop(1, '#d9d4c8');
  x.fillStyle = g; x.fillRect(0, 0, 1000, 760);
  // paper grain
  for (let i = 0; i < 9000; i++) {
    x.fillStyle = `rgba(0,0,0,${Math.random() * 0.04})`;
    x.fillRect(Math.random() * 1000, Math.random() * 760, 2, 2);
  }
  x.lineCap = 'round'; x.lineJoin = 'round';
  const wobble = (pts, col, wdt) => {
    x.strokeStyle = col; x.lineWidth = wdt; x.beginPath();
    pts.forEach(([px, py], i) => {
      const jx = px + (Math.random() - 0.5) * 3, jy = py + (Math.random() - 0.5) * 3;
      i ? x.lineTo(jx, jy) : x.moveTo(jx, jy);
    });
    x.stroke();
  };
  // rocket body
  const body = [];
  for (let a = -Math.PI / 2 - 1.1; a <= -Math.PI / 2 + 1.1; a += 0.05) body.push([360 + Math.cos(a) * 120, 330 + Math.sin(a) * 260]);
  body.push([470, 520], [250, 520], body[0]);
  wobble(body, '#1d2a6b', 11);
  wobble([[250, 440], [180, 560], [255, 520]], '#1d2a6b', 11);
  wobble([[470, 440], [540, 560], [465, 520]], '#1d2a6b', 11);
  wobble(Array.from({ length: 41 }, (_, i) => [360 + Math.cos(i / 40 * Math.PI * 2) * 42, 260 + Math.sin(i / 40 * Math.PI * 2) * 42]), '#1d2a6b', 10);
  wobble([[300, 540], [330, 640], [360, 575], [390, 660], [420, 540]], '#e0472b', 12);
  // writing
  x.fillStyle = '#1d2a6b';
  x.font = 'bold 92px "Segoe Print", "Bradley Hand", "Comic Sans MS", cursive';
  x.save(); x.translate(600, 330); x.rotate(-0.08); x.fillText('to the', 0, 0); x.fillText('moon!', 10, 110); x.restore();
  // shadow across the page, like a real photo
  const sh = x.createRadialGradient(950, 760, 50, 950, 760, 600);
  sh.addColorStop(0, 'rgba(0,0,0,0.22)'); sh.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = sh; x.fillRect(0, 0, 1000, 760);
  return c;
}
