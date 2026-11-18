// 3D stage: fingers orbit / pinch / pan, Pencil draws on the model surface.
// Strokes and pins are stored in model-local coordinates (the file's own units).
import * as THREE from 'three';
import { installWaterSurface, createWaterReflection } from './water-surface.js';
import { applyModelPatch, disposeModel } from './model-patches.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
import { drawStrokeScreen, drawPin, labelBox, distToSeg, AGENT_COLOR } from './draw.js';
import { snapStroke, holdDetector, shapesState } from './snap.js';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const MAX_EXPORT = 2048;
const BASE_MAT = () => new THREE.MeshStandardMaterial({ color: 0xbdb8b0, roughness: 0.82, metalness: 0.0, side: THREE.DoubleSide });

export class Stage3D {
  constructor(el, item, draft, ui, hooks) {
    this.el = el; this.item = item; this.draft = draft; this.ui = ui; this.hooks = hooks;
    this.wireframe = !!ui.wireframe;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    el.appendChild(this.renderer.domElement);
    this.overlay = document.createElement('canvas');
    this.overlay.style.pointerEvents = 'none';
    el.appendChild(this.overlay);
    this.octx = this.overlay.getContext('2d');

    this.scene = new THREE.Scene();
    this.scene.background = null; // the stage's CSS background shows through
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;
    this.camera = new THREE.PerspectiveCamera(ui.fov || 40, 1, 0.01, 1000);
    const key = new THREE.DirectionalLight(0xffffff, 1.6); key.position.set(0.6, 1, 0.8);
    this.camera.add(key); this.scene.add(this.camera);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x55555f, 0.7));

    this.root = new THREE.Group();                // model-local frame
    if (item.upAxis === 'z') this.root.rotation.x = -Math.PI / 2;
    this.scene.add(this.root);
    this.annot = new THREE.Group(); this.root.add(this.annot);
    this.agentGroup = new THREE.Group(); this.root.add(this.agentGroup);
    this.lines = new Map();                       // stroke object -> Line2
    this.surfaceClock = { value: 0 }; this.waterReflections = new Map(); this.surfaceMaterials = new WeakSet(); this.animatedSurfaces = []; this.lastSurfaceFrame = -Infinity;
    this.surfaceFrustum = new THREE.Frustum(); this.surfaceProjection = new THREE.Matrix4();
    this.meshes = []; this.modelRevision = 0; this.patchQueue = Promise.resolve();

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.12;
    this.controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.controls.zoomToCursor = true;            // pinch and wheel zoom toward the fingers, not the model centre
    this.touchPts = new Map();
    this.controls.addEventListener('change', () => {
      this.continueDolly(); this.updateClipDistance(); this.dirty();
    });

    this.raycaster = new THREE.Raycaster();
    this.raycaster.firstHitOnly = true;
    this.ready = this.load().catch((e) => { this.loadError = e.message; this.hooks.toast('3D load failed: ' + e.message, true); });

    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(el);
    this.bind();
    this.resize();
    this.loop = this.loop.bind(this); this.needs = true; this.raf = requestAnimationFrame(this.loop);
  }

  async load() {
    const url = this.item.src, f = this.item.format;
    let obj;
    if (f === 'glb' || f === 'gltf') obj = (await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url)).scene;
    else if (f === 'stl') { const g = await new STLLoader().loadAsync(url); if (!g.attributes.normal) g.computeVertexNormals(); obj = new THREE.Mesh(g, BASE_MAT()); }
    else if (f === 'ply') {
      const g = await new PLYLoader().loadAsync(url); if (!g.attributes.normal) g.computeVertexNormals();
      const m = BASE_MAT(); if (g.attributes.color) { m.vertexColors = true; m.color.set(0xffffff); }
      obj = new THREE.Mesh(g, m);
    } else if (f === 'obj') {
      obj = await new OBJLoader().loadAsync(url);
      obj.traverse((o) => { if (o.isMesh) o.material = BASE_MAT(); });
    } else throw new Error('unsupported format ' + f);
    if (this.destroyed) { disposeModel(obj); return; }
    this.model = new THREE.Group(); this.root.add(this.model); this.model.add(obj);
    this.refreshModelBounds();
    for (const patch of this.item.modelPatches || []) { if (this.destroyed) return; await applyModelPatch(this, patch); }
    this.fit();
    this.sync(); this.setAgentMarks();
  }

  // Wireframe view of the model only (Pencil marks and agent marks stay solid).
  // Applied again after every patch, so new parts arrive in the current mode.
  setWireframe(on) {
    this.wireframe = !!on;
    this.model?.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material || [])) {
        m.userData.riffpadOwnWireframe ??= !!m.wireframe;
        m.wireframe = this.wireframe || m.userData.riffpadOwnWireframe;
      }
    });
    this.dirty();
  }

  setFov(deg) {
    if (!(deg >= 1 && deg <= 170) || this.camera.fov === deg) return;
    this.camera.fov = deg; this.camera.updateProjectionMatrix(); this.sync?.(); this.dirty();
  }

  refreshModelBounds() {
    this.meshes = []; this.animatedSurfaces = [];
    this.model.traverse(o => { if (o.isMesh) { if (!o.geometry.boundsTree) o.geometry.computeBoundsTree(); this.meshes.push(o); } });
    for (const mesh of this.meshes) {
      for (const material of [].concat(mesh.material || [])) {
        const spec = material.userData?.riffpadSurface;
        if (spec?.version !== 1 || !['water', 'water-bed'].includes(spec.type)) continue;
        if (!this.surfaceMaterials.has(material)) {
          installWaterSurface(THREE, material, this.surfaceClock); this.surfaceMaterials.add(material);
        }
        this.animatedSurfaces.push(mesh);
      }
    }
    for (const [mesh, effect] of this.waterReflections) if (!this.meshes.includes(mesh)) { effect?.dispose(); this.waterReflections.delete(mesh); }
    for (const mesh of this.animatedSurfaces) if (mesh.material?._surfaceReflection && !this.waterReflections.has(mesh)) this.waterReflections.set(mesh, createWaterReflection(THREE, this.renderer, this.scene, this.camera, mesh));
    this.root.updateMatrixWorld(true);
    if (this.wireframe) this.setWireframe(true);
    const box = new THREE.Box3().setFromObject(this.model);
    if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(1, 1, 1));
    this.box = box; this.radius = box.getBoundingSphere(new THREE.Sphere()).radius || 1;
    this.center = box.getCenter(new THREE.Vector3()); this.eps = this.radius * .003;
    this.localBox = box.clone().applyMatrix4(this.root.matrixWorld.clone().invert());
    this.camera.far = this.radius * 60; this.updateClipDistance(); this.camera.updateProjectionMatrix();
  }

  updateModel(item) {
    this.patchQueue = this.patchQueue.then(async () => {
      await this.ready;
      if (this.destroyed || !this.model) return;
      const previous = this.modelRevision;
      for (const patch of item.modelPatches || []) {
        if (this.destroyed) return;
        if (patch.revision > this.modelRevision) await applyModelPatch(this, patch);
      }
      this.item = { ...item }; this.dirty();
      if (this.modelRevision > previous) { this.hooks.toast('Model updated'); this.hooks.rendered?.({ revision: this.modelRevision, ok: true }); }
    }).catch(e => {
      if (this.destroyed) return;
      this.hooks.toast('Model update failed: ' + e.message, true);
      this.hooks.rendered?.({ revision: Math.max(0, ...(item.modelPatches || []).map((p) => p.revision)), ok: false, error: e.message });
    });
    return this.patchQueue;
  }

  // Orbit zoom normally approaches its target asymptotically. Once close,
  // advance that target along the view direction while leaving the eye in place.
  // Both wheel and two-finger pinch now travel through a large model's centre.
  continueDolly() {
    if (!this.radius) return;
    const offset = this.controls.target.clone().sub(this.camera.position);
    const distance = offset.length(), floor = this.radius * (this.onSurface ? 0.004 : 0.02);   // close-up on a surface before travelling on through it
    const inward = distance < (this.orbitDistance ?? distance) * (1 - 1e-6);
    if (!this.applyingView && inward && distance < floor && distance > 1e-12) {
      this.controls.target.copy(this.camera.position).addScaledVector(offset, floor / distance);
    }
    this.orbitDistance = this.camera.position.distanceTo(this.controls.target);
  }

  // Put the orbit pivot at the depth of the surface under (x, y), or under the view centre.
  // The view does not move. Zoom, pan and orbit speeds then follow the detail in front of
  // the camera instead of the centre of a large model.
  anchorDepth(x = this.cw / 2, y = this.ch / 2) {
    if (!this.meshes.length || this.fly) return;
    const h = this.rayFrom(x, y).intersectObjects(this.meshes, false)[0];
    this.onSurface = !!h;
    if (!h) return;
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const depth = Math.max(h.point.clone().sub(this.camera.position).dot(dir), this.radius * 1e-4);
    this.controls.target.copy(this.camera.position).addScaledVector(dir, depth);
    this.orbitDistance = depth; this.updateClipDistance();
  }

  // Double-tap: glide in on the tapped surface and make it the orbit pivot.
  focusAt(x, y) {
    const h = this.hit(x, y);
    if (!h) return;
    const cam = this.camera, back = cam.position.clone().sub(h.point);
    const d = Math.max(back.length() * 0.4, this.radius * 0.004);
    this.fly = { p0: cam.position.clone(), t0: this.controls.target.clone(), p1: h.point.clone().addScaledVector(back.normalize(), d), t1: h.point.clone(), start: performance.now(), ms: 320 };
    this.dirty();
  }
  stepFly() {
    const f = this.fly; if (!f) return;
    let u = Math.min(1, (performance.now() - f.start) / f.ms); u = u * u * (3 - 2 * u);
    this.applyingView = true;
    this.camera.position.lerpVectors(f.p0, f.p1, u); this.controls.target.lerpVectors(f.t0, f.t1, u);
    this.controls.update(); this.applyingView = false;
    this.orbitDistance = this.camera.position.distanceTo(this.controls.target); this.updateClipDistance(); this.dirty();
    if (u >= 1) this.fly = null;
  }

  updateClipDistance() {
    if (!this.radius) return;
    const distance = this.camera.position.distanceTo(this.controls.target);
    const near = Math.max(this.radius / 1000000, Math.min(this.radius / 200, distance / 200));
    if (Math.abs(near - this.camera.near) > near * .001) {
      this.camera.near = near; this.camera.updateProjectionMatrix();
    }
  }

  fit() {
    if (!this.center) return;
    const d = this.radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 1.08;
    const dir = new THREE.Vector3(0.9, 0.55, 1.2).normalize();
    this.camera.position.copy(this.center).addScaledVector(dir, d);
    this.controls.target.copy(this.center);
    this.controls.update(); this.dirty();
  }

  resize() {
    const r = this.el.getBoundingClientRect();
    if (!r.width) return;
    this.cw = r.width; this.ch = r.height;
    this.renderer.setSize(r.width, r.height, false);
    this.renderer.domElement.style.width = '100%'; this.renderer.domElement.style.height = '100%';
    const d = window.devicePixelRatio || 1; this.dpr = d;
    this.overlay.width = Math.round(r.width * d); this.overlay.height = Math.round(r.height * d);
    this.camera.aspect = r.width / r.height; this.camera.updateProjectionMatrix();
    const res = new THREE.Vector2(); this.renderer.getDrawingBufferSize(res);
    this.scene.traverse((o) => { if (o.material?.isLineMaterial) o.material.resolution.copy(res); });
    this.dirty();
  }

  dirty() { this.needs = true; }
  redraw() { this.setAgentMarks(); this.sync(); this.dirty(); }

  loop(timestamp = 0) {
    this.raf = requestAnimationFrame(this.loop);
    this.stepFly();
    const moved = this.controls.update();
    let animated = false;
    if (this.animatedSurfaces.length && !document.hidden && timestamp - this.lastSurfaceFrame >= 1000 / 30) {
      this.camera.updateMatrixWorld();
      this.surfaceFrustum.setFromProjectionMatrix(this.surfaceProjection.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse));
      animated = this.animatedSurfaces.some(mesh => {
        for (let node = mesh; node; node = node.parent) if (!node.visible) return false;
        return this.surfaceFrustum.intersectsObject(mesh);
      });
      if (animated) { this.surfaceClock.value = timestamp / 1000; this.lastSurfaceFrame = timestamp; }
    }
    if (!moved && !this.needs && !animated) return;
    const redraw = this.needs; this.needs = false;
    if (animated || moved || redraw) for (const [mesh, effect] of this.waterReflections) if (this.surfaceFrustum.intersectsObject(mesh)) effect?.update(timestamp / 1000);
    this.renderer.render(this.scene, this.camera);
    this.renderOverlay(this.octx, this.dpr, 1);
  }

  // ---------- projection helpers ----------
  toScreen(local) {
    const v = new THREE.Vector3(...local); this.root.localToWorld(v);
    const dist = v.distanceTo(this.camera.position);
    v.project(this.camera);
    return [(v.x + 1) / 2 * this.cw, (1 - v.y) / 2 * this.ch, v.z < 1, dist];
  }
  rayFrom(x, y) {
    this.raycaster.setFromCamera(new THREE.Vector2(x / this.cw * 2 - 1, -(y / this.ch) * 2 + 1), this.camera);
    return this.raycaster;
  }
  hit(x, y) {
    const h = this.rayFrom(x, y).intersectObjects(this.meshes, false)[0];
    if (!h) return null;
    const n = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3();
    if (n.dot(this.raycaster.ray.direction) > 0) n.negate();
    return { point: h.point.clone(), normal: n, distance: h.distance };
  }
  visible(local) {
    const w = this.root.localToWorld(new THREE.Vector3(...local));
    const dir = w.clone().sub(this.camera.position); const d = dir.length();
    this.raycaster.set(this.camera.position, dir.normalize());
    const h = this.raycaster.intersectObjects(this.meshes, false)[0];
    return !h || h.distance > d - this.eps * 4;
  }

  // ---------- overlay: live stroke + pins ----------
  renderOverlay(ctx, dpr, uiScale, clear = true) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (clear) ctx.clearRect(0, 0, this.cw, this.ch);
    if (!this.center) return;
    const drawPins = (pins, colorDefault, numbered) => pins.forEach((p, i) => {
      const [x, y, front] = this.toScreen(p.position);
      if (!front) return;
      ctx.globalAlpha = this.visible(p.position) ? 1 : 0.35;
      drawPin(ctx, x, y, numbered ? i + 1 : (p.n ?? i + 1), p.label, p.color || colorDefault, uiScale);
      ctx.globalAlpha = 1;
    });
    if (this.ui.showAgent) {
      const ap = (this.item.marks || []).filter((m) => m.type === 'pin' && m.position);
      drawPins(ap, AGENT_COLOR, false);
      for (const m of this.item.marks || []) if (m.type === 'text' && m.position) {
        const [x, y, front] = this.toScreen(m.position); if (front) labelBox(ctx, x, y, m.text || m.label || '', m.color || AGENT_COLOR, uiScale);
      }
    }
    drawPins(this.draft.pins, '#ff3b30', true);
    const live = this.live || this.pendingLive;
    if (live) for (const pts of [live.screen, ...(live.extra || [])]) drawStrokeScreen(ctx, pts, live.color, live.width, live.shape ? 'shape' : live.tool);
  }

  // ---------- 3D strokes ----------
  makeLine(points, color, width, tool) {
    const g = new LineGeometry(); g.setPositions(points.flat());
    const m = new LineMaterial({ color, linewidth: tool === 'marker' ? width * 2.6 : width, worldUnits: false, transparent: tool === 'marker', opacity: tool === 'marker' ? 0.45 : 1, depthWrite: tool !== 'marker' });
    const res = new THREE.Vector2(); this.renderer.getDrawingBufferSize(res); m.resolution.copy(res);
    const l = new Line2(g, m); l.computeLineDistances(); l.renderOrder = 2;
    return l;
  }

  sync() {
    if (!this.center) return;
    const want = new Set(this.draft.strokes);
    for (const [s, g] of this.lines) if (!want.has(s)) { this.annot.remove(g); g.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); this.lines.delete(s); }
    for (const s of this.draft.strokes) {
      if (this.lines.has(s) || !s.points3d || s.points3d.length < 1) continue;
      const g = new THREE.Group();
      for (const path of [s.points3d, ...(s.extra3d || [])]) {
        const pts = path.length === 1 ? [path[0], path[0]] : path;
        g.add(this.makeLine(pts, s.color, s.width, s.tool));
      }
      this.annot.add(g); this.lines.set(s, g);
    }
    this.dirty();
  }

  setAgentMarks() {
    if (!this.center) return;
    for (const c of [...this.agentGroup.children]) { this.agentGroup.remove(c); c.geometry?.dispose(); c.material?.dispose(); }
    if (!this.ui.showAgent) return this.dirty();
    for (const m of this.item.marks || []) {
      if (m.type === 'line3d' && m.points?.length > 1) this.agentGroup.add(this.makeLine(m.points, m.color || AGENT_COLOR, m.width || 4, 'pen'));
    }
    this.dirty();
  }

  // Convert a screen-space stroke into surface points in model-local coords.
  project(screen) {
    const out = []; let hits = 0;
    let plane = null;
    const camDir = this.camera.getWorldDirection(new THREE.Vector3());
    const anchor = (p) => { plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camDir, p); };
    // First pass: find hits.
    const hs = screen.map(([x, y]) => this.hit(x, y));
    const firstHit = hs.find(Boolean);
    anchor(firstHit ? firstHit.point : this.controls.target);
    hs.forEach((h, i) => {
      let w;
      if (h) { hits++; w = h.point.clone().addScaledVector(h.normal, this.eps); anchor(h.point); }
      else { const r = this.rayFrom(screen[i][0], screen[i][1]).ray; w = r.intersectPlane(plane, new THREE.Vector3()) || r.at(this.radius * 2, new THREE.Vector3()); }
      const l = this.root.worldToLocal(w);
      out.push([round(l.x), round(l.y), round(l.z)]);
    });
    return { points3d: out, onSurface: screen.length ? Math.round((hits / screen.length) * 100) / 100 : 0 };
  }

  // ---------- input ----------
  bind() {
    const el = this.el;
    this.on = {
      down: (e) => this.down(e), move: (e) => this.move(e), up: (e) => this.up(e),
      ctx: (e) => e.preventDefault(),
      wheel: (e) => { const now = performance.now(); if (now - (this.lastWheel || 0) > 250) this.anchorDepth(...this.pos(e)); this.lastWheel = now; this.fly = null; },
    };
    // Capture phase: pen (and drawing mouse/finger) never reaches OrbitControls.
    el.addEventListener('pointerdown', this.on.down, true);
    el.addEventListener('pointermove', this.on.move, true);
    el.addEventListener('pointerup', this.on.up, true);
    el.addEventListener('pointercancel', this.on.up, true);
    el.addEventListener('contextmenu', this.on.ctx);
    el.addEventListener('wheel', this.on.wheel, { capture: true, passive: true });
  }
  isDraw(e) {
    if (e.pointerType === 'pen') return true;
    if (e.pointerType === 'mouse') return e.button === 0 && !e.altKey;
    return this.ui.fingerDraw && !this.ui.penSeen && !this.touching;
  }
  pos(e) { const r = this.el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

  down(e) {
    if (e.pointerType === 'pen') this.ui.penSeen = true;
    if (!this.isDraw(e) || this.drawId != null || !this.center) {
      if (e.pointerType === 'touch') {
        this.touching = (this.touching || 0) + 1;
        const at = this.pos(e); this.touchPts.set(e.pointerId, at); this.fly = null;
        const pts = [...this.touchPts.values()];
        if (pts.length === 1) { this.anchorDepth(); this.tap = { x: at[0], y: at[1], t: performance.now() }; }
        else { this.tap = null; this.lastTap = null; this.anchorDepth((pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2); }
      } else if (e.pointerType === 'mouse') this.anchorDepth();
      return;
    }
    e.stopPropagation(); e.preventDefault();
    this.el.setPointerCapture(e.pointerId);
    this.drawId = e.pointerId; this.controls.enabled = false;
    const [x, y] = this.pos(e); const t = this.ui.tool;
    if (t === 'pen' || t === 'marker') {
      const live = this.live = { tool: t, color: this.ui.color, width: this.ui.width, screen: [[x, y, e.pressure || 0.5]], t0: Date.now() };
      if (t === 'pen' && this.ui.shapes) {
        this.hold = holdDetector(async () => {
          if (this.live !== live || live.shape || shapesState() !== 'ready') return;
          const r = await snapStroke(live.screen, { headLen: 18, mode: 'hold' });
          if (r && this.live === live) { live.screen = r.paths[0]; live.extra = r.paths.slice(1); live.shape = r.shape; this.hooks.haptic?.(); this.dirty(); }
        });
        this.hold.start(x, y);
      }
    }
    else if (t === 'eraser') { this.erasing = []; this.eraseAt(x, y); }
    else if (t === 'pin') this.pinAt = [x, y];
    this.dirty();
  }
  move(e) {
    if (e.pointerId !== this.drawId) return;
    e.stopPropagation();
    const [x, y] = this.pos(e);
    if (this.live?.shape) return; // snapped: lift to keep it
    if (this.live) {
      this.hold?.move(x, y);
      const r = this.el.getBoundingClientRect();
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ce of evs.length ? evs : [e]) {
        const p = [ce.clientX - r.left, ce.clientY - r.top, ce.pressure || 0.5];
        const last = this.live.screen[this.live.screen.length - 1];
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 2) continue;
        this.live.screen.push(p);
      }
    } else if (this.erasing) this.eraseAt(x, y);
    this.dirty();
  }
  up(e) {
    if (e.pointerType === 'touch' && e.pointerId !== this.drawId) {
      this.touching = Math.max(0, (this.touching || 0) - 1); this.touchPts.delete(e.pointerId);
      const tap = this.tap, [x, y] = this.pos(e), now = performance.now(); this.tap = null;
      if (tap && e.type === 'pointerup' && now - tap.t < 280 && Math.hypot(x - tap.x, y - tap.y) < 12) {
        const last = this.lastTap;
        if (last && now - last.t < 380 && Math.hypot(x - last.x, y - last.y) < 40) { this.lastTap = null; this.focusAt(x, y); }
        else this.lastTap = { x, y, t: now };
      }
      return;
    }
    if (e.pointerId !== this.drawId) return;
    e.stopPropagation();
    this.drawId = null; this.controls.enabled = true;
    if (this.live) {
      const s = this.live; this.live = null;
      this.hold?.stop(); this.hold = null;
      const t1 = Date.now();
      const finish = () => {
        // A snapped outline has few points (a triangle has 4). Add points every
        // few pixels so each edge follows the surface instead of cutting through it.
        if (s.shape) { s.screen = densify(s.screen, 4); s.extra = (s.extra || []).map((pts) => densify(pts, 4)); }
        const { points3d, onSurface } = this.project(s.screen);
        // A tap that misses the model is almost always accidental: drop it.
        const xs = s.screen.map((p) => p[0]), ys = s.screen.map((p) => p[1]);
        if (onSurface === 0 && Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < 6) { this.dirty(); return; }
        const stroke = { tool: s.tool, color: s.color, width: s.width, t0: s.t0, t1, points3d, onSurface, screen: s.screen.map((p) => [round(p[0] / this.cw), round(p[1] / this.ch)]) };
        if (s.shape) { stroke.shape = { kind: s.shape.kind }; stroke.extra3d = (s.extra || []).map((pts) => this.project(pts).points3d); }
        this.hooks.commit({ op: 'add', kind: 'strokes', obj: stroke });
        this.sync(); this.dirty();
      };
      // Auto mode: snap in screen space first, then project onto the model.
      if (s.tool === 'pen' && !s.shape && this.ui.shapes === 'auto' && shapesState() === 'ready') {
        this.pendingLive = s; this.dirty();
        snapStroke(s.screen, { headLen: 18, mode: 'auto' }).then((r) => { if (r) { s.screen = r.paths[0]; s.extra = r.paths.slice(1); s.shape = r.shape; } })
          .catch(() => {}).finally(() => { this.pendingLive = null; finish(); });
      } else finish();
    } else if (this.erasing) {
      if (this.erasing.length) this.hooks.commit({ op: 'remove', kind: 'strokes', objs: this.erasing, applied: true });
      this.erasing = null;
    } else if (this.pinAt) {
      const [x, y] = this.pinAt; this.pinAt = null;
      const h = this.hit(x, y);
      if (!h) { this.hooks.toast('Tap on the model to place a pin', true); }
      else {
        const l = this.root.worldToLocal(h.point.clone());
        const pin = { position: [round(l.x), round(l.y), round(l.z)], color: this.ui.color, label: '', t: Date.now() };
        this.hooks.commit({ op: 'add', kind: 'pins', obj: pin });
        const r = this.el.getBoundingClientRect();
        this.hooks.askLabel(r.left + x, r.top + y).then((label) => { if (label) { pin.label = label; this.dirty(); } });
      }
    }
    this.sync(); this.dirty();
  }

  eraseAt(x, y) {
    const R = 16;
    for (const s of [...this.draft.strokes]) {
      const sp = s.points3d.map((p) => this.toScreen(p));
      let hit = sp.length === 1 && Math.hypot(sp[0][0] - x, sp[0][1] - y) < R;
      for (let i = 1; i < sp.length && !hit; i++) if (sp[i][2] && distToSeg(x, y, sp[i - 1][0], sp[i - 1][1], sp[i][0], sp[i][1]) < R) hit = true;
      if (hit) { this.draft.strokes.splice(this.draft.strokes.indexOf(s), 1); this.erasing.push(s); }
    }
    for (const p of [...this.draft.pins]) {
      const [px, py] = this.toScreen(p.position);
      if (Math.hypot(px - x, py - y) < R + 10) { this.draft.pins.splice(this.draft.pins.indexOf(p), 1); this.hooks.commit({ op: 'remove', kind: 'pins', objs: [p], applied: true }); }
    }
    this.sync();
  }

  // ---------- agent-driven camera ----------
  // preset: front|back|left|right|top|bottom|iso; yaw/pitch: degrees to orbit;
  // zoom: >1 closer; position/target: model-local coordinates.
  setView({ preset, yaw, pitch, zoom, position, target }) {
    if (!this.center) return;
    const c = this.controls, cam = this.camera;
    const toWorld = (p) => this.root.localToWorld(new THREE.Vector3(...p));
    const dirWorld = (d) => new THREE.Vector3(...d).transformDirection(this.root.matrixWorld);
    if (target) c.target.copy(toWorld(target));
    if (preset) {
      const z = this.item.upAxis === 'z';
      const D = z
        ? { front: [0, -1, 0], back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0], top: [0.001, -0.002, 1], bottom: [0.001, -0.002, -1], iso: [1, -1, 0.8] }
        : { front: [0, 0, 1], back: [0, 0, -1], right: [1, 0, 0], left: [-1, 0, 0], top: [0.001, 1, 0.002], bottom: [0.001, -1, 0.002], iso: [1, 0.8, 1] };
      if (preset === 'fit') { this.fit(); } else {
        if (!D[preset]) throw new Error('unknown preset ' + preset);
        if (!target) c.target.copy(this.center);
        const dist = this.radius / Math.sin(THREE.MathUtils.degToRad(cam.fov / 2)) * 1.08;
        cam.position.copy(c.target).addScaledVector(dirWorld(D[preset]).normalize(), dist);
      }
    }
    if (position) cam.position.copy(toWorld(position));
    if (yaw || pitch) {
      const off = cam.position.clone().sub(c.target);
      const sph = new THREE.Spherical().setFromVector3(off);
      sph.theta += THREE.MathUtils.degToRad(yaw || 0);
      sph.phi = THREE.MathUtils.clamp(sph.phi - THREE.MathUtils.degToRad(pitch || 0), 0.01, Math.PI - 0.01);
      cam.position.copy(c.target).add(new THREE.Vector3().setFromSpherical(sph));
    }
    if (zoom > 0) { const off = cam.position.clone().sub(c.target).divideScalar(zoom); cam.position.copy(c.target).add(off); }
    // Explicit camera/target commands must retain the supplied review pose.
    // Relative zoom still uses the same continuing dolly as touch and wheel.
    this.applyingView = !(zoom > 0);
    try { cam.lookAt(c.target); c.update(); } finally { this.applyingView = false; }
    this.updateClipDistance(); this.dirty();
  }

  async snapshot() {
    const e = await this.export();
    return { image: e.image, view: { ...e.view, camera: e.camera } };
  }

  // ---------- export ----------
  async export() {
    await this.ready;
    this.controls.update();
    // Render off-screen and read the pixels back. Copying the WebGL canvas with
    // drawImage returns a black frame on iPad Safari, so do not rely on it.
    const k = Math.min(2, MAX_EXPORT / Math.max(this.cw, this.ch));
    const w = Math.round(this.cw * k), h = Math.round(this.ch * k);
    const rt = new THREE.WebGLRenderTarget(w, h, { colorSpace: THREE.SRGBColorSpace });
    const lineMats = [];
    this.scene.traverse((o) => { if (o.material?.isLineMaterial) { lineMats.push([o.material, o.material.resolution.clone()]); o.material.resolution.set(w, h); } });
    this.renderer.setRenderTarget(rt);
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    const px = new Uint8Array(w * h * 4);
    this.renderer.readRenderTargetPixels(rt, 0, 0, w, h, px);
    this.renderer.setRenderTarget(null);
    rt.dispose();
    for (const [m, r] of lineMats) m.resolution.copy(r);
    const img = new ImageData(w, h), row = w * 4;
    for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    const tmp = document.createElement('canvas'); tmp.width = w; tmp.height = h; tmp.getContext('2d').putImageData(img, 0, 0);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = getComputedStyle(this.el).backgroundColor || '#f2f2f7'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(tmp, 0, 0);
    this.renderOverlay(ctx, k, 1, false); // draw pins on top, keep the render
    this.dirty();
    const L = (v) => { const l = this.root.worldToLocal(v.clone()); return [round(l.x), round(l.y), round(l.z)]; };
    const up = this.camera.up.clone().transformDirection(this.root.matrixWorld.clone().invert());
    return {
      image: cv.toDataURL('image/jpeg', 0.9),
      strokes: this.draft.strokes.map((s) => ({ tool: s.tool, color: s.color, t0: s.t0, t1: s.t1, ...(s.shape ? { shape: s.shape } : {}), onSurface: s.onSurface, points3d: s.points3d, bbox3d: bbox3(s.points3d) })),
      pins: this.draft.pins.map((p, i) => ({ n: i + 1, position: p.position, label: p.label, color: p.color, t: p.t })),
      camera: { position: L(this.camera.position), target: L(this.controls.target), up: [round(up.x), round(up.y), round(up.z)], fov: this.camera.fov, aspect: round(this.camera.aspect) },
      view: { modelRevision: this.modelRevision, kind: '3d', format: this.item.format, upAxis: this.item.upAxis || 'y', coords: 'model-local units as in the file', modelBox: this.localBox ? { min: this.localBox.min.toArray().map(round), max: this.localBox.max.toArray().map(round) } : null },
    };
  }

  destroy() {
    for (const effect of this.waterReflections.values()) effect?.dispose(); this.waterReflections.clear();
    this.destroyed = true;
    cancelAnimationFrame(this.raf); this.ro.disconnect();
    const el = this.el;
    el.removeEventListener('pointerdown', this.on.down, true); el.removeEventListener('pointermove', this.on.move, true);
    el.removeEventListener('pointerup', this.on.up, true); el.removeEventListener('pointercancel', this.on.up, true);
    el.removeEventListener('contextmenu', this.on.ctx); el.removeEventListener('wheel', this.on.wheel, true);
    this.controls.dispose();
    this.scene.traverse((o) => { o.geometry?.dispose?.(); if (o.material) [].concat(o.material).forEach((m) => { m.map?.dispose?.(); m.dispose?.(); }); });
    this.renderer.dispose(); this.renderer.forceContextLoss?.();
    this.renderer.domElement.remove(); this.overlay.remove();
  }
}

const round = (v) => Math.round(v * 10000) / 10000;
function bbox3(pts) {
  if (!pts?.length) return null;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) for (let i = 0; i < 3; i++) { mn[i] = Math.min(mn[i], p[i]); mx[i] = Math.max(mx[i], p[i]); }
  return { min: mn.map(round), max: mx.map(round) };
}

// Resample a screen polyline so no segment is longer than `step` px.
function densify(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0, p0] = pts[i - 1], [x1, y1, p1] = pts[i];
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let k = 1; k <= n; k++) out.push([x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n, p0 + ((p1 ?? p0) - p0) * k / n]);
  }
  return out;
}
