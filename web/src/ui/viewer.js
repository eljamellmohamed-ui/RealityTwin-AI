// Spatial Stage: three.js viewer for point clouds and meshes.
// - Level of detail: display is capped (DISPLAY_CAP) by uniform stride; analysis
//   always uses the full data in the worker. The UI states "displaying N of M".
// - Colour modes: rgb | height | deviation (diverging, symmetric about 0) | mono.
// - Picking: raycast against points (threshold from point spacing) for measure/annotate.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';

export const DISPLAY_CAP = 1_500_000;

function diverging(t) {
  // t in [-1,1]: violet (in/dent) -> warm neutral -> orange (out/bulge). Blue/orange axis stays colour-blind friendly.
  const c = Math.max(-1, Math.min(1, t));
  const Z = [0.914, 0.89, 0.84], N = [0.416, 0.361, 1.0], P = [1.0, 0.541, 0.239];
  const E = c < 0 ? N : P, k = Math.abs(c);
  return [Z[0] + (E[0] - Z[0]) * k, Z[1] + (E[1] - Z[1]) * k, Z[2] + (E[2] - Z[2]) * k];
}
function sequential(t) {
  const c = Math.max(0, Math.min(1, t));
  return [0.15 + 0.75 * c, 0.35 + 0.45 * Math.sin(c * Math.PI * 0.9), 0.55 - 0.35 * c];
}

export class Stage {
  constructor(container, { onPick } = {}) {
    this.container = container;
    this.onPick = onPick;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.01, 5000);
    this.camera.position.set(4, 3, 5);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.7));
    const dl = new THREE.DirectionalLight(0xffffff, 1.2); dl.position.set(3, 6, 4); this.scene.add(dl);
    this.grid = new THREE.GridHelper(20, 40, 0x335566, 0x1d2a33);
    this.grid.material.transparent = true; this.grid.material.opacity = 0.35;
    this.scene.add(this.grid);
    this.overlay = new THREE.Group(); this.scene.add(this.overlay);
    this.markers = new THREE.Group(); this.scene.add(this.markers);
    this.object = null; this.data = null; this.mode = 'rgb'; this.deviation = null; this.tool = null; this.pickBuffer = [];
    this.raycaster = new THREE.Raycaster();
    this._resize = () => this.resize();
    window.addEventListener('resize', this._resize);
    new ResizeObserver(this._resize).observe(container);
    this._setupPicking();
    this.resize();
    const loop = () => { this._raf = requestAnimationFrame(loop); this.controls.update(); this.renderer.render(this.scene, this.camera); };
    loop();
  }

  /** Grid colour follows the active palette (CSS hex string). */
  setTheme(gridColor) {
    if (typeof gridColor === 'string' && gridColor) { this.grid.material.color.set(gridColor); this.grid.material.vertexColors = false; }
  }

  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%'; this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  clear() {
    if (this.object) { this.scene.remove(this.object); this.object.geometry.dispose(); this.object.material.dispose(); }
    this.object = null; this.data = null; this.deviation = null;
    this.overlay.clear(); this.markers.clear(); this.pickBuffer = [];
  }

  /** cloud: {positions, colors, faces, count, meta}. Returns {shown,total}. */
  load(cloud, { spacing = null } = {}) {
    this.clear();
    const total = cloud.count;
    const stride = Math.max(1, Math.ceil(total / DISPLAY_CAP));
    const mesh = cloud.faces && cloud.faces.length && stride === 1;
    let pos = cloud.positions, col = cloud.colors, idxMap = null;
    if (stride > 1) {
      const n = Math.ceil(total / stride);
      pos = new Float32Array(n * 3); idxMap = new Uint32Array(n);
      col = cloud.colors ? new Uint8Array(n * 3) : null;
      for (let k = 0, i = 0; i < total; i += stride, k++) {
        idxMap[k] = i;
        pos.set(cloud.positions.subarray(i * 3, i * 3 + 3), k * 3);
        if (col) col.set(cloud.colors.subarray(i * 3, i * 3 + 3), k * 3);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pos.length), 3));
    if (mesh) { g.setIndex(new THREE.BufferAttribute(cloud.faces, 1)); g.computeVertexNormals(); }
    g.computeBoundingBox(); g.computeBoundingSphere();
    const r = g.boundingSphere.radius || 1;
    this.pointSize = spacing ? Math.max(spacing * 1.6, r / 1200) : r / 400;
    const mat = mesh
      ? new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide })
      : new THREE.PointsMaterial({ size: this.pointSize, vertexColors: true, sizeAttenuation: true });
    this.object = mesh ? new THREE.Mesh(g, mat) : new THREE.Points(g, mat);
    this.scene.add(this.object);
    this.data = { cloud, pos, col, idxMap, stride, mesh, radius: r, upIndex: { x: 0, y: 1, z: 2 }[cloud.meta?.upAxis] ?? 1 };
    // Z-up sources (e.g. LAS) are displayed rotated to Y-up; picking maps back.
    if (this.data.upIndex === 2) this.object.rotation.x = -Math.PI / 2;
    this.object.updateMatrixWorld();
    this.applyColors();
    this.frame();
    this.raycaster.params.Points.threshold = this.pointSize * 1.5;
    return { shown: pos.length / 3, total };
  }

  frame() {
    if (!this.object) return;
    const box = new THREE.Box3().setFromObject(this.object);
    const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
    const d = Math.max(s.x, s.y, s.z) || 1;
    this.controls.target.copy(c);
    this.camera.position.set(c.x + d * 1.1, c.y + d * 0.7, c.z + d * 1.3);
    this.camera.near = d / 1000; this.camera.far = d * 100; this.camera.updateProjectionMatrix();
    this.grid.position.y = box.min.y;
    this.grid.scale.setScalar(Math.max(0.1, d / 8));
  }

  setMode(mode, deviation = null) {
    this.mode = mode;
    if (deviation) this.deviation = deviation;
    this.applyColors();
  }

  applyColors() {
    if (!this.object) return;
    const { pos, col, idxMap } = this.data;
    const out = this.object.geometry.getAttribute('color');
    const n = pos.length / 3;
    const up = this.data.upIndex;
    let lo = Infinity, hi = -Infinity;
    if (this.mode === 'height') for (let i = 0; i < n; i++) { const v = pos[i * 3 + up]; if (v < lo) lo = v; if (v > hi) hi = v; }
    const dev = this.deviation;
    for (let i = 0; i < n; i++) {
      let c;
      if (this.mode === 'deviation' && dev) {
        const j = idxMap ? idxMap[i] : i;
        const v = dev.values[j];
        c = v === undefined ? [0.5, 0.5, 0.5] : diverging(v / dev.scale);
      } else if (this.mode === 'height') c = sequential((pos[i * 3 + up] - lo) / (hi - lo || 1));
      else if (this.mode === 'rgb' && col) c = [col[i * 3] / 255, col[i * 3 + 1] / 255, col[i * 3 + 2] / 255];
      else c = [0.62, 0.78, 0.86];
      out.array[i * 3] = c[0]; out.array[i * 3 + 1] = c[1]; out.array[i * 3 + 2] = c[2];
    }
    out.needsUpdate = true;
  }

  /** Replace displayed positions (e.g. with ICP-aligned scan) while keeping the same point order. */
  replacePositions(positions) {
    if (!this.data) return;
    const { idxMap } = this.data;
    const attr = this.object.geometry.getAttribute('position');
    const n = attr.count;
    for (let k = 0; k < n; k++) { const i = idxMap ? idxMap[k] : k; attr.array[k * 3] = positions[i * 3]; attr.array[k * 3 + 1] = positions[i * 3 + 1]; attr.array[k * 3 + 2] = positions[i * 3 + 2]; }
    attr.needsUpdate = true; this.object.geometry.computeBoundingSphere();
  }

  showCylinder(cyl, color = 0xf59e0b) {
    this.overlay.clear();
    if (!cyl) return;
    const g = new THREE.CylinderGeometry(cyl.radius, cyl.radius, cyl.length, 48, 1, true);
    const m = new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.35 });
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set(...cyl.center);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...cyl.axis));
    if (this.data?.upIndex === 2) { const grp = new THREE.Group(); grp.rotation.x = -Math.PI / 2; grp.add(mesh); this.overlay.add(grp); } else this.overlay.add(mesh);
  }

  addMarker(p, color = 0x22d3ee, label = null) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(this.pointSize * 3, 16, 12), new THREE.MeshBasicMaterial({ color }));
    s.position.copy(this._toWorld(p)); s.userData.label = label;
    this.markers.add(s);
    return s;
  }

  addLine(a, b, color = 0x22d3ee) {
    const g = new THREE.BufferGeometry().setFromPoints([this._toWorld(a), this._toWorld(b)]);
    const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color, depthTest: false }));
    l.renderOrder = 10; this.markers.add(l);
  }

  _toWorld(p) { const v = new THREE.Vector3(...p); return this.object ? v.applyMatrix4(this.object.matrixWorld) : v; }

  /** Project a data-space point to container pixel coords (for HTML labels). */
  project(p) {
    const v = this._toWorld(p).project(this.camera);
    return { x: (v.x + 1) / 2 * this.container.clientWidth, y: (1 - v.y) / 2 * this.container.clientHeight, visible: v.z < 1 };
  }

  setTool(tool) { this.tool = tool; this.pickBuffer = []; this.renderer.domElement.style.cursor = tool ? 'crosshair' : ''; }

  _setupPicking() {
    let down = null;
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY, performance.now()]; });
    el.addEventListener('pointerup', (e) => {
      if (!down || !this.tool || !this.object) return;
      const moved = Math.hypot(e.clientX - down[0], e.clientY - down[1]);
      if (moved > 6) return; // was an orbit drag
      const rect = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      this.raycaster.setFromCamera(ndc, this.camera);
      const hit = this.raycaster.intersectObject(this.object, false)[0];
      if (!hit) return;
      let p;
      if (this.data.mesh) p = hit.point.clone().applyMatrix4(this.object.matrixWorld.clone().invert()).toArray();
      else {
        const k = hit.index;
        p = [this.data.pos[k * 3], this.data.pos[k * 3 + 1], this.data.pos[k * 3 + 2]];
      }
      this.onPick?.({ tool: this.tool, point: p, screen: { x: e.clientX - rect.left, y: e.clientY - rect.top } });
    });
  }

  snapshot() { return this.renderer.domElement.toDataURL('image/png'); }

  dispose() { cancelAnimationFrame(this._raf); window.removeEventListener('resize', this._resize); this.clear(); this.renderer.dispose(); }
}
