import { clamp } from './utils.js';

/** Unified touch / mouse / keyboard input for the A320 cockpit. */
export class Controls {
  constructor(handlers = {}) {
    this.h = handlers;
    this.joy = { x: 0, y: 0, active: false, id: null };
    this.throttle = 0.0;
    this.brake = 0;
    this.keys = new Set();
    this.el = {};
    for (const id of ['joy', 'joyKnob', 'throttle', 'throttleFill', 'throttleKnob', 'thrVal', 'btnGear', 'btnBrake', 'btnView', 'btnSound', 'btnAir', 'btnRwy', 'btnRetry', 'crashAir', 'crashRwy', 'crashRetry']) {
      this.el[id] = document.getElementById(id);
    }
    this._bindJoy();
    this._bindThrottle();
    this._bindBrake();
    this._bindButtons();
    this._bindKeyboard();
  }

  _firstGesture() { this.h.onFirstGesture?.(); }

  /* ---------------- joystick ---------------- */
  _joyCenter() {
    const r = this.el.joy.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, max: r.width * 0.5 - 6 };
  }
  _setJoy(px, py) {
    const { cx, cy, max } = this._joyCenter();
    let dx = px - cx, dy = py - cy;
    const len = Math.hypot(dx, dy);
    if (len > max) { dx = (dx / len) * max; dy = (dy / len) * max; }
    const nx = dx / max, ny = dy / max;
    this.joy.x = clamp(nx, -1, 1);
    this.joy.y = clamp(-ny, -1, 1); // up = climb
    this.el.joyKnob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
    this.el.joy.classList.add('active');
    this._emitJoy();
  }
  _emitJoy() { this.h.onJoy?.(this.joy.x, this.joy.y); }
  _releaseJoy() {
    this.joy.active = false; this.joy.id = null; this.joy.x = 0; this.joy.y = 0;
    this.el.joyKnob.style.transform = 'translate(0px, 0px)';
    this.el.joy.classList.remove('active');
    this._emitJoy();
  }
  _bindJoy() {
    const el = this.el.joy; if (!el) return;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); this._firstGesture();
      if (this.joy.id !== null) return;
      this.joy.active = true; this.joy.id = e.pointerId;
      try { el.setPointerCapture(e.pointerId); } catch (_) {}
      this._setJoy(e.clientX, e.clientY);
    });
    el.addEventListener('pointermove', (e) => {
      if (!this.joy.active || e.pointerId !== this.joy.id) return;
      e.preventDefault(); this._setJoy(e.clientX, e.clientY);
    });
    const end = (e) => { if (e.pointerId === this.joy.id) this._releaseJoy(); };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
  }

  /* ---------------- throttle ---------------- */
  _setThrottleFromY(clientY) {
    const r = this.el.throttle.getBoundingClientRect();
    const t = clamp(1 - (clientY - r.top) / r.height, 0, 1);
    this.setThrottle(t, true);
  }
  setThrottle(t, fromUser = false) {
    this.throttle = clamp(t, 0, 1);
    this._renderThrottle();
    if (fromUser) this.h.onThrottle?.(this.throttle);
  }
  _renderThrottle() {
    const pct = Math.round(this.throttle * 100);
    if (this.el.throttleFill) this.el.throttleFill.style.height = (this.throttle * 100).toFixed(1) + '%';
    if (this.el.throttleKnob) this.el.throttleKnob.style.bottom = (this.throttle * 100).toFixed(1) + '%';
    if (this.el.thrVal) this.el.thrVal.textContent = pct + '%';
  }
  _bindThrottle() {
    const el = this.el.throttle; if (!el) return;
    let id = null;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); this._firstGesture();
      id = e.pointerId;
      try { el.setPointerCapture(id); } catch (_) {}
      el.classList.add('active');
      this._setThrottleFromY(e.clientY);
    });
    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== id) return;
      e.preventDefault(); this._setThrottleFromY(e.clientY);
    });
    const end = (e) => { if (e.pointerId === id) { id = null; el.classList.remove('active'); } };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
    el.addEventListener('wheel', (e) => {
      e.preventDefault(); this.setThrottle(this.throttle - Math.sign(e.deltaY) * 0.05, true);
    }, { passive: false });
  }

  /* ---------------- brake button (hold) ---------------- */
  _setBrake(v) {
    if (this.brake === v) return;
    this.brake = v;
    if (this.el.btnBrake) this.el.btnBrake.classList.toggle('held', !!v);
    this.h.onBrake?.(v);
  }
  _bindBrake() {
    const el = this.el.btnBrake; if (!el) return;
    let id = null;
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault(); this._firstGesture();
      id = e.pointerId;
      try { el.setPointerCapture(id); } catch (_) {}
      this._setBrake(1);
    });
    const end = (e) => { if (e.pointerId === id || e.pointerId === undefined) { id = null; this._setBrake(0); } };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /* ---------------- action buttons ---------------- */
  _bindButtons() {
    const on = (id, fn) => {
      const el = this.el[id]; if (!el) return;
      el.addEventListener('click', (e) => { e.preventDefault(); this._firstGesture(); this.h.onClick?.(id); fn(e); });
    };
    on('btnGear', () => this.h.onGear?.());
    on('btnView', () => this.h.onView?.());
    on('btnSound', () => this.h.onSound?.());
    on('btnAir', () => this.h.onRestart?.('air'));
    on('btnRwy', () => this.h.onRestart?.('runway'));
    on('btnRetry', () => this.h.onRestart?.(this.h.lastMode?.() || 'air'));
    on('crashAir', () => this.h.onRestart?.('air'));
    on('crashRwy', () => this.h.onRestart?.('runway'));
    on('crashRetry', () => this.h.onRestart?.(this.h.lastMode?.() || 'air'));
  }

  /* ---------------- keyboard ---------------- */
  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.repeat) { if (this._isHandled(e.code)) e.preventDefault(); return; }
      if (!this._isHandled(e.code)) return;
      e.preventDefault(); this._firstGesture();
      this.keys.add(e.code);
      if (e.code === 'KeyG') this.h.onGear?.();
      if (e.code === 'KeyV') this.h.onView?.();
      if (e.code === 'KeyM') this.h.onSound?.();
      if (e.code === 'KeyR') this.h.onRestart?.(this.h.lastMode?.() || 'air');
      if (e.code === 'Digit1') this.h.onRestart?.('air');
      if (e.code === 'Digit2') this.h.onRestart?.('runway');
    });
    window.addEventListener('keyup', (e) => { this.keys.delete(e.code); });
    window.addEventListener('blur', () => { this.keys.clear(); this._setBrake(0); if (this.joy.active) this._releaseJoy(); });
  }
  _isHandled(code) {
    return ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'KeyG', 'KeyV', 'KeyM', 'KeyR', 'Space', 'KeyB', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'KeyZ', 'KeyX', 'Digit1', 'Digit2'].includes(code);
  }

  /** Current flight inputs (joystick + keyboard merged). */
  read(dt = 0.016) {
    const k = this.keys;
    let pitch = this.joy.y, roll = this.joy.x, yaw = 0;
    if (k.has('ArrowUp') || k.has('KeyW')) pitch = 1;
    if (k.has('ArrowDown') || k.has('KeyS')) pitch = -1;
    if (k.has('ArrowRight') || k.has('KeyD')) roll = 1;
    if (k.has('ArrowLeft') || k.has('KeyA')) roll = -1;
    if (k.has('KeyQ')) yaw = -1;
    if (k.has('KeyE')) yaw = 1;
    // keyboard throttle
    if (k.has('ShiftLeft') || k.has('ShiftRight') || k.has('KeyX')) this.setThrottle(this.throttle + 0.5 * dt, true);
    if (k.has('ControlLeft') || k.has('ControlRight') || k.has('KeyZ')) this.setThrottle(this.throttle - 0.5 * dt, true);
    const brake = (this.brake || k.has('Space') || k.has('KeyB')) ? 1 : 0;
    // apply tiny dead zone to joystick
    const dz = (v) => (Math.abs(v) < 0.06 ? 0 : (v - Math.sign(v) * 0.06) / 0.94);
    return { pitch: clamp(dz(pitch), -1, 1), roll: clamp(dz(roll), -1, 1), yaw, brake, throttle: this.throttle };
  }

  resetInputs(throttle = 0) {
    this.keys.clear();
    this._setBrake(0);
    if (this.joy.active) this._releaseJoy(); else { this.joy.x = 0; this.joy.y = 0; }
    this.setThrottle(throttle, false);
  }
}
