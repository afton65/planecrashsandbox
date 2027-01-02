import * as THREE from 'three';
import { clamp, lerp, damp, smoothstep } from '../utils.js';
import { poseAircraft } from '../aircraft/a320.js';
import { buildShards, isStructuralPart } from '../aircraft/shatter.js';

/** Gentle expo curve: fine near the centre, full authority at the stops. */
function expo(v) {
  const m = Math.abs(v);
  return Math.sign(v) * (0.55 * m + 0.45 * m * m);
}

const G = 9.81;
const SW = 122.6;      // wing area m^2
const MAC = 4.2;       // mean aerodynamic chord m
const SPAN = 35.8;     // wing span m
const CRUISE_MASS = 46000;
const MAX_THRUST = 2 * 116000;
const AIR_DENSITY = 1.225;

const _q = new THREE.Quaternion();
const _qInv = new THREE.Quaternion();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _v5 = new THREE.Vector3();
const _fBody = new THREE.Vector3();
const _fGround = new THREE.Vector3();
const _mGround = new THREE.Vector3();
const _mBody = new THREE.Vector3();
const _omegaW = new THREE.Vector3();
const _r = new THREE.Vector3();
const _wp = new THREE.Vector3();
const _n = new THREE.Vector3();
const _tn = new THREE.Vector3();
const _m4 = new THREE.Matrix4();
const _out = { pen: 0, nx: 0, ny: 1, nz: 0, col: null };

const SEG_FRAC = { inner: 0.36, mid: 0.27, outer: 0.23, tip: 0.14 };

export function partLocalBottom(part) {
  return _v1.set(0, -(part.half ? part.half.y : 0.5), 0);
}

export class AircraftSim {
  constructor({ model, scene, world, fx, debris, audio, onEvent, rng = Math.random }) {
    this.model = model;
    this.root = model.root;
    this.parts = model.parts;
    this.byId = model.byId;
    this.anim = model.anim;
    this.scene = scene;
    this.world = world;
    this.fx = fx;
    this.debris = debris;
    this.audio = audio;
    this.onEvent = onEvent || (() => {});
    this.rng = rng;
    scene.add(this.root);

    // ---- mass properties ----
    let sumMass = 0;
    for (const p of this.parts) sumMass += p.mass;
    this.partMassTotal = sumMass;
    this.massScale = CRUISE_MASS / sumMass;
    this.initialMass = CRUISE_MASS;
    this.mass = CRUISE_MASS;
    this.inertia = { x: 3.0e6, y: 4.3e6, z: 1.5e6 };

    // ---- state ----
    this.pos = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.vel = new THREE.Vector3();
    this.omega = new THREE.Vector3(); // body frame (x pitch-up, y yaw-left, z roll-left)
    this.time = 0;
    this.alive = true;
    this.destroyed = false;
    this.destroyedTime = -1;
    this.shake = 0;
    this.flightTime = 0;
    this.airborne = false;
    this.grounded = false;
    this.groundContacts = 0;
    this.maxG = 1;
    this.maxImpact = 0;
    this.partsDetached = 0;
    this.treesHit = 0;
    this.initialParts = this.parts.length;
    this.everAirborne = false;
    this.crashedAt = null;

    // controls & configuration
    this.throttleTarget = 0;
    this.throttlePos = 0;
    this.gearDown = true;
    this.gearPos = 1;
    this.flapPos = 0;
    this.ctrl = { pitch: 0, roll: 0, yaw: 0, brake: 0 };
    this.pitchS = 0; this.rollS = 0; this.yawS = 0; this.brakeS = 0;
    this.stickPos = { aileron: 0, elevator: 0, rudder: 0, spoiler: 0 };

    // aero
    this.aero = { areaL: 1, areaR: 1, flapL: 1, flapR: 1, ailL: 1, ailR: 1, elev: 1, rud: 1, thL: 1, thR: 1, stab: 1 };
    this.burningParts = [];
    this.smokingParts = [];
    this.telemetry = {
      speedMs: 0, kmh: 0, kt: 0, altM: 0, altFt: 0, agl: 0, vs: 0, hdg: 0, pitch: 0, roll: 0,
      throttle: 0, gearPos: 1, gearDown: true, brake: 0, gForce: 1, aoa: 0, stall: false,
      gpws: false, overspeed: false, damage: 0, partsLost: 0, burning: 0, massFrac: 1, time: 0,
      onRunway: false, alive: true, destroyed: false, alpha: 0, mach: 0, engineL: 1, engineR: 1,
    };
    this._neighborTimer = 0;
    this._smokeTimer = 0;
    this._spreadTimer = 0;
  }

  /* ------------------------------------------------------------------ */
  reset(start) {
    this.pos.copy(start.pos);
    this.quat.setFromEuler(new THREE.Euler(start.pitch || 0, start.yaw || 0, start.roll || 0, 'YXZ'));
    this.vel.set(0, 0, -start.speed).applyQuaternion(this.quat);
    this.omega.set(0, 0, 0);
    this.time = 0; this.flightTime = 0;
    this.alive = true; this.destroyed = false; this.destroyedTime = -1;
    this.throttleTarget = start.throttle ?? 0;
    this.throttlePos = start.throttle ?? 0;
    this.gearDown = start.gearDown ?? true;
    this.gearPos = this.gearDown ? 1 : 0;
    this.flapPos = this.gearDown ? 1 : 0;
    this.ctrl.pitch = 0; this.ctrl.roll = 0; this.ctrl.yaw = 0; this.ctrl.brake = 0;
    this.pitchS = 0; this.rollS = 0; this.yawS = 0; this.brakeS = 0;
    this.airborne = false; this.grounded = false; this.everAirborne = false;
    this.maxG = 1; this.maxImpact = 0; this.partsDetached = 0; this.treesHit = 0;
    this.crashedAt = null;
    this.burningParts.length = 0; this.smokingParts.length = 0;
    this.aero = { areaL: 1, areaR: 1, flapL: 1, flapR: 1, ailL: 1, ailR: 1, elev: 1, rud: 1, thL: 1, thR: 1, stab: 1 };
    for (const p of this.parts) { p.damage = 0; p.attached = true; p.burning = false; p.lastImpact = -99; }
    this.syncRoot(0);
    this.updateTelemetry(0, 0, 0, 0);
  }

  /* ------------------------------------------------------------------ */
  setControls(c) {
    if (c.pitch !== undefined) this.ctrl.pitch = c.pitch;
    if (c.roll !== undefined) this.ctrl.roll = c.roll;
    if (c.yaw !== undefined) this.ctrl.yaw = c.yaw;
    if (c.brake !== undefined) this.ctrl.brake = c.brake;
  }
  setThrottle(t) { this.throttleTarget = clamp(t, 0, 1); }
  toggleGear() {
    if (this.gearPos > 0.02 && this.gearPos < 0.98) return this.gearDown; // already in transit
    this.gearDown = !this.gearDown;
    this.onEvent('gear', { down: this.gearDown });
    return this.gearDown;
  }

  recomputeAero() {
    const has = (id) => { const p = this.byId.get(id); return p ? p.attached : false; };
    const a = this.aero;
    a.areaL = 0; a.areaR = 0;
    for (const [seg, f] of Object.entries(SEG_FRAC)) {
      if (has('wing_' + seg + '_L')) a.areaL += f;
      if (has('wing_' + seg + '_R')) a.areaR += f;
    }
    // small losses for missing high-lift devices / tip
    if (!has('sharklet_L')) a.areaL *= 0.985;
    if (!has('sharklet_R')) a.areaR *= 0.985;
    if (!has('slat_inner_L') && !has('slat_outer_L')) a.areaL *= 0.96;
    if (!has('slat_inner_R') && !has('slat_outer_R')) a.areaR *= 0.96;
    a.flapL = ((has('flap_inner_L') ? 1 : 0) + (has('flap_outer_L') ? 1 : 0)) / 2;
    a.flapR = ((has('flap_inner_R') ? 1 : 0) + (has('flap_outer_R') ? 1 : 0)) / 2;
    a.ailL = has('aileron_L') ? 1 : 0;
    a.ailR = has('aileron_R') ? 1 : 0;
    a.elev = ((has('elevator_L') ? 1 : 0) + (has('elevator_R') ? 1 : 0)) / 2;
    a.rud = has('rudder') ? 1 : 0.15;
    a.stab = ((has('stab_L') ? 1 : 0) + (has('stab_R') ? 1 : 0)) / 2;
    const engineAlive = (S) => (has('fan_cowl_' + S) && has('fan_rotor_' + S) && has('core_cowl_' + S) && !!(has('pylon_' + S) || has('wing_inner_' + S))) ? 1 : 0;
    a.thL = engineAlive('L'); a.thR = engineAlive('R');
    const pL = this.byId.get('fan_cowl_L'), pR = this.byId.get('fan_cowl_R');
    if (pL && pL.attached && pL.burning) a.thL *= 0.12;
    if (pR && pR.attached && pR.burning) a.thR *= 0.12;
    // burning list + smoke list
    this.burningParts.length = 0; this.smokingParts.length = 0;
    for (const p of this.parts) {
      if (!p.attached) continue;
      if (p.burning) this.burningParts.push(p);
      else if (p.damage > 38) this.smokingParts.push(p);
    }
    this.massFrac = this.mass / this.initialMass;
    const f = clamp(this.massFrac, 0.3, 1);
    this.inertia.x = 3.0e6 * f; this.inertia.y = 4.3e6 * f; this.inertia.z = 1.5e6 * f;
  }

  syncRoot(dt) {
    const c = this.stickPos;
    const rollS = this.rollS, pitchS = this.pitchS, yawS = this.yawS;
    c.aileron = rollS;
    c.elevator = pitchS;
    c.rudder = yawS;
    const brake = this.brakeS;
    c.spoiler = clamp(Math.max(brake * (this.grounded ? 1 : 1), (this.grounded && Math.abs(this.vel.length() - 0) > 1 && brake > 0.05) ? 0.8 : 0), 0, 1);
    this.root.position.copy(this.pos);
    this.root.quaternion.copy(this.quat);
    const thr = this.throttlePos;
    poseAircraft(this.model, {
      gearPos: this.gearPos,
      spoiler: c.spoiler,
      aileron: c.aileron,
      elevator: c.elevator,
      rudder: c.rudder,
      fanSpin: [thr * 46 * (this.aero.thL > 0.2 ? 1 : 0.2), thr * 46 * (this.aero.thR > 0.2 ? 1 : 0.2)],
      rollSpeed: this.grounded ? this.vel.length() : 0,
      time: this.time,
    }, dt);
    this.root.updateMatrixWorld(true);
  }

  /* ------------------------------------------------------------------ */
  /* Main physics step (dt <= ~1/50 s)                                   */
  /* ------------------------------------------------------------------ */
  step(dt) {
    if (!this.alive) { this.time += dt; return; }
    this.time += dt;
    this.flightTime += dt;

    // ---- smooth pilot inputs ----
    this.pitchS = damp(this.pitchS, this.ctrl.pitch, 6, dt);
    this.rollS = damp(this.rollS, this.ctrl.roll, 7, dt);
    this.yawS = damp(this.yawS, this.ctrl.yaw, 6, dt);
    this.brakeS = damp(this.brakeS, this.ctrl.brake, 10, dt);
    if (this.ctrl.pitch === 0) this.pitchS = damp(this.pitchS, 0, 3.6, dt);
    if (this.ctrl.roll === 0) this.rollS = damp(this.rollS, 0, 4.2, dt);
    if (this.ctrl.yaw === 0) this.yawS = damp(this.yawS, 0, 5, dt);

    // ---- throttle spool & configuration ----
    const tgt = this.throttleTarget;
    const spool = tgt > this.throttlePos ? 0.55 : 0.9;
    if (this.throttlePos < tgt) this.throttlePos = Math.min(tgt, this.throttlePos + spool * dt);
    else this.throttlePos = Math.max(tgt, this.throttlePos - spool * dt);
    const gearTarget = this.gearDown ? 1 : 0;
    this.gearPos += clamp(gearTarget - this.gearPos, -0.26 * dt, 0.26 * dt);
    this.flapPos = damp(this.flapPos, this.gearDown ? 1 : 0, 1.1, dt);

    // ---- pose current transform ----
    this.syncRoot(dt);

    // ---- atmosphere / airflow ----
    const rho = AIR_DENSITY * Math.exp(-Math.max(0, this.pos.y - this.world.H0) / 9200);
    const rhoRatio = rho / AIR_DENSITY;
    _q.copy(this.quat); _qInv.copy(_q).invert();
    const vB = _v1.copy(this.vel).applyQuaternion(_qInv); // body-frame velocity
    const V = this.vel.length();
    const u = -vB.z;
    const Vf = Math.max(0.5, Math.sqrt(Math.max(0.01, vB.x * vB.x + vB.y * vB.y + vB.z * vB.z)));
    const alpha = u > 0.5 ? Math.atan2(-vB.y, Math.max(0.5, u)) : 0;
    const beta = V > 1.5 ? Math.asin(clamp(vB.x / Vf, -1, 1)) : 0;
    this.alphaNow = alpha;
    const qbar = 0.5 * rho * V * V;
    const qS = qbar * SW;
    const a = this.aero;

    const flapAvg = (a.flapL + a.flapR) * 0.5;
    const flapEff = clamp(this.flapPos, 0, 1) * flapAvg;
    const areaAvg = (a.areaL + a.areaR) * 0.5;

    // lift coefficient with flaps and stall
    const crit = 0.225 + 0.05 * flapEff;
    const CL0 = 0.17 + 0.52 * flapEff;
    const CLalpha = 4.85;
    const aAbs = Math.abs(alpha);
    const CLslope = CL0 + CLalpha * alpha;
    const CLpeak = CL0 + CLalpha * crit;
    let stallT = 0;
    let CL_unit = CLslope;
    if (aAbs > crit) {
      stallT = smoothstep(0, 0.15, aAbs - crit);
      CL_unit = lerp(CLslope, Math.sign(alpha || 1) * CLpeak * 0.62, stallT);
    }
    if (u < 0.5) { CL_unit *= 0.2; }
    const CL = CL_unit * areaAvg;
    const CD = 0.023 + 0.023 * this.gearPos + 0.052 * flapEff + 0.042 * CL * CL
      + stallT * 0.16 + 0.05 * this.brakeS * (this.grounded ? 0.3 : 1) + (this.gearPos > 0.05 ? 0 : 0)
      + Math.abs(beta) * 0.08;
    const CY = -1.25 * beta * areaAvg;

    // forces in body axes
    _fBody.set(0, 0, 0);
    // thrust
    const thrustMax = MAX_THRUST * Math.pow(rhoRatio, 0.72);
    const thrust = thrustMax * this.throttlePos * (0.5 + 0.5 * rhoRatio);
    const tL = thrust * 0.5 * a.thL, tR = thrust * 0.5 * a.thR;
    const thrustTotal = tL + tR;
    _fBody.z -= thrustTotal;

    if (V > 0.8) {
      const vhx = vB.x / Vf, vhy = vB.y / Vf, vhz = vB.z / Vf;
      // lift direction = bodyX × vhat = (0, -vhz, vhy)
      const lx = 0, ly = -vhz, lz = vhy;
      const L = qS * CL;
      const D = qS * CD;
      const Y = qS * CY;
      _fBody.x += Y - vhx * D + lx * L;
      _fBody.y += -vhy * D + ly * L;
      _fBody.z += -vhz * D + lz * L;
    }

    // moments in body axes
    const iX = this.inertia.x, iY = this.inertia.y, iZ = this.inertia.z;
    const wx = this.omega.x, wy = this.omega.y, wz = this.omega.z;
    const qnP = (wx * MAC) / (2 * Math.max(12, Vf));
    const qnY = (wy * SPAN) / (2 * Math.max(12, Vf));
    const qnR = (wz * SPAN) / (2 * Math.max(12, Vf));
    const ailAvg = (a.ailL + a.ailR) * 0.5;
    const elevCtl = this.pitchS * (0.25 + 0.75 * a.elev) * (0.35 + 0.65 * a.stab);
    const rollCtl = this.rollS * ailAvg;
    const yawCtl = this.yawS * a.rud;
    // trim with flaps: add nose-up pitching moment when flaps extended
    const Cm0 = 0.073 + 0.028 * flapEff;
    const trimLoss = 1 - 0.6 * (1 - a.stab);
    let Cm = Cm0 * trimLoss - 1.02 * alpha * (0.3 + 0.7 * a.stab) + 0.55 * elevCtl - 11.5 * qnP;
    if (stallT > 0) Cm -= 0.3 * stallT * Math.sign(alpha || 1);
    let Mx = qS * MAC * Cm;

    let Cl = -0.115 * rollCtl + 0.05 * beta * areaAvg - 0.5 * qnR;
    // per-side aileron asymmetry if only one aileron remains: roll still works weaker
    let Mz = qS * SPAN * Cl;
    // asymmetric lift from lost wing area (right wing lift - left wing lift)
    if (this.airborne) Mz += qS * (CL_unit) * 8.2 * 0.35 * (a.areaR - a.areaL);

    let Cn = -0.095 * beta * areaAvg - 0.11 * yawCtl - 0.13 * qnY;
    let My = qS * SPAN * Cn;
    // asymmetric thrust yaw
    My += 5.9 * (tR - tL);
    // roll from asymmetric thrust (engine out)
    Mz += 5.9 * (tR - tL) * 0.0; // engines on wing: yaw dominant, roll handled via dihedral

    // ---- Airbus-style flight control augmentation ----
    // Rate-command / attitude-hold assists that make the aircraft smooth and
    // forgiving on touch and keyboard: gentle expo near centre, damped pitch
    // rate hold, wings-level roll assist and turn coordination. Authority
    // degrades realistically if the control surfaces were torn away.
    if (this.alive && !this.grounded && V > 6) {
      const pitchAuth = clamp(0.2 + 0.8 * a.elev * a.stab, 0.2, 1);
      const rollAuth = clamp(0.2 + 0.8 * ailAvg, 0.2, 1);
      const yawAuth = clamp(0.25 + 0.75 * a.rud, 0.25, 1);

      // pitch: stick commands a smooth pitch rate, hands-off holds attitude
      const wxT = expo(this.pitchS) * 0.48;
      Mx += iX * 2.9 * pitchAuth * (wxT - wx);

      // roll: stick commands roll rate; hands-off gently wings-level
      const rw = _v4.set(1, 0, 0).applyQuaternion(this.quat);
      const bank = Math.asin(clamp(-rw.y, -1, 1));
      let wzT = -expo(this.rollS) * 0.92;
      const levelW = clamp(1 - Math.abs(this.rollS) / 0.12, 0, 1);
      wzT += -bank * 0.85 * levelW;
      Mz += iZ * 3.9 * rollAuth * (wzT - wz);

      // yaw: rudder + gentle turn coordination from bank angle
      let wyT = -expo(this.yawS) * 0.32;
      const coord = -clamp((G * Math.tan(clamp(bank, -1.2, 1.2))) / Math.max(24, V), -0.45, 0.45);
      wyT += coord * 0.85;
      My += iY * 2.4 * yawAuth * (wyT - wy);
    }

    // ground forces (world frame)
    _fGround.set(0, 0, 0);
    _mGround.set(0, 0, 0);
    this.groundContacts = 0;
    _omegaW.copy(this.omega).applyQuaternion(_q);
    const wasGrounded = this.grounded;
    const gearUsable = this.gearPos > 0.9;
    let noseSteer = 0;
    let onRunwayContact = false;
    if (gearUsable) {
      for (const part of this.parts) {
        if (!part.isWheel || !part.attached) continue;
        _wp.set(0, -part.half.y, 0).applyMatrix4(part.obj.matrixWorld);
        const gy = this.world.heightAt(_wp.x, _wp.z);
        const pen = gy - _wp.y;
        if (pen > -0.02) {
          this.world.normalAt(_wp.x, _wp.z, _n);
          // make sure contact normal is upward-ish
          if (_n.y < 0.5) _n.set(0, 1, 0);
          _r.copy(_wp).sub(this.pos);
          const vP = _v2.copy(this.vel).add(_v3.copy(_omegaW).cross(_r));
          const vn = vP.dot(_n);
          const isMain = part.id.startsWith('main');
          const k = isMain ? 760000 : 390000;
          const cD = isMain ? 150000 : 80000;
          let Fn = 0;
          if (pen > 0) {
            Fn = k * Math.min(pen, 1.2) - cD * Math.min(0, vn) + (pen > 0.05 ? k * 0.4 * Math.min(0, -vn) * 0.0 : 0);
            Fn = clamp(Fn, 0, 6.5e5);
            this.groundContacts++;
            if (Math.abs(_wp.x) < 26 && _wp.z > -1500 && _wp.z < 1500) onRunwayContact = true;
            // wheel axes
            const e = part.obj.matrixWorld.elements;
            // rolling direction = local Z projected onto ground plane
            _v4.set(e[8], 0, e[10]);
            if (_v4.lengthSq() < 1e-4) _v4.set(0, 0, 1);
            _v4.addScaledVector(_n, -_v4.dot(_n));
            if (_v4.lengthSq() < 1e-4) _v4.set(0, 0, 1);
            _v4.normalize();
            // lateral = n × rollDir
            _v5.crossVectors(_n, _v4).normalize();
            const vRoll = vP.dot(_v4);
            const vLat = vP.dot(_v5);
            // lateral grip
            const fLat = clamp(-vLat * 95000, -0.82 * Fn, 0.82 * Fn);
            // longitudinal: rolling resistance + brakes
            const muLong = 0.014 + this.brakeS * 0.66;
            let fLong = clamp(-vRoll * 42000, -muLong * Fn, muLong * Fn);
            _v3.copy(_n).multiplyScalar(Fn).addScaledVector(_v4, fLong).addScaledVector(_v5, fLat);
            _fGround.add(_v3);
            _mGround.add(_v2.copy(_r).cross(_v3));
            if (!isMain && vRoll > -0.5) noseSteer = 1;
            // heavy braking / touch down heating smoke
            if (this.brakeS > 0.5 && Math.abs(vRoll) > 6 && Math.random() < 0.25) {
              this.fx.emitSmoke('tire' + part.id, _wp.x, gy + 0.2, _wp.z, 0, 0.6, 0, 0.5, dt * 2.4);
            }
          }
        }
      }
      // nosewheel steering
      if (noseSteer > 0 && V > 0.3) {
        _mGround.y += -this.yawS * 1.15e6 * clamp(V / 9, 0, 1) * (1 - clamp((V - 35) / 45, 0, 0.75));
      }
    }
    this.grounded = this.groundContacts > 0;
    if (this.grounded) { this.airborne = false; if (!wasGrounded) this.onEvent('touchdown', { vs: this.vel.y, pos: this.pos }); }
    else if (this.pos.y - this.world.heightAt(this.pos.x, this.pos.z) > 2.5) {
      if (!this.airborne && this.time > 0.5) this.onEvent('liftoff', { pos: this.pos });
      this.airborne = true; this.everAirborne = true;
    }

    // ---- integrate linear ----
    // specific force along body up (aero + thrust + ground reaction, for G display)
    const specUp = _fBody.y + _v2.copy(_fGround).applyQuaternion(_qInv).y;
    _v1.copy(_fBody).applyQuaternion(_q); // aero + thrust in world
    _v1.y -= this.mass * G;
    _v1.add(_fGround);
    this.vel.addScaledVector(_v1, dt / this.mass);
    // light aerodynamic damping of vertical bobbing? none
    this.pos.addScaledVector(this.vel, dt);

    // ---- integrate angular ----
    // gyroscopic coupling (small) + ground moments
    _mBody.copy(_mGround).applyQuaternion(_qInv);
    const gx = ((iY - iZ) * wy * wz) / iX;
    const gy2 = ((iZ - iX) * wz * wx) / iY;
    const gz = ((iX - iY) * wx * wy) / iZ;
    this.omega.x += ((Mx + _mBody.x) / iX - gx) * dt;
    this.omega.y += ((My + _mBody.y) / iY - gy2) * dt;
    this.omega.z += ((Mz + _mBody.z) / iZ - gz) * dt;
    // gentle angular damping when grounded to prevent jitter
    if (this.grounded) this.omega.multiplyScalar(Math.exp(-2.2 * dt));
    else this.omega.multiplyScalar(Math.exp(-0.04 * dt));

    // integrate quaternion: q' = q ⊗ exp(omega*dt/2)
    const qx = this.quat.x, qy = this.quat.y, qz = this.quat.z, qw = this.quat.w;
    const hx = this.omega.x * 0.5 * dt, hy = this.omega.y * 0.5 * dt, hz = this.omega.z * 0.5 * dt;
    const dx = hx * qw + hy * qz - hz * qy;
    const dy = -hx * qz + hy * qw + hz * qx;
    const dz = hx * qy - hy * qx + hz * qw;
    const dw = -hx * qx - hy * qy - hz * qz;
    this.quat.set(qx + dx, qy + dy, qz + dz, qw + dw).normalize();

    // G-load
    const gLoad = Math.abs(specUp) / (this.mass * G);
    this.maxG = Math.max(this.maxG, gLoad);
    this.telemetry.gForce = gLoad;

    // ---- sync transform, then collision / impact testing ----
    this.root.position.copy(this.pos);
    this.root.quaternion.copy(this.quat);
    this.root.updateMatrixWorld(true);

    this.detectImpacts(dt);
    this.updateFires(dt);

    // destroyed check
    if (!this.destroyed) {
      const cockpit = this.byId.get('cockpit_shell');
      if ((cockpit && !cockpit.attached) || this.massFrac < 0.52) {
        this.beginBreakup();
      }
    }
    this.updateTelemetry(dt, alpha, beta, V);
  }

  /* ------------------------------------------------------------------ */
  detectImpacts(dt) {
    const world = this.world, sw = world.static;
    _omegaW.copy(this.omega).applyQuaternion(this.quat);
    const hits = [];
    // Broad-phase: only trees close to the airframe can be struck this step.
    const nearTrees = world.treesNear ? world.treesNear(this.pos.x, this.pos.z, 30) : [];
    let globalPen = 0, gpx = 0, gpy = 0, gpz = 0, gnx = 0, gny = 1, gnz = 0;
    const t = this.time;
    for (let pi = 0; pi < this.parts.length; pi++) {
      const part = this.parts[pi];
      if (!part.attached) continue;
      if (part.isWheel && this.gearPos > 0.9) continue; // handled by suspension
      if (part.zone === 'gear' && this.gearPos < 0.15) continue; // stowed inside the airframe
      const wm = part.obj.matrixWorld;
      const pts = part.points;
      let bestSpeed = 0, bnx = 0, bny = 1, bnz = 0, bx = 0, by = 0, bz = 0;
      let partPen = 0, pnx = 0, pny = 1, pnz = 0, ppx = 0, ppy = 0, ppz = 0;
      for (let k = 0; k < pts.length; k++) {
        _wp.copy(pts[k]).applyMatrix4(wm);
        // ---- trees: the aircraft mows them down ----
        if (nearTrees.length) {
          for (let ti = 0; ti < nearTrees.length; ti++) {
            const tr = nearTrees[ti];
            if (tr.down) continue;
            const tdx = _wp.x - tr.x, tdz = _wp.z - tr.z;
            if (tdx * tdx + tdz * tdz < tr.collR * tr.collR && _wp.y > tr.baseY - 0.3 && _wp.y < tr.baseY + tr.height) {
              if (world.knockTree(tr, this.vel.x, this.vel.z)) {
                _r.copy(_wp).sub(this.pos);
                const vP = _v3.copy(this.vel).add(_v4.copy(_omegaW).cross(_r));
                const sp = Math.min(11, 2 + vP.length() * 0.16);
                const dd = Math.hypot(tdx, tdz) || 0.001;
                hits.push({ part, speed: sp, x: _wp.x, y: _wp.y, z: _wp.z, nx: tdx / dd, ny: 0.35, nz: tdz / dd, tree: tr });
                if (this.fx.leaves) this.fx.leaves(_wp.x, _wp.y, _wp.z, this.vel.x, this.vel.z, tr.scale || 1);
                this.shake = Math.max(this.shake, 0.2);
                this.treesHit++;
                this.onEvent('tree', { tree: tr, speed: vP.length() });
              }
              break;
            }
          }
        }
        let pen = 0, nx = 0, ny = 1, nz = 0;
        const gy = world.heightAt(_wp.x, _wp.z);
        if (_wp.y < gy) {
          pen = gy - _wp.y;
          world.normalAt(_wp.x, _wp.z, _tn);
          nx = _tn.x; ny = _tn.y; nz = _tn.z;
        } else {
          const hitS = sw.point(_wp.x, _wp.y, _wp.z, _out);
          if (hitS) {
            pen = hitS.pen; nx = hitS.nx; ny = hitS.ny; nz = hitS.nz;
          }
        }
        if (pen > 0) {
          _r.copy(_wp).sub(this.pos);
          const vP = _v3.copy(this.vel).add(_v4.copy(_omegaW).cross(_r));
          const vn = -(vP.x * nx + vP.y * ny + vP.z * nz);
          if (vn > bestSpeed) {
            bestSpeed = vn; bnx = nx; bny = ny; bnz = nz; bx = _wp.x; by = _wp.y; bz = _wp.z;
          }
          if (pen > partPen) { partPen = pen; pnx = nx; pny = ny; pnz = nz; ppx = _wp.x; ppy = _wp.y; ppz = _wp.z; }
        }
      }
      if (partPen > 0) {
        if (part.damage > 0 || bestSpeed > part.safeSpeed) {
          // impact event
          if (bestSpeed > part.safeSpeed && t - part.lastImpact > 0.055) {
            part.lastImpact = t;
            hits.push({ part, speed: bestSpeed, x: bx, y: by, z: bz, nx: bnx, ny: bny, nz: bnz });
          }
        }
        // push the airframe out of the ground / structure (soft contact)
        if (partPen > globalPen) { globalPen = partPen; gpx = pnx; gpy = pny; gpz = pnz; }
        if (partPen > 0.6) {
          // emergency extraction of deeply embedded airframe
          this.pos.addScaledVector(_v1.set(pnx, pny, pnz), (partPen - 0.6) * 0.5);
        }
      }
    }
    if (globalPen > 0) {
      this.pos.addScaledVector(_v1.set(gpx, gpy, gpz), Math.min(globalPen, 2.5) * 0.32);
      const vn = this.vel.x * gpx + this.vel.y * gpy + this.vel.z * gpz;
      if (vn < 0) {
        this.vel.addScaledVector(_v1.set(gpx, gpy, gpz), -vn * 0.28);
        // scrub tangential speed on hard scrapes
        this.vel.multiplyScalar(1 - Math.min(0.25, globalPen * 0.35));
        if (vn < -7) this.omega.multiplyScalar(0.96);
      }
    }
    // resolve strongest hits first
    if (hits.length > 1) hits.sort((p, q) => q.speed - p.speed);
    for (const h of hits) {
      if (!h.part.attached) continue;
      this.applyImpact(h);
    }
  }

  applyImpact(h) {
    const { part, speed, x, y, z, nx, ny, nz } = h;
    if (!part.attached) return;
    const excess = (speed - part.safeSpeed) / Math.max(1.4, part.safeSpeed);
    let dmg = Math.pow(excess, 1.55) * (46 + Math.min(66, part.mass * 0.055));
    if (part.zone === 'fuselage_window') dmg *= 1.6;
    if (part.zone === 'gear') dmg *= 0.85;
    if (h.tree) dmg *= 0.28; // branches are soft compared with concrete
    dmg = Math.min(dmg, 160);
    const before = part.damage;
    part.damage = before + dmg;
    this.maxImpact = Math.max(this.maxImpact, speed);
    const fx = this.fx;
    fx.sparks(x, y, z, nx, ny, nz, Math.min(26, 6 + Math.round(speed * 0.8)), Math.min(26, speed * 0.9));
    if (speed > 6) fx.emitSmoke('imp' + part.id, x, y + 0.3, z, this.vel.x * 0.25, this.vel.y * 0.2, this.vel.z * 0.25, Math.min(1.8, 0.45 + speed * 0.035), 0.16);
    if (speed > 9) this.shake = Math.max(this.shake, clamp(speed / 45, 0.1, 1));
    if (this.audio) this.audio.impact(speed, part.mass);
    this.onEvent('impact', { part, speed, x, y, z });

    const flammable = part.zone.startsWith('engine') || part.zone.startsWith('wing') || part.zone === 'fuselage' || part.zone === 'tail' || part.id === 'belly_fairing';
    if (flammable && !part.burning && part.damage > 42) {
      const chance = clamp(0.22 + part.fireScale * 0.28 + (part.zone.startsWith('engine') ? 0.3 : 0), 0, 0.92) * (speed > 12 ? 1 : 0.5);
      if (this.rng() < chance) this.ignitePart(part);
    }
    if (part.damage >= 100) {
      if (isStructuralPart(part)) {
        const count = 2 + Math.floor(this.rng() * 3);
        this.shatterPart(part, { speed, x, y, z, nx, ny, nz, count });
      } else {
        this.detachPart(part, { speed, x, y, z, nx, ny, nz });
      }
    }
  }

  ignitePart(part) {
    if (!part.attached || part.burning) return;
    part.burning = true;
    part.damage = Math.max(part.damage, 60);
    this.recomputeAero();
    this.onEvent('fire', { part });
  }

  /* ------------------------------------------------------------------ */
  detachPart(part, info = {}) {
    if (!part.attached) return;
    part.attached = false;
    this.partsDetached++;
    this.root.updateMatrixWorld(true);
    const wpos = new THREE.Vector3(); part.obj.getWorldPosition(wpos);
    const r = wpos.clone().sub(this.pos);
    _omegaW.copy(this.omega).applyQuaternion(this.quat);
    const vPoint = this.vel.clone().add(_v4.copy(_omegaW).cross(r));
    const sp = info.speed ?? 0;
    if (info.nx !== undefined) {
      vPoint.addScaledVector(_v1.set(info.nx, info.ny, info.nz), clamp(sp * 0.32, 0, 22) * (0.5 + this.rng() * 0.6));
    }
    // random outward/tumble component scaled by impact
    const kick = 1.2 + clamp(sp * 0.18, 0, 9);
    vPoint.x += (this.rng() - 0.5) * kick * 1.6;
    vPoint.y += (this.rng() - 0.15) * kick;
    vPoint.z += (this.rng() - 0.5) * kick * 1.6;
    const ang = _omegaW.clone().multiplyScalar(0.75);
    ang.x += (this.rng() - 0.5) * (0.8 + sp * 0.12);
    ang.y += (this.rng() - 0.5) * (0.8 + sp * 0.12);
    ang.z += (this.rng() - 0.5) * (0.8 + sp * 0.12);

    // move to scene root preserving world transform
    this.scene.attach(part.obj);

    const flammable = part.zone.startsWith('engine') || part.zone.startsWith('wing') || part.zone === 'fuselage' || part.zone === 'tail' || part.id === 'belly_fairing';
    let burning = part.burning;
    if (!burning && flammable && sp > 8) {
      const chance = clamp(0.12 + part.fireScale * 0.22 + (part.zone.startsWith('engine') ? 0.28 : 0) + sp * 0.006, 0, 0.9);
      if (this.rng() < chance) burning = true;
    }
    const dm = part.mass * this.massScale;
    const body = this.debris.add({
      obj: part.obj, vel: vPoint, angVel: ang,
      points: part.points, mass: dm, radius: part.radius, half: part.half,
      burning, fireScale: part.fireScale, flammable,
      restitution: part.restitution ?? 0.16, mu: part.mu ?? 0.6, name: part.id,
    });
    part.burning = burning;

    if (sp > 12) this.shake = Math.max(this.shake, clamp(sp / 55, 0.15, 1));
    this.onEvent('detach', { part, speed: sp, burning });
    if (burning && sp > 10) {
      this.fx.burst(wpos.x, wpos.y, wpos.z, 1.0, vPoint);
    } else if (sp > 6) {
      this.fx.sparks(wpos.x, wpos.y, wpos.z, 0, 0.5, 0, 10, 10);
    }

    // mass / inertia / aero update
    this.mass = Math.max(3500, this.mass - dm);
    this.recomputeAero();
    if (part.zone.startsWith('fuselage') || part.zone === 'cockpit' || part.zone === 'nose' || part.zone === 'tail') {
      this.shake = Math.max(this.shake, 0.35);
    }
    return body;
  }

  /**
   * Break a hit structural part into randomised 3D shards of its own
   * geometry (skin, livery, windows and internals stay recognisable).
   */
  shatterPart(part, info = {}) {
    if (!part.attached) return [];
    this.root.updateMatrixWorld(true);
    const wpos = new THREE.Vector3(); part.obj.getWorldPosition(wpos);
    const hitWorld = info.x !== undefined ? new THREE.Vector3(info.x, info.y, info.z) : null;
    const count = info.count ?? (2 + Math.floor(this.rng() * 3));
    const fragments = buildShards(part, { count, rng: this.rng, hitWorld, shadows: this.world.quality >= 1 });
    if (!fragments.length) {
      const b = this.detachPart(part, info);
      return b ? [b] : [];
    }

    part.attached = false;
    this.partsDetached++;
    _omegaW.copy(this.omega).applyQuaternion(this.quat);
    const rel = wpos.clone().sub(this.pos);
    const baseVel = this.vel.clone().add(_v4.copy(_omegaW).cross(rel));
    const sp = info.speed ?? 0;

    // remove the intact mesh from the airframe; shards replace it in the scene
    if (part.obj.parent) part.obj.parent.remove(part.obj);

    const flammable = part.zone.startsWith('engine') || part.zone.startsWith('wing') || part.zone === 'fuselage' || part.zone === 'tail' || part.id === 'belly_fairing';
    let burning = part.burning;
    if (!burning && flammable && sp > 8) {
      const chance = clamp(0.12 + part.fireScale * 0.22 + (part.zone.startsWith('engine') ? 0.28 : 0) + sp * 0.006, 0, 0.9);
      if (this.rng() < chance) burning = true;
    }

    const rng = this.rng;
    const dm = part.mass * this.massScale;
    const out = [];
    let remainingShare = 1;
    for (let i = 0; i < fragments.length; i++) {
      const fr = fragments[i];
      const g = fr.group;
      this.scene.add(g);

      // velocity = local airframe velocity + radial burst + impact spray
      const radial = _v1.copy(fr.centroid).sub(wpos);
      if (radial.lengthSq() < 1e-6) radial.set(rng() - 0.5, rng() - 0.5, rng() - 0.5);
      radial.normalize();
      const vel = baseVel.clone();
      if (info.nx !== undefined) {
        vel.addScaledVector(_v2.set(info.nx, info.ny, info.nz), clamp(sp * 0.3, 0, 20) * (0.4 + rng() * 0.7));
      }
      const burst = (info.breakup ? 2.8 : 1.2) + clamp(sp * 0.07, 0, 4.5);
      vel.addScaledVector(radial, burst * (0.45 + rng() * 0.85));
      vel.x += (rng() - 0.5) * burst * 1.1;
      vel.y += (rng() - 0.32) * burst + (info.breakup ? 1.1 + rng() * 3.0 : 0);
      vel.z += (rng() - 0.5) * burst * 1.1;

      const ang = _omegaW.clone().multiplyScalar(0.55);
      ang.x += (rng() - 0.5) * (2.2 + sp * 0.16);
      ang.y += (rng() - 0.5) * (2.2 + sp * 0.16);
      ang.z += (rng() - 0.5) * (2.2 + sp * 0.16);

      const share = i === fragments.length - 1 ? remainingShare : Math.max(0.05, fr.massShare);
      remainingShare = Math.max(0, remainingShare - share);
      const mass = Math.max(6, dm * share);
      const body = this.debris.add({
        obj: g, vel, angVel: ang, points: fr.points, mass,
        radius: fr.radius, burning,
        fireScale: Math.max(0.35, part.fireScale * (0.7 + rng() * 0.5)),
        flammable, restitution: (part.restitution ?? 0.16) + 0.04, mu: part.mu ?? 0.6,
        name: part.id + '_shard',
      });
      out.push(body);
    }
    part.burning = burning;

    if (sp > 10) this.shake = Math.max(this.shake, clamp(sp / 55, 0.12, 0.85));
    this.onEvent('detach', { part, speed: sp, burning, shards: out.length });
    if (burning && sp > 10) {
      this.fx.burst(wpos.x, wpos.y, wpos.z, 0.9, baseVel);
    } else if (sp > 5) {
      this.fx.sparks(wpos.x, wpos.y, wpos.z, info.nx ?? 0, 0.5, info.nz ?? 0, 12, 11);
    }

    this.mass = Math.max(3500, this.mass - dm);
    this.recomputeAero();
    if (part.zone.startsWith('fuselage') || part.zone === 'cockpit' || part.zone === 'nose' || part.zone === 'tail') {
      this.shake = Math.max(this.shake, 0.35);
    }
    return out;
  }

  beginBreakup() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.destroyedTime = this.time;
    this.alive = false;
    const centre = this.pos.clone();
    this.crashPos = centre.clone();
    // catastrophic fireball at the centre / engines
    this.fx.burst(centre.x, centre.y + 1, centre.z, 2.3, this.vel);
    this.fx.burst(centre.x + 2, centre.y, centre.z - 3, 1.5, this.vel);
    this.fx.scorch(centre.x, centre.z, 10);
    if (this.audio) this.audio.explosion(1.0);
    this.shake = 1.2;
    this.onEvent('destroyed', { pos: centre });
    // break every remaining attached part into physics debris: structural
    // panels shatter into random shards, small fittings detach whole
    const remaining = this.parts.filter((p) => p.attached);
    const V = this.vel.length();
    const added = [];
    for (const part of remaining) {
      if (part.zone === 'fuselage_window') {
        // tiny cabin panes are torn away without costing physics bodies
        part.attached = false;
        this.partsDetached++;
        if (part.obj.parent) part.obj.parent.remove(part.obj);
        continue;
      }
      const sp = Math.max(8, V * 0.12) + (this.rng() - 0.5) * 12;
      if (isStructuralPart(part)) {
        const count = 2 + Math.floor(this.rng() * 2.6);
        added.push(...this.shatterPart(part, { speed: Math.max(6, sp), breakup: true, count }));
      } else {
        const b = this.detachPart(part, { speed: Math.max(6, sp), breakup: true });
        if (b) added.push(b);
      }
    }
    // some debris gets lit
    for (const b of added) {
      if (this.rng() < 0.32 || b.name.startsWith('fuselage') || b.name.startsWith('fan') || b.name.startsWith('wing_inner')) {
        b.burning = true; b.fireScale = Math.max(b.fireScale, 0.9 + this.rng() * 0.8); b.exploded = true;
      }
    }
    this.burningParts.length = 0; this.smokingParts.length = 0;
  }

  updateFires(dt) {
    const fx = this.fx, root = this.root;
    // burning attached parts
    for (const part of [...this.burningParts]) {
      if (!part.attached) continue;
      _wp.setFromMatrixPosition(part.obj.matrixWorld);
      fx.emitBurn('p' + part.id, _wp.x, _wp.y, _wp.z, this.vel.x * 0.35, this.vel.y * 0.35, this.vel.z * 0.35, part.fireScale, dt, 1.2);
      part.damage += 2.2 * dt;
      if (part.damage >= 100) this.detachPart(part, { speed: 4 });
    }
    if (!this.alive) return;
    // fire spreads slowly to neighbours
    this._spreadTimer += dt;
    if (this._spreadTimer > 0.5 && this.burningParts.length) {
      this._spreadTimer = 0;
      for (const p of this.parts) {
        if (!p.attached || p.burning) continue;
        if (p.zone === 'fuselage_window') continue;
        const pw = _v1.setFromMatrixPosition(p.obj.matrixWorld);
        for (const bp of this.burningParts) {
          if (!bp.attached) continue;
          _wp.setFromMatrixPosition(bp.obj.matrixWorld);
          if (pw.distanceToSquared(_wp) < 16) {
            p.damage += 1.8;
            if (p.damage > 55 && this.rng() < 0.25) this.ignitePart(p);
            break;
          }
        }
      }
    }
    // smoke from damaged parts
    this._smokeTimer += dt;
    if (this.smokingParts.length) {
      let n = 0;
      for (const p of this.smokingParts) {
        if (!p.attached) continue;
        _wp.setFromMatrixPosition(p.obj.matrixWorld);
        fx.emitSmoke('s' + p.id, _wp.x, _wp.y, _wp.z, this.vel.x * 0.3, this.vel.y * 0.3, this.vel.z * 0.3, 0.7 + (p.damage / 100), dt);
        if (++n >= 5) break;
      }
    }
  }

  /* ------------------------------------------------------------------ */
  updateTelemetry(dt, alpha, beta, V) {
    const t = this.telemetry;
    const fwd = _v1.set(0, 0, -1).applyQuaternion(this.quat);
    const right = _v2.set(1, 0, 0).applyQuaternion(this.quat);
    const ground = this.world.heightAt(this.pos.x, this.pos.z);
    t.speedMs = V;
    t.kmh = V * 3.6;
    t.kt = V * 1.94384;
    t.altM = Math.max(0, this.pos.y - this.world.H0);
    t.altFt = t.altM * 3.28084;
    t.agl = Math.max(0, this.pos.y - ground);
    t.vs = this.vel.y;
    t.hdg = ((Math.atan2(fwd.x, -fwd.z) * 180) / Math.PI + 360) % 360;
    t.pitch = (Math.asin(clamp(fwd.y, -1, 1)) * 180) / Math.PI;
    t.roll = (Math.asin(clamp(-right.y, -1, 1)) * 180) / Math.PI;
    t.throttle = this.throttlePos;
    t.gearPos = this.gearPos;
    t.gearDown = this.gearDown;
    t.brake = this.brakeS;
    t.alpha = alpha ?? this.alphaNow ?? 0;
    t.aoa = (t.alpha * 180) / Math.PI;
    t.mach = V / (340 - Math.min(120, Math.max(0, this.pos.y - this.world.H0) * 0.0035));
    t.stall = this.alive && this.airborne && V > 8 && Math.abs(t.alpha) > (0.225 + 0.05 * this.flapPos * ((this.aero.flapL + this.aero.flapR) / 2) + 0.012);
    t.gpws = this.alive && this.airborne && t.agl < 160 && t.vs < -10 && this.airborneTime() > 4 && !(this.gearDown && this.vel.y > -8);
    t.overspeed = V > 185;
    t.partsLost = this.partsDetached;
    t.damage = clamp(1 - this.massFrac, 0, 1) * 100;
    t.burning = this.burningParts.length;
    t.alive = this.alive;
    t.destroyed = this.destroyed;
    t.massFrac = this.massFrac;
    t.time = this.flightTime;
    t.engineL = this.aero.thL; t.engineR = this.aero.thR;
    t.onRunway = this.pos.y - this.world.H0 < 12 && Math.abs(this.pos.x) < 26 && Math.abs(this.pos.z) < 1520;
    t.grounded = this.grounded;
  }

  airborneTime() { return this.everAirborne ? this.flightTime : 0; }
}
