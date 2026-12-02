# PaperPop

Snap a photo of a drawing or handwriting and pop it into 3D / AR — and turn any blank sheet into infinite paper.

- **Pop to 3D** — photo → paper removed (shadow-tolerant) → outlines filled → layered 3D cut-out you can spin, download (.png/.glb/.usdz) or place in AR (WebXR on Android Chrome, AR Quick Look on iPhone, camera view everywhere else).
- **Infinite paper** — camera finds a blank sheet, you write on it through the screen (perspective-mapped), flip to endless new pages. Also works with no paper ("draw on screen"). Any page can be popped to 3D.
- **Gallery** — everything is stored on-device in IndexedDB. No server, no uploads.

Static site: `index.html`, `style.css`, `js/`. three.js r160 from jsDelivr. Bump `CACHE` in `sw.js` and the `?v=` query strings on release.
Local test: `python -m http.server` then open `http://localhost:8000/#sample`.
