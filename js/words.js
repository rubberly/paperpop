// Turns handwritten strokes into text.
// 1st choice: the browser's built-in, on-device Handwriting Recognition API (Chrome on ChromeOS/Android).
// Fallback: Google's handwriting recognition service (the one behind Google Input Tools).
const GOOGLE = 'https://inputtools.google.com/request?ime=handwriting&app=mobilesearch&cs=1&oe=UTF-8';

let native = null; // cached recognizer or false

async function nativeRecognizer() {
  if (native !== null) return native;
  native = false;
  try {
    if ('createHandwritingRecognizer' in navigator) {
      const q = navigator.queryHandwritingRecognizer ? await navigator.queryHandwritingRecognizer({ languages: ['en'] }) : true;
      if (q) native = await navigator.createHandwritingRecognizer({ languages: ['en'] });
    }
  } catch (e) { native = false; }
  return native;
}

function timesFor(stroke, start) {
  return stroke.pts.map((p, i) => start + i * 16);
}

async function viaNative(rec, strokes) {
  const drawing = rec.startDrawing({ recognitionType: 'text', inputType: 'touch', alternatives: 1 });
  let t = 0;
  for (const s of strokes) {
    const hs = new HandwritingStroke();
    s.pts.forEach(p => { hs.addPoint({ x: p[0], y: p[1], t }); t += 16; });
    t += 200;
    drawing.addStroke(hs);
  }
  const preds = await drawing.getPrediction();
  drawing.clear && drawing.clear();
  return preds && preds[0] ? preds[0].text : null;
}

async function viaGoogle(strokes, w, h) {
  let t = 0;
  const ink = strokes.map(s => {
    const ts = timesFor(s, t); t = ts[ts.length - 1] + 200;
    return [s.pts.map(p => Math.round(p[0])), s.pts.map(p => Math.round(p[1])), ts];
  });
  const body = {
    options: 'enable_pre_space',
    requests: [{ writing_guide: { writing_area_width: w, writing_area_height: h }, ink, language: 'en' }],
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch(GOOGLE, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    const j = await r.json();
    if (j[0] !== 'SUCCESS') return null;
    const cands = j[1] && j[1][0] && j[1][0][1];
    return cands && cands.length ? cands[0] : null;
  } finally { clearTimeout(timer); }
}

/** strokes: [{pts:[[x,y,p],...]}] in page pixels. Returns recognized text or null. */
export async function recognize(strokes, w, h) {
  const usable = strokes.filter(s => s.pts.length);
  if (!usable.length) return null;
  try {
    const rec = await nativeRecognizer();
    if (rec) {
      const txt = await viaNative(rec, usable);
      if (txt && txt.trim()) return txt.trim();
    }
  } catch (e) { /* fall back */ }
  try {
    const txt = await viaGoogle(usable, w, h);
    return txt && txt.trim() ? txt.trim() : null;
  } catch (e) { return null; }
}
