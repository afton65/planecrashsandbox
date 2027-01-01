/* WebAudio synthesised soundscape: jet engines, wind, impacts, explosions. */
export class GameAudio {
  constructor() {
    this.ctx = null;
    this.ready = false;
    this.muted = false;
    this.master = null;
    this.engineNodes = [];
    this.noiseBuf = null;
  }

  /** Must be called from a user gesture. */
  init() {
    if (this.ready) { if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); return; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      this.ctx = ctx;
      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.55;
      master.connect(ctx.destination);
      this.master = master;

      // noise buffer
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.noiseBuf = buf;

      // ---- engine: 2 saw oscillators + low-pass + rumble noise ----
      const engGain = ctx.createGain(); engGain.gain.value = 0.0;
      const engLP = ctx.createBiquadFilter(); engLP.type = 'lowpass'; engLP.frequency.value = 420; engLP.Q.value = 0.6;
      engLP.connect(engGain); engGain.connect(master);
      const oscs = [];
      for (let i = 0; i < 2; i++) {
        const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = 48 + i * 5;
        const g = ctx.createGain(); g.gain.value = 0.35 - i * 0.1;
        o.connect(g); g.connect(engLP); o.start();
        oscs.push(o);
      }
      // jet roar noise
      const roar = ctx.createBufferSource(); roar.buffer = buf; roar.loop = true;
      const roarBP = ctx.createBiquadFilter(); roarBP.type = 'bandpass'; roarBP.frequency.value = 380; roarBP.Q.value = 0.5;
      const roarGain = ctx.createGain(); roarGain.gain.value = 0;
      roar.connect(roarBP); roarBP.connect(roarGain); roarGain.connect(master); roar.start();

      // wind
      const wind = ctx.createBufferSource(); wind.buffer = buf; wind.loop = true;
      const windBP = ctx.createBiquadFilter(); windBP.type = 'bandpass'; windBP.frequency.value = 900; windBP.Q.value = 0.4;
      const windGain = ctx.createGain(); windGain.gain.value = 0;
      wind.connect(windBP); windBP.connect(windGain); windGain.connect(master); wind.start();

      // stall horn
      const horn = ctx.createOscillator(); horn.type = 'square'; horn.frequency.value = 660;
      const hornGain = ctx.createGain(); hornGain.gain.value = 0;
      horn.connect(hornGain); hornGain.connect(master); horn.start();

      this.engineNodes = { oscs, engGain, engLP, roarBP, roarGain, windBP, windGain, horn, hornGain };
      this.ready = true;
    } catch (e) { /* audio is optional */ }
  }

  setMuted(m) {
    this.muted = m;
    if (this.master) this.master.gain.setTargetAtTime(m ? 0 : 0.55, this.ctx.currentTime, 0.05);
  }
  toggleMute() { this.setMuted(!this.muted); return this.muted; }

  update({ throttle = 0, speed = 0, alive = true, stall = false, thL = 1, thR = 1 }) {
    if (!this.ready) return;
    const n = this.engineNodes, t = this.ctx.currentTime;
    const eng = alive ? throttle * (0.35 + 0.65 * Math.max(thL, thR)) : 0;
    n.engGain.gain.setTargetAtTime(alive ? 0.06 + eng * 0.2 : 0, t, 0.12);
    n.engLP.frequency.setTargetAtTime(260 + eng * 1100, t, 0.15);
    n.oscs[0].frequency.setTargetAtTime(44 + eng * 120, t, 0.15);
    n.oscs[1].frequency.setTargetAtTime(52 + eng * 160, t, 0.15);
    n.roarGain.gain.setTargetAtTime(alive ? eng * 0.28 : 0, t, 0.15);
    n.roarBP.frequency.setTargetAtTime(260 + eng * 700, t, 0.2);
    const ws = Math.min(1, speed / 180);
    n.windGain.gain.setTargetAtTime(alive ? ws * ws * 0.34 : 0, t, 0.2);
    n.windBP.frequency.setTargetAtTime(500 + ws * 900, t, 0.2);
    const hornOn = alive && stall;
    n.hornGain.gain.setTargetAtTime(hornOn ? (Math.sin(t * 14) > 0 ? 0.055 : 0.0) : 0, t, 0.01);
  }

  _noiseBurst(dur, freq, q, gain, type = 'bandpass') {
    if (!this.ready) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t, Math.random()); src.stop(t + dur + 0.05);
    return { f, t };
  }

  impact(speed, mass = 100) {
    if (!this.ready) return;
    const v = Math.min(1, speed / 30);
    const gain = (0.15 + v * 0.6) * Math.min(1.2, 0.5 + mass / 900);
    this._noiseBurst(0.18 + v * 0.25, 160 + v * 420, 0.8, gain * 0.7, 'lowpass');
    this._noiseBurst(0.08, 2200, 2.2, gain * 0.35, 'bandpass');
  }

  explosion(intensity = 1) {
    if (!this.ready) return;
    const ctx = this.ctx, t = ctx.currentTime;
    this._noiseBurst(1.4 * intensity + 0.5, 90, 0.7, Math.min(1.0, 0.7 * intensity + 0.2), 'lowpass');
    this._noiseBurst(0.5, 500, 0.5, 0.5 * intensity, 'lowpass');
    const o = ctx.createOscillator(); o.type = 'sine';
    const g = ctx.createGain();
    o.frequency.setValueAtTime(85, t); o.frequency.exponentialRampToValueAtTime(28, t + 0.5);
    g.gain.setValueAtTime(0.55 * intensity, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + 0.75);
  }

  boom(scale = 0.5) { this.explosion(scale); }
  click() { this._noiseBurst(0.04, 1600, 2.0, 0.12, 'bandpass'); }
}
