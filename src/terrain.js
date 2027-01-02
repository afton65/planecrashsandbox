import * as THREE from 'three';
import { clamp, lerp, smoothstep, fbm, mulberry32, makeCanvas, canvasTexture, TAU } from './utils.js';

export const WORLD = {
  SIZE: 14000, HALF: 7000, N: 280, CELL: 50, H0: 26,
  RWY_HALF: 1500, RWY_W: 46,
};

/* ------------------------------------------------------------------ */
/* Static collision world (spatial hash)                               */
/* ------------------------------------------------------------------ */
export class StaticWorld {
  constructor(cell = 40) {
    this.cell = cell;
    this.cells = new Map();
    this.list = [];
    this.stamp = 0;
  }
  clear() { this.cells.clear(); this.list.length = 0; }
  _key(cx, cz) { return cx + ',' + cz; }
  _insert(c, rad) {
    c._stamp = 0;
    this.list.push(c);
    const cs = this.cell;
    const x0 = Math.floor((c.x - rad) / cs), x1 = Math.floor((c.x + rad) / cs);
    const z0 = Math.floor((c.z - rad) / cs), z1 = Math.floor((c.z + rad) / cs);
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const k = this._key(ix, iz);
      let a = this.cells.get(k);
      if (!a) { a = []; this.cells.set(k, a); }
      a.push(c);
    }
  }
  addBox(x, y, z, hx, hy, hz, meta = {}, quat = null) {
    const c = { type: 'box', x, y, z, hx, hy, hz, meta, stampId: this.list.length };
    if (quat) { c.q = quat.clone(); c.qi = quat.clone().invert(); }
    const rad = Math.hypot(hx, hz) * (quat ? 1.0 : 1.0) + 2;
    this._insert(c, rad);
    return c;
  }
  addCylinder(x, z, r, y0, y1, meta = {}) {
    const c = { type: 'cyl', x, z, r, y0, y1, meta, stampId: this.list.length };
    this._insert(c, r + 2);
    return c;
  }
  _each(x, z, rad, cb) {
    const cs = this.cell;
    const x0 = Math.floor((x - rad) / cs), x1 = Math.floor((x + rad) / cs);
    const z0 = Math.floor((z - rad) / cs), z1 = Math.floor((z + rad) / cs);
    const stamp = ++this.stamp;
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const arr = this.cells.get(this._key(ix, iz));
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const c = arr[i];
        if (c._seen === stamp) continue;
        c._seen = stamp;
        cb(c);
      }
    }
  }
  /** Point test: returns {pen, nx, ny, nz, col} or null */
  point(px, py, pz, out) {
    let best = null;
    this._each(px, pz, 2, (c) => {
      let res = null;
      if (c.type === 'box') {
        let lx = px - c.x, ly = py - c.y, lz = pz - c.z;
        let nx = 0, ny = 0, nz = 0, lq = null;
        if (c.q) { _v.set(lx, ly, lz).applyQuaternion(c.qi); lx = _v.x; ly = _v.y; lz = _v.z; }
        const dx = c.hx - Math.abs(lx), dy = c.hy - Math.abs(ly), dz = c.hz - Math.abs(lz);
        if (dx > 0 && dy > 0 && dz > 0) {
          if (dx < dy && dx < dz) { nx = Math.sign(lx) || 1; res = { pen: dx, nx, ny: 0, nz: 0 }; }
          else if (dy < dz) { ny = Math.sign(ly) || 1; res = { pen: dy, nx: 0, ny, nz: 0 }; }
          else { nz = Math.sign(lz) || 1; res = { pen: dz, nx: 0, ny: 0, nz } ; }
          if (c.q) { _v.set(res.nx, res.ny, res.nz).applyQuaternion(c.q); res.nx = _v.x; res.ny = _v.y; res.nz = _v.z; }
        }
      } else {
        const dx = px - c.x, dz = pz - c.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < c.r * c.r && py > c.y0 && py < c.y1) {
          const d = Math.sqrt(d2) || 0.0001;
          const ps = c.r - d, pt = c.y1 - py, pb = py - c.y0;
          if (pt < ps && pt < pb) res = { pen: pt, nx: 0, ny: 1, nz: 0 };
          else if (pb < ps) res = { pen: pb, nx: 0, ny: -1, nz: 0 };
          else res = { pen: ps, nx: dx / d, ny: 0, nz: dz / d };
        }
      }
      if (res && (!best || res.pen > best.pen)) { best = res; best.col = c; }
    });
    if (best && out) { out.pen = best.pen; out.nx = best.nx; out.ny = best.ny; out.nz = best.nz; out.col = best.col; }
    return best;
  }
  /** Sphere test: returns {pen, nx, ny, nz, col} or null */
  sphere(cx, cy, cz, r, out) {
    let best = null;
    this._each(cx, cz, r + 2, (c) => {
      let res = null;
      if (c.type === 'box') {
        let lx = cx - c.x, ly = cy - c.y, lz = cz - c.z;
        if (c.q) { _v.set(lx, ly, lz).applyQuaternion(c.qi); lx = _v.x; ly = _v.y; lz = _v.z; }
        const qx = clamp(lx, -c.hx, c.hx), qy = clamp(ly, -c.hy, c.hy), qz = clamp(lz, -c.hz, c.hz);
        let dx = lx - qx, dy = ly - qy, dz = lz - qz;
        let d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > r * r) return;
        if (d2 > 1e-9) {
          const d = Math.sqrt(d2);
          res = { pen: r - d, nx: dx / d, ny: dy / d, nz: dz / d };
        } else {
          const px = c.hx - Math.abs(lx), py = c.hy - Math.abs(ly), pz = c.hz - Math.abs(lz);
          if (px < py && px < pz) res = { pen: px + r, nx: Math.sign(lx) || 1, ny: 0, nz: 0 };
          else if (py < pz) res = { pen: py + r, nx: 0, ny: Math.sign(ly) || 1, nz: 0 };
          else res = { pen: pz + r, nx: 0, ny: 0, nz: Math.sign(lz) || 1 };
        }
        if (c.q) { _v.set(res.nx, res.ny, res.nz).applyQuaternion(c.q); res.nx = _v.x; res.ny = _v.y; res.nz = _v.z; }
      } else {
        const qy = clamp(cy, c.y0, c.y1);
        const dx = cx - c.x, dy = cy - qy, dz = cz - c.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > r * r) return;
        if (d2 > 1e-9) { const d = Math.sqrt(d2); res = { pen: r - d, nx: dx / d, ny: dy / d, nz: dz / d }; }
        else {
          const d = Math.hypot(dx, dz) || 0.0001;
          const ps = c.r - d + r, pt = c.y1 - cy + r;
          if (pt < ps) res = { pen: pt, nx: 0, ny: 1, nz: 0 };
          else res = { pen: ps, nx: dx / d, ny: 0, nz: dz / d };
        }
      }
      if (res && (!best || res.pen > best.pen)) { best = res; best.col = c; }
    });
    if (best && out) { out.pen = best.pen; out.nx = best.nx; out.ny = best.ny; out.nz = best.nz; out.col = best.col; }
    return best;
  }
}
const _v = new THREE.Vector3();
const UP_AXIS = new THREE.Vector3(0, 1, 0);

/* ------------------------------------------------------------------ */
/* Procedural textures used by the airport                             */
/* ------------------------------------------------------------------ */
function makeAsphaltTexture() {
  const S = 512;
  const c = makeCanvas(S, S), g = c.getContext('2d');
  g.fillStyle = '#55585b'; g.fillRect(0, 0, S, S);
  const rnd = mulberry32(77123);
  // multi-scale aggregate
  for (let i = 0; i < 19000; i++) {
    const x = rnd() * S, y = rnd() * S, r = 0.5 + rnd() * 2.2;
    const v = 55 + Math.floor(rnd() * 75);
    g.fillStyle = `rgba(${v},${v + 2},${v + 4},${0.25 + rnd() * 0.45})`;
    g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
  }
  for (let i = 0; i < 14; i++) {
    g.strokeStyle = `rgba(22,24,26,${0.15 + rnd() * 0.2})`; g.lineWidth = 0.6 + rnd() * 1.1;
    g.beginPath(); let x = rnd() * S, y = rnd() * S; g.moveTo(x, y);
    for (let k = 0; k < 6; k++) { x += (rnd() - 0.5) * 60; y += (rnd() - 0.5) * 60; g.lineTo(x, y); }
    g.stroke();
  }
  // subtle darker patches
  for (let i = 0; i < 12; i++) {
    const x = rnd() * S, y = rnd() * S, r = 40 + rnd() * 90;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, 'rgba(25,26,28,0.22)'); gr.addColorStop(1, 'rgba(25,26,28,0)');
    g.fillStyle = gr; g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const t = canvasTexture(c, { srgb: true });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function makeRunwayNumber(text) {
  const c = makeCanvas(256, 512), g = c.getContext('2d');
  g.clearRect(0, 0, 256, 512);
  g.fillStyle = '#f1f2ee';
  g.font = '400 230px "Russo One", "Arial Black", sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 128, 266);
  return canvasTexture(c, { srgb: true, aniso: 16 });
}

function makeFacadeTexture() {
  const c = makeCanvas(1024, 256), g = c.getContext('2d');
  g.fillStyle = '#d8dde0'; g.fillRect(0, 0, 1024, 256);
  // glazed band
  g.fillStyle = '#17364d'; g.fillRect(0, 54, 1024, 142);
  const grd = g.createLinearGradient(0, 54, 0, 196);
  grd.addColorStop(0, 'rgba(96,170,210,0.55)'); grd.addColorStop(0.55, 'rgba(30,80,112,0.25)'); grd.addColorStop(1, 'rgba(12,28,44,0.65)');
  g.fillStyle = grd; g.fillRect(0, 54, 1024, 142);
  for (let i = 0; i <= 24; i++) {
    const x = i * (1024 / 24);
    g.fillStyle = '#e8ecee'; g.fillRect(x - 5, 48, 10, 154);
    g.fillStyle = 'rgba(170,215,240,0.32)'; g.fillRect(x + 5, 60, 2, 130);
  }
  g.fillStyle = 'rgba(8,20,32,0.35)'; g.fillRect(0, 128, 1024, 5);
  for (let i = 0; i < 24; i++) {
    g.fillStyle = 'rgba(10,24,38,0.3)';
    for (let k = 0; k < 3; k++) g.fillRect(i * 42.66 + 8, 68 + k * 42, 28, 3);
  }
  g.fillStyle = '#0d2e48'; g.fillRect(0, 0, 1024, 28);
  g.fillStyle = '#12b5c9'; g.fillRect(0, 28, 1024, 5);
  return canvasTexture(c, { srgb: true, aniso: 16 });
}

/* ------------------------------------------------------------------ */
/* Terrain + airport                                                   */
/* ------------------------------------------------------------------ */
export class World {
  constructor(scene, textures, quality = 1) {
    this.scene = scene;
    this.tex = textures;
    this.quality = quality;
    this.group = new THREE.Group();
    this.group.name = 'world';
    scene.add(this.group);
    this.static = new StaticWorld(40);
    this.N = quality >= 1 ? 280 : 210;
    this.SIZE = WORLD.SIZE; this.HALF = WORLD.HALF;
    this.CELL = this.SIZE / this.N;
    this.H0 = WORLD.H0;
    this.grid = new Float32Array((this.N + 1) * (this.N + 1));
    this.nrm = new Float32Array((this.N + 1) * (this.N + 1) * 3);
    this.seed = 4242;
    this.resources = [];
    this.treasures = null;
    this.treeGrid = new Map();
    this.treeCell = 48;
    this.trees = [];
    this._fallingTrees = [];
    this._treeMatDirty = false;
    this._treeDummy = new THREE.Object3D();
    this._qYaw = new THREE.Quaternion();
    this._qFall = new THREE.Quaternion();
    this._qTmp = new THREE.Quaternion();
    this._axis = new THREE.Vector3();
    this._tmpN = new THREE.Vector3();
    this._out = { pen: 0, nx: 0, ny: 1, nz: 0, col: null };
  }

  dispose() {
    this.scene.remove(this.group);
    this.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        const ms = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of ms) if (!m.userData.shared && !m.userData.keep) m.dispose();
      }
    });
    this.group.clear();
    this.static.clear();
    this.treeGrid.clear();
    this.trees = [];
    this._fallingTrees.length = 0;
  }

  rawHeight(x, z, seed) {
    const n1 = fbm(x * 0.00022 + 3.1, z * 0.00022 - 7.7, seed, 5);
    const n2 = fbm(x * 0.00082 - 1.3, z * 0.00082 + 2.2, seed + 13, 4);
    const n3 = fbm(x * 0.0027 + 0.4, z * 0.0027 + 8.1, seed + 37, 3);
    let h = 68 + 72 * n1 + 28 * n2 + 7 * n3;
    // airport flattening along the runway corridor
    const dx = Math.max(Math.abs(x) - 300, 0);
    const dz = Math.max(Math.abs(z) - 1820, 0);
    const d = Math.hypot(dx, dz);
    const w = 1 - smoothstep(0, 520, d);
    h = lerp(h, this.H0, w);
    // fade towards edge of the world
    const edge = Math.max(Math.abs(x), Math.abs(z));
    const ew = smoothstep(this.HALF - 900, this.HALF - 80, edge);
    return lerp(h, 7.9, ew);
  }

  heightAt(x, z) {
    const N = this.N, S = this.SIZE, H = this.HALF, C = this.CELL;
    let fx = (x + H) / C, fz = (z + H) / C;
    fx = clamp(fx, 0, N - 0.0001); fz = clamp(fz, 0, N - 0.0001);
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz;
    const s = N + 1, g = this.grid;
    const a = g[iz * s + ix], b = g[iz * s + ix + 1], c = g[(iz + 1) * s + ix], d = g[(iz + 1) * s + ix + 1];
    return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
  }

  normalAt(x, z, target = new THREE.Vector3()) {
    const N = this.N, H = this.HALF, C = this.CELL;
    let fx = (x + H) / C, fz = (z + H) / C;
    fx = clamp(fx, 0, N - 0.0001); fz = clamp(fz, 0, N - 0.0001);
    const ix = fx | 0, iz = fz | 0, tx = fx - ix, tz = fz - iz;
    const s = N + 1, n = this.nrm;
    const i00 = (iz * s + ix) * 3, i10 = i00 + 3, i01 = i00 + s * 3, i11 = i01 + 3;
    const ax = lerp(lerp(n[i00], n[i10], tx), lerp(n[i01], n[i11], tx), tz);
    const ay = lerp(lerp(n[i00 + 1], n[i10 + 1], tx), lerp(n[i01 + 1], n[i11 + 1], tx), tz);
    const az = lerp(lerp(n[i00 + 2], n[i10 + 2], tx), lerp(n[i01 + 2], n[i11 + 2], tx), tz);
    return target.set(ax, ay, az).normalize();
  }

  _buildGrid(seed) {
    const N = this.N, C = this.CELL, H = this.HALF, s = N + 1, g = this.grid;
    for (let iz = 0; iz <= N; iz++) {
      const z = -H + iz * C;
      for (let ix = 0; ix <= N; ix++) {
        const x = -H + ix * C;
        g[iz * s + ix] = this.rawHeight(x, z, seed);
      }
    }
    const n = this.nrm;
    for (let iz = 0; iz <= N; iz++) {
      for (let ix = 0; ix <= N; ix++) {
        const xl = g[iz * s + Math.max(ix - 1, 0)], xr = g[iz * s + Math.min(ix + 1, N)];
        const zd = g[Math.max(iz - 1, 0) * s + ix], zu = g[Math.min(iz + 1, N) * s + ix];
        const dx = ((ix > 0 && ix < N) ? xr - xl : (ix === 0 ? xr - g[iz * s + ix] : g[iz * s + ix] - xl)) / C;
        const dz = ((iz > 0 && iz < N) ? zu - zd : (iz === 0 ? zu - g[iz * s + ix] : g[iz * s + ix] - zd)) / C;
        let nx = -dx, ny = 1, nz = -dz; const l = Math.hypot(nx, ny, nz);
        const o = (iz * s + ix) * 3; n[o] = nx / l; n[o + 1] = ny / l; n[o + 2] = nz / l;
      }
    }
  }

  _buildTerrainMesh(seed) {
    const N = this.N, C = this.CELL, H = this.HALF, s = N + 1;
    const vc = s * s;
    const pos = new Float32Array(vc * 3), uv = new Float32Array(vc * 2), col = new Float32Array(vc * 3);
    const g = this.grid;
    const TILE = 18;
    for (let iz = 0; iz <= N; iz++) {
      for (let ix = 0; ix <= N; ix++) {
        const i = iz * s + ix, x = -H + ix * C, z = -H + iz * C, y = g[i];
        pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
        uv[i * 2] = x / TILE; uv[i * 2 + 1] = z / TILE;
        // macro colour variation, greener patches and golden dry patches
        const m = fbm(x * 0.00065, z * 0.00065, seed + 71, 3) * 0.5 + 0.5;
        const m2 = fbm(x * 0.0018, z * 0.0018, seed + 113, 2) * 0.5 + 0.5;
        const dry = smoothstep(0.56, 0.86, m * 0.55 + m2 * 0.45);
        const lush = 1 - dry;
        let r = lerp(0.64, 1.00, lush) + dry * 0.10;
        let gg = lerp(0.90, 1.02, lush) - dry * 0.08;
        let b = lerp(0.54, 0.86, lush) - dry * 0.12;
        // slightly darker on steep slopes
        const slope = 1 - this.nrm[i * 3 + 1];
        const dk = 1 - clamp(slope * 1.6, 0, 0.3);
        col[i * 3] = r * dk; col[i * 3 + 1] = gg * dk; col[i * 3 + 2] = b * dk;
      }
    }
    const idx = new Uint32Array(N * N * 6);
    let k = 0;
    for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++) {
      const a = iz * s + ix, b = a + 1, c = a + s, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b;
      idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const T = this.tex;
    const mat = new THREE.MeshStandardMaterial({
      map: T.grassColor, normalMap: T.grassNormal, roughnessMap: T.grassRough,
      roughness: 1.0, metalness: 0.0, vertexColors: true, envMapIntensity: 0.42,
      normalScale: new THREE.Vector2(1.45, 1.45),
    });
    if (T.grassAO) { mat.aoMap = T.grassAO; mat.aoMapIntensity = 0.9; }
    mat.userData.keep = true;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.name = 'terrain';
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
    this.terrainMesh = mesh;
  }

  _buildOuterGround() {
    const geo = new THREE.CircleGeometry(46000, 72);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshStandardMaterial({ color: 0x48693a, roughness: 1, metalness: 0 });
    mat.userData.keep = true;
    const m = new THREE.Mesh(geo, mat);
    m.position.y = 7.1;
    this.group.add(m);
  }

  /* --------------------------- airport ---------------------------- */
  _buildAirport() {
    const H0 = this.H0, grp = this.group;
    const asphaltTex = makeAsphaltTexture();
    asphaltTex.repeat.set(4, 260);
    asphaltTex.anisotropy = 16;
    this._asphaltTex = asphaltTex;
    const asphaltMat = new THREE.MeshStandardMaterial({ map: asphaltTex, color: 0xc2c5c7, roughness: 0.72, metalness: 0.04, envMapIntensity: 0.45 });
    const asphaltMat2 = new THREE.MeshStandardMaterial({ map: asphaltTex.clone(), color: 0xb0b4b6, roughness: 0.78, metalness: 0.04, envMapIntensity: 0.4 });
    asphaltMat2.map.repeat.set(3, 200); asphaltMat2.map.needsUpdate = true;
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf0f1ec, roughness: 0.62, metalness: 0.0, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const yellowMat = new THREE.MeshStandardMaterial({ color: 0xe6b32c, roughness: 0.66, metalness: 0.0, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const redMat = new THREE.MeshStandardMaterial({ color: 0xc4352c, roughness: 0.62 });
    const concreteMat = new THREE.MeshStandardMaterial({ color: 0xc9cdcc, roughness: 0.74, envMapIntensity: 0.35 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x2b3138, roughness: 0.6, metalness: 0.28 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x173b55, roughness: 0.08, metalness: 0.72, envMapIntensity: 1.45 });

    const addFlat = (w, l, x, z, y, mat, rot = 0) => {
      const g = new THREE.PlaneGeometry(w, l); g.rotateX(-Math.PI / 2);
      const m = new THREE.Mesh(g, mat); m.position.set(x, y, z); m.rotation.y = rot; m.receiveShadow = true; grp.add(m); return m;
    };

    // runway, shoulders, blast pads
    addFlat(46, 3000, 0, 0, H0 + 0.1, asphaltMat);
    const shoulderMat = new THREE.MeshStandardMaterial({ color: 0x747b6d, roughness: 1 });
    addFlat(58, 3000, 0, 0, H0 + 0.06, shoulderMat);
    addFlat(66, 130, 0, 1565, H0 + 0.08, asphaltMat2);
    addFlat(66, 130, 0, -1565, H0 + 0.08, asphaltMat2);
    addFlat(20, 1720, 78, 0, H0 + 0.085, asphaltMat2);
    addFlat(74, 24, 51, 900, H0 + 0.09, asphaltMat2);
    addFlat(74, 24, 51, -900, H0 + 0.09, asphaltMat2);
    addFlat(74, 24, 51, 0, H0 + 0.09, asphaltMat2);
    addFlat(76, 246, 226, 77, H0 + 0.1, concreteMat);

    // runway edge lines
    const edgeMat = new THREE.MeshStandardMaterial({ color: 0xdfe2de, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    addFlat(0.85, 2980, 22.0, 0, H0 + 0.135, edgeMat);
    addFlat(0.85, 2980, -22.0, 0, H0 + 0.135, edgeMat);
    // centreline dashes
    const dashGeo = new THREE.PlaneGeometry(0.9, 31); dashGeo.rotateX(-Math.PI / 2);
    const dashes = new THREE.InstancedMesh(dashGeo, whiteMat, 56);
    const M = new THREE.Matrix4();
    for (let i = 0; i < 56; i++) { M.makeTranslation(0, H0 + 0.14, -1375 + i * 50); dashes.setMatrixAt(i, M); }
    grp.add(dashes);
    // threshold piano keys
    for (const sgn of [-1, 1]) {
      const zc = sgn * 1472;
      for (const xc of [-11.4, -7.6, -3.8, 0.0, 3.8, 7.6, 11.4]) addFlat(1.7, 34, xc, zc, H0 + 0.14, whiteMat);
      // aiming point blocks
      addFlat(5.6, 44, 9.6, sgn * 930, H0 + 0.14, whiteMat);
      addFlat(5.6, 44, -9.6, sgn * 930, H0 + 0.14, whiteMat);
      // touchdown zone markers
      for (const dz of [520, 660, 800]) {
        addFlat(2.2, 22, 17.5, sgn * dz, H0 + 0.14, whiteMat);
        addFlat(2.2, 22, 11.6, sgn * dz, H0 + 0.14, whiteMat);
        addFlat(2.2, 22, -17.5, sgn * dz, H0 + 0.14, whiteMat);
        addFlat(2.2, 22, -11.6, sgn * dz, H0 + 0.14, whiteMat);
      }
      // runway designator
      const numTex = makeRunwayNumber(sgn > 0 ? '18' : '36');
      const nm = new THREE.Mesh(new THREE.PlaneGeometry(17, 30), new THREE.MeshStandardMaterial({ map: numTex, transparent: true, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5 }));
      nm.rotation.x = -Math.PI / 2; if (sgn < 0) nm.rotation.z = Math.PI;
      nm.position.set(0, H0 + 0.15, sgn * 1348);
      grp.add(nm);
    }
    // taxi lines
    addFlat(0.3, 1640, 78, 0, H0 + 0.12, yellowMat);
    addFlat(56, 0.3, 51, 900, H0 + 0.12, yellowMat);
    addFlat(56, 0.3, 51, -900, H0 + 0.12, yellowMat);
    addFlat(56, 0.3, 51, 0, H0 + 0.12, yellowMat);
    addFlat(0.3, 200, 203, 77, H0 + 0.13, yellowMat);
    addFlat(52, 0.3, 191, 25, H0 + 0.13, yellowMat);
    addFlat(52, 0.3, 191, 120, H0 + 0.13, yellowMat);

    /* ---- terminal ---- */
    const termX = 262, termZ = 80;
    const term = new THREE.Mesh(new THREE.BoxGeometry(56, 24, 150), new THREE.MeshStandardMaterial({ color: 0xdde1e2, roughness: 0.55, metalness: 0.15 }));
    term.position.set(termX, H0 + 12, termZ); term.castShadow = true; term.receiveShadow = true; grp.add(term);
    const facadeTex = makeFacadeTexture();
    const facade = new THREE.Mesh(new THREE.PlaneGeometry(146, 19), new THREE.MeshStandardMaterial({ map: facadeTex, roughness: 0.35, metalness: 0.25 }));
    facade.rotation.y = -Math.PI / 2; facade.position.set(termX - 28.06, H0 + 13.2, termZ); grp.add(facade);
    const facade2 = facade.clone(); facade2.rotation.y = Math.PI; facade2.position.set(termX, H0 + 13.2, termZ + 75.06); facade2.scale.set(0.4, 1, 1); grp.add(facade2);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(64, 1.2, 160), new THREE.MeshStandardMaterial({ color: 0xeef1f1, roughness: 0.5, metalness: 0.2 }));
    roof.position.set(termX - 2, H0 + 24.7, termZ); roof.castShadow = true; grp.add(roof);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.6, 150), new THREE.MeshStandardMaterial({ color: 0x0d3450, roughness: 0.4, metalness: 0.3 }));
    trim.position.set(termX - 28.12, H0 + 23.8, termZ); grp.add(trim);
    this.static.addBox(termX, H0 + 12, termZ, 28, 12, 75, { kind: 'terminal' });
    this.static.addBox(termX - 2, H0 + 24.7, termZ, 32, 1.0, 80, { kind: 'terminal' });
    // jet bridges
    for (const z of [25, 122]) {
      const jb = new THREE.Mesh(new THREE.BoxGeometry(34, 4.2, 4.2), new THREE.MeshStandardMaterial({ color: 0xd5d9da, roughness: 0.5, metalness: 0.25 }));
      jb.position.set(216, H0 + 6.5, z); jb.castShadow = true; grp.add(jb);
      const jw = new THREE.Mesh(new THREE.BoxGeometry(30, 1.2, 4.3), glassMat); jw.position.set(216, H0 + 7.3, z); grp.add(jw);
      const col = new THREE.Mesh(new THREE.BoxGeometry(1.2, 5.2, 1.2), darkMat); col.position.set(203, H0 + 2.6, z); grp.add(col);
      this.static.addBox(216, H0 + 6.5, z, 17, 2.2, 2.2, { kind: 'bridge' });
    }

    /* ---- hangar ---- */
    const hx = 272, hz = -268;
    const shape = new THREE.Shape();
    shape.moveTo(-37, 0); shape.lineTo(37, 0); shape.lineTo(37, 14); shape.lineTo(0, 23.5); shape.lineTo(-37, 14); shape.lineTo(-37, 0);
    const hgGeo = new THREE.ExtrudeGeometry(shape, { depth: 68, bevelEnabled: false });
    const hangar = new THREE.Mesh(hgGeo, new THREE.MeshStandardMaterial({ color: 0xd9dddf, roughness: 0.5, metalness: 0.35 }));
    hangar.position.set(hx, H0, hz - 34); hangar.castShadow = true; hangar.receiveShadow = true; grp.add(hangar);
    const hDoor = new THREE.Mesh(new THREE.PlaneGeometry(54, 13), new THREE.MeshStandardMaterial({ color: 0x26323c, roughness: 0.55, metalness: 0.35 }));
    hDoor.rotation.y = -Math.PI / 2; hDoor.position.set(hx - 37.1, H0 + 6.6, hz); grp.add(hDoor);
    const hBand = new THREE.Mesh(new THREE.PlaneGeometry(54, 1.2), new THREE.MeshStandardMaterial({ color: 0x12a7b9, roughness: 0.45 }));
    hBand.rotation.y = -Math.PI / 2; hBand.position.set(hx - 37.12, H0 + 14.2, hz); grp.add(hBand);
    const hStripe = new THREE.Mesh(new THREE.BoxGeometry(74.2, 1.3, 68.2), new THREE.MeshStandardMaterial({ color: 0x0c3350, roughness: 0.5, metalness: 0.2 }));
    hStripe.position.set(hx, H0 + 1.0, hz); grp.add(hStripe);
    this.static.addBox(hx, H0 + 11.5, hz, 37, 11.5, 34, { kind: 'hangar' });

    /* ---- control tower ---- */
    const tx = 142, tz = 168;
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(9, 36, 9), new THREE.MeshStandardMaterial({ color: 0xe4e6e3, roughness: 0.6 }));
    shaft.position.set(tx, H0 + 18, tz); shaft.castShadow = true; grp.add(shaft);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(9.3, 7, 9.3), redMat); stripe.position.set(tx, H0 + 30, tz); grp.add(stripe);
    const cab = new THREE.Mesh(new THREE.CylinderGeometry(9.2, 7.4, 6.2, 12), glassMat); cab.position.set(tx, H0 + 39.1, tz); cab.castShadow = true; grp.add(cab);
    const cabFloor = new THREE.Mesh(new THREE.CylinderGeometry(8.4, 8.2, 1.2, 12), new THREE.MeshStandardMaterial({ color: 0xe6e8e6, roughness: 0.5 })); cabFloor.position.set(tx, H0 + 35.8, tz); grp.add(cabFloor);
    const cabRoof = new THREE.Mesh(new THREE.CylinderGeometry(10.2, 9.4, 1.3, 12), new THREE.MeshStandardMaterial({ color: 0xd3d8da, roughness: 0.45, metalness: 0.3 })); cabRoof.position.set(tx, H0 + 42.7, tz); grp.add(cabRoof);
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.35, 9, 6), darkMat); mast.position.set(tx, H0 + 47.8, tz); grp.add(mast);
    const beaconMat = new THREE.MeshStandardMaterial({ color: 0xff2a1e, emissive: 0xff1a10, emissiveIntensity: 3 });
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.55, 10, 8), beaconMat); beacon.position.set(tx, H0 + 52.5, tz); grp.add(beacon);
    this._beacon = beacon;
    this.static.addBox(tx, H0 + 18, tz, 4.5, 18, 4.5, { kind: 'tower' });
    this.static.addBox(tx, H0 + 39.5, tz, 8.8, 4.2, 8.8, { kind: 'tower' });

    /* ---- fuel farm ---- */
    const tankMat = new THREE.MeshStandardMaterial({ color: 0xe8eae7, roughness: 0.42, metalness: 0.3 });
    for (const [fx, fz] of [[326, 256], [356, 256]]) {
      const tank = new THREE.Mesh(new THREE.CylinderGeometry(8.8, 8.8, 14, 24), tankMat); tank.position.set(fx, H0 + 7, fz); tank.castShadow = true; grp.add(tank);
      const band = new THREE.Mesh(new THREE.CylinderGeometry(8.85, 8.85, 1.6, 24), redMat); band.position.set(fx, H0 + 11.2, fz); grp.add(band);
      const dome = new THREE.Mesh(new THREE.SphereGeometry(8.8, 24, 8, 0, TAU, 0, Math.PI / 2), tankMat); dome.scale.y = 0.25; dome.position.set(fx, H0 + 14, fz); grp.add(dome);
      this.static.addCylinder(fx, fz, 8.8, H0, H0 + 14, { kind: 'fuel' });
    }
    // small pump station
    const pump = new THREE.Mesh(new THREE.BoxGeometry(7, 4, 10), new THREE.MeshStandardMaterial({ color: 0xb4bdc2, roughness: 0.6, metalness: 0.3 })); pump.position.set(341, H0 + 2, 280); grp.add(pump);
    this.static.addBox(341, H0 + 2, 280, 3.5, 2, 5, { kind: 'fuel' });

    /* ---- service vehicles (static scenery with real colliders) ---- */
    const addVehicle = (x, z, rot, bodyColor, l = 8, w = 2.7, h = 2.8) => {
      const g = new THREE.Group(); g.position.set(x, H0 + 0.12, z); g.rotation.y = rot;
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), new THREE.MeshStandardMaterial({ color: bodyColor, roughness: 0.45, metalness: 0.3 }));
      body.position.y = 1.15 + h * 0.25; body.castShadow = true; g.add(body);
      const cab = new THREE.Mesh(new THREE.BoxGeometry(w * 0.95, 1.15, l * 0.26), glassMat); cab.position.set(0, 1.25 + h * 0.55, l * 0.34); g.add(cab);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.4, 12), new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.9 }));
        wheel.rotation.z = Math.PI / 2; wheel.position.set(sx * w * 0.46, 0.62, sz * l * 0.3); g.add(wheel);
      }
      grp.add(g);
      const c = Math.abs(Math.cos(rot)), s = Math.abs(Math.sin(rot));
      this.static.addBox(x, H0 + 2.3, z, (w * c + l * s) / 2, 2.3, (w * s + l * c) / 2, { kind: 'vehicle' });
    };
    addVehicle(187, 108, 0, 0xe9ece9, 9.5, 2.8, 3.0);
    addVehicle(183, 48, 0.12, 0xf2a51f, 7.5, 2.5, 2.6);
    addVehicle(190, -36, 0.05, 0xc7d1d6, 4.4, 2.4, 2.2);

    /* ---- lights (instanced emissive boxes) ---- */
    const mkLights = (positions, color, sx = 1.8, sy = 0.32, sz = 0.32) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      const mat = new THREE.MeshBasicMaterial({ color, toneMapped: false });
      const im = new THREE.InstancedMesh(g, mat, positions.length);
      const m4 = new THREE.Matrix4();
      positions.forEach((p, i) => { m4.makeTranslation(p[0], p[1], p[2]); im.setMatrixAt(i, m4); });
      im.frustumCulled = false;
      grp.add(im);
      return im;
    };
    const white = [], green = [], red = [], approach = [];
    for (let z = -1480; z <= 1480; z += 60) { white.push([25.5, H0 + 0.45, z]); white.push([-25.5, H0 + 0.45, z]); }
    for (let x = -21; x <= 21; x += 4.2) { green.push([x, H0 + 0.45, 1506]); red.push([x, H0 + 0.45, -1506]); }
    for (let x = -21; x <= 21; x += 4.2) { green.push([x, H0 + 0.45, -1506]); red.push([x, H0 + 0.45, 1506]); }
    for (let z = 1580; z <= 2320; z += 36) approach.push([0, H0 + 1.0, z]);
    for (const z of [1640, 1820, 2000, 2180]) for (const x of [-14, -7, 0, 7, 14]) approach.push([x, H0 + 1.0, z]);
    mkLights(white, 0xfff4d8); mkLights(approach, 0xffffff, 2.2, 0.4, 0.5); mkLights(green, 0x1cff78); mkLights(red, 0xff2a22);
    // approach light masts
    for (const p of [[0, 1640], [0, 2000], [-12, 1820], [12, 1820]]) {
      const h = this.heightAt(p[0], p[1]); const mastH = Math.max(1.5, H0 + 1.0 - h + 1.4);
      const g = new THREE.CylinderGeometry(0.12, 0.16, mastH, 5); const m = new THREE.Mesh(g, darkMat); m.position.set(p[0], h + mastH / 2, p[1]); grp.add(m);
    }
    // PAPI
    for (const side of [-1, 1]) {
      const px = side * 38, pz = side > 0 ? 1180 : -1180;
      for (let i = 0; i < 4; i++) {
        const box = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.2, 1.6), darkMat); box.position.set(px, H0 + 0.9, pz + i * 2.6); grp.add(box);
        const lamp = new THREE.Mesh(new THREE.CircleGeometry(0.45, 10), new THREE.MeshBasicMaterial({ color: i < 2 ? 0xff3020 : 0xffffff, toneMapped: false }));
        lamp.position.set(px, H0 + 0.95, pz + i * 2.6 + 0.82); grp.add(lamp);
      }
    }
    // windsock
    const wsX = 62, wsZ = 280;
    const wsPole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.12, 7, 6), concreteMat); wsPole.position.set(wsX, H0 + 3.5, wsZ); grp.add(wsPole);
    const sock = new THREE.Mesh(new THREE.ConeGeometry(0.45, 2.2, 8, 1, true), new THREE.MeshStandardMaterial({ color: 0xf06a26, roughness: 0.8, side: THREE.DoubleSide }));
    sock.rotation.z = Math.PI / 2 - 0.2; sock.position.set(wsX + 1.2, H0 + 6.5, wsZ); grp.add(sock);
  }

  /* ---------------------------- trees ----------------------------- */
  _buildTrees(seed) {
    const rng = mulberry32(seed * 7 + 13);
    const N = this.quality >= 1 ? 640 : 430;
    const list = [];
    let guard = 0;
    while (list.length < N && guard++ < 6500) {
      // clustered distribution over all map, avoiding airport & border
      const x = (rng() * 2 - 1) * 6100, z = (rng() * 2 - 1) * 6100;
      if (Math.abs(x) > 6100 || Math.abs(z) > 6100) continue;
      // keep airport clear
      if (x > -110 && x < 430 && z > -1950 && z < 1950) continue;
      if (x > 140 && x < 400 && z > -360 && z < 320) continue;
      const cluster = fbm(x * 0.0012, z * 0.0012, seed + 303, 2);
      if (cluster < 0.04 + rng() * 0.28) continue;
      const y = this.heightAt(x, z);
      const slope = 1 - this.normalAt(x, z, this._tmpN).y;
      if (slope > 0.16) continue;
      const scale = 0.75 + rng() * 0.95;
      const conifer = rng() < 0.58;
      const tint = rng();
      list.push({
        x, z, y, baseY: y, scale, conifer, rot: rng() * TAU, tint,
        radius: 2.5 * scale, collR: 2.1 * scale,
        height: (conifer ? 12.3 : 9.3) * scale,
        down: false, fallT: 0, fallDur: 1.2, fallAngle: 0,
        fallDirX: 1, fallDirZ: 0,
      });
    }
    const n = list.length;
    const trunkGeo = new THREE.CylinderGeometry(0.24, 0.42, 3.4, 6); trunkGeo.translate(0, 1.7, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4b3928, roughness: 0.95 });
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, n);
    const coneGeo = new THREE.ConeGeometry(2.6, 6.0, 8); coneGeo.translate(0, 5.2, 0);
    const coneGeo2 = new THREE.ConeGeometry(1.85, 4.9, 8); coneGeo2.translate(0, 8.2, 0);
    const coneGeo3 = new THREE.ConeGeometry(1.15, 3.7, 8); coneGeo3.translate(0, 10.5, 0);
    const leafMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.86, metalness: 0.0, flatShading: true });
    const conifers = list.filter(t => t.conifer), decid = list.filter(t => !t.conifer);
    const mkInst = (geo, count) => new THREE.InstancedMesh(geo, leafMat, Math.max(1, count));
    const lc1 = mkInst(coneGeo, conifers.length);
    const lc2 = mkInst(coneGeo2, conifers.length);
    const lcTop = mkInst(coneGeo3, conifers.length);
    const blobGeo = new THREE.IcosahedronGeometry(3.1, 1); blobGeo.translate(0, 6.2, 0);
    const lc3 = mkInst(blobGeo, decid.length);
    const lc4 = mkInst(new THREE.IcosahedronGeometry(2.1, 1).translate(1.6, 5.1, 0.5), decid.length);
    const lc5 = mkInst(new THREE.IcosahedronGeometry(1.8, 1).translate(-1.7, 6.9, 0.4), decid.length);
    this.trunks = trunks; this.lc1 = lc1; this.lc2 = lc2; this.lcTop = lcTop;
    this.lc3 = lc3; this.lc4 = lc4; this.lc5 = lc5;
    const dummy = this._treeDummy;
    const c1 = new THREE.Color(), c2 = new THREE.Color(0x275222), c3 = new THREE.Color(0x5d8a35);
    const cd1 = new THREE.Color(0x375f24), cd2 = new THREE.Color(0x86a840);

    list.forEach((t, i) => { t.trunkIdx = i; t.leafIdx = -1; });
    conifers.forEach((t, i) => {
      t.leafIdx = i;
      c1.copy(c2).lerp(c3, t.tint * 0.72).multiplyScalar(0.82 + t.tint * 0.36);
      lc1.setColorAt(i, c1); lc2.setColorAt(i, c1.clone().multiplyScalar(0.9)); lcTop.setColorAt(i, c1.clone().multiplyScalar(1.06));
    });
    decid.forEach((t, i) => {
      t.leafIdx = i;
      c1.copy(cd1).lerp(cd2, t.tint).multiplyScalar(0.88 + t.tint * 0.28);
      lc3.setColorAt(i, c1); lc4.setColorAt(i, c1.clone().multiplyScalar(0.88)); lc5.setColorAt(i, c1.clone().multiplyScalar(1.04));
    });
    if (conifers.length === 0) {
      dummy.position.set(0, -100, 0); dummy.quaternion.identity(); dummy.scale.set(0, 0, 0); dummy.updateMatrix();
      lc1.setMatrixAt(0, dummy.matrix); lc2.setMatrixAt(0, dummy.matrix); lcTop.setMatrixAt(0, dummy.matrix);
    }
    if (decid.length === 0) {
      dummy.position.set(0, -100, 0); dummy.quaternion.identity(); dummy.scale.set(0, 0, 0); dummy.updateMatrix();
      lc3.setMatrixAt(0, dummy.matrix); lc4.setMatrixAt(0, dummy.matrix); lc5.setMatrixAt(0, dummy.matrix);
    }
    for (const im of [trunks, lc1, lc2, lcTop, lc3, lc4, lc5]) {
      im.castShadow = this.quality >= 1; im.receiveShadow = this.quality >= 1; im.frustumCulled = false;
      this.group.add(im);
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    }
    this.trees = list;
    // per-tree transforms + spatial hash for collision queries
    this.treeGrid.clear();
    const cs = this.treeCell;
    for (const t of list) {
      this._applyTreeTransform(t, 0);
      const key = Math.floor(t.x / cs) + ',' + Math.floor(t.z / cs);
      let arr = this.treeGrid.get(key);
      if (!arr) { arr = []; this.treeGrid.set(key, arr); }
      arr.push(t);
    }
    this._flushTreeMatrices();
  }

  _applyTreeTransform(t, angle) {
    const dummy = this._treeDummy;
    this._qYaw.setFromAxisAngle(UP_AXIS, t.rot);
    const dx = t.fallDirX || 1, dz = t.fallDirZ || 0;
    this._axis.set(dz, 0, -dx);
    if (this._axis.lengthSq() < 1e-6) this._axis.set(1, 0, 0); else this._axis.normalize();
    this._qFall.setFromAxisAngle(this._axis, angle);
    this._qTmp.copy(this._qFall).multiply(this._qYaw);
    const s = t.scale;
    dummy.position.set(t.x, t.y - 0.1, t.z);
    dummy.quaternion.copy(this._qTmp);
    dummy.scale.set(s, s, s);
    dummy.updateMatrix();
    this.trunks.setMatrixAt(t.trunkIdx, dummy.matrix);
    if (t.conifer) {
      dummy.scale.set(s, s * (0.9 + t.tint * 0.25), s); dummy.updateMatrix();
      this.lc1.setMatrixAt(t.leafIdx, dummy.matrix);
      this.lc2.setMatrixAt(t.leafIdx, dummy.matrix);
      this.lcTop.setMatrixAt(t.leafIdx, dummy.matrix);
    } else {
      dummy.scale.set(s * (0.9 + t.tint * 0.2), s * (0.95 + t.tint * 0.2), s * 0.95); dummy.updateMatrix();
      this.lc3.setMatrixAt(t.leafIdx, dummy.matrix);
      this.lc4.setMatrixAt(t.leafIdx, dummy.matrix);
      this.lc5.setMatrixAt(t.leafIdx, dummy.matrix);
    }
    this._treeMatDirty = true;
  }

  _flushTreeMatrices() {
    if (!this._treeMatDirty) return;
    this._treeMatDirty = false;
    for (const im of [this.trunks, this.lc1, this.lc2, this.lcTop, this.lc3, this.lc4, this.lc5]) {
      if (im) im.instanceMatrix.needsUpdate = true;
    }
  }

  /** Upright trees near a world point (broad phase). */
  treesNear(x, z, rad) {
    const out = [];
    if (!this.treeGrid.size) return out;
    const cs = this.treeCell;
    const x0 = Math.floor((x - rad - 5) / cs), x1 = Math.floor((x + rad + 5) / cs);
    const z0 = Math.floor((z - rad - 5) / cs), z1 = Math.floor((z + rad + 5) / cs);
    for (let ix = x0; ix <= x1; ix++) for (let iz = z0; iz <= z1; iz++) {
      const arr = this.treeGrid.get(ix + ',' + iz);
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const t = arr[i];
        if (t.down) continue;
        const dx = t.x - x, dz = t.z - z;
        const lim = rad + t.radius;
        if (dx * dx + dz * dz <= lim * lim) out.push(t);
      }
    }
    return out;
  }

  /** Upright tree containing a world point (aircraft structure sample). */
  treeAtPoint(x, y, z) {
    if (!this.treeGrid.size) return null;
    const cs = this.treeCell, cx = Math.floor(x / cs), cz = Math.floor(z / cs);
    for (let ix = cx - 1; ix <= cx + 1; ix++) for (let iz = cz - 1; iz <= cz + 1; iz++) {
      const arr = this.treeGrid.get(ix + ',' + iz);
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const t = arr[i];
        if (t.down) continue;
        if (y < t.baseY - 0.3 || y > t.baseY + t.height) continue;
        const dx = x - t.x, dz = z - t.z;
        if (dx * dx + dz * dz < t.collR * t.collR) return t;
      }
    }
    return null;
  }

  /** Upright tree hit by a debris sphere. */
  treeHitSphere(x, y, z, r) {
    if (!this.treeGrid.size) return null;
    const cs = this.treeCell, cx = Math.floor(x / cs), cz = Math.floor(z / cs);
    for (let ix = cx - 1; ix <= cx + 1; ix++) for (let iz = cz - 1; iz <= cz + 1; iz++) {
      const arr = this.treeGrid.get(ix + ',' + iz);
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const t = arr[i];
        if (t.down) continue;
        if (y < t.baseY - r || y > t.baseY + t.height + r) continue;
        const dx = x - t.x, dz = z - t.z;
        const rr = t.collR + r;
        if (dx * dx + dz * dz < rr * rr) return t;
      }
    }
    return null;
  }

  /** Fell a tree in the direction it was struck. */
  knockTree(t, vx = 0, vz = 0) {
    if (!t || t.down) return false;
    t.down = true;
    t.fallT = 0;
    const sp = Math.hypot(vx, vz);
    let dx = sp > 0.5 ? vx / sp : 0.7, dz = sp > 0.5 ? vz / sp : 0.7;
    // deterministic per-tree direction jitter so impacts do not look uniform
    const jitter = (((t.trunkIdx + 1) * 9301 + 49297) % 233280) / 233280;
    const ja = (jitter - 0.5) * 0.7;
    const cj = Math.cos(ja), sj = Math.sin(ja);
    const ndx = dx * cj - dz * sj, ndz = dx * sj + dz * cj;
    t.fallDirX = ndx || 1; t.fallDirZ = ndz || 0;
    t.fallDur = 1.1 + (t.tint || 0.5) * 0.6;
    this._fallingTrees.push(t);
    return true;
  }

  update(dt) {
    if (this._fallingTrees.length) {
      const fallMax = 1.46; // ~84 degrees, resting on the ground
      for (let i = this._fallingTrees.length - 1; i >= 0; i--) {
        const t = this._fallingTrees[i];
        t.fallT += dt;
        const u = clamp(t.fallT / t.fallDur, 0, 1);
        const angle = fallMax * (u < 1 ? Math.pow(u, 1.8) : 1);
        t.fallAngle = angle;
        this._applyTreeTransform(t, angle);
        if (u >= 1) this._fallingTrees.splice(i, 1);
      }
    }
    this._flushTreeMatrices();
  }

  resetTrees() {
    if (!this.trees || !this.trees.length) return;
    let any = false;
    for (const t of this.trees) {
      if (t.down || t.fallT > 0 || t.fallAngle > 0) {
        t.down = false; t.fallT = 0; t.fallAngle = 0;
        this._applyTreeTransform(t, 0);
        any = true;
      }
    }
    this._fallingTrees.length = 0;
    if (any) this._flushTreeMatrices();
  }

  generate(seed) {
    this.dispose();
    this.scene.add(this.group);
    this.seed = seed >>> 0 || 1;
    this._buildGrid(this.seed);
    this._buildTerrainMesh(this.seed);
    this._buildOuterGround();
    this._buildAirport();
    this._buildTrees(this.seed);
    return this;
  }

  /* useful spawn helpers */
  airportPoint(x, y, z) { return new THREE.Vector3(x, this.H0 + y, z); }
}

export function getAirStart(world) {
  // Final approach side, gear up, enough altitude to admire the world or dive into it.
  return {
    pos: new THREE.Vector3(40, world.H0 + 760, 2420),
    yaw: 0.015, pitch: -0.02, roll: 0, speed: 112, throttle: 0.34, gearDown: false,
  };
}
export function getRunwayStart(world) {
  return {
    pos: new THREE.Vector3(0, world.H0 + 3.44, 1310),
    yaw: 0, pitch: 0, roll: 0, speed: 0, throttle: 0.0, gearDown: true,
  };
}
export function seedToNum(seed) { return seed >>> 0; }
