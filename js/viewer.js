import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { USDZExporter } from 'three/addons/exporters/USDZExporter.js';

export class Viewer {
  constructor(canvas, overlay) {
    this.canvas = canvas;
    this.overlay = overlay;
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    r.setClearColor(0x000000, 0);
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.xr.enabled = true;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 50);
    this.camera.position.set(0, 0.7, 2.6);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.target.set(0, 0.5, 0);
    this.controls.minDistance = 0.4;
    this.controls.maxDistance = 8;

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8a7f70, 1.6));
    const sun = this.sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(1.2, 2.4, 1.8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -2, right: 2, top: 2, bottom: -2, near: 0.1, far: 8 });
    sun.shadow.bias = -0.0005;
    sun.shadow.radius = 4;
    this.scene.add(sun);

    this.ground = new THREE.Mesh(new THREE.CircleGeometry(2.2, 64), new THREE.ShadowMaterial({ opacity: 0.22 }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);

    this.stage = new THREE.Group();
    this.scene.add(this.stage);
    this.model = null;
    this.opts = { thickness: 0.04, spin: false, arScale: 0.3 };

    // AR bits
    this.arGroup = new THREE.Group();
    this.scene.add(this.arGroup);
    this.reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.06, 0.08, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 })
    );
    this.reticle.matrixAutoUpdate = false;
    this.reticle.visible = false;
    this.scene.add(this.reticle);
    this.hitSource = null;

    this.clock = new THREE.Clock();
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.resize();
    r.setAnimationLoop((t, frame) => this.frame(t, frame));
  }

  resize() {
    if (this.renderer.xr.isPresenting) return;
    const el = this.canvas.parentElement;
    const w = el.clientWidth || 1, h = el.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setCutout(canvas) {
    this.cutoutCanvas = canvas;
    if (this.texture) this.texture.dispose();
    const tex = this.texture = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    this.rebuild(true);
  }

  setOptions(o) {
    const needRebuild = o.thickness !== undefined && o.thickness !== this.opts.thickness;
    Object.assign(this.opts, o);
    if (needRebuild) this.rebuild(false);
  }

  rebuild(refit) {
    if (!this.texture) return;
    if (this.model) {
      this.stage.remove(this.model);
      this.model.traverse(m => { if (m.isMesh) m.geometry.dispose(); });
    }
    const c = this.cutoutCanvas, aspect = c.width / c.height;
    const W = aspect >= 1 ? 1 : aspect, H = aspect >= 1 ? 1 / aspect : 1;
    const geo = new THREE.PlaneGeometry(W, H).translate(0, H / 2, 0);
    const front = new THREE.MeshStandardMaterial({ map: this.texture, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.75, emissive: 0xffffff, emissiveMap: this.texture, emissiveIntensity: 0.28 });
    const side = new THREE.MeshStandardMaterial({ map: this.texture, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.9, color: 0x8d8d8d });
    const depth = this.opts.thickness;
    const n = depth > 0.001 ? Math.min(48, Math.max(3, Math.round(depth / 0.0025))) : 1;
    const g = new THREE.Group();
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(geo, i === 0 || i === n - 1 ? front : side);
      m.position.z = n === 1 ? 0 : depth * (i / (n - 1) - 0.5);
      m.castShadow = true;
      g.add(m);
    }
    g.userData.size = { W, H };
    this.model = g;
    this.stage.add(g);
    if (refit) {
      const dist = 1.15 * Math.max(H, W * 0.75) / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 0.62 + 0.3;
      this.controls.target.set(0, H / 2, 0);
      this.camera.position.set(0, H * 0.62, dist);
      this.controls.update();
    }
  }

  frame(t, xrFrame) {
    const dt = this.clock.getDelta(), s = t / 1000;
    if (this.model && !this.renderer.xr.isPresenting) {
      this.model.position.y = 0.025 + Math.sin(s * 1.6) * 0.02;
      if (this.opts.spin) this.model.rotation.y += dt * 0.7;
      else this.model.rotation.y += (Math.sin(s * 0.6) * 0.35 - this.model.rotation.y) * Math.min(1, dt * 2);
      this.controls.update();
    }
    for (const p of this.arGroup.children) {
      p.children[0].position.y = 0.02 + (Math.sin(s * 1.6 + p.id) * 0.5 + 0.5) * 0.04;
    }
    if (xrFrame && this.hitSource) {
      const hits = xrFrame.getHitTestResults(this.hitSource);
      if (hits.length) {
        const pose = hits[0].getPose(this.renderer.xr.getReferenceSpace());
        this.reticle.visible = true;
        this.reticle.matrix.fromArray(pose.transform.matrix);
      } else this.reticle.visible = false;
    }
    this.renderer.render(this.scene, this.camera);
  }

  // ---------- AR ----------
  static async arSupport() {
    if (navigator.xr && navigator.xr.isSessionSupported) {
      try { if (await navigator.xr.isSessionSupported('immersive-ar')) return 'webxr'; } catch (e) { /* ignore */ }
    }
    const a = document.createElement('a');
    if (a.relList && a.relList.supports && a.relList.supports('ar')) return 'quicklook';
    return 'none';
  }

  async startWebXR(onEnd) {
    const session = await navigator.xr.requestSession('immersive-ar', {
      requiredFeatures: ['hit-test'],
      optionalFeatures: ['dom-overlay'],
      domOverlay: { root: this.overlay },
    });
    this.renderer.xr.setReferenceSpaceType('local');
    await this.renderer.xr.setSession(session);
    this.stage.visible = false;
    this.ground.visible = false;
    const viewer = await session.requestReferenceSpace('viewer');
    this.hitSource = await session.requestHitTestSource({ space: viewer });

    session.addEventListener('select', () => this.placeAtReticle());
    session.addEventListener('end', () => {
      this.hitSource = null;
      this.reticle.visible = false;
      this.arGroup.clear();
      this.stage.visible = true;
      this.ground.visible = true;
      this.resize();
      onEnd && onEnd();
    });
    this.session = session;
  }

  placeAtReticle() {
    if (!this.reticle.visible || !this.model) return;
    const holder = new THREE.Group();
    const copy = this.model.clone();
    copy.rotation.set(0, 0, 0);
    copy.position.set(0, 0, 0);
    holder.add(copy);
    const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.7, 40).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.3 }));
    shadow.receiveShadow = true;
    holder.add(shadow);
    holder.scale.setScalar(this.opts.arScale);
    const pos = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    this.reticle.matrix.decompose(pos, q, sc);
    holder.position.copy(pos);
    // face the viewer
    const cam = this.renderer.xr.getCamera();
    const camPos = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    holder.rotation.y = Math.atan2(camPos.x - pos.x, camPos.z - pos.z);
    this.arGroup.add(holder);
    this.sun.target.position.copy(pos);
    this.sun.position.copy(pos).add(new THREE.Vector3(0.6, 1.5, 0.8));
    this.sun.target.updateMatrixWorld();
  }

  endAR() { if (this.session) this.session.end().catch(() => {}); }

  // ---------- Exports ----------
  exportRoot(scale = 1) {
    const g = new THREE.Group();
    const m = this.model.clone();
    m.position.set(0, 0, 0);
    m.rotation.set(0, 0, 0);
    g.add(m);
    g.scale.setScalar(scale);
    g.updateMatrixWorld(true);
    return g;
  }

  async glb() {
    const data = await new GLTFExporter().parseAsync(this.exportRoot(1), { binary: true });
    return new Blob([data], { type: 'model/gltf-binary' });
  }

  async usdz() {
    const data = await new USDZExporter().parse(this.exportRoot(this.opts.arScale));
    return new Blob([data], { type: 'model/vnd.usdz+zip' });
  }
}
