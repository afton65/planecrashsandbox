import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  TAU, clamp, lerp, smoothstep, boxPoints, ringPointsZ, ringPointsX, recenterGeometry,
  loftGeometry, basisQuat, mulberry32, deg,
} from '../utils.js';
import {
  DEG, WING, STAB, FIN, foilY, airfoilRing, surfacePoint, surfaceLoftGeo, topPanelGeo, surfaceSamples,
  finLoftGeo, finSamples, latheRingGeo, ringSamples, cleanPoints,
} from './geo.js';
import { LIVERY } from './livery.js';

const R = 1.98;

/* ================================================================== */
/* Fuselage profile                                                    */
/* ================================================================== */
const NOSE_TABLE = [
  [-18.90, 0.03], [-18.84, 0.33], [-18.68, 0.64], [-18.40, 0.94], [-18.02, 1.24],
  [-17.50, 1.53], [-16.90, 1.75], [-16.20, 1.89], [-15.40, 1.955], [-14.50, 1.98], [-12.65, 1.98],
];
const TAIL_TABLE = [
  [12.10, 1.98], [12.80, 1.91], [14.70, 1.56], [15.40, 1.40], [16.40, 1.08],
  [16.95, 0.92], [17.90, 0.55], [18.40, 0.31], [18.85, 0.16],
];
function tableAt(tab, z) {
  if (z <= tab[0][0]) return tab[0][1];
  if (z >= tab[tab.length - 1][0]) return tab[tab.length - 1][1];
  for (let i = 0; i < tab.length - 1; i++) {
    if (z <= tab[i + 1][0]) {
      const t = (z - tab[i][0]) / (tab[i + 1][0] - tab[i][0]);
      return lerp(tab[i][1], tab[i + 1][1], t);
    }
  }
  return tab[tab.length - 1][1];
}
export function fuselageRadiusAt(z) {
  if (z < -12.65) return tableAt(NOSE_TABLE, z);
  if (z > 12.1) return tableAt(TAIL_TABLE, z);
  return R;
}

/* ================================================================== */
/* Part registry                                                       */
/* ================================================================== */
function makeRegistry(root) {
  const parts = [], byId = new Map();
  const reg = {
    root, parts, byId,
    add(def) {
      const obj = def.obj;
      obj.userData.partId = def.id;
      const pts = cleanPoints(def.points || [], 22);
      let maxR = 0;
      for (const p of pts) maxR = Math.max(maxR, p.length());
      const part = {
        detachable: true, attached: true, damage: 0, restitution: 0.08, mu: 0.6, fireScale: 1,
        isWheel: false, isGearStrut: false, ...def, obj, points: pts,
        radius: Math.max(def.radius || 0, maxR + 0.12),
      };
      if (!part.half) part.half = new THREE.Vector3(part.radius, part.radius, part.radius);
      parts.push(part); byId.set(part.id, part);
      obj.traverse((o) => {
        if (o.isMesh) {
          const transparent = o.material && (o.material.transparent || o.material.isMeshBasicMaterial);
          o.castShadow = !transparent && !def.noShadow;
          o.receiveShadow = !transparent;
        }
      });
      return part;
    },
  };
  return reg;
}

function rootToLocal(part, vec) { return vec.clone().sub(part.obj.position); }
function mesh(geo, mat, pos, rot) {
  const m = new THREE.Mesh(geo, mat);
  if (pos) m.position.copy(pos);
  if (rot) m.rotation.set(rot.x || 0, rot.y || 0, rot.z || 0);
  return m;
}
function groupAt(pos) { const g = new THREE.Group(); g.position.copy(pos); return g; }

/** Sample points around a fuselage barrel. */
function barrelSamples(zn, zf, radiusFn, zc) {
  const pts = [];
  for (const t of [0.05, 0.5, 0.95]) {
    const z = lerp(zn, zf, t);
    const rr = radiusFn(z) * 0.985;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + (t === 0.5 ? Math.PI / 8 : 0);
      pts.push(new THREE.Vector3(Math.cos(a) * rr, Math.sin(a) * rr, z - zc));
    }
  }
  return pts;
}

/* ================================================================== */
/* Fuselage surface patches                                            */
/* ================================================================== */
/** Patch conforming to the fuselage between literal angles th0..th1 (deg, 0=top, +=right) */
function wrapPatchGeo(z0, z1, zc, th0, th1, offset, nu = 10, nv = 8, customUV = null) {
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= nu; i++) {
    const z = lerp(z0, z1, i / nu), rad = fuselageRadiusAt(z) + offset;
    for (let j = 0; j <= nv; j++) {
      const th = lerp(th0, th1, j / nv) * DEG;
      pos.push(rad * Math.sin(th), rad * Math.cos(th), z - zc);
      if (customUV) { const u = customUV(z, th / DEG); uv.push(u[0], u[1]); }
      else uv.push(i / nu, j / nv);
    }
  }
  const s = nv + 1;
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const a = i * s + j, b = (i + 1) * s + j, c = i * s + j + 1, d = (i + 1) * s + j + 1;
    idx.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx); geo.computeVertexNormals();
  return geo;
}

/** Livery band on one side. z0 < z1; side=+1 right, -1 left. */
function liveryPatchGeo(side, z0, z1, zc) {
  const { zTail, zNose, thTop, thBot } = LIVERY;
  const nu = Math.max(4, Math.round(((z1 - z0) / 24.75) * 48)), nv = 8;
  const pos = [], uv = [], idx = [];
  for (let i = 0; i <= nu; i++) {
    const z = lerp(z0, z1, i / nu), rad = fuselageRadiusAt(z) + 0.031;
    for (let j = 0; j <= nv; j++) {
      const th = lerp(thTop, thBot, j / nv) * DEG;
      const a = side > 0 ? th : -th;
      pos.push(rad * Math.sin(a), rad * Math.cos(a), z - zc);
      uv.push((zTail - z) / (zTail - zNose), (th / DEG - thTop) / (thBot - thTop));
    }
  }
  const s = nv + 1;
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const a = i * s + j, b = (i + 1) * s + j, c = i * s + j + 1, d = (i + 1) * s + j + 1;
    if (side > 0) idx.push(a, b, c, b, d, c);
    else idx.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx); geo.computeVertexNormals();
  return geo;
}

/* ================================================================== */
/* Fuselage parts                                                      */
/* ================================================================== */
const CABIN_BOUNDS = [-12.65, -10.175, -7.7, -5.225, -2.75, -0.275, 2.2, 4.675, 7.15, 9.625, 12.1];
const CABIN_NAMES = ['fwd_1', 'fwd_2', 'fwd_3', 'center_1', 'center_2', 'center_3', 'center_4', 'aft_1', 'aft_2', 'aft_3'];
const FUSELAGE_DEFS = [
  { id: 'radome', name: 'Обтекатель РЛС', zn: -18.90, zf: -17.55, zone: 'nose', mass: 190, safe: 2.9, dur: 19 },
  { id: 'nose_avionics', name: 'Носовой отсек', zn: -17.55, zf: -15.35, zone: 'nose', mass: 520, safe: 3.1, dur: 21 },
  { id: 'cockpit_shell', name: 'Кабина экипажа', zn: -15.35, zf: -12.65, zone: 'cockpit', mass: 900, safe: 3.1, dur: 25 },
];
for (let i = 0; i < 10; i++) {
  FUSELAGE_DEFS.push({
    id: 'fuselage_' + CABIN_NAMES[i],
    name: i < 3 ? `Передний салон ${i + 1}` : i < 7 ? `Центральный салон ${i - 2}` : `Задний салон ${i - 6}`,
    zn: CABIN_BOUNDS[i], zf: CABIN_BOUNDS[i + 1], zone: 'fuselage',
    mass: i < 3 ? 720 : i < 7 ? 800 : 700, safe: 3.5, dur: 25,
  });
}
FUSELAGE_DEFS.push(
  { id: 'tail_cone_1', name: 'Хвостовая часть 1', zn: 12.1, zf: 14.7, zone: 'tail', mass: 480, safe: 3.4, dur: 22 },
  { id: 'tail_cone_2', name: 'Хвостовая часть 2', zn: 14.7, zf: 16.95, zone: 'tail', mass: 330, safe: 3.3, dur: 20 },
  { id: 'tail_cone_3', name: 'Хвостовая часть 3', zn: 16.95, zf: 18.85, zone: 'tail', mass: 230, safe: 3.0, dur: 18 },
);

function buildFuselage(reg, mats, livery) {
  const built = {};
  for (const def of FUSELAGE_DEFS) {
    const zc = (def.zn + def.zf) / 2, hz = (def.zf - def.zn) / 2;
    const group = groupAt(new THREE.Vector3(0, 0, zc));
    const n = Math.max(4, Math.ceil((def.zf - def.zn) / 0.15));
    const pts = [new THREE.Vector2(0.004, -hz)];
    for (let i = 0; i <= n; i++) {
      const z = lerp(def.zn, def.zf, i / n);
      pts.push(new THREE.Vector2(Math.max(0.004, fuselageRadiusAt(z)), z - zc));
    }
    pts.push(new THREE.Vector2(0.004, hz));
    const geo = new THREE.LatheGeometry(pts, 56);
    geo.rotateX(Math.PI / 2);
    geo.computeVertexNormals();
    const body = new THREE.Mesh(geo, mats.white);
    group.add(body);
    // panel seam at the front edge
    const rr = fuselageRadiusAt(def.zn) + 0.004;
    if (rr > 0.22) {
      const seam = new THREE.Mesh(new THREE.TorusGeometry(rr, 0.012, 6, 56), mats.seam);
      seam.position.z = -hz;
      group.add(seam);
    }
    reg.root.add(group);
    const half = new THREE.Vector3(R + 0.01, R + 0.01, hz);
    const part = reg.add({
      id: def.id, name: def.name, zone: def.zone, obj: group, parent: 'frame',
      points: barrelSamples(def.zn, def.zf, fuselageRadiusAt, zc), half,
      mass: def.mass, safeSpeed: def.safe, durability: def.dur, fireScale: def.mass / 600,
      restitution: 0.06, mu: 0.62,
    });
    built[def.id] = part;

    // navy underside wrap
    const rMid = fuselageRadiusAt(zc);
    if (rMid > 0.45 && def.id !== 'radome') {
      const g = wrapPatchGeo(def.zn + 0.035, def.zf - 0.035, zc, 144, 216, 0.014, 4, 12);
      const m = new THREE.Mesh(g, mats.navy); m.material = mats.navy; group.add(m);
    }
    // livery band along the cabin
    if (def.zf > -12.65 && def.zn < 12.1 && def.zone === 'fuselage') {
      const z0 = Math.max(def.zn, -12.65), z1 = Math.min(def.zf, 12.1);
      if (z1 - z0 > 0.2) {
        const gr = new THREE.Mesh(liveryPatchGeo(1, z0 + 0.02, z1 - 0.02, zc), mats.liveryRight);
        const gl = new THREE.Mesh(liveryPatchGeo(-1, z0 + 0.02, z1 - 0.02, zc), mats.liveryLeft);
        gr.renderOrder = 2; gl.renderOrder = 2;
        group.add(gr, gl);
      }
    }
  }

  // anti-glare black panel in front of the windscreen
  {
    const p = built.nose_avionics, zc = p.obj.position.z;
    const g = wrapPatchGeo(-17.35, -15.42, zc, -25, 25, 0.016, 12, 8);
    p.obj.add(new THREE.Mesh(g, mats.blackMatte));
    // pitot probes
    for (const s of [-1, 1]) {
      const pr = groupAt(new THREE.Vector3(s * 1.12, -0.18, -17.95 - zc));
      const tube = mesh(new THREE.CylinderGeometry(0.022, 0.028, 0.52, 8), mats.steel, new THREE.Vector3(0, 0, -0.12), new THREE.Euler(Math.PI / 2, 0, 0));
      const base = mesh(new THREE.BoxGeometry(0.10, 0.13, 0.18), mats.seam, new THREE.Vector3(0, 0, 0.09));
      pr.add(tube, base); p.obj.add(pr);
      // AOA vanes
      const vane = mesh(new THREE.BoxGeometry(0.035, 0.14, 0.20), mats.steel, new THREE.Vector3(s * 1.72, -0.42, -16.8 - zc), new THREE.Euler(0.2, 0, s * 0.2));
      p.obj.add(vane);
    }
  }

  // wipers & windshield frame texture-like details on cockpit shell
  {
    const p = built.cockpit_shell, zc = p.obj.position.z;
    for (const s of [-1, 1]) {
      const w = mesh(new THREE.BoxGeometry(0.035, 0.035, 0.95), mats.handle);
      w.position.set(s * 0.72, 1.80, -14.2 - zc); w.rotation.set(0.22, s * 0.32, s * 0.72);
      p.obj.add(w);
      const arm = mesh(new THREE.BoxGeometry(0.05, 0.28, 0.05), mats.handle);
      arm.position.set(s * 0.48, 1.65, -13.85 - zc); arm.rotation.z = s * 0.4; p.obj.add(arm);
    }
  }

  // red anti-collision beacon and antennas
  {
    const p = built.fuselage_center_3, zc = p.obj.position.z;
    const base = mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.08, 12), mats.doorFrame, new THREE.Vector3(0, 2.0, 0.55 - zc));
    const bm = mats.beaconLight.clone(); bm.userData.shared = false;
    const bulb = mesh(new THREE.SphereGeometry(0.075, 12, 10), bm, new THREE.Vector3(0, 2.07, 0.55 - zc));
    p.obj.add(base, bulb); built._beaconBulb = bulb; built._beaconMat = bm;
    const p2 = built.fuselage_center_1, zc2 = p2.obj.position.z;
    const a1 = mesh(new THREE.BoxGeometry(0.055, 0.36, 0.24), mats.whiteDull, new THREE.Vector3(0, 2.15, -4.25 - zc2), new THREE.Euler(-0.22, 0, 0));
    p2.obj.add(a1);
    const p3 = built.fuselage_aft_1, zc3 = p3.obj.position.z;
    const a2 = mesh(new THREE.BoxGeometry(0.05, 0.34, 0.22), mats.whiteDull, new THREE.Vector3(0, 2.14, 5.0 - zc3), new THREE.Euler(-0.22, 0, 0));
    p3.obj.add(a2);
    // upper satcom fairing
    const sat = mesh(new THREE.SphereGeometry(0.55, 14, 8, 0, TAU, 0, Math.PI / 2), mats.white, new THREE.Vector3(0, 1.95, 6.1 - zc3));
    sat.scale.set(0.55, 0.28, 1.2); p3.obj.add(sat);
  }

  // tail APU exhaust and tail strobe
  {
    const p = built.tail_cone_3, zc = p.obj.position.z, hz = (18.85 - 16.95) / 2;
    const ex = mesh(new THREE.CylinderGeometry(0.17, 0.20, 0.38, 16, 1, true), mats.exhaust, new THREE.Vector3(0, 0, hz + 0.10), new THREE.Euler(Math.PI / 2, 0, 0));
    ex.material = mats.exhaust; p.obj.add(ex);
    const exIn = mesh(new THREE.CircleGeometry(0.165, 16), mats.blackMatte, new THREE.Vector3(0, 0, hz + 0.08)); p.obj.add(exIn);
    const tailLight = mesh(new THREE.SphereGeometry(0.055, 10, 8), mats.whiteLight, new THREE.Vector3(0, 0.68, 18.15 - zc)); p.obj.add(tailLight);
  }

  // belly fairing
  {
    const geo = new THREE.SphereGeometry(1, 44, 28);
    geo.scale(1.72, 1.02, 5.65);
    const center = new THREE.Vector3(0, -1.40, 1.5);
    const g = groupAt(center);
    const m = new THREE.Mesh(geo, mats.belly); g.add(m);
    reg.root.add(g);
    const pts = [];
    for (const zL of [-4.2, -2.0, 0.8, 3.5, 5.8]) {
      for (const ang of [Math.PI * 1.08, Math.PI * 1.25, Math.PI * 1.42, Math.PI * 1.58, Math.PI * 1.8, Math.PI * 1.95]) {
        const zz = clamp(zL / 5.65, -0.97, 0.97);
        const rr = Math.sqrt(1 - zz * zz);
        pts.push(new THREE.Vector3(Math.cos(ang) * 1.72 * rr * 0.99, -1.40 + Math.sin(ang) * 1.02 * rr * 0.99, 1.5 + zL));
      }
    }
    const pose = pts.map(p => p.sub(center));
    const part = reg.add({
      id: 'belly_fairing', name: 'Обтекатель крыла', zone: 'fuselage', obj: g, parent: 'frame',
      points: pose.concat([new THREE.Vector3(0, -1.0, 0)]), half: new THREE.Vector3(1.72, 1.0, 5.6),
      mass: 640, safeSpeed: 3.8, durability: 27, fireScale: 0.9, restitution: 0.05, mu: 0.68,
    });
    built.belly_fairing = part;
    // access panels (decorative)
    for (const z of [-1.8, 0.9, 3.7]) {
      const pnl = mesh(new THREE.BoxGeometry(1.25, 0.035, 1.6), mats.darkMetal, new THREE.Vector3(0, -1.03, 1.5 + z - 1.5));
      // follow the lower curve roughly
      const zz = clamp(z / 5.65, -0.95, 0.95), rr = Math.sqrt(1 - zz * zz);
      pnl.position.set(0, -1.40 - 1.02 * rr + 0.055, z);
      pnl.rotation.x = -Math.asin(clamp(z / 5.65, -0.9, 0.9)) * 0.36;
      pnl.scale.set(1, 1, 0.9);
      g.add(pnl);
    }
  }
  return built;
}

/* ================================================================== */
/* Windows, doors, cargo doors                                         */
/* ================================================================== */
const WIN_Y = 0.56;
const WIN_TH = Math.acos(WIN_Y / R);
function windowMeshGroup(side, z, th = WIN_TH, radialOffset = 0) {
  const P = new THREE.Vector3(side * (R + radialOffset) * Math.sin(th), (R + radialOffset) * Math.cos(th), z);
  const n = new THREE.Vector3(side * Math.sin(th), Math.cos(th), 0);
  const up = new THREE.Vector3(-side * Math.cos(th), Math.sin(th), 0);
  const X = new THREE.Vector3(0, 0, side > 0 ? -1 : 1);
  const q = basisQuat(X, up, n);
  const g = new THREE.Group(); g.position.copy(P); g.quaternion.copy(q);
  return g;
}
function addWindowMeshes(group, mats) {
  const outer = new THREE.Mesh(new RoundedBoxGeometry(0.31, 0.43, 0.06, 3, 0.085), mats.windowFrame);
  const glass = new THREE.Mesh(new RoundedBoxGeometry(0.235, 0.345, 0.065, 3, 0.07), mats.windowGlass);
  glass.position.z = 0.02;
  group.add(outer, glass);
  return group;
}

function buildWindowsAndDoors(reg, mats, built) {
  // Cabin windows
  const skip = [-0.65, 0.45];
  for (const side of [-1, 1]) {
    for (let z = -10.05; z <= 9.57; z += 0.62) {
      if (skip.some((s) => Math.abs(z - s) < 0.42)) continue;
      const g = addWindowMeshes(windowMeshGroup(side, z, WIN_TH, 0.0), mats);
      reg.root.add(g);
      const pts = boxPoints(0.155, 0.215, 0.05).map(p => p.clone().applyQuaternion(g.quaternion));
      reg.add({
        id: `window_${side > 0 ? 'R' : 'L'}_${Math.round((z + 12) * 100)}`, name: 'Иллюминатор', zone: 'fuselage_window',
        obj: g, parent: 'frame', points: pts, half: new THREE.Vector3(0.16, 0.22, 0.05),
        mass: 2.8, safeSpeed: 2.3, durability: 9, fireScale: 0.22, restitution: 0.15, mu: 0.5, noShadow: true,
      });
    }
  }

  const makeDoor = (side, zc, o) => {
    const thC = o.thC, thHalf = o.thHalf, wHalf = o.wZ / 2;
    const origin = new THREE.Vector3(side * R * Math.sin(thC * DEG), R * Math.cos(thC * DEG), zc);
    const g = groupAt(origin);
    const z0 = zc - wHalf, z1 = zc + wHalf;
    const frameGeo = wrapPatchGeo(z0 - 0.045, z1 + 0.045, zc, side * (thC - thHalf - 1.7), side * (thC + thHalf + 1.7), 0.037, 3, 8);
    const panelGeo = wrapPatchGeo(z0, z1, zc, side * (thC - thHalf), side * (thC + thHalf), 0.045, 3, 8);
    g.add(new THREE.Mesh(frameGeo, mats.doorFrame));
    g.add(new THREE.Mesh(panelGeo, o.panelMat));
    // handle
    const hTh = (thC + thHalf * 0.55) * DEG, hz = zc + side * 0; // handle along z, on outer edge
    const handle = mesh(new THREE.BoxGeometry(0.035, 0.055, 0.24), mats.handle);
    const hp = new THREE.Vector3(side * (R + 0.075) * Math.sin(hTh), (R + 0.075) * Math.cos(hTh), zc + (o.handleSide || 1) * wHalf * 0.52);
    handle.position.copy(hp.sub(origin));
    handle.quaternion.copy(basisQuat(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)));
    handle.rotation.set(0, 0, 0);
    const tang = new THREE.Vector3(side * Math.cos(hTh), -Math.sin(hTh), 0);
    handle.quaternion.copy(basisQuat(tang, new THREE.Vector3(0, 1, 0), new THREE.Vector3(side * Math.sin(hTh), Math.cos(hTh), 0).negate().cross(tang)));
    // simpler: orientation computed from surface basis
    handle.quaternion.copy(windowMeshGroup(side, zc, hTh, 0.07).quaternion);
    g.add(handle);

    // door window
    if (o.window !== false) {
      const wm = addWindowMeshes(new THREE.Group(), mats);
      const wThDeg = o.windowTh ?? 75;
      const wg = windowMeshGroup(side, zc + (o.windowDz || 0), wThDeg * DEG, 0.046);
      for (const c of [...wm.children]) { c.position.applyQuaternion(wg.quaternion); wg.add(c); }
      wm.children.length = 0;
      // wg is rooted at surface (already offset); we want wg relative to door origin
      const rootP = wg.position.clone();
      wg.position.copy(rootP.sub(origin));
      g.add(wg);
    }
    reg.root.add(g);
    // collision points from door patch corners
    const pts = [];
    for (const thD of [thC - thHalf, thC + thHalf]) for (const zz of [z0, z1]) for (const off of [0.0, 0.06]) {
      const th = thD * DEG, rr = R + off;
      pts.push(new THREE.Vector3(side * rr * Math.sin(th), rr * Math.cos(th), zz).sub(origin));
    }
    const rp = R * thHalf * DEG;
    const part = reg.add({
      id: o.id, name: o.name, zone: 'door', obj: g, parent: 'frame', points: pts,
      half: new THREE.Vector3(rp, Math.abs(R * (Math.cos((thC - thHalf) * DEG) - Math.cos((thC + thHalf) * DEG))) / 2, wHalf),
      mass: o.mass || 34, safeSpeed: 2.5, durability: 12, fireScale: 0.4, restitution: 0.12, mu: 0.55,
    });
    return part;
  };

  for (const side of [-1, 1]) {
    const S = side > 0 ? 'R' : 'L';
    makeDoor(side, -11.05, { id: 'door_front_' + S, name: 'Передняя дверь', thC: 84.6, thHalf: 26.4, wZ: 1.02, panelMat: mats.doorPanel, mass: 42, windowDz: 0.02 });
    makeDoor(side, 10.62, { id: 'door_rear_' + S, name: 'Задняя дверь', thC: 84.6, thHalf: 26.4, wZ: 1.02, panelMat: mats.doorPanel, mass: 42, windowDz: 0.02 });
    for (let k = 0; k < 2; k++) {
      const ez = k === 0 ? -0.65 : 0.45;
      makeDoor(side, ez, { id: `exit_${k}_${S}`, name: 'Аварийный выход', thC: 84, thHalf: 21, wZ: 0.46, panelMat: mats.doorPanel, mass: 22, windowDz: 0, windowTh: 73.6 });
    }
    // cargo doors on the right lower fuselage only
    if (side > 0) {
      makeDoor(1, -8.15, { id: 'cargo_fwd', name: 'Передний багажный люк', thC: 139.5, thHalf: 8.2, wZ: 1.22, panelMat: mats.navy, mass: 30, window: false, handleSide: -1 });
      makeDoor(1, 6.45, { id: 'cargo_aft', name: 'Задний багажный люк', thC: 139.5, thHalf: 8.2, wZ: 1.22, panelMat: mats.navy, mass: 30, window: false, handleSide: -1 });
    }
  }
}

/* ================================================================== */
/* Cockpit glazing                                                     */
/* ================================================================== */
function glassBoundaryGeo(side, z0, z1, loFn, hiFn, offset, nz = 8, nv = 6, growZ = 0, growAng = 0) {
  const pos = [], idx = [];
  const za = z0 - growZ, zb = z1 + growZ;
  for (let i = 0; i <= nz; i++) {
    const t = i / nz, z = lerp(za, zb, t);
    const lo = Math.max(0.5, loFn(t) - growAng), hi = hiFn(t) + growAng;
    const rad = fuselageRadiusAt(z) + offset;
    for (let j = 0; j <= nv; j++) {
      const th = side * lerp(lo, hi, j / nv) * DEG;
      pos.push(rad * Math.sin(th), rad * Math.cos(th), z);
    }
  }
  const s = nv + 1;
  for (let i = 0; i < nz; i++) for (let j = 0; j < nv; j++) {
    const a = i * s + j, b = (i + 1) * s + j, c = i * s + j + 1, d = (i + 1) * s + j + 1;
    if (side > 0) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx); geo.computeVertexNormals();
  return geo;
}

function buildCockpitGlass(reg, mats) {
  const defs = [
    { id: 'glass_front', name: 'Лобовое стекло', z0: -15.25, z1: -13.56, lo: (t) => lerp(32, 21.5, t), hi: (t) => lerp(41.5, 55, t) },
    { id: 'glass_eyebrow', name: 'Форточка кабины', z0: -14.95, z1: -13.66, lo: (t) => lerp(11.5, 8.5, t), hi: (t) => lerp(24, 17.5, t) },
    { id: 'glass_side', name: 'Боковое стекло кабины', z0: -13.53, z1: -12.1, lo: (t) => lerp(54.5, 56, t), hi: (t) => lerp(82, 97, t) },
  ];
  for (const side of [-1, 1]) {
    const S = side > 0 ? 'R' : 'L';
    for (const d of defs) {
      const frameGeo = glassBoundaryGeo(side, d.z0, d.z1, d.lo, d.hi, 0.036, 8, 6, 0.065, 2.0);
      const glassGeo = glassBoundaryGeo(side, d.z0, d.z1, d.lo, d.hi, 0.054, 10, 7, 0, 0);
      glassGeo.computeBoundingBox();
      const center = glassGeo.boundingBox.getCenter(new THREE.Vector3());
      const half = glassGeo.boundingBox.getSize(new THREE.Vector3()).multiplyScalar(0.5);
      glassGeo.translate(-center.x, -center.y, -center.z);
      frameGeo.translate(-center.x, -center.y, -center.z);
      const g = groupAt(center);
      g.add(new THREE.Mesh(frameGeo, mats.blackMatte));
      g.add(new THREE.Mesh(glassGeo, mats.glass));
      reg.root.add(g);
      const pts = boxPoints(half.x * 0.85, half.y * 0.9, half.z * 0.94);
      reg.add({
        id: `${d.id}_${S}`, name: d.name, zone: 'cockpit', obj: g, parent: 'frame', points: pts, half,
        mass: 18, safeSpeed: 2.1, durability: 8, fireScale: 0.25, restitution: 0.14, mu: 0.45, noShadow: true,
      });
    }
  }
}

/* ================================================================== */
/* Wings                                                               */
/* ================================================================== */
function localPoints(worldPts, origin) { return worldPts.map(p => p.clone().sub(origin)); }
function boxPointsHalf(half) { return boxPoints(half.x, half.y, half.z); }

function addCenteredLoftPart(reg, { id, name, zone, geo, mat, parent, mass, safe, dur, samplesFn, fireScale, restitution, mu, extraPoints = [], noShadow = false, childrenFn = null }) {
  const { center, half } = recenterGeometry(geo);
  const g = groupAt(center);
  g.add(new THREE.Mesh(geo, mat));
  if (childrenFn) childrenFn(g, center);
  (parent || reg.root).add(g);
  const pts = samplesFn ? localPoints(samplesFn(), center) : boxPointsHalf(half.clone().multiplyScalar(0.95));
  for (const p of extraPoints) pts.push(p.clone().sub(center));
  const part = reg.add({
    id, name, zone, obj: g, parent: 'frame', points: pts, half, mass,
    safeSpeed: safe, durability: dur, fireScale: fireScale ?? clamp(mass / 600, 0.3, 2.0),
    restitution: restitution ?? 0.07, mu: mu ?? 0.62, noShadow,
  });
  return part;
}

function buildWings(reg, mats, anim) {
  const wingBounds = [1.95, 5.7, 9.5, 13.4, 17.9];
  const segNames = ['inner', 'mid', 'outer', 'tip'];
  const segMass = [1750, 1500, 1120, 640];
  const parts = {};
  for (const side of [-1, 1]) {
    const S = side > 0 ? 'R' : 'L';
    const zone = side > 0 ? 'wing_R' : 'wing_L';
    // main torsion boxes
    for (let k = 0; k < 4; k++) {
      const x0 = wingBounds[k], x1 = wingBounds[k + 1];
      const geo = surfaceLoftGeo(WING, side, x0, x1, 0, 1, { stations: 5, nChord: 14 });
      const id = `wing_${segNames[k]}_${S}`;
      const part = addCenteredLoftPart(reg, {
        id, name: `Крыло ${segNames[k] === 'inner' ? 'внутренняя' : segNames[k] === 'mid' ? 'средняя' : segNames[k] === 'outer' ? 'внешняя' : 'законцовка'} ${S === 'R' ? 'пр.' : 'лев.'}`,
        zone, geo, mat: mats.wing, mass: segMass[k], safe: 4.1, dur: 24, restitution: 0.05, mu: 0.6,
        samplesFn: () => surfaceSamples(WING, side, x0, x1, 0, 1, { stations: 3, chords: 3 }),
        extraPoints: [],
      });
      parts[id] = part;
      // flap track fairings (decorative children that travel with this wing segment)
      const center = part.obj.position;
      const fairXs = [5.05, 7.45, 9.9, 12.35].filter(x => x >= x0 && x < x1);
      for (const fx of fairXs) {
        const c = WING.chord(fx), xa = Math.abs(fx);
        const fpos = new THREE.Vector3(Math.sign(side) * xa, WING.y(xa) - 0.25, WING.le(xa) + c * 0.72);
        const fair = new THREE.Mesh(new THREE.CapsuleGeometry(0.15, 2.4, 4, 10), mats.belly);
        fair.rotation.x = Math.PI / 2; fair.scale.set(1, 1, 0.85);
        fair.position.copy(fpos.sub(center));
        part.obj.add(fair);
        // include bottom point so the fairings collide too
        part.points.push(new THREE.Vector3(fpos.x, fpos.y - 0.28, fpos.z).sub(center));
      }
    }

    // leading-edge slats
    for (let k = 0; k < 2; k++) {
      const x0 = k === 0 ? 2.12 : 8.35, x1 = k === 0 ? 8.25 : 15.95;
      const geo = surfaceLoftGeo(WING, side, x0, x1, 0.0, 0.155, { stations: 6, nChord: 10, thicknessScale: 1.055, zShift: -0.025 });
      addCenteredLoftPart(reg, {
        id: `slat_${k ? 'outer' : 'inner'}_${S}`, name: 'Предкрылок', zone,
        geo, mat: mats.slat, mass: 165, safe: 2.6, dur: 11, restitution: 0.12, mu: 0.5,
        samplesFn: () => surfaceSamples(WING, side, x0, x1, 0.0, 0.15, { stations: 3, chords: 2, scale: 1.055 }),
      });
    }
    // flaps (trailing edge)
    for (let k = 0; k < 2; k++) {
      const x0 = k === 0 ? 2.85 : 7.98, x1 = k === 0 ? 7.90 : 12.45;
      const geo = surfaceLoftGeo(WING, side, x0, x1, 0.70, 1.0, { stations: 5, nChord: 10, thicknessScale: 1.035 });
      addCenteredLoftPart(reg, {
        id: `flap_${k ? 'outer' : 'inner'}_${S}`, name: k ? 'Внешний закрылок' : 'Внутренний закрылок', zone,
        geo, mat: mats.control, mass: 240, safe: 2.5, dur: 11, restitution: 0.11, mu: 0.55,
        samplesFn: () => surfaceSamples(WING, side, x0, x1, 0.70, 1.0, { stations: 3, chords: 2, scale: 1.035 }),
      });
    }
    // ailerons (hinged around their leading edge)
    {
      const x0 = 12.72, x1 = 16.95, f0 = 0.70, xm = (x0 + x1) / 2;
      const geo = surfaceLoftGeo(WING, side, x0, x1, f0, 1.0, { stations: 5, nChord: 10, thicknessScale: 1.045 });
      const cm = WING.chord(xm);
      const origin = new THREE.Vector3(side * xm, WING.y(xm) + 0.02, WING.le(xm) + f0 * cm);
      geo.translate(-origin.x, -origin.y, -origin.z);
      geo.computeBoundingBox();
      const g = groupAt(origin); g.add(new THREE.Mesh(geo, mats.control)); reg.root.add(g);
      const pts = surfaceSamples(WING, side, x0, x1, f0, 1.0, { stations: 3, chords: 2, scale: 1.045 });
      for (const f of [f0, 0.86, 0.98]) for (const st of [0.02, 0.5, 0.98]) pts.push(surfacePoint(WING, side, lerp(x0, x1, st), f, 1, 1.045).add(new THREE.Vector3(0, 0.02, 0)));
      const part = reg.add({
        id: 'aileron_' + S, name: 'Элерон', zone, obj: g, parent: 'frame', points: localPoints(pts, origin),
        half: geo.boundingBox.getSize(new THREE.Vector3()).multiplyScalar(0.5), mass: 105, safeSpeed: 2.3, durability: 9,
        fireScale: 0.35, restitution: 0.12, mu: 0.5,
      });
      anim.ailerons.push({ obj: g, side });
      parts[part.id] = part;
    }
    // spoilers (hinged at their forward edge)
    for (let k = 0; k < 3; k++) {
      const xc = 4.2 + k * 1.95, w = 0.68, f0 = 0.60, f1 = 0.72;
      const cm = WING.chord(xc);
      const hinge = surfacePoint(WING, side, xc, f0, 1); hinge.y += 0.03;
      const geo = topPanelGeo(WING, side, xc - w, xc + w, f0, f1, { stations: 4, nf: 4, thick: 0.06, lift: 0.024 });
      geo.translate(-hinge.x, -hinge.y, -hinge.z);
      geo.computeBoundingBox();
      const g = groupAt(hinge); g.add(new THREE.Mesh(geo, mats.control)); reg.root.add(g);
      const pts = [];
      for (const dx of [-w, 0, w]) for (const f of [f0, 0.5 * (f0 + f1), f1]) for (const dy of [0.03, -0.05]) {
        const p = surfacePoint(WING, side, xc + dx, f, 1); p.y += dy;
        pts.push(p.sub(hinge));
      }
      const part = reg.add({
        id: `spoiler_${k + 1}_${S}`, name: 'Спойлер', zone, obj: g, parent: 'frame', points: pts,
        half: geo.boundingBox.getSize(new THREE.Vector3()).multiplyScalar(0.5), mass: 52, safeSpeed: 2.3, durability: 9,
        fireScale: 0.3, restitution: 0.12, mu: 0.5,
      });
      anim.spoilers.push({ obj: g, side, k });
      parts[part.id] = part;
    }
    // sharklets
    {
      const xTip = WING.tipX, cTip = WING.chord(xTip), zTipLE = WING.le(xTip), yTip = WING.y(xTip);
      const stations = 7, nChord = 10, rings = [];
      for (let i = 0; i < stations; i++) {
        const t = i / (stations - 1);
        const y = yTip + 2.62 * Math.pow(t, 0.95);
        const xa = xTip + 0.14 * Math.sin(Math.PI * t) + 0.08 * t;
        const c = lerp(cTip, 0.34, Math.pow(t, 0.78));
        const le = zTipLE + 0.72 * Math.pow(t, 1.25) - 0.10 * Math.sin(Math.PI * t);
        const th = lerp(0.135, 0.085, t);
        const ring = airfoilRing(0, 1, nChord, th, 0.0, 0.42, 1);
        rings.push(ring.map(([f, xN]) => new THREE.Vector3(side * (xa + xN * c), y, le + f * c)));
      }
      const geo = loftGeometry(rings, { capStart: true, capEnd: true });
      const { center, half } = recenterGeometry(geo);
      const g = groupAt(center);
      g.add(new THREE.Mesh(geo, mats.navy));
      // nav light at the tip
      const tipLocal = new THREE.Vector3(side * (xTip + 0.16), yTip + 2.66, zTipLE + 0.72 + 0.42 * 0.34).sub(center);
      const nav = new THREE.Mesh(new THREE.SphereGeometry(0.075, 10, 8), side > 0 ? mats.greenLight : mats.redLight);
      nav.position.copy(tipLocal); g.add(nav);
      // teal tip stripe
      const stripe = new THREE.Mesh(new RoundedBoxGeometry(0.075, 0.34, 0.62, 2, 0.05), mats.teal);
      stripe.position.copy(new THREE.Vector3(side * (xTip + 0.13), yTip + 2.42, zTipLE + 0.64).sub(center));
      stripe.scale.set(0.9, 1, 1); g.add(stripe);
      reg.root.add(g);
      const pts = boxPointsHalf(half.clone().multiplyScalar(0.95));
      // add leading/trailing points
      for (const t of [0.1, 0.5, 0.9]) for (const f of [0.05, 0.95]) {
        const c = lerp(cTip, 0.34, Math.pow(t, 0.78));
        const le = zTipLE + 0.72 * Math.pow(t, 1.25) - 0.10 * Math.sin(Math.PI * t);
        pts.push(new THREE.Vector3(side * (xTip + 0.14 * Math.sin(Math.PI * t) + 0.08 * t), yTip + 2.62 * Math.pow(t, 0.95), le + f * c).sub(center));
      }
      const part = reg.add({
        id: 'sharklet_' + S, name: 'Законцовка «Шарклет»', zone, obj: g, parent: 'frame', points: pts, half,
        mass: 125, safeSpeed: 3.0, durability: 14, fireScale: 0.45, restitution: 0.1, mu: 0.55,
      });
      parts[part.id] = part;
    }
  }
  return parts;
}

/* ================================================================== */
/* Engines                                                             */
/* ================================================================== */
function buildFanGeometry() {
  const parts = [];
  // spinner
  const spinnerPts = [
    [0.004, -0.50], [0.09, -0.46], [0.19, -0.34], [0.27, -0.18], [0.30, -0.02], [0.30, 0.06], [0.004, 0.06],
  ].map(([r, z]) => new THREE.Vector2(r, z));
  const spinGeo = new THREE.LatheGeometry(spinnerPts, 24); spinGeo.rotateX(Math.PI / 2);
  parts.push(spinGeo);
  // hub ring
  const hub = new THREE.CylinderGeometry(0.32, 0.32, 0.10, 24, 1, false); hub.rotateX(Math.PI / 2); parts.push(hub);
  // 22 wide-chord fan blades
  const blade = new THREE.BoxGeometry(0.24, 0.78, 0.03);
  blade.translate(0, 0.65, 0.02);
  blade.rotateY(0.62);
  for (let i = 0; i < 22; i++) {
    const b = blade.clone();
    const m = new THREE.Matrix4().makeRotationZ((i / 22) * TAU);
    b.applyMatrix4(m);
    parts.push(b);
  }
  blade.dispose();
  return mergeGeometries(parts, false);
}

function buildEngines(reg, mats, anim) {
  const parts = {};
  const fanGeo = buildFanGeometry();
  for (const side of [-1, 1]) {
    const S = side > 0 ? 'R' : 'L', zone = 'engine_' + S;
    const ex = side * 5.9, ey = -2.18;
    const E = (id, name, obj, pts, half, mass, safe, dur, rest, fireScale) => {
      const p = reg.add({ id, name, zone, obj, parent: 'frame', points: pts, half, mass, safeSpeed: safe, durability: dur, restitution: rest ?? 0.08, mu: 0.55, fireScale: fireScale ?? clamp(mass / 350, 0.4, 1.8) });
      parts[id] = p; return p;
    };

    // polished intake lip
    {
      const prof = [[1.20, -0.25], [1.26, -0.24], [1.31, -0.16], [1.32, -0.04], [1.27, 0.08], [1.19, 0.17], [1.10, 0.16], [1.04, 0.06], [1.02, -0.08], [1.06, -0.19], [1.13, -0.25], [1.20, -0.25]];
      const geo = latheRingGeo(prof, 64);
      const g = groupAt(new THREE.Vector3(ex, ey, -6.52)); g.add(new THREE.Mesh(geo, mats.chrome)); reg.root.add(g);
      const pts = ringSamples(1.26, -0.2, 10, 0, 0.1, 1.22);
      E('intake_lip_' + S, 'Обечайка воздухозаборника', g, pts, new THREE.Vector3(1.3, 1.3, 0.24), 95, 2.8, 13, 0.18, 0.45);
    }
    // fan cowl
    {
      const prof = [[1.16, -1.50], [1.23, -1.05], [1.24, -0.30], [1.20, 0.40], [1.12, 1.50], [1.05, 1.50], [1.11, 0.40], [1.15, -0.30], [1.14, -1.05], [1.08, -1.50], [1.16, -1.50]];
      const geo = latheRingGeo(prof, 64);
      const g = groupAt(new THREE.Vector3(ex, ey, -4.85)); g.add(new THREE.Mesh(geo, mats.white));
      // livery bands
      const band1 = new THREE.Mesh(new THREE.CylinderGeometry(1.173, 1.168, 0.16, 56, 1, true), mats.navy);
      band1.rotation.x = Math.PI / 2; band1.position.z = 1.20; g.add(band1);
      const band2 = new THREE.Mesh(new THREE.CylinderGeometry(1.183, 1.181, 0.075, 56, 1, true), mats.teal);
      band2.rotation.x = Math.PI / 2; band2.position.z = 1.02; g.add(band2);
      // fan cowl latches
      for (const s of [-1, 1]) for (const zz of [-0.55, 0.1]) {
        const latch = mesh(new THREE.BoxGeometry(0.05, 0.11, 0.24), mats.seam, new THREE.Vector3(s * 1.215, 0.06, zz));
        g.add(latch);
      }
      // navy intake inner ring on the cowl front
      const inner = new THREE.Mesh(new THREE.CylinderGeometry(1.085, 1.085, 0.28, 56, 1, true), mats.darkMetal);
      inner.rotation.x = Math.PI / 2; inner.position.z = -1.36; g.add(inner);
      reg.root.add(g);
      const pts = ringSamples(1.21, -1.44, 10, 0, 1.44, 1.13);
      pts.push(...ringSamples(1.24, 0.0, 8, Math.PI / 8));
      E('fan_cowl_' + S, 'Гондола двигателя', g, pts, new THREE.Vector3(1.24, 1.24, 1.5), 440, 3.8, 21, 0.08);
    }
    // fan rotor
    {
      const g = groupAt(new THREE.Vector3(ex, ey, -6.08));
      const rotor = new THREE.Group(); rotor.add(new THREE.Mesh(fanGeo, mats.fanBlade));
      const spinner = new THREE.Mesh(new THREE.LatheGeometry([[0.004, -0.50], [0.09, -0.46], [0.19, -0.34], [0.27, -0.18], [0.30, -0.02], [0.30, 0.06], [0.004, 0.06]].map(([r, z]) => new THREE.Vector2(r, z)), 24).rotateX(Math.PI / 2), mats.fanSpinner);
      spinner.scale.set(1.02, 1.02, 1.02); rotor.add(spinner);
      g.add(rotor); reg.root.add(g);
      const pts = ringSamples(1.03, -0.03, 12, 0, 0.08, 1.03); pts.push(new THREE.Vector3(0, 0, -0.5));
      E('fan_rotor_' + S, 'Вентилятор', g, pts, new THREE.Vector3(1.04, 1.04, 0.31), 480, 3.2, 17, 0.1, 1.2);
      anim.fanRotors.push(rotor);
    }
    // core cowl (hot section)
    {
      const prof = [[0.94, -0.78], [1.03, -0.70], [1.05, -0.20], [1.00, 0.35], [0.90, 0.92], [0.80, 0.92], [0.90, 0.35], [0.94, -0.20], [0.92, -0.65], [0.86, -0.78], [0.94, -0.78]];
      const geo = latheRingGeo(prof, 56);
      const g = groupAt(new THREE.Vector3(ex, ey, -2.82)); g.add(new THREE.Mesh(geo, mats.heat));
      const vent = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.02, 0.08, 48, 1, true), mats.midMetal);
      vent.rotation.x = Math.PI / 2; vent.position.z = 0.44; g.add(vent);
      reg.root.add(g);
      E('core_cowl_' + S, 'Реверс и корпус ядра', g, ringSamples(1.0, -0.65, 10, 0, 0.88, 0.83), new THREE.Vector3(1.03, 1.03, 0.86), 360, 3.4, 18, 0.07);
    }
    // exhaust nozzle
    {
      const prof = [[0.83, -0.45], [0.86, -0.20], [0.78, 0.24], [0.66, 0.50], [0.58, 0.50], [0.70, 0.22], [0.77, -0.20], [0.75, -0.45], [0.83, -0.45]];
      const geo = latheRingGeo(prof, 56);
      const g = groupAt(new THREE.Vector3(ex, ey, -1.62)); g.add(new THREE.Mesh(geo, mats.exhaust)); reg.root.add(g);
      E('exhaust_nozzle_' + S, 'Сопло', g, ringSamples(0.83, -0.38, 10, 0, 0.5, 0.65), new THREE.Vector3(0.86, 0.86, 0.48), 130, 2.6, 12, 0.12, 0.7);
    }
    // exhaust plug
    {
      const prof = [[0.55, -0.35], [0.58, 0.0], [0.50, 0.30], [0.34, 0.62], [0.12, 0.82], [0.004, 0.90], [0.004, 0.25], [0.50, 0.25], [0.55, -0.35]];
      // plug only (no outer shroud): simpler closed cone
      const plugProf = [[0.004, -0.35], [0.56, -0.30], [0.56, -0.10], [0.48, 0.20], [0.32, 0.52], [0.10, 0.78], [0.004, 0.88]];
      const geo = latheRingGeo(plugProf, 40);
      const g = groupAt(new THREE.Vector3(ex, ey, -1.15)); g.add(new THREE.Mesh(geo, mats.heat)); reg.root.add(g);
      E('exhaust_plug_' + S, 'Центральное тело сопла', g, ringSamples(0.56, -0.2, 10, 0, 0.5, 0.31), new THREE.Vector3(0.57, 0.57, 0.62), 48, 2.6, 11, 0.14, 0.45);
    }
    // pylon
    {
      const g = groupAt(new THREE.Vector3(ex, -1.0, -3.05));
      const body = new THREE.Mesh(new RoundedBoxGeometry(0.38, 0.62, 3.25, 2, 0.07), mats.belly);
      g.add(body);
      const cap = new THREE.Mesh(new RoundedBoxGeometry(0.30, 0.20, 1.1, 2, 0.05), mats.wing);
      cap.position.set(0, 0.36, 0.8); g.add(cap);
      const lip = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.34, 1.2), mats.white);
      lip.position.set(0, 0.08, -1.78); g.add(lip);
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.6, 1.4), mats.darkMetal);
      strut.position.set(0, 0.35, -0.7); g.add(strut);
      reg.root.add(g);
      E('pylon_' + S, 'Пилон двигателя', g, boxPoints(0.19, 0.34, 1.66).concat([new THREE.Vector3(0, 0.5, 0.7), new THREE.Vector3(0, 0, -1.9)]), new THREE.Vector3(0.2, 0.35, 1.68), 250, 3.6, 18, 0.08, 0.6);
    }
  }
  return parts;
}

/* ================================================================== */
/* Tail surfaces                                                       */
/* ================================================================== */
function buildTail(reg, mats, anim) {
  const parts = {};
  // vertical fin lower and upper
  {
    const y0 = 1.45, ym = 5.05, y1 = FIN.yTip;
    {
      const geo = finLoftGeo(FIN, y0, ym, 0, 1, { stations: 5, nChord: 12 });
      const { center, half } = recenterGeometry(geo); const g = groupAt(center); g.add(new THREE.Mesh(geo, mats.navy)); reg.root.add(g);
      parts.fin_lower = reg.add({
        id: 'fin_lower', name: 'Киль, нижняя часть', zone: 'tail', obj: g, parent: 'frame',
        points: localPoints(finSamples(FIN, y0, ym, 0, 1, { stations: 3, chords: 3 }), center), half, mass: 520, safeSpeed: 3.4, durability: 22, fireScale: 0.9, restitution: 0.07,
      });
    }
    {
      const geo = finLoftGeo(FIN, ym, y1, 0, 1, { stations: 5, nChord: 12 });
      const { center, half } = recenterGeometry(geo); const g = groupAt(center); g.add(new THREE.Mesh(geo, mats.navy)); reg.root.add(g);
      // logo decals on both sides of the upper fin
      const addLogo = (sideSign) => {
        const ya = 5.55, yb = 8.18, fa = 0.16, fb = 0.60, nu = 6, nv = 6;
        const pos = [], uv = [], idx = [];
        for (let i = 0; i <= nv; i++) {
          const y = lerp(ya, yb, i / nv), c = FIN.chord(y), le = FIN.le(y);
          for (let j = 0; j <= nu; j++) {
            const f = lerp(fa, fb, j / nu);
            const xN = Math.abs(foilY(f, 1, FIN.thick, FIN.camber, 0.4)) * c + 0.018;
            pos.push(sideSign * xN, y - center.y, le + f * c - center.z);
            const u = sideSign > 0 ? 1 - j / nu : j / nu;
            uv.push(u, 1 - i / nv);
          }
        }
        const s = nu + 1;
        for (let i = 0; i < nv; i++) for (let j = 0; j < nu; j++) {
          const a = i * s + j, b = (i + 1) * s + j, c = i * s + j + 1, d = (i + 1) * s + j + 1;
          idx.push(a, b, c, b, d, c);
        }
        const lg = new THREE.BufferGeometry();
        lg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        lg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        lg.setIndex(idx); lg.computeVertexNormals();
        const lm = new THREE.Mesh(lg, mats.logoMat); lm.renderOrder = 3; g.add(lm);
      };
      addLogo(1); addLogo(-1);
      // pointy top cap accent (teal)
      parts.fin_upper = reg.add({
        id: 'fin_upper', name: 'Киль, верхняя часть', zone: 'tail', obj: g, parent: 'frame',
        points: localPoints(finSamples(FIN, ym, y1, 0, 1, { stations: 3, chords: 3 }), center), half, mass: 380, safeSpeed: 3.3, durability: 20, fireScale: 0.8, restitution: 0.07,
      });
    }
    // rudder (hinged)
    {
      const y0r = 1.75, y1r = 8.3, f0 = 0.72, fy = 4.9;
      const geo = finLoftGeo(FIN, y0r, y1r, f0, 1, { stations: 7, nChord: 8, thicknessScale: 1.05 });
      const cH = FIN.chord(fy);
      const origin = new THREE.Vector3(0, fy, FIN.le(fy) + f0 * cH);
      geo.translate(-origin.x, -origin.y, -origin.z); geo.computeBoundingBox();
      const g = groupAt(origin); g.add(new THREE.Mesh(geo, mats.navy)); reg.root.add(g);
      const pts = [];
      for (const y of [y0r + 0.1, fy, y1r - 0.1]) {
        const c = FIN.chord(y), le = FIN.le(y);
        for (const f of [f0 + 0.01, 0.86, 0.99]) for (const s of [1, -1]) {
          pts.push(new THREE.Vector3(s * finX(FIN, f) * c * 1.06, y, le + f * c).sub(origin));
        }
      }
      for (const p of boxPointsHalf(geo.boundingBox.getSize(new THREE.Vector3()).multiplyScalar(0.5))) pts.push(p);
      const part = reg.add({
        id: 'rudder', name: 'Руль направления', zone: 'tail', obj: g, parent: 'frame', points: pts,
        half: geo.boundingBox.getSize(new THREE.Vector3()).multiplyScalar(0.5), mass: 175, safeSpeed: 2.8, durability: 12,
        fireScale: 0.45, restitution: 0.11, mu: 0.55,
      });
      anim.rudder = g; parts.rudder = part;
    }
  }
  // horizontal stabilisers and elevators
  for (const side of [-1, 1]) {
    const S = side > 0 ? 'R' : 'L';
    {
      const x0 = 0.45, x1 = 6.25, f0 = 0, f1 = 0.70;
      const geo = surfaceLoftGeo(STAB, side, x0, x1, f0, f1, { stations: 5, nChord: 12 });
      const { center, half } = recenterGeometry(geo); const g = groupAt(center); g.add(new THREE.Mesh(geo, mats.white)); reg.root.add(g);
      parts['stab_' + S] = reg.add({
        id: 'stab_' + S, name: 'Стабилизатор', zone: 'tail', obj: g, parent: 'frame',
        points: localPoints(surfaceSamples(STAB, side, x0, x1, f0, f1, { stations: 3, chords: 3 }), center), half, mass: 290, safeSpeed: 3.4, durability: 19, fireScale: 0.6, restitution: 0.07,
      });
    }
    {
      const x0 = 1.45, x1 = 6.2, f0 = 0.72, f1 = 1.0, xm = 3.8;
      const geo = surfaceLoftGeo(STAB, side, x0, x1, f0, f1, { stations: 4, nChord: 10, thicknessScale: 1.05 });
      const cH = STAB.chord(xm);
      const origin = new THREE.Vector3(side * xm, STAB.y(xm) + 0.015, STAB.le(xm) + f0 * cH);
      geo.translate(-origin.x, -origin.y, -origin.z); geo.computeBoundingBox();
      const g = groupAt(origin); g.add(new THREE.Mesh(geo, mats.control)); reg.root.add(g);
      const pts = localPoints(surfaceSamples(STAB, side, x0, x1, f0, f1, { stations: 3, chords: 2, scale: 1.05 }), origin);
      for (const p of boxPointsHalf(geo.boundingBox.getSize(new THREE.Vector3()).multiplyScalar(0.5))) pts.push(p);
      const part = reg.add({
        id: 'elevator_' + S, name: 'Руль высоты', zone: 'tail', obj: g, parent: 'frame', points: pts,
        half: geo.boundingBox.getSize(new THREE.Vector3()).multiplyScalar(0.5), mass: 105, safeSpeed: 2.8, durability: 11,
        fireScale: 0.35, restitution: 0.12, mu: 0.55,
      });
      anim.elevators.push(g); parts[part.id] = part;
    }
  }
  return parts;
}
function finX(cfg, f) { return Math.abs(foilY(f, 1, cfg.thick, cfg.camber, 0.4)); }

/* ================================================================== */
/* Landing gear                                                        */
/* ================================================================== */
function addWheel(reg, mats, parent, id, name, localPos, radius, width, mass, anim) {
  const g = groupAt(localPos);
  const spin = new THREE.Group(); g.add(spin);
  const tube = radius * 0.34;
  const tire = new THREE.Mesh(new THREE.TorusGeometry(radius - tube, tube, 12, 30), mats.tire);
  tire.rotation.y = Math.PI / 2; spin.add(tire);
  // tread grooves (slightly smaller torus bands)
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.52, radius * 0.52, width * 0.78, 22), mats.hub);
  hub.rotation.z = Math.PI / 2; spin.add(hub);
  const hubCap = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.20, radius * 0.24, width * 0.96, 14), mats.brake);
  hubCap.rotation.z = Math.PI / 2; spin.add(hubCap);
  // spokes make rotation visible
  for (let i = 0; i < 6; i++) {
    const sp = new THREE.Mesh(new THREE.BoxGeometry(width * 0.84, radius * 0.07, radius * 0.40), mats.brake);
    sp.rotation.x = (i / 6) * Math.PI;
    spin.add(sp);
  }
  parent.add(g);
  const pts = ringPointsX(radius, -width / 2, 8, 0).concat(ringPointsX(radius, width / 2, 8, Math.PI / 8));
  const part = reg.add({
    id, name, zone: 'gear', obj: g, parent: 'frame', points: pts,
    half: new THREE.Vector3(width / 2, radius, radius), mass, safeSpeed: 7.0, durability: 23,
    fireScale: 0.4, restitution: 0.16, mu: 0.06, isWheel: true,
  });
  part.obj.userData.spin = spin;
  anim.wheels.push({ part, spin, radius });
  return part;
}

function buildGear(reg, mats, anim) {
  const parts = {};
  const makeDoorsAndStrut = (parent, side, cfg) => {
    // cfg: { main:boolean, strutPos, strutHalf, wheelLocal, wheelR, wheelW, wheelXOffset, doorDefs }
    // main leg strut
    {
      const sp = cfg.strutPos;
      const g = groupAt(sp);
      const topH = cfg.main ? 0.62 : 0.50;
      const top = new THREE.Mesh(new THREE.CylinderGeometry(cfg.main ? 0.21 : 0.16, cfg.main ? 0.19 : 0.145, topH, 16), mats.gearPaint);
      top.position.y = cfg.main ? 0.22 : 0.14; g.add(top);
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(cfg.main ? 0.24 : 0.185, cfg.main ? 0.24 : 0.185, 0.12, 16), mats.midMetal);
      collar.position.y = cfg.main ? -0.06 : -0.08; g.add(collar);
      const piston = new THREE.Mesh(new THREE.CylinderGeometry(cfg.main ? 0.105 : 0.082, cfg.main ? 0.105 : 0.082, cfg.main ? 0.80 : 0.66, 16), mats.chrome);
      piston.position.y = cfg.main ? -0.42 : -0.40; g.add(piston);
      const axle = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, cfg.axleLen, 12), mats.gearPaint);
      axle.rotation.z = Math.PI / 2; axle.position.y = cfg.axleY; g.add(axle);
      // torque links
      const l1 = new THREE.Mesh(new THREE.BoxGeometry(cfg.main ? 0.09 : 0.07, cfg.main ? 0.42 : 0.34, 0.07), mats.gearPaint);
      l1.position.set(0, cfg.main ? -0.20 : -0.22, 0.20); l1.rotation.x = 0.62; g.add(l1);
      const l2 = new THREE.Mesh(new THREE.BoxGeometry(cfg.main ? 0.08 : 0.065, cfg.main ? 0.40 : 0.32, 0.065), mats.gearPaint);
      l2.position.set(0, cfg.main ? -0.50 : -0.48, 0.17); l2.rotation.x = -0.66; g.add(l2);
      // hydraulic line
      const hose = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, cfg.main ? 1.0 : 0.9, 6), mats.rubber);
      hose.position.set(cfg.main ? 0.17 : 0.12, -0.30, -0.10); g.add(hose);
      // taxi / landing lamp
      const lamp = new THREE.Mesh(new THREE.CircleGeometry(0.10, 12), mats.landingLight);
      lamp.position.set(0, cfg.main ? 0.02 : -0.02, -0.20); lamp.rotation.y = Math.PI; g.add(lamp);
      parent.add(g);
      const hy = cfg.main ? 0.55 : 0.48, hx = cfg.axleLen * 0.5 + 0.05;
      const pts = [];
      for (const x of [-hx, hx]) for (const y of [-cfg.axleY - 0.07, -cfg.axleY * 0.45, hy]) for (const z of [-0.2, 0.2]) pts.push(new THREE.Vector3(x, y, z));
      const id = (cfg.main ? 'main_strut_' : 'nose_strut_') + (cfg.sideTag || '');
      const part = reg.add({
        id, name: cfg.main ? 'Стойка основного шасси' : 'Стойка носового шасси', zone: 'gear', obj: g, parent: 'frame', points: pts,
        half: new THREE.Vector3(hx, hy + 0.05, 0.24), mass: cfg.main ? 270 : 175, safeSpeed: 6.3, durability: 25,
        fireScale: 0.45, restitution: 0.11, mu: 0.06, isGearStrut: true,
      });
      parts[id] = part;
    }
    // wheels
    for (const w of cfg.wheels) {
      addWheel(reg, mats, parent, w.id, w.name, w.pos, w.radius, w.width, w.mass, anim);
    }
    // doors
    for (const d of cfg.doors) {
      const g = groupAt(d.pos);
      const geo = new RoundedBoxGeometry(d.size.x, d.size.y, d.size.z, 2, 0.055);
      g.add(new THREE.Mesh(geo, mats.doorPanel || mats.white));
      // inner face darker
      const inner = new THREE.Mesh(new THREE.BoxGeometry(d.size.x * 0.93, d.size.y * 0.9, 0.025), mats.belly);
      inner.position.x = -side * d.size.x * 0.51; g.add(inner);
      parent.add(g);
      const pts = boxPoints(d.size.x / 2, d.size.y / 2, d.size.z / 2);
      reg.add({
        id: d.id, name: d.name, zone: 'gear', obj: g, parent: 'frame', points: pts,
        half: d.size.clone().multiplyScalar(0.5), mass: 34, safeSpeed: 3.1, durability: 12,
        fireScale: 0.3, restitution: 0.12, mu: 0.5,
      });
    }
  };

  // main gears
  for (const side of [-1, 1]) {
    const S = side > 0 ? 'R' : 'L';
    const pivot = new THREE.Vector3(side * 3.15, -1.50, 1.45);
    const gg = groupAt(pivot); reg.root.add(gg);
    makeDoorsAndStrut(gg, side, {
      main: true, sideTag: S,
      strutPos: new THREE.Vector3(0, -0.66, 0), axleLen: 1.02, axleY: -0.80,
      wheels: [
        { id: 'main_wheel_outer_' + S, name: 'Колесо основного шасси', pos: new THREE.Vector3(side * 0.39, -1.46, 0), radius: 0.585, width: 0.36, mass: 118 },
        { id: 'main_wheel_inner_' + S, name: 'Колесо основного шасси', pos: new THREE.Vector3(-side * 0.39, -1.46, 0), radius: 0.585, width: 0.36, mass: 118 },
      ],
      doors: [
        { id: 'main_door_outer_' + S, name: 'Створка шасси', pos: new THREE.Vector3(side * 0.68, -0.12, 1.38), size: new THREE.Vector3(0.42, 0.72, 1.26), },
        { id: 'main_door_inner_' + S, name: 'Створка шасси', pos: new THREE.Vector3(-side * 0.52, -0.10, 1.24), size: new THREE.Vector3(0.34, 0.64, 1.05), },
      ],
    });
    // wheels sit outside doors visually, so nudge doors slightly toward the belly
    anim.mainGears.push({ group: gg, side });
  }
  // nose gear
  {
    const pivot = new THREE.Vector3(0, -1.783, -12.55);
    const ng = groupAt(pivot); reg.root.add(ng);
    makeDoorsAndStrut(ng, 1, {
      main: false, sideTag: '',
      strutPos: new THREE.Vector3(0, -0.60, 0), axleLen: 0.76, axleY: -0.72,
      wheels: [
        { id: 'nose_wheel_L', name: 'Колесо носового шасси', pos: new THREE.Vector3(-0.31, -1.32, 0), radius: 0.462, width: 0.25, mass: 58 },
        { id: 'nose_wheel_R', name: 'Колесо носового шасси', pos: new THREE.Vector3(0.31, -1.32, 0), radius: 0.462, width: 0.25, mass: 58 },
      ],
      doors: [
        { id: 'nose_door_L', name: 'Створка носового шасси', pos: new THREE.Vector3(-0.37, -0.16, -0.18), size: new THREE.Vector3(0.26, 0.82, 1.15) },
        { id: 'nose_door_R', name: 'Створка носового шасси', pos: new THREE.Vector3(0.37, -0.16, -0.18), size: new THREE.Vector3(0.26, 0.82, 1.15) },
      ],
    });
    anim.noseGear = ng;
  }
  return parts;
}

/* ================================================================== */
/* Assemble                                                            */
/* ================================================================== */
export function buildA320(mats) {
  const root = new THREE.Group(); root.name = 'A320';
  const reg = makeRegistry(root);
  const anim = { spoilers: [], ailerons: [], elevators: [], fans: [], fanRotors: [], wheels: [], mainGears: [], noseGear: null, rudder: null };
  const fus = buildFuselage(reg, mats);
  anim.beaconBulb = fus._beaconBulb; anim.beaconMat = fus._beaconMat;
  buildWindowsAndDoors(reg, mats, fus);
  buildCockpitGlass(reg, mats);
  buildWings(reg, mats, anim);
  buildEngines(reg, mats, anim);
  buildTail(reg, mats, anim);
  buildGear(reg, mats, anim);
  root.updateMatrixWorld(true);
  let maxR = 0;
  for (const p of reg.parts) maxR = Math.max(maxR, p.radius);
  return {
    root, parts: reg.parts, byId: reg.byId, anim,
    meta: { partCount: reg.parts.length, mass: reg.parts.reduce((a, p) => a + p.mass, 0) },
  };
}

/** Apply animated configuration to the model. Call before physics each step. */
export function poseAircraft(ac, cfg, dt = 0) {
  const a = ac.anim;
  const g = clamp(cfg.gearPos ?? 1, 0, 1);
  const eased = g * g * (3 - 2 * g);
  const retract = 1 - eased;
  // gear is tucked inside the belly/wing fairings once mostly retracted
  const gearVisible = retract < 0.6;
  if (a.noseGear) { a.noseGear.visible = gearVisible; a.noseGear.rotation.x = 1.68 * retract; }
  for (const mg of a.mainGears) { mg.group.visible = gearVisible; mg.group.rotation.z = -mg.side * 1.50 * retract; }
  const sp = clamp(cfg.spoiler ?? 0, 0, 1);
  for (const s of a.spoilers) s.obj.rotation.x = -sp * (0.86 + s.k * 0.05);
  const ail = clamp(cfg.aileron ?? 0, -1, 1);
  for (const al of a.ailerons) al.obj.rotation.x = (al.side > 0 ? -1 : 1) * ail * 0.36;
  const elev = clamp(cfg.elevator ?? 0, -1, 1);
  for (const el of a.elevators) el.rotation.x = -elev * 0.42;
  if (a.rudder) a.rudder.rotation.y = clamp(cfg.rudder ?? 0, -1, 1) * 0.42;
  const fanSpin = cfg.fanSpin ?? null;
  for (let i = 0; i < 2; i++) {
    const rot = a.fanRotors[i];
    if (rot) rot.rotation.z -= (fanSpin ? fanSpin[i] : 0) * dt;
  }
  // wheels rolling
  if (cfg.rollSpeed && g > 0.5) {
    for (const w of a.wheels) {
      if (w.part.attached) w.spin.rotation.x += (cfg.rollSpeed / w.radius) * dt;
    }
  }
  // beacon and strobes
  if (a.beaconMat) {
    const t = cfg.time ?? 0;
    const on = (t % 1.15) < 0.14 || ((t + 0.08) % 1.15) < 0.05;
    a.beaconMat.color.setRGB(on ? 1.0 : 0.13, on ? 0.16 : 0.02, on ? 0.06 : 0.01);
  }
  // on ground spoiler / light state could be extended here
}

export { R as FUSELAGE_RADIUS };
