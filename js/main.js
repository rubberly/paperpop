import { db } from './db.js';
import { loadImage, normalize, cutout, sampleDrawing } from './cutout.js';
import { Viewer } from './viewer.js';
import { InfinitePaper } from './paper.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

// ---------- toast ----------
let toastT;
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------- tabs ----------
let current = 'pop';
function showTab(name) {
  current = name;
  $$('.tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  $$('.tab').forEach(s => { s.hidden = s.id !== 'tab-' + name; });
  if (name !== 'paper') paper.stop(), $('#paperIntro').hidden = false;
  if (name !== 'pop') stopCamView();
  if (name === 'gallery') renderGallery();
  if (name === 'paper') paper.init();
  try { history.replaceState(null, '', name === 'pop' ? location.pathname : '#' + name); } catch (e) { /* ignore */ }
}
$$('.tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

// =====================================================================
// POP TO 3D
// =====================================================================
const viewer = new Viewer($('#popCanvas'), $('#arOverlay'));
const settings = { sensitivity: 0.5, thickness: 0.04, arScale: 0.3, fill: true, border: true, colorMode: 'original', solid: '#2b59ff', spin: false };
let source = null;      // normalized source canvas
let currentId = null;   // gallery id
let cut = null;

function syncControls() {
  $('#sens').value = settings.sensitivity;
  $('#thick').value = settings.thickness;
  $('#arSize').value = settings.arScale;
  $('#fill').checked = settings.fill;
  $('#border').checked = settings.border;
  $('#spin').checked = settings.spin;
  $('#solidColor').value = settings.solid;
  $$('#colorMode button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.v === settings.colorMode)));
  $('#sensOut').textContent = Math.round(settings.sensitivity * 100) + '%';
  $('#thickOut').textContent = settings.thickness ? Math.round(settings.thickness * 100) + '%' : 'flat';
  $('#arSizeOut').textContent = Math.round(settings.arScale * 100) + ' cm tall';
  viewer.setOptions({ thickness: settings.thickness, spin: settings.spin, arScale: settings.arScale });
}

async function startWith(canvas, { id = null, saved = null } = {}) {
  source = canvas;
  currentId = id;
  if (saved) Object.assign(settings, saved);
  $('#popStart').hidden = true;
  $('#popWork').hidden = false;
  showTab('pop');
  syncControls();
  viewer.resize();
  await recompute(true);
}

let busyT;
async function recompute(first = false) {
  if (!source) return;
  $('#popBusy').hidden = false;
  await new Promise(r => requestAnimationFrame(() => setTimeout(r, 16)));
  const c = cutout(source, settings);
  $('#popBusy').hidden = true;
  if (!c) {
    toast('No drawing found — try raising “Pick up faint lines” or use darker ink.', 4500);
    return;
  }
  cut = c;
  viewer.setCutout(c);
  $('#cutPreview').src = c.toDataURL('image/png');
  $('#cutInfo').textContent = `${c.width} × ${c.height}px cut-out`;
  if (first && !currentId) {
    currentId = Date.now();
    persist(true);
  } else persist(false);
}

let persistT;
function persist(now) {
  clearTimeout(persistT);
  persistT = setTimeout(async () => {
    if (!source || !cut || !currentId) return;
    const thumb = document.createElement('canvas');
    const s = Math.min(1, 320 / Math.max(cut.width, cut.height));
    thumb.width = Math.round(cut.width * s); thumb.height = Math.round(cut.height * s);
    thumb.getContext('2d').drawImage(cut, 0, 0, thumb.width, thumb.height);
    const prev = await db.get('pops', currentId);
    await db.put('pops', {
      id: currentId,
      created: prev?.created || Date.now(),
      src: prev?.src || source.toDataURL('image/jpeg', 0.88),
      thumb: thumb.toDataURL('image/png'),
      settings: { ...settings },
    });
  }, now ? 0 : 600);
}

async function handleFile(file) {
  if (!file) return;
  try {
    $('#popStart').hidden = true; $('#popWork').hidden = false; $('#popBusy').hidden = false;
    const img = await loadImage(file);
    await startWith(normalize(img));
  } catch (e) {
    $('#popBusy').hidden = true;
    toast('Could not open that image. Try a JPG or PNG.');
    if (!source) { $('#popWork').hidden = true; $('#popStart').hidden = false; }
  }
}
['#camInput', '#fileInput', '#camInput2', '#fileInput2'].forEach(sel => {
  $(sel).addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; });
});
$('#sampleBtn').addEventListener('click', () => startWith(normalize(sampleDrawing())));

// controls
let recT;
const recomputeSoon = () => { clearTimeout(recT); recT = setTimeout(() => recompute(), 140); };
$('#sens').addEventListener('input', e => { settings.sensitivity = +e.target.value; syncControls(); recomputeSoon(); });
$('#thick').addEventListener('input', e => { settings.thickness = +e.target.value; syncControls(); persist(); });
$('#arSize').addEventListener('input', e => { settings.arScale = +e.target.value; syncControls(); persist(); });
$('#fill').addEventListener('change', e => { settings.fill = e.target.checked; recomputeSoon(); });
$('#border').addEventListener('change', e => { settings.border = e.target.checked; recomputeSoon(); });
$('#spin').addEventListener('change', e => { settings.spin = e.target.checked; syncControls(); persist(); });
$$('#colorMode button').forEach(b => b.addEventListener('click', () => { settings.colorMode = b.dataset.v; syncControls(); recomputeSoon(); }));
$('#solidColor').addEventListener('input', e => { settings.solid = e.target.value; settings.colorMode = 'solid'; syncControls(); recomputeSoon(); });

// downloads
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
$('#dlPng').addEventListener('click', () => cut && cut.toBlob(b => download(b, 'paperpop.png'), 'image/png'));
$('#dlGlb').addEventListener('click', async () => { if (viewer.model) download(await viewer.glb(), 'paperpop.glb'); });
$('#dlUsdz').addEventListener('click', async () => { if (viewer.model) download(await viewer.usdz(), 'paperpop.usdz'); });

// ---------- AR ----------
let arMode = 'none';
Viewer.arSupport().then(m => {
  arMode = m;
  if (m === 'none') $('#arBtn span').textContent = 'AR camera view';
});

$('#arBtn').addEventListener('click', async () => {
  if (!viewer.model) return;
  if (arMode === 'webxr') {
    try {
      $('#arOverlay').hidden = false;
      await viewer.startWebXR(() => { $('#arOverlay').hidden = true; });
      $('#arMsg').textContent = 'Move your phone slowly to find a surface, then tap to place';
    } catch (e) {
      $('#arOverlay').hidden = true;
      toast('Could not start AR here — showing camera view instead.');
      startCamView();
    }
  } else if (arMode === 'quicklook') {
    try {
      const blob = await viewer.usdz();
      const a = $('#quickLook');
      if (a.href.startsWith('blob:')) URL.revokeObjectURL(a.href);
      a.href = URL.createObjectURL(blob);
      a.click();
    } catch (e) {
      toast('Could not open AR Quick Look — showing camera view instead.');
      startCamView();
    }
  } else {
    toast('Full AR needs Chrome on Android or Safari on iPhone. Here’s a camera view instead.', 4500);
    startCamView();
  }
});
$('#arExit').addEventListener('click', () => viewer.endAR());
$('#arOverlay').addEventListener('beforexrselect', e => { if (e.target.closest('button')) e.preventDefault(); });

// "Camera view": live camera behind the 3D model (works on every device with a camera)
let camStream = null;
async function startCamView() {
  if (camStream) return stopCamView();
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    const v = $('#popVideo');
    v.srcObject = camStream; v.hidden = false;
    await v.play();
    $('#popStage').classList.add('camera');
    $('#camViewBtn').textContent = 'Close camera';
    $('#popHint').textContent = 'Drag to turn it · pinch to resize';
  } catch (e) {
    camStream = null;
    toast('Camera permission was blocked.');
  }
}
function stopCamView() {
  if (!camStream) return;
  camStream.getTracks().forEach(t => t.stop());
  camStream = null;
  const v = $('#popVideo'); v.srcObject = null; v.hidden = true;
  $('#popStage').classList.remove('camera');
  $('#camViewBtn').textContent = 'Camera view';
  $('#popHint').textContent = 'Drag to spin · pinch to zoom';
}
$('#camViewBtn').addEventListener('click', startCamView);

// =====================================================================
// INFINITE PAPER
// =====================================================================
const paperView = $('#paperView');
const paper = new InfinitePaper(paperView, { toast, onPop: null });

paperView.addEventListener('pagechange', e => {
  $('#pgNum').textContent = 'Page ' + e.detail.n;
  $('#pgPrev').disabled = e.detail.n <= 1;
  $('#pageBg').value = paper.bg;
});

$('#paperCam').addEventListener('click', async () => {
  $('#paperIntro').hidden = true;
  applySheet('virtual');
  const ok = await paper.startCamera();
  $('#switchMode').textContent = ok ? 'Draw on screen' : 'Use camera';
});
function applySheet(m) {
  paper.setSheet(m);
  $('#sheetMode').value = m;
  $('#lockBtn').hidden = m === 'virtual';
  try { localStorage.setItem('paperpop.sheet', m); } catch (err) { /* ignore */ }
}
try { applySheet(localStorage.getItem('paperpop.sheet') || 'virtual'); } catch (err) { applySheet('virtual'); }
$('#sheetMode').addEventListener('change', async e => {
  applySheet(e.target.value);
  if (paper.mode !== 'camera') { $('#paperIntro').hidden = true; const ok = await paper.startCamera(); $('#switchMode').textContent = ok ? 'Draw on screen' : 'Use camera'; }
});
$('#paperReal').addEventListener('click', async () => {
  $('#paperIntro').hidden = true;
  applySheet('real');
  const ok = await paper.startCamera();
  $('#switchMode').textContent = ok ? 'Draw on screen' : 'Use camera';
});
$('#paperFlat').addEventListener('click', () => {
  $('#paperIntro').hidden = true;
  paper.startFlat();
  $('#switchMode').textContent = 'Use camera';
});
$('#switchMode').addEventListener('click', async () => {
  $('#paperIntro').hidden = true;
  if (paper.mode === 'camera') { paper.startFlat(); $('#switchMode').textContent = 'Use camera'; }
  else { const ok = await paper.startCamera(); $('#switchMode').textContent = ok ? 'Draw on screen' : 'Use camera'; }
});

$('#pgPrev').addEventListener('click', () => paper.prev());
$('#pgNext').addEventListener('click', () => paper.next());
$('#pgNew').addEventListener('click', async () => { await paper.newPage(); toast('Fresh page ✨', 1400); });

$$('#swatches button').forEach(b => b.addEventListener('click', () => {
  $$('#swatches button').forEach(x => x.setAttribute('aria-pressed', 'false'));
  b.setAttribute('aria-pressed', 'true');
  paper.color = getComputedStyle(b).getPropertyValue('--c').trim();
  paper.tool = 'pen';
  $('#toolEraser').setAttribute('aria-pressed', 'false');
}));
$('#penSize').addEventListener('input', e => { paper.size = +e.target.value; });
$('#toolEraser').addEventListener('click', e => {
  const on = paper.tool !== 'eraser';
  paper.tool = on ? 'eraser' : 'pen';
  e.currentTarget.setAttribute('aria-pressed', String(on));
});
$('#toolUndo').addEventListener('click', () => paper.undo());
let clearArmed = 0;
$('#toolClear').addEventListener('click', () => {
  if (!paper.strokes.length) return;
  if (Date.now() - clearArmed < 2500) { paper.clear(); clearArmed = 0; toast('Page cleared', 1400); }
  else { clearArmed = Date.now(); toast('Tap the bin again to clear this page', 2500); }
});
$('#pageBg').addEventListener('change', e => paper.setBg(e.target.value));
$('#inkMode').addEventListener('change', e => {
  paper.setInkMode(e.target.value);
  try { localStorage.setItem('paperpop.ink', e.target.value); } catch (err) { /* ignore */ }
  toast(e.target.value === 'words' ? 'Neat words: write a word, pause, and it turns into clean text' : 'Drawing: your ink stays exactly as drawn', 2600);
});
try { const im = localStorage.getItem('paperpop.ink'); if (im) { $('#inkMode').value = im; paper.setInkMode(im); } } catch (err) { /* ignore */ }
$('#handMode').addEventListener('change', e => {
  paper.setHandMode(e.target.value);
  try { localStorage.setItem('paperpop.hand', e.target.value); } catch (err) { /* ignore */ }
});
try { const hm = localStorage.getItem('paperpop.hand'); if (hm) { $('#handMode').value = hm; paper.hand.mode = hm; } } catch (err) { /* ignore */ }
$('#flipCam').addEventListener('click', async () => {
  $('#paperIntro').hidden = true;
  if (paper.mode !== 'camera') { const ok = await paper.startCamera(); $('#switchMode').textContent = ok ? 'Draw on screen' : 'Use camera'; return; }
  await paper.flipCamera();
});
$('#lockBtn').addEventListener('click', e => {
  if (paper.mode !== 'camera') { toast('Lock is for camera mode.'); return; }
  paper.setLocked(!paper.locked);
  e.currentTarget.setAttribute('aria-pressed', String(paper.locked));
  e.currentTarget.textContent = paper.locked ? 'Unlock page' : 'Lock page';
});
$('#popPage').addEventListener('click', async () => {
  if (!paper.strokes.length) { toast('Draw something on this page first.'); return; }
  const saved = { fill: true, border: true, colorMode: 'original', sensitivity: 0.5 };
  paper.stop(); $('#paperIntro').hidden = false;
  await startWith(normalize(paper.inkOnWhite()), { saved });
});

// page list
$('#pgList').addEventListener('click', async () => {
  const pages = (await db.all('pages')).sort((a, b) => a.n - b.n);
  const grid = $('#pageGrid');
  grid.innerHTML = '';
  if (!pages.length) grid.innerHTML = '<p class="muted">No saved pages yet. Everything you draw is saved automatically.</p>';
  for (const p of pages) {
    const b = document.createElement('button');
    b.type = 'button';
    if (p.n === paper.n) b.className = 'on';
    b.appendChild(InfinitePaper.thumb(p.strokes));
    b.append('Page ' + p.n);
    b.addEventListener('click', () => { paper.loadPage(p.n); $('#pageSheet').hidden = true; });
    grid.appendChild(b);
  }
  $('#pageSheet').hidden = false;
});
$('#pageSheetClose').addEventListener('click', () => { $('#pageSheet').hidden = true; });
$('#pageSheet').addEventListener('click', e => { if (e.target.id === 'pageSheet') e.currentTarget.hidden = true; });

// =====================================================================
// GALLERY
// =====================================================================
async function renderGallery() {
  const items = (await db.all('pops')).sort((a, b) => b.created - a.created);
  const g = $('#gallery');
  g.innerHTML = '';
  $('#galleryEmpty').hidden = items.length > 0;
  for (const it of items) {
    const card = document.createElement('div');
    card.className = 'g-item';
    const open = document.createElement('button');
    open.className = 'open'; open.type = 'button';
    open.setAttribute('aria-label', 'Open this pop');
    const img = new Image(); img.src = it.thumb; img.alt = '';
    open.appendChild(img);
    open.addEventListener('click', async () => {
      const im = await loadImage(it.src);
      startWith(normalize(im), { id: it.id, saved: it.settings });
    });
    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = new Date(it.created).toLocaleDateString();
    const del = document.createElement('button');
    del.className = 'del'; del.type = 'button'; del.textContent = 'Delete';
    del.addEventListener('click', async () => {
      await db.del('pops', it.id);
      if (currentId === it.id) currentId = null;
      renderGallery();
    });
    meta.appendChild(del);
    card.append(open, meta);
    g.appendChild(card);
  }
}

// ---------- boot ----------
const start = location.hash.slice(1);
if (start === 'paper' || start === 'gallery') showTab(start);
if (start === 'sample') startWith(normalize(sampleDrawing()));
syncControls();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
window.__pp = { paper, viewer };
