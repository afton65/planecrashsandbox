import * as THREE from 'three';

export const TAU = Math.PI * 2;
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, x) => clamp((x - a) / (b - a));
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));
export const sign = (x) => (x < 0 ? -1 : 1);
export const rad = (d) => (d * Math.PI) / 180;
export const deg = (r) => (r * 180) / Math.PI;

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash2(ix, iz, seed = 0) {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

export function valueNoise(x, z, seed = 0) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uz);
}

export function fbm(x, z, seed = 0, oct = 4, lac = 2.03, gain = 0.5) {
  let amp = 0.5, freq = 1, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += amp * (valueNoise(x * freq, z * freq, seed + i * 17) * 2 - 1);
    norm += amp; amp *= gain; freq *= lac;
  }
  return sum / norm;
}

/** Make a quaternion from an orthonormal basis given as column vectors. */
export function basisQuat(xAxis, yAxis, zAxis, target = new THREE.Quaternion()) {
  const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  return target.setFromRotationMatrix(m);
}

export function orthoBasis(xDir, approxZ, target = {}) {
  const x = xDir.clone().normalize();
  let z = approxZ.clone().addScaledVector(x, -approxZ.dot(x));
  if (z.lengthSq() < 1e-6) z = new THREE.Vector3(0, 0, 1).addScaledVector(x, -x.z);
  z.normalize();
  const y = new THREE.Vector3().crossVectors(z, x).normalize();
  target.x = x; target.y = y; target.z = z;
  return target;
}

/**
 * Build a closed lofted solid from a list of rings (each an array of Vector3, same length).
 * Winding is auto-corrected with the signed volume so normals face outwards.
 */
export function loftGeometry(rings, { capStart = true, capEnd = true, uvs = false } = {}) {
  const R = rings.length, N = rings[0].length;
  const pos = [];
  for (const ring of rings) for (const p of ring) pos.push(p.x, p.y, p.z);
  const idx = [];
  for (let i = 0; i < R - 1; i++) {
    for (let j = 0; j < N; j++) {
      const a = i * N + j, b = i * N + ((j + 1) % N), c = (i + 1) * N + j, d = (i + 1) * N + ((j + 1) % N);
      idx.push(a, c, b, b, c, d);
    }
  }
  const addCap = (ri, atStart) => {
    const ring = rings[ri];
    const cen = new THREE.Vector3();
    for (const p of ring) cen.add(p);
    cen.multiplyScalar(1 / N);
    const ci = pos.length / 3;
    pos.push(cen.x, cen.y, cen.z);
    for (let j = 0; j < N; j++) {
      const a = ri * N + j, b = ri * N + ((j + 1) % N);
      if (atStart) idx.push(ci, b, a); else idx.push(ci, a, b);
    }
  };
  if (capStart) addCap(0, true);
  if (capEnd) addCap(R - 1, false);

  // signed volume, to detect inside-out winding
  let vol = 0;
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
  for (let t = 0; t < idx.length; t += 3) {
    A.fromArray(pos, idx[t] * 3); B.fromArray(pos, idx[t + 1] * 3); C.fromArray(pos, idx[t + 2] * 3);
    vol += A.dot(B.cross(C));
  }
  if (vol < 0) {
    for (let t = 0; t < idx.length; t += 3) { const tmp = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = tmp; }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  if (uvs) {
    const uv = [];
    for (let i = 0; i < R; i++) for (let j = 0; j < N; j++) uv.push(i / (R - 1), j / N);
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  }
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Center geometry around its bounding box and return {center, half}. */
export function recenterGeometry(geo) {
  geo.computeBoundingBox();
  const center = geo.boundingBox.getCenter(new THREE.Vector3());
  geo.translate(-center.x, -center.y, -center.z);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  const half = geo.boundingBox.getSize(new THREE.Vector3()).multiplyScalar(0.5);
  return { center, half };
}

/** Eight corners of a box of half extents h around origin. */
export function boxPoints(hx, hy, hz) {
  const out = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) out.push(new THREE.Vector3(sx * hx, sy * hy, sz * hz));
  return out;
}

/** Ring of points around the Z axis. */
export function ringPointsZ(r, z, n = 8, phase = 0) {
  const out = [];
  for (let i = 0; i < n; i++) { const a = phase + (i / n) * TAU; out.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, z)); }
  return out;
}

/** Ring of points around the X axis (wheels). */
export function ringPointsX(r, x, n = 8, phase = 0) {
  const out = [];
  for (let i = 0; i < n; i++) { const a = phase + (i / n) * TAU; out.push(new THREE.Vector3(x, Math.cos(a) * r, Math.sin(a) * r)); }
  return out;
}

/** A small rounded rectangle shape path. */
export function roundRectShape(w, h, r) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

export function canvasTexture(canvas, { flipY = true, srgb = true, aniso = 8, wrapS = THREE.ClampToEdgeWrapping, wrapT = THREE.ClampToEdgeWrapping } = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.flipY = flipY;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = wrapS; t.wrapT = wrapT;
  t.anisotropy = aniso;
  t.needsUpdate = true;
  return t;
}

export function disposeObject(obj) {
  obj.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) { if (m.map && m.userData.ownMap) m.map.dispose(); if (!m.userData.shared) m.dispose(); }
    }
  });
}

export function fmt(n) { return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '\u2009'); }
export function fmtSp(n) { return fmt(n).replace(/\u2009/g, ' '); }
