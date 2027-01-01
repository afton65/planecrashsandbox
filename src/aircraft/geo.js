import * as THREE from 'three';
import { clamp, lerp, loftGeometry, boxPoints, ringPointsZ, ringPointsX, basisQuat, mulberry32, makeCanvas, canvasTexture } from '../utils.js';

export const DEG = Math.PI / 180;

/** NACA-style cambered aerofoil ordinate (normalised to chord). sign=+1 upper, -1 lower. */
export function foilY(f, sign, thickness, camber = 0, p = 0.42) {
  const x = clamp(f, 0, 1);
  const yt = 5 * thickness * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x * x * x - 0.1036 * x * x * x * x);
  let yc = 0;
  if (camber) {
    if (x < p) yc = (camber / (p * p)) * (2 * p * x - x * x);
    else yc = (camber / ((1 - p) * (1 - p))) * ((1 - 2 * p) + 2 * p * x - x * x);
  }
  return yc + sign * yt;
}

/** Closed loop of [f, yNormalised] around an aerofoil between chord fractions f0..f1. */
export function airfoilRing(f0, f1, n, thickness, camber = 0, p = 0.42, thicknessScale = 1) {
  const out = [];
  const t = thickness * thicknessScale;
  for (let i = 0; i < n; i++) { const f = lerp(f1, f0, i / (n - 1)); out.push([f, foilY(f, 1, t, camber, p)]); }
  for (let i = 1; i < n - 1; i++) { const f = lerp(f0, f1, i / (n - 1)); out.push([f, foilY(f, -1, t, camber, p)]); }
  return out;
}

/* ------------------------------------------------------------------ */
/* Wing & stabiliser lifting surfaces                                  */
/* ------------------------------------------------------------------ */
export function makeSurfaceConfig(o) {
  const cfg = {
    rootX: o.rootX, tipX: o.tipX, zLE: o.zLE, sweep: Math.tan(o.sweepDeg * DEG),
    yRoot: o.yRoot, dihedral: o.dihedralDeg * DEG, cosD: Math.cos(o.dihedralDeg * DEG),
    cRoot: o.cRoot, cTip: o.cTip, cpow: o.cpow ?? 0.85, thick: o.thick, camber: o.camber ?? 0.015, p: o.p ?? 0.42,
  };
  cfg.chord = (xAbs) => {
    const t = clamp((xAbs - cfg.rootX) / (cfg.tipX - cfg.rootX), 0, 1);
    return lerp(cfg.cRoot, cfg.cTip, Math.pow(t, cfg.cpow));
  };
  cfg.le = (xAbs) => cfg.zLE + Math.max(0, xAbs - cfg.rootX) * cfg.sweep;
  cfg.y = (xAbs) => cfg.yRoot + Math.max(0, xAbs - cfg.rootX) * Math.tan(cfg.dihedral);
  return cfg;
}

export const WING = makeSurfaceConfig({
  rootX: 1.92, tipX: 17.9, zLE: -4.8, sweepDeg: 25.3, yRoot: -1.08, dihedralDeg: 5.5,
  cRoot: 7.2, cTip: 1.55, cpow: 0.82, thick: 0.135, camber: 0.02, p: 0.42,
});
export const STAB = makeSurfaceConfig({
  rootX: 0.45, tipX: 6.25, zLE: 14.3, sweepDeg: 28, yRoot: 1.66, dihedralDeg: 7,
  cRoot: 3.45, cTip: 1.15, cpow: 0.9, thick: 0.11, camber: 0.004, p: 0.4,
});

export function surfacePoint(cfg, side, xAbs, f, sign = 1, thicknessScale = 1, yShift = 0, zShift = 0) {
  const c = cfg.chord(xAbs);
  const yN = foilY(f, sign, cfg.thick * thicknessScale, cfg.camber, cfg.p);
  return new THREE.Vector3(side * xAbs, cfg.y(xAbs) + yN * c * cfg.cosD + yShift, cfg.le(xAbs) + zShift + f * c);
}

/** Loft a solid wing-like piece in aircraft coordinates. */
export function surfaceLoftGeo(cfg, side, x0, x1, f0 = 0, f1 = 1, { stations = 5, nChord = 12, thicknessScale = 1, yShift = 0, zShift = 0 } = {}) {
  const ring = airfoilRing(f0, f1, nChord, cfg.thick, cfg.camber, cfg.p, thicknessScale);
  const rings = [];
  for (let i = 0; i < stations; i++) {
    const xAbs = lerp(x0, x1, i / (stations - 1));
    const c = cfg.chord(xAbs), le = cfg.le(xAbs) + zShift, y0 = cfg.y(xAbs) + yShift;
    const arr = [];
    for (const [f, yN] of ring) arr.push(new THREE.Vector3(side * xAbs, y0 + yN * c * cfg.cosD, le + f * c));
    rings.push(arr);
  }
  return loftGeometry(rings, { capStart: true, capEnd: true });
}

/** Thin hinged panel lying on the upper surface (spoilers). */
export function topPanelGeo(cfg, side, x0, x1, f0, f1, { stations = 4, nf = 4, thick = 0.06, lift = 0.024 } = {}) {
  const rings = [];
  for (let i = 0; i < stations; i++) {
    const xAbs = lerp(x0, x1, i / (stations - 1));
    const arr = [];
    for (let j = 0; j < nf; j++) { const p = surfacePoint(cfg, side, xAbs, lerp(f0, f1, j / (nf - 1)), 1); p.y += lift; arr.push(p); }
    for (let j = nf - 1; j >= 0; j--) { const p = surfacePoint(cfg, side, xAbs, lerp(f0, f1, j / (nf - 1)), 1); p.y += lift - thick; arr.push(p); }
    rings.push(arr);
  }
  return loftGeometry(rings, { capStart: true, capEnd: true });
}

/** Contact samples on the real skin of a lofted lifting surface (aircraft coords). */
export function surfaceSamples(cfg, side, x0, x1, f0 = 0, f1 = 1, { stations = 3, chords = 3, scale = 1, shift = 0 } = {}) {
  const out = [];
  for (let i = 0; i < stations; i++) {
    const xAbs = lerp(x0 + 0.12 * (x1 - x0), x1 - 0.12 * (x1 - x0), i / (stations - 1));
    for (let k = 0; k < chords; k++) {
      const f = lerp(f0 + 0.025, f1 - 0.06, k / Math.max(1, chords - 1));
      const p1 = surfacePoint(cfg, side, xAbs, f, 1, scale); p1.y += shift;
      const p2 = surfacePoint(cfg, side, xAbs, f, -1, scale); p2.y += shift;
      out.push(p1, p2);
    }
  }
  // wing tip corners
  const c = cfg.chord(x1);
  for (const f of [f0 + 0.03, f1 - 0.03]) {
    const p = surfacePoint(cfg, side, x1, f, 1, scale); p.y += shift; out.push(p);
    const q = surfacePoint(cfg, side, x1, f, -1, scale); q.y += shift; out.push(q);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Vertical fin                                                       */
/* ------------------------------------------------------------------ */
export function makeFinConfig(o) {
  const cfg = {
    zLE: o.zLE, sweep: Math.tan(o.sweepDeg * DEG), yRoot: o.yRoot, yTip: o.yTip,
    cRoot: o.cRoot, cTip: o.cTip, cpow: o.cpow ?? 0.94, thick: o.thick, camber: o.camber ?? 0,
  };
  cfg.chord = (y) => { const t = clamp((y - cfg.yRoot) / (cfg.yTip - cfg.yRoot), 0, 1); return lerp(cfg.cRoot, cfg.cTip, Math.pow(t, cfg.cpow)); };
  cfg.le = (y) => cfg.zLE + (y - cfg.yRoot) * cfg.sweep;
  return cfg;
}
export const FIN = makeFinConfig({ zLE: 11.1, sweepDeg: 33, yRoot: 1.45, yTip: 8.55, cRoot: 5.2, cTip: 1.72, thick: 0.105 });

export function finLoftGeo(cfg, y0, y1, f0 = 0, f1 = 1, { stations = 6, nChord = 10, thicknessScale = 1, xShift = 0 } = {}) {
  const ring = airfoilRing(f0, f1, nChord, cfg.thick, cfg.camber, 0.4, thicknessScale);
  const rings = [];
  for (let i = 0; i < stations; i++) {
    const y = lerp(y0, y1, i / (stations - 1));
    const c = cfg.chord(y), le = cfg.le(y);
    rings.push(ring.map(([f, xN]) => new THREE.Vector3(xN * c + xShift, y, le + f * c)));
  }
  return loftGeometry(rings, { capStart: true, capEnd: true });
}
export function finSamples(cfg, y0, y1, f0 = 0, f1 = 1, { stations = 3, chords = 3, thicknessScale = 1 } = {}) {
  const out = [];
  for (let i = 0; i < stations; i++) {
    const y = lerp(y0 + 0.12 * (y1 - y0), y1 - 0.12 * (y1 - y0), i / (stations - 1));
    const c = cfg.chord(y), le = cfg.le(y);
    for (let k = 0; k < chords; k++) {
      const f = lerp(f0 + 0.03, f1 - 0.04, k / Math.max(1, chords - 1));
      out.push(new THREE.Vector3(foilY(f, 1, cfg.thick * thicknessScale, cfg.camber, 0.4) * c, y, le + f * c));
      out.push(new THREE.Vector3(foilY(f, -1, cfg.thick * thicknessScale, cfg.camber, 0.4) * c, y, le + f * c));
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Lathed engine rings                                                 */
/* ------------------------------------------------------------------ */
/** profile: array of [r, z] (closed loop). Returns geometry around local Z axis. */
export function latheRingGeo(profile, segments = 56) {
  const pts = profile.map(([r, z]) => new THREE.Vector2(Math.max(r, 0.0001), z));
  const geo = new THREE.LatheGeometry(pts, segments);
  geo.rotateX(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

export function ringSamples(r, z, n = 10, phase = 0, z2 = null, r2 = null) {
  const a = ringPointsZ(r, z, n, phase);
  if (z2 !== null) a.push(...ringPointsZ(r2 ?? r, z2, n, phase + Math.PI / n));
  return a;
}

export function toLocal(points, origin) {
  return points.map((p) => p.clone().sub(origin));
}

/** Remove duplicate consecutive points and clamp contact point list size. */
export function cleanPoints(points, max = 22) {
  const out = [];
  for (const p of points) {
    if (!out.some((q) => q.distanceToSquared(p) < 1e-5)) out.push(p);
  }
  if (out.length <= max) return out;
  // keep an evenly spread subset
  const res = [];
  for (let i = 0; i < max; i++) res.push(out[Math.floor((i * (out.length - 1)) / (max - 1))]);
  return res;
}

export { boxPoints, ringPointsZ, ringPointsX, basisQuat };
