import * as THREE from 'three';
import { clamp } from '../utils.js';

/**
 * Random-impact fragmentation.
 *
 * A hit structural part is cut into a handful of irregular 3D shards using a
 * randomized Voronoi partition of its actual triangles. Every shard keeps the
 * original materials, UVs and smooth normals, so torn skin, livery, windows,
 * engine cowls and wings stay recognisable while breaking into unique pieces
 * every time a part is hit.
 */

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _ab = new THREE.Vector3();
const _ac = new THREE.Vector3();
const _n = new THREE.Vector3();
const _nMat = new THREE.Matrix3();

/** Cached mesh statistics: total triangles and mesh count of a part. */
export function partStats(part) {
  if (part._stats) return part._stats;
  let tris = 0, meshes = 0;
  part.obj.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    meshes++;
    const g = o.geometry;
    const count = g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0);
    tris += count / 3;
  });
  part._stats = { tris: Math.round(tris), meshes };
  return part._stats;
}

/** Only substantial airframe structures shatter; small parts detach whole. */
export function isStructuralPart(part) {
  if (!part || !part.zone) return false;
  if (part.zone === 'fuselage_window') return false;
  if (part.isWheel) return false;
  const st = partStats(part);
  return part.mass >= 60 && st.tris >= 250;
}

/**
 * Build random shards for a part in world space.
 * Returns [{ group, centroid, points, radius, massShare, tris }]
 */
export function buildShards(part, { count = 3, rng = Math.random, hitWorld = null, shadows = true } = {}) {
  part.obj.updateMatrixWorld(true);
  const tris = [];
  const materials = [];
  let totalArea = 0;

  part.obj.traverse((mesh) => {
    if (!mesh.isMesh || !mesh.geometry) return;
    const geo = mesh.geometry;
    const pos = geo.attributes.position;
    if (!pos) return;
    const nrm = geo.attributes.normal;
    const uv = geo.attributes.uv;
    const idx = geo.index;
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    if (!material) return;
    let mi = materials.indexOf(material);
    if (mi < 0) { mi = materials.length; materials.push(material); }

    const e = mesh.matrixWorld.elements;
    _nMat.getNormalMatrix(mesh.matrixWorld);
    const ne = _nMat.elements;
    const vCount = idx ? idx.count : pos.count;

    const transformPos = (i, out) => {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      out.set(
        e[0] * x + e[4] * y + e[8] * z + e[12],
        e[1] * x + e[5] * y + e[9] * z + e[13],
        e[2] * x + e[6] * y + e[10] * z + e[14],
      );
    };
    const transformNrm = (i, out) => {
      if (!nrm) return false;
      const x = nrm.getX(i), y = nrm.getY(i), z = nrm.getZ(i);
      out.set(
        ne[0] * x + ne[3] * y + ne[6] * z,
        ne[1] * x + ne[4] * y + ne[7] * z,
        ne[2] * x + ne[5] * y + ne[8] * z,
      ).normalize();
      return true;
    };

    for (let i = 0; i + 2 < vCount; i += 3) {
      const i0 = idx ? idx.getX(i) : i;
      const i1 = idx ? idx.getX(i + 1) : i + 1;
      const i2 = idx ? idx.getX(i + 2) : i + 2;
      transformPos(i0, _a); transformPos(i1, _b); transformPos(i2, _c);
      _ab.subVectors(_b, _a); _ac.subVectors(_c, _a);
      _n.crossVectors(_ab, _ac);
      const area = _n.length() * 0.5;
      if (area < 1e-8) continue;
      _n.normalize();

      const n0 = new THREE.Vector3(), n1 = new THREE.Vector3(), n2 = new THREE.Vector3();
      if (!transformNrm(i0, n0) || !transformNrm(i1, n1) || !transformNrm(i2, n2)) {
        n0.copy(_n); n1.copy(_n); n2.copy(_n);
      }
      const p0x = _a.x, p0y = _a.y, p0z = _a.z;
      const p1x = _b.x, p1y = _b.y, p1z = _b.z;
      const p2x = _c.x, p2y = _c.y, p2z = _c.z;
      let u0 = 0, v0 = 0, u1 = 0, v1 = 0, u2 = 0, v2 = 0;
      if (uv) { u0 = uv.getX(i0); v0 = uv.getY(i0); u1 = uv.getX(i1); v1 = uv.getY(i1); u2 = uv.getX(i2); v2 = uv.getY(i2); }
      tris.push({
        mi, area,
        cx: (p0x + p1x + p2x) / 3, cy: (p0y + p1y + p2y) / 3, cz: (p0z + p1z + p2z) / 3,
        p: [p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z],
        n: [n0.x, n0.y, n0.z, n1.x, n1.y, n1.z, n2.x, n2.y, n2.z],
        uv: [u0, v0, u1, v1, u2, v2],
      });
      totalArea += area;
    }
  });

  if (tris.length < 4) return [];

  const K = clamp(Math.round(count), 1, Math.min(8, Math.floor(tris.length / 3)));
  if (K <= 1) {
    // single piece: clone geometry in world space as one fragment
  }

  // ---- seed selection: hit point first, then farthest-point random sampling ----
  const seeds = [];
  const seedDist = (s, t) => {
    const dx = s[0] - t.cx, dy = s[1] - t.cy, dz = s[2] - t.cz;
    return dx * dx + dy * dy + dz * dz;
  };
  for (let s = 0; s < K; s++) {
    let best = null, bestScore = -1;
    const candidates = s === 0 && hitWorld ? 24 : 14;
    for (let c = 0; c < candidates; c++) {
      let t;
      if (s === 0 && hitWorld) t = tris[(rng() * tris.length) | 0];
      else t = tris[(rng() * tris.length) | 0];
      let score;
      if (seeds.length === 0) {
        if (hitWorld) {
          const dx = hitWorld.x - t.cx, dy = hitWorld.y - t.cy, dz = hitWorld.z - t.cz;
          score = -(dx * dx + dy * dy + dz * dz) + rng() * 0.25;
        } else score = rng();
      } else {
        score = Infinity;
        for (const sd of seeds) score = Math.min(score, seedDist(sd, t));
        score += rng() * 0.15;
      }
      if (score > bestScore) { bestScore = score; best = t; }
    }
    seeds.push([best.cx, best.cy, best.cz]);
  }

  // ---- assign triangles to the nearest seed ----
  const clusters = Array.from({ length: K }, () => []);
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i];
    let bi = 0, bd = Infinity;
    for (let s = 0; s < K; s++) {
      const sd = seeds[s];
      const dx = sd[0] - t.cx, dy = sd[1] - t.cy, dz = sd[2] - t.cz;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bd) { bd = d; bi = s; }
    }
    clusters[bi].push(t);
  }

  // ---- build a fragment group per non-empty cluster ----
  const fragments = [];
  let usedTris = 0;
  for (const cluster of clusters) if (cluster.length) usedTris += cluster.length;
  if (!usedTris) return [];

  for (const cluster of clusters) {
    if (!cluster.length) continue;
    // area-weighted centroid
    let cxm = 0, cym = 0, czm = 0, asum = 0;
    for (const t of cluster) { cxm += t.cx * t.area; cym += t.cy * t.area; czm += t.cz * t.area; asum += t.area; }
    cxm /= asum; cym /= asum; czm /= asum;

    const groups = new Map(); // material index -> arrays
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (const t of cluster) {
      let g = groups.get(t.mi);
      if (!g) { g = { pos: [], nrm: [], uv: [] }; groups.set(t.mi, g); }
      for (let k = 0; k < 3; k++) {
        const x = t.p[k * 3] - cxm, y = t.p[k * 3 + 1] - cym, z = t.p[k * 3 + 2] - czm;
        g.pos.push(x, y, z);
        g.nrm.push(t.n[k * 3], t.n[k * 3 + 1], t.n[k * 3 + 2]);
        g.uv.push(t.uv[k * 2], t.uv[k * 2 + 1]);
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      }
    }
    const group = new THREE.Group();
    group.position.set(cxm, cym, czm);
    group.userData.ownGeo = true;
    group.userData.shard = true;
    for (const [mi, data] of groups) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(data.pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(data.nrm, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(data.uv, 2));
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      const mat = materials[mi];
      const mesh = new THREE.Mesh(geo, mat);
      const transparent = mat && (mat.transparent || mat.isMeshBasicMaterial);
      mesh.castShadow = shadows && !transparent;
      mesh.receiveShadow = shadows && !transparent;
      group.add(mesh);
    }
    // local collision corners + centre
    const points = [];
    for (const sx of [minX, maxX]) for (const sy of [minY, maxY]) for (const sz of [minZ, maxZ]) {
      points.push(new THREE.Vector3(sx, sy, sz));
    }
    points.push(new THREE.Vector3(0, 0, 0));
    const hx = (maxX - minX) * 0.5, hy = (maxY - minY) * 0.5, hz = (maxZ - minZ) * 0.5;
    const radius = Math.max(0.28, Math.hypot(hx, hy, hz));
    fragments.push({
      group,
      centroid: group.position.clone(),
      points,
      radius,
      massShare: cluster.length / usedTris,
      tris: cluster.length,
      areaShare: asum / totalArea,
    });
  }
  return fragments;
}
