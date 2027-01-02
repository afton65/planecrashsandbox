import * as THREE from 'three';
import { clamp } from '../utils.js';

const G = 9.81;
const _q = new THREE.Quaternion();
const _wp = new THREE.Vector3();
const _r = new THREE.Vector3();
const _n = new THREE.Vector3();
const _vp = new THREE.Vector3();
const _rxn = new THREE.Vector3();
const _t = new THREE.Vector3();
const _rxt = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _tn = new THREE.Vector3();
const _c = new THREE.Vector3();
const _out = { pen: 0, nx: 0, ny: 1, nz: 0, col: null };

function integrateQuatWorld(q, wx, wy, wz, dt) {
  const qx = q.x, qy = q.y, qz = q.z, qw = q.w;
  const dx = 0.5 * (wx * qw + wy * qz - wz * qy);
  const dy = 0.5 * (-wx * qz + wy * qw + wz * qx);
  const dz = 0.5 * (wx * qy - wy * qx + wz * qw);
  const dw = 0.5 * (-wx * qx - wy * qy - wz * qz);
  q.set(qx + dx * dt, qy + dy * dt, qz + dz * dt, qw + dw * dt).normalize();
}

export class DebrisSystem {
  constructor(scene, world, fx, { maxBodies = 150, rng = Math.random } = {}) {
    this.scene = scene;
    this.world = world;
    this.fx = fx;
    this.maxBodies = maxBodies;
    this.rng = rng;
    this.bodies = [];
    this.nextId = 1;
    this.impactsThisFrame = 0;
  }

  add({ obj, vel, angVel, points, mass, radius, burning = false, fireScale = 1, flammable = false, restitution = 0.2, mu = 0.6, name = '' }) {
    // obj must already be in world space (scene.attach) or a child of scene
    const r = Math.max(0.35, radius || 0.8);
    const volume = (r * r);
    const m = Math.max(4, mass || 40);
    const body = {
      id: this.nextId++, obj, name, points: points && points.length ? points : null,
      vel: vel ? vel.clone() : new THREE.Vector3(),
      angVel: angVel ? angVel.clone() : new THREE.Vector3(),
      mass: m, invMass: 1 / m, inertia: 0.42 * m * r * r,
      radius: r, colRadius: r * 0.72, half: r,
      restitution, mu, burning, fireScale, flammable,
      age: 0, sleeping: false, sleepTimer: 0, contact: false, exploded: false,
      impactCooldown: 0, emitKey: 'd' + this.nextId, born: 0,
    };
    body.invInertia = 1 / body.inertia;
    this.bodies.push(body);
    if (this.bodies.length > this.maxBodies) this._compact();
    return body;
  }

  _compact() {
    // remove the oldest sleeping (or oldest) bodies
    for (let i = 0; i < this.bodies.length && this.bodies.length > this.maxBodies; i++) {
      const b = this.bodies[i];
      if (b.sleeping) { this._remove(b); i--; }
    }
    while (this.bodies.length > this.maxBodies) this._remove(this.bodies[0]);
  }

  _remove(b) {
    const i = this.bodies.indexOf(b);
    if (i >= 0) this.bodies.splice(i, 1);
    if (b.obj.parent) b.obj.parent.remove(b.obj);
    b.obj.traverse((o) => { if (o.geometry && o.userData.ownGeo !== false) o.geometry.dispose?.(); });
  }

  clear() {
    for (const b of this.bodies) {
      if (b.obj && b.obj.parent) b.obj.parent.remove(b.obj);
      if (b.obj) b.obj.traverse((o) => { if (o.geometry && o.geometry.dispose) o.geometry.dispose(); });
    }
    this.bodies.length = 0;
  }

  get activeCount() { return this.bodies.length; }

  resolveContact(b, cx, cy, cz, nx, ny, nz, pen, eScale = 1) {
    const obj = b.obj;
    _r.set(cx - obj.position.x, cy - obj.position.y, cz - obj.position.z);
    _n.set(nx, ny, nz);
    _vp.copy(b.vel).add(_tmp.copy(b.angVel).cross(_r));
    const vn = _vp.dot(_n);
    b.contact = true;
    if (vn < 0) {
      _rxn.copy(_r).cross(_n);
      const invEff = b.invMass + _rxn.lengthSq() * b.invInertia;
      const e = -vn > 1.6 ? b.restitution * eScale : 0;
      const j = (-(1 + e) * vn) / invEff;
      b.vel.addScaledVector(_n, j * b.invMass);
      b.angVel.addScaledVector(_rxn, j * b.invInertia);
      // friction
      _vp.copy(b.vel).add(_tmp.copy(b.angVel).cross(_r));
      _t.copy(_vp).addScaledVector(_n, -_vp.dot(_n));
      const vt = _t.length();
      if (vt > 0.03) {
        _t.multiplyScalar(1 / vt);
        _rxt.copy(_r).cross(_t);
        const invEffT = b.invMass + _rxt.lengthSq() * b.invInertia;
        let jt = -vt / invEffT;
        const maxF = b.mu * j;
        jt = clamp(jt, -maxF, maxF);
        b.vel.addScaledVector(_t, jt * b.invMass);
        b.angVel.addScaledVector(_rxt, jt * b.invInertia);
      }
      if (-vn > 2.2 && b.impactCooldown <= 0) {
        const imp = -vn;
        b.impactCooldown = 0.18;
        this.impactsThisFrame++;
        this._onImpact(b, cx, cy, cz, nx, ny, nz, imp);
      }
    }
    // positional correction along normal
    obj.position.x += nx * pen * 0.6;
    obj.position.y += ny * pen * 0.6;
    obj.position.z += nz * pen * 0.6;
  }

  _onImpact(b, x, y, z, nx, ny, nz, speed) {
    const fx = this.fx;
    if (!fx) return;
    if (speed > 3.5) {
      fx.sparks(x, y, z, nx, ny, nz, Math.min(26, Math.round(speed * 0.9)), Math.min(26, speed * 0.7));
    }
    if (speed > 6) {
      fx.emitSmoke('imp' + b.id + (Math.floor(b.age * 2) % 7), x, y + 0.3, z, b.vel.x * 0.3, b.vel.y * 0.2, b.vel.z * 0.3, Math.min(2, 0.6 + speed * 0.04), 0.12);
    }
    if ((b.flammable || b.burning) && !b.exploded && speed > 11) {
      b.exploded = true;
      b.burning = true; b.fireScale = Math.max(b.fireScale, 1.25);
      fx.burst(x, y + 0.5, z, 1.25 + Math.min(1.2, speed * 0.025), b.vel);
      fx.scorch(x, z, 3.5 + Math.min(6, speed * 0.25));
      if (this.onExplosion) this.onExplosion(x, y, z, speed);
    } else if (speed > 15) {
      fx.scorch(x, z, 1.5 + Math.min(4, speed * 0.12));
    }
  }

  update(dt) {
    const world = this.world;
    const sw = world.static;
    const fx = this.fx;
    this.impactsThisFrame = 0;
    for (let bi = 0; bi < this.bodies.length; bi++) {
      const b = this.bodies[bi];
      if (b.impactCooldown > 0) b.impactCooldown -= dt;
      b.age += dt;
      const obj = b.obj;

      if (b.burning && fx) {
        fx.emitBurn(b.emitKey, obj.position.x, obj.position.y + b.radius * 0.2, obj.position.z,
          b.vel.x, b.vel.y, b.vel.z, b.fireScale * 0.75, dt, 1.15);
      }

      if (b.sleeping) {
        // burning sleeping wreck may re-ignite visually but stays put
        continue;
      }

      // integrate
      b.vel.y -= G * dt;
      const drag = 0.0009 * b.radius * 60;
      const dk = Math.exp(-0.0014 * dt * (10 + b.vel.lengthSq() * 0.2));
      b.vel.multiplyScalar(dk);
      obj.position.addScaledVector(b.vel, dt);
      integrateQuatWorld(obj.quaternion, b.angVel.x, b.angVel.y, b.angVel.z, dt);
      obj.updateMatrixWorld(true);
      b.contact = false;

      // ---- terrain contacts ----
      const cx = obj.position.x, cz = obj.position.z;
      let tests = b.points;
      if (!tests) {
        tests = _boxPts(b.radius * 0.72);
      }
      let found = 0;
      for (let i = 0; i < tests.length; i++) {
        _wp.copy(tests[i]).applyMatrix4(obj.matrixWorld);
        const h = world.heightAt(_wp.x, _wp.z);
        const pen = h - _wp.y;
        if (pen > 0) {
          world.normalAt(_wp.x, _wp.z, _tn);
          this.resolveContact(b, _wp.x, Math.min(_wp.y, h), _wp.z, _tn.x, _tn.y, _tn.z, pen, 1);
          if (++found >= 3) break;
        }
      }

      // ---- static structures ----
      const cr = b.colRadius;
      _c.copy(obj.position);
      const hit = sw.sphere(_c.x, _c.y, _c.z, cr, _out);
      if (hit) {
        const nx = _out.nx, ny = _out.ny, nz = _out.nz;
        const px = _c.x - nx * (cr - Math.min(_out.pen, cr) * 0.5);
        const py = _c.y - ny * (cr - Math.min(_out.pen, cr) * 0.5);
        const pz = _c.z - nz * (cr - Math.min(_out.pen, cr) * 0.5);
        this.resolveContact(b, px, py, pz, nx, ny, nz, _out.pen, 0.8);
        // extra damping against structures
        b.vel.multiplyScalar(0.985);
      }

      // ---- trees: debris knocked into trunks/canopies fells them too ----
      if (world.treeHitSphere) {
        const tr = world.treeHitSphere(obj.position.x, obj.position.y, obj.position.z, cr);
        if (tr) {
          world.knockTree(tr, b.vel.x + (obj.position.x - tr.x) * 0.4, b.vel.z + (obj.position.z - tr.z) * 0.4);
          if (fx && fx.leaves) fx.leaves(obj.position.x, obj.position.y, obj.position.z, b.vel.x, b.vel.z, tr.scale || 1);
          b.vel.x *= 0.86; b.vel.z *= 0.86;
        }
      }

      // ---- sleep management ----
      const speed2 = b.vel.lengthSq(), spin2 = b.angVel.lengthSq();
      if (b.contact && speed2 < 0.22 && spin2 < 0.35) {
        b.sleepTimer += dt;
        if (b.sleepTimer > 0.7) {
          b.sleeping = true;
          b.vel.set(0, 0, 0); b.angVel.set(0, 0, 0);
        }
      } else {
        b.sleepTimer = 0;
        // angular & linear damping while resting-ish
        if (b.contact) {
          b.angVel.multiplyScalar(Math.exp(-2.2 * dt));
          const h = Math.exp(-0.9 * dt); b.vel.x *= h; b.vel.z *= h;
        } else {
          b.angVel.multiplyScalar(Math.exp(-0.12 * dt));
        }
      }
      // out-of-world cleanup
      if (obj.position.y < -200 || Math.abs(obj.position.x) > 7500 || Math.abs(obj.position.z) > 7500) {
        b.vel.set(0, 0, 0); b.angVel.set(0, 0, 0); b.sleeping = true; b.contact = true;
      }
    }

    // ---- debris vs debris (sphere approximation) ----
    const bs = this.bodies;
    for (let i = 0; i < bs.length; i++) {
      const a = bs[i];
      if (a.sleeping && !a.contact) continue;
      for (let j = i + 1; j < bs.length; j++) {
        const c = bs[j];
        if (a.sleeping && c.sleeping) continue;
        const dx = c.obj.position.x - a.obj.position.x;
        const dy = c.obj.position.y - a.obj.position.y;
        const dz = c.obj.position.z - a.obj.position.z;
        const rr = a.colRadius + c.colRadius;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= rr * rr || d2 < 1e-6) continue;
        const d = Math.sqrt(d2);
        const nx = dx / d, ny = dy / d, nz = dz / d;
        const pen = rr - d;
        const tm = a.invMass + c.invMass;
        a.obj.position.x -= nx * pen * (a.invMass / tm) * 0.6;
        a.obj.position.y -= ny * pen * (a.invMass / tm) * 0.6;
        a.obj.position.z -= nz * pen * (a.invMass / tm) * 0.6;
        c.obj.position.x += nx * pen * (c.invMass / tm) * 0.6;
        c.obj.position.y += ny * pen * (c.invMass / tm) * 0.6;
        c.obj.position.z += nz * pen * (c.invMass / tm) * 0.6;
        const rvx = c.vel.x - a.vel.x, rvy = c.vel.y - a.vel.y, rvz = c.vel.z - a.vel.z;
        const vn = rvx * nx + rvy * ny + rvz * nz;
        if (vn < 0) {
          const jimp = (-(1.25) * vn) / tm;
          a.vel.x -= nx * jimp * a.invMass; a.vel.y -= ny * jimp * a.invMass; a.vel.z -= nz * jimp * a.invMass;
          c.vel.x += nx * jimp * c.invMass; c.vel.y += ny * jimp * c.invMass; c.vel.z += nz * jimp * c.invMass;
          if (-vn > 1.5) {
            a.sleeping = false; c.sleeping = false; a.sleepTimer = 0; c.sleepTimer = 0;
            a.angVel.x += (this.rng() - 0.5) * -vn * 0.3; a.angVel.y += (this.rng() - 0.5) * -vn * 0.3;
            c.angVel.x += (this.rng() - 0.5) * -vn * 0.3; c.angVel.z += (this.rng() - 0.5) * -vn * 0.3;
          }
        }
      }
    }
  }
}

let _boxCache = null;
function _boxPts(h) {
  if (!_boxCache) _boxCache = [];
  const out = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    let p = _boxCache.find((q) => q.x === sx * h && q.y === sy * h && q.z === sz * h);
    if (!p) { p = new THREE.Vector3(sx * h, sy * h, sz * h); _boxCache.push(p); }
    out.push(p);
  }
  return out;
}
