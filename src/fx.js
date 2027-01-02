import * as THREE from 'three';
import { clamp, lerp, TAU, mulberry32, makeCanvas } from './utils.js';

/* ================================================================== */
/* Soft round particle sprite                                          */
/* ================================================================== */
function makeDotTexture() {
  const S = 64;
  const c = makeCanvas(S, S), g = c.getContext('2d');
  const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  gr.addColorStop(0, 'rgba(255,255,255,1)');
  gr.addColorStop(0.35, 'rgba(255,255,255,0.82)');
  gr.addColorStop(0.7, 'rgba(255,255,255,0.26)');
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(c);
  t.needsUpdate = true;
  return t;
}

const VERT = /* glsl */`
  attribute float aSize;
  attribute float aAlpha;
  attribute vec3 aColor;
  varying vec3 vColor;
  varying float vAlpha;
  uniform float uScale;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    float s = aSize * uScale / max(0.5, -mv.z);
    gl_PointSize = clamp(s, 1.0, 900.0);
    vColor = aColor;
    vAlpha = aAlpha;
  }
`;

const FRAG = /* glsl */`
  uniform sampler2D uMap;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.002) discard;
    vec4 t = texture2D(uMap, gl_PointCoord);
    gl_FragColor = vec4(vColor, t.a * vAlpha);
  }
`;

/* ================================================================== */
/* Particle pool                                                       */
/* ================================================================== */
class ParticlePool {
  constructor(scene, cap, { additive, order }) {
    this.cap = cap;
    this.active = [];
    this.free = [];
    for (let i = 0; i < cap; i++) this.free.push({});
    this.pos = new Float32Array(cap * 3);
    this.col = new Float32Array(cap * 3);
    this.size = new Float32Array(cap);
    this.alpha = new Float32Array(cap);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setDrawRange(0, 0);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: makeDotTexture() }, uScale: { value: 700 } },
      vertexShader: VERT, fragmentShader: FRAG,
      transparent: true, depthWrite: false, depthTest: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = order;
    scene.add(this.points);
    this.geo = geo;
    this.mat = mat;
  }

  spawn(p) {
    let o;
    if (this.active.length >= this.cap) o = this.active.shift();
    else o = this.free.pop();
    Object.assign(o, p);
    o.age = 0;
    this.active.push(o);
    return o;
  }

  update(dt) {
    const arr = this.active;
    let n = 0;
    const pos = this.pos, col = this.col, size = this.size, alpha = this.alpha;
    for (let i = 0; i < arr.length; i++) {
      const p = arr[i];
      p.age += dt;
      if (p.age >= p.life) { this.free.push(p); continue; }
      const t = p.age / p.life;
      // integrate
      if (p.drag) { const k = Math.exp(-p.drag * dt); p.vx *= k; p.vy *= k; p.vz *= k; }
      if (p.accel) { p.vx += p.accel * dt; }
      if (p.buoy) { p.vy += p.buoy * dt * (1 - t * 0.6); }
      if (p.grav) { p.vy -= p.grav * dt; }
      if (p.turb) {
        const tt = p.age * 3.1 + p.seed;
        p.vx += Math.sin(tt * 1.7) * p.turb * dt;
        p.vz += Math.cos(tt * 1.3 + 1.7) * p.turb * dt;
      }
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.ground > -1e8 && p.y < p.ground) { p.y = p.ground; p.vy *= -0.2; p.vx *= 0.8; p.vz *= 0.8; }
      arr[n] = p;
      pos[n * 3] = p.x; pos[n * 3 + 1] = p.y; pos[n * 3 + 2] = p.z;
      const e = 1 - Math.pow(1 - t, 1.7);
      col[n * 3] = lerp(p.r0, p.r1, e); col[n * 3 + 1] = lerp(p.g0, p.g1, e); col[n * 3 + 2] = lerp(p.b0, p.b1, e);
      size[n] = lerp(p.s0, p.s1, Math.sqrt(t));
      let a;
      if (p.fade === 'fire') a = p.a0 * Math.pow(1 - t, 1.35) * clamp(t * 14 + 0.25, 0, 1);
      else a = p.a0 * clamp(t * 9, 0, 1) * Math.pow(1 - t, 1.5);
      alpha[n] = a;
      n++;
    }
    arr.length = n;
    this.geo.setDrawRange(0, n);
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aColor.needsUpdate = true;
    this.geo.attributes.aSize.needsUpdate = true;
    this.geo.attributes.aAlpha.needsUpdate = true;
  }

  clear() {
    for (const p of this.active) this.free.push(p);
    this.active.length = 0;
    this.geo.setDrawRange(0, 0);
  }

  setScale(s) { this.mat.uniforms.uScale.value = s; }
}

/* ================================================================== */
/* FX system: fire, smoke, sparks, explosions, scorch marks            */
/* ================================================================== */
export class FXSystem {
  constructor(scene, world, { low = false } = {}) {
    this.scene = scene;
    this.world = world;
    this.low = low;
    this.fire = new ParticlePool(scene, low ? 520 : 1000, { additive: true, order: 14 });
    this.smoke = new ParticlePool(scene, low ? 520 : 1000, { additive: false, order: 13 });
    this.rng = mulberry32(1337);
    this.time = 0;
    this._acc = new Map();
    // soft additive flash sprite
    this.flashes = [];
    // scorch decals
    const scorchMat = new THREE.MeshBasicMaterial({
      color: 0x0a0908, transparent: true, opacity: 0.6, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
    });
    this.scorchMesh = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 18).rotateX(-Math.PI / 2), scorchMat, 72);
    this.scorchMesh.count = 0;
    this.scorchMesh.frustumCulled = false;
    this.scorchMesh.renderOrder = 3;
    scene.add(this.scorchMesh);
    this.scorchCount = 0;
    this._m4 = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    // debris embers pool (small glowing bits simulated cheaply)
    this.embers = [];
  }

  setProjection(heightPx, fovDeg) {
    const s = heightPx / (2 * Math.tan((fovDeg * Math.PI) / 360));
    this.fire.setScale(s); this.smoke.setScale(s);
  }

  rnd(a = 1, b) { if (b === undefined) { b = a; a = 0; } return a + this.rng() * (b - a); }

  /* ---------- single-shot effects ---------- */
  sparks(x, y, z, nx, ny, nz, count = 14, speed = 14) {
    for (let i = 0; i < count; i++) {
      const a = this.rnd(0, TAU), u = this.rnd(-0.2, 1), r = Math.sqrt(Math.max(0, 1 - u * u));
      const sp = speed * this.rnd(0.3, 1.15);
      this.fire.spawn({
        x: x + nx * 0.2, y: y + ny * 0.2, z: z + nz * 0.2,
        vx: (Math.cos(a) * r + nx) * sp, vy: (u + ny * 0.7 + 0.35) * sp, vz: (Math.sin(a) * r + nz) * sp,
        life: this.rnd(0.25, 0.75), drag: 1.2, grav: 11, fade: 'fire',
        s0: this.rnd(0.16, 0.4), s1: 0.05, a0: 1.0,
        r0: 1.0, g0: 0.86, b0: 0.5, r1: 1.0, g1: 0.28, b1: 0.05, seed: this.rnd(10),
      });
    }
  }

  burst(x, y, z, scale = 1, vel = null) {
    const nFire = Math.round((this.low ? 22 : 38) * Math.min(2.2, scale));
    for (let i = 0; i < nFire; i++) {
      const a = this.rnd(0, TAU), u = this.rnd(-0.25, 1), r = Math.sqrt(Math.max(0, 1 - u * u));
      const sp = this.rnd(2, 13) * Math.pow(scale, 0.7);
      this.fire.spawn({
        x: x + this.rnd(-1, 1) * 0.8 * scale, y: y + this.rnd(-0.2, 1) * 0.7 * scale, z: z + this.rnd(-1, 1) * 0.8 * scale,
        vx: Math.cos(a) * r * sp + (vel ? vel.x * 0.25 : 0), vy: Math.abs(u) * sp * 0.9 + 2 + (vel ? vel.y * 0.2 : 0), vz: Math.sin(a) * r * sp + (vel ? vel.z * 0.25 : 0),
        life: this.rnd(0.45, 1.15), drag: 1.35, buoy: 7, fade: 'fire', turb: 3,
        s0: this.rnd(1.4, 2.6) * scale, s1: this.rnd(3.2, 5.0) * scale, a0: 0.95,
        r0: 1.0, g0: 0.92, b0: 0.62, r1: 1.0, g1: 0.18, b1: 0.02, seed: this.rnd(10),
      });
    }
    const nSmoke = Math.round((this.low ? 12 : 22) * Math.min(2.4, scale));
    for (let i = 0; i < nSmoke; i++) {
      const a = this.rnd(0, TAU), sp = this.rnd(1, 7) * Math.pow(scale, 0.6);
      const grey = this.rnd(0.05, 0.16);
      this.smoke.spawn({
        x: x + this.rnd(-1, 1) * scale, y: y + this.rnd(0, 1.2) * scale, z: z + this.rnd(-1, 1) * scale,
        vx: Math.cos(a) * sp + (vel ? vel.x * 0.15 : 0), vy: this.rnd(2, 6) + (vel ? vel.y * 0.1 : 0), vz: Math.sin(a) * sp + (vel ? vel.z * 0.15 : 0),
        life: this.rnd(2.4, 5.2), drag: 0.75, buoy: 2.6, fade: 'smoke', turb: 2.2,
        s0: this.rnd(2.0, 3.2) * scale, s1: this.rnd(7, 12) * scale, a0: this.rnd(0.35, 0.55),
        r0: grey + 0.06, g0: grey + 0.05, b0: grey + 0.05, r1: 0.2, g1: 0.19, b1: 0.19, seed: this.rnd(10),
      });
    }
    this.sparks(x, y, z, 0, 0.6, 0, Math.round(16 * scale), 22);
    this.flash(x, y, z, 26 * scale);
  }

  flash(x, y, z, size) {
    // reuse a fire particle with huge size & short life
    this.fire.spawn({
      x, y, z, vx: 0, vy: 0, vz: 0, life: 0.28, drag: 0, fade: 'fire',
      s0: size * 0.55, s1: size * 1.25, a0: 0.95,
      r0: 1.0, g0: 0.88, b0: 0.6, r1: 1.0, g1: 0.42, b1: 0.1, seed: 0,
    });
  }

  scorch(x, z, radius) {
    if (this.scorchCount >= 72) return;
    const gy = this.world.heightAt(x, z);
    this._q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.rnd(0, TAU));
    this._m4.compose(new THREE.Vector3(x, gy + 0.07, z), this._q, new THREE.Vector3(radius, 1, radius * this.rnd(0.75, 1.1)));
    this.scorchMesh.setMatrixAt(this.scorchCount++, this._m4);
    this.scorchMesh.count = this.scorchCount;
    this.scorchMesh.instanceMatrix.needsUpdate = true;
  }

  /* ---------- continuous emitters ---------- */
  /** Accumulator helper: returns integer number of spawn events for this call. */
  _take(key, rate, dt) {
    const v = (this._acc.get(key) || 0) + rate * dt;
    const n = Math.floor(v);
    this._acc.set(key, v - n);
    return n;
  }

  /** General burning emitter (attached burning part or burning debris). */
  emitBurn(key, x, y, z, vx, vy, vz, scale, dt, smokeAmt = 1) {
    const fRate = 26 * scale * (this.low ? 0.6 : 1);
    let nf = this._take(key + 'f', fRate, dt);
    while (nf-- > 0) {
      const hot = this.rnd(0.75, 1.15) * scale;
      this.fire.spawn({
        x: x + this.rnd(-0.6, 0.6) * scale, y: y + this.rnd(-0.3, 0.5) * scale, z: z + this.rnd(-0.6, 0.6) * scale,
        vx: vx * 0.55 + this.rnd(-1.6, 1.6), vy: vy * 0.5 + this.rnd(1.5, 4.2), vz: vz * 0.55 + this.rnd(-1.6, 1.6),
        life: this.rnd(0.32, 0.72), drag: 1.1, buoy: 6.5, turb: 2.6, fade: 'fire',
        s0: this.rnd(0.8, 1.5) * hot, s1: this.rnd(1.6, 2.7) * hot, a0: 0.9,
        r0: 1.0, g0: 0.9, b0: 0.58, r1: 1.0, g1: 0.2, b1: 0.02, seed: this.rnd(10),
      });
    }
    let ns = this._take(key + 's', 11 * scale * smokeAmt * (this.low ? 0.55 : 1), dt);
    while (ns-- > 0) {
      const grey = this.rnd(0.06, 0.15);
      this.smoke.spawn({
        x: x + this.rnd(-0.6, 0.6) * scale, y: y + this.rnd(0, 0.8) * scale, z: z + this.rnd(-0.6, 0.6) * scale,
        vx: vx * 0.5 + this.rnd(-1.2, 1.2), vy: vy * 0.45 + this.rnd(2.0, 4.5), vz: vz * 0.5 + this.rnd(-1.2, 1.2),
        life: this.rnd(2.2, 4.6), drag: 0.7, buoy: 2.4, turb: 2.2, fade: 'smoke',
        s0: this.rnd(1.4, 2.3) * scale, s1: this.rnd(5.5, 9) * scale, a0: this.rnd(0.3, 0.5),
        r0: grey + 0.07, g0: grey + 0.06, b0: grey + 0.06, r1: 0.18, g1: 0.17, b1: 0.17, seed: this.rnd(10),
      });
    }
  }

  /** Dark smoke only (damaged but not yet burning parts). */
  emitSmoke(key, x, y, z, vx, vy, vz, scale, dt) {
    let ns = this._take(key, 5.5 * scale, dt);
    while (ns-- > 0) {
      const grey = this.rnd(0.16, 0.3);
      this.smoke.spawn({
        x: x + this.rnd(-0.4, 0.4), y: y + this.rnd(-0.3, 0.3), z: z + this.rnd(-0.4, 0.4),
        vx: vx * 0.6 + this.rnd(-0.8, 0.8), vy: vy * 0.5 + this.rnd(0.8, 2.4), vz: vz * 0.6 + this.rnd(-0.8, 0.8),
        life: this.rnd(1.2, 2.6), drag: 0.9, buoy: 1.3, turb: 1.6, fade: 'smoke',
        s0: this.rnd(0.7, 1.2) * scale, s1: this.rnd(3.0, 5.0) * scale, a0: this.rnd(0.18, 0.32),
        r0: grey + 0.08, g0: grey + 0.07, b0: grey + 0.07, r1: 0.28, g1: 0.27, b1: 0.27, seed: this.rnd(10),
      });
    }
  }

  /** Torn foliage when the aircraft or debris clips a tree. */
  leaves(x, y, z, vx, vz, scale = 1) {
    const n = Math.round((this.low ? 8 : 16) * Math.min(1.6, 0.7 + scale * 0.4));
    for (let i = 0; i < n; i++) {
      const dark = this.rnd(0.6, 1.15);
      this.smoke.spawn({
        x: x + this.rnd(-1, 1) * scale, y: y + this.rnd(-0.5, 1.5) * scale, z: z + this.rnd(-1, 1) * scale,
        vx: vx * 0.35 + this.rnd(-3.5, 3.5), vy: this.rnd(0.5, 4.0), vz: vz * 0.35 + this.rnd(-3.5, 3.5),
        life: this.rnd(0.8, 1.7), drag: 1.7, grav: 4.2, turb: 2.4, fade: 'smoke',
        s0: this.rnd(0.28, 0.55) * scale, s1: this.rnd(0.12, 0.25) * scale, a0: this.rnd(0.55, 0.85),
        r0: 0.20 * dark + this.rnd(0, 0.14), g0: 0.38 * dark + this.rnd(0, 0.14), b0: 0.10 * dark,
        r1: 0.22, g1: 0.23, b1: 0.1, seed: this.rnd(10),
      });
    }
  }

  update(dt) {
    this.time += dt;
    this.fire.update(dt);
    this.smoke.update(dt);
    // drop embers (small glowing dots on the ground)
    for (let i = this.embers.length - 1; i >= 0; i--) {
      const e = this.embers[i]; e.age += dt; if (e.age > e.life) this.embers.splice(i, 1);
    }
  }

  clear() {
    this.fire.clear(); this.smoke.clear();
    this._acc.clear();
    this.scorchCount = 0; this.scorchMesh.count = 0;
    this.embers.length = 0;
  }
}
