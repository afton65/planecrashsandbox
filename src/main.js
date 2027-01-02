import * as THREE from 'three';
import { clamp, damp, lerp, mulberry32, fmtSp } from './utils.js';
import { World, WORLD, getAirStart, getRunwayStart } from './terrain.js';
import { createAircraftMaterials } from './aircraft/materials.js';
import { createLivery } from './aircraft/livery.js';
import { buildA320 } from './aircraft/a320.js';
import { AircraftSim } from './sim/aircraftSim.js';
import { DebrisSystem } from './sim/debris.js';
import { FXSystem } from './fx.js';
import { GameAudio } from './audio.js';
import { Controls } from './controls.js';

const $ = (id) => document.getElementById(id);
const VIEW_NAMES = ['chase', 'wing', 'nose'];
const VIEW_LABELS = ['СЗАДИ', 'СБОКУ', 'НОС'];
const FIXED_DT = 1 / 50;

function detectSoftwareGL() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return { ok: false, renderer: 'no-webgl', software: false };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : (gl.getParameter(gl.RENDERER) || 'unknown');
    const vendor = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : '';
    const software = /swiftshader|llvmpipe|softpipe|software/i.test(String(renderer) + ' ' + String(vendor));
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return { ok: true, renderer: String(renderer), software };
  } catch (e) {
    return { ok: true, renderer: 'unknown', software: false };
  }
}

/* ================================================================== */
/* Boot: load textures first                                           */
/* ================================================================== */
const loadingEl = $('loading');
const loadBar = $('loadBar');
const loadTxt = $('loadTxt');

function setLoad(pct, text) {
  if (loadBar) loadBar.style.width = clamp(pct, 3, 100).toFixed(0) + '%';
  if (text && loadTxt) loadTxt.textContent = text;
}
function showLoadError(msg) {
  if (!loadingEl) return;
  loadingEl.classList.remove('hidden');
  if (loadTxt) {
    loadTxt.innerHTML = '';
    const e = document.createElement('div');
    e.className = 'load-error';
    e.textContent = msg;
    loadTxt.appendChild(e);
  }
}

const glInfo = detectSoftwareGL();
if (!glInfo.ok) {
  showLoadError('WebGL недоступен в этом браузере. Включите аппаратное ускорение или обновите браузер.');
} else {
  const lowQuality = glInfo.software;
  boot(lowQuality);
}

function boot(lowQuality) {
  setLoad(6, 'Загрузка текстур аэропорта…');
  const manager = new THREE.LoadingManager();
  let assetsReady = false, fontsReady = false, booted = false;
  const texFiles = [
    ['grassColor', './assets/tex/runtime/grass_color.jpg', true],
    ['grassNormal', './assets/tex/runtime/grass_normal.jpg', false],
    ['grassRough', './assets/tex/runtime/grass_rough.jpg', false],
    ['grassAO', './assets/tex/runtime/grass_ao.jpg', false],
    ['sky', './assets/sky/sky_2k.jpg', true],
    ['skyEnv', './assets/sky/sky_env_512.jpg', true],
  ];
  const loader = new THREE.TextureLoader(manager);
  const textures = {};
  for (const [key, url, srgb] of texFiles) {
    const t = loader.load(url, undefined, undefined, () => {
      console.warn('[A320] texture failed', url);
    });
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    textures[key] = t;
  }
  manager.onProgress = (url, loaded, total) => {
    setLoad(8 + (loaded / Math.max(1, total)) * 72, 'Загрузка ресурсов… ' + loaded + '/' + total);
  };
  manager.onError = () => {};
  manager.onLoad = () => {
    assetsReady = true;
    setLoad(84, 'Подготовка аэропорта…');
    tryBoot();
  };
  // LoadingManager is called on next tick once all textures settle.
  // Fail-safe in case a texture hangs silently in a software browser.
  setTimeout(() => { if (!assetsReady) { assetsReady = true; tryBoot(); } }, 12000);

  const fontPromise = (document.fonts && document.fonts.ready)
    ? Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1600))])
    : Promise.resolve();
  fontPromise.then(() => { fontsReady = true; tryBoot(); });

  function tryBoot() {
    if (booted || !assetsReady || !fontsReady) return;
    booted = true;
    try {
      startGame(textures, lowQuality);
    } catch (err) {
      console.error('[A320] init failed', err);
      showLoadError('Ошибка запуска: ' + (err && err.message ? err.message : String(err)));
    }
  }
}

/* ================================================================== */
/* Main game                                                           */
/* ================================================================== */
function startGame(textures, lowQuality) {
  const canvas = $('scene');

  /* ---------------- renderer ---------------- */
  const renderer = new THREE.WebGLRenderer({
    canvas, antialias: !lowQuality, alpha: false, stencil: false,
    powerPreference: 'high-performance', preserveDrawingBuffer: false,
  });
  renderer.setPixelRatio(lowQuality ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.shadowMap.enabled = !lowQuality;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  /* ---------------- scene ---------------- */
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.5, 32000);

  const skyTex = textures.sky;
  skyTex.mapping = THREE.EquirectangularReflectionMapping;
  scene.background = skyTex;
  scene.backgroundIntensity = 1.0;
  scene.fog = new THREE.Fog(0xa9c7d9, 1800, 13000);

  // environment map
  const envSrc = textures.skyEnv;
  envSrc.mapping = THREE.EquirectangularReflectionMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromEquirectangular(envSrc);
  scene.environment = envRT.texture;
  scene.environmentIntensity = lowQuality ? 0.85 : 0.95;
  pmrem.dispose();

  // lights
  const hemi = new THREE.HemisphereLight(0xbdd8ff, 0x51603d, 0.72);
  scene.add(hemi);
  const sunDir = new THREE.Vector3(0.46, 0.70, 0.36).normalize();
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.55);
  sun.position.copy(sunDir).multiplyScalar(400);
  sun.castShadow = !lowQuality;
  if (!lowQuality) {
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 60;
    sun.shadow.camera.far = 1500;
    sun.shadow.camera.left = -70;
    sun.shadow.camera.right = 70;
    sun.shadow.camera.top = 70;
    sun.shadow.camera.bottom = -70;
    sun.shadow.bias = -0.00035;
    sun.shadow.normalBias = 0.55;
  }
  scene.add(sun);
  scene.add(sun.target);
  const rim = new THREE.DirectionalLight(0x9cc4ff, 0.35);
  rim.position.set(-sunDir.x, 0.35, -sunDir.z).multiplyScalar(300);
  scene.add(rim);

  /* ---------------- textures for terrain ---------------- */
  for (const k of ['grassColor', 'grassNormal', 'grassRough', 'grassAO']) {
    const t = textures[k];
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = Math.min(lowQuality ? 2 : 8, renderer.capabilities.getMaxAnisotropy());
    t.needsUpdate = true;
  }
  textures.grassColor.colorSpace = THREE.SRGBColorSpace;
  textures.grassNormal.colorSpace = THREE.NoColorSpace;
  textures.grassRough.colorSpace = THREE.NoColorSpace;
  textures.grassAO.colorSpace = THREE.NoColorSpace;

  /* ---------------- world / fx / debris / audio ---------------- */
  setLoad(88, 'Генерация ландшафта…');
  const world = new World(scene, textures, lowQuality ? 0 : 1);
  world.generate(4242);
  world.terrainMesh.castShadow = false;

  const fx = new FXSystem(scene, world, { low: lowQuality });
  const debris = new DebrisSystem(scene, world, fx, { maxBodies: 170, rng: mulberry32(0x51a7) });
  const audio = new GameAudio();

  /* ---------------- aircraft materials / livery ---------------- */
  setLoad(93, 'Сборка Airbus A320…');
  const mats = createAircraftMaterials({ simple: lowQuality });
  createLivery(mats);

  /* ---------------- game state ---------------- */
  const game = { sim: null, mode: 'air' };
  let paused = false;
  let debugInput = null; // optional scripted stick override from __A320.setInput()
  let started = false;
  let loadingHidden = false;
  let renderFrames = 0;
  let crashTimer = -1;
  let crashInfo = null;
  let hintTimer = 14;
  let acc = 0;
  let clockLast = performance.now() / 1000;

  const cam = {
    mode: 0, inited: false,
    pos: new THREE.Vector3(), look: new THREE.Vector3(),
    orbit: null, boost: 0,
  };
  const _desired = new THREE.Vector3();
  const _look = new THREE.Vector3();
  const _tmpQ = new THREE.Quaternion();

  /* ---------------- HUD helpers ---------------- */
  const hud = {
    modeTag: $('modeTag'), spdVal: $('spdVal'), ktVal: $('ktVal'), machVal: $('machVal'),
    altVal: $('altVal'), vsVal: $('vsVal'), hdgVal: $('hdgVal'), gVal: $('gVal'),
    dmgVal: $('dmgVal'), dmgBar: $('dmgBar'), engL: $('engL'), engR: $('engR'),
    warnStall: $('warnStall'), warnPull: $('warnPull'), warnOver: $('warnOver'), warnFire: $('warnFire'),
    btnGear: $('btnGear'), btnView: $('btnView'), btnSound: $('btnSound'), hint: $('hint'),
    crash: $('crash'), crashReason: $('crashReason'), stTime: $('stTime'), stParts: $('stParts'),
    stG: $('stG'), stImp: $('stImp'), stSpeed: $('stSpeed'), stDebris: $('stDebris'),
  };
  let hudAcc = 0, integrity = 100, integrityAcc = 0;
  let lastWarn = { stall: null, pull: null, over: null, fire: null };
  let lastGearClass = '';
  let lastEngineState = '';

  function computeIntegrity(sim) {
    let total = 0, health = 0;
    for (const p of sim.parts) {
      const m = p.mass || 1;
      total += m;
      if (p.attached) health += m * (1 - clamp(p.damage / 100, 0, 1) * 0.85);
    }
    return total > 0 ? clamp((health / total) * 100, 0, 100) : 0;
  }

  function setWarn(el, key, on) {
    if (lastWarn[key] === on) return;
    lastWarn[key] = on;
    el.classList.toggle('show', !!on);
  }

  function updateHud() {
    const sim = game.sim; if (!sim) return;
    const t = sim.telemetry;
    hud.spdVal.textContent = String(Math.round(t.kmh));
    hud.ktVal.textContent = String(Math.round(t.kt));
    hud.machVal.textContent = t.mach.toFixed(2);
    hud.altVal.textContent = fmtSp(Math.max(0, t.altM));
    const vs = Math.round(t.vs);
    hud.vsVal.textContent = (vs > 0 ? '+' : '') + vs;
    hud.hdgVal.textContent = String(Math.round(t.hdg + 360) % 360).padStart(3, '0');
    hud.gVal.textContent = (t.gForce || 1).toFixed(1);

    hud.dmgVal.textContent = Math.round(integrity) + '%';
    hud.dmgBar.style.width = clamp(integrity, 0, 100).toFixed(1) + '%';
    hud.dmgBar.classList.toggle('mid', integrity < 75 && integrity >= 42);
    hud.dmgBar.classList.toggle('low', integrity < 42);

    // mode tag
    let tag = 'НА ЗЕМЛЕ', cls = '';
    if (!sim.alive) { tag = 'КРУШЕНИЕ'; cls = 'crash'; }
    else if (sim.grounded && t.onRunway) { tag = 'НА ВПП'; }
    else if (sim.airborne) { tag = t.agl < 210 ? 'ЗАХОД' : 'ПОЛЁТ'; }
    if (hud.modeTag.textContent !== tag) hud.modeTag.textContent = tag;
    hud.modeTag.className = 'brand-mode' + (cls ? ' ' + cls : '');

    // warnings
    setWarn(hud.warnStall, 'stall', sim.alive && t.stall);
    setWarn(hud.warnPull, 'pull', sim.alive && t.gpws);
    setWarn(hud.warnOver, 'over', sim.alive && t.overspeed);
    setWarn(hud.warnFire, 'fire', sim.alive && (t.burning > 0 || integrity < 55));

    // gear button
    let gc = '';
    if (sim.gearPos > 0.02 && sim.gearPos < 0.98) gc = 'transit';
    else if (sim.gearDown) gc = 'down';
    if (gc !== lastGearClass) {
      lastGearClass = gc;
      hud.btnGear.classList.toggle('down', gc === 'down');
      hud.btnGear.classList.toggle('transit', gc === 'transit');
    }
    // engines
    const eL = sim.alive && sim.aero.thL > 0.2, eR = sim.alive && sim.aero.thR > 0.2;
    const es = (eL ? '1' : '0') + (eR ? '1' : '0');
    if (es !== lastEngineState) {
      lastEngineState = es;
      hud.engL.classList.toggle('off', !eL); hud.engR.classList.toggle('off', !eR);
    }
  }

  /* ---------------- crash report ---------------- */
  function pickCrashReason(sim, speedKmh) {
    const t = sim.telemetry;
    const onRwy = t.onRunway || (sim.grounded && Math.abs(sim.pos.x) < 60 && Math.abs(sim.pos.z) < 1600);
    if (onRwy) return 'Грубая посадка на ВПП: шасси и фюзеляж не выдержали удар, конструкция разрушена.';
    if (speedKmh > 400) return 'Столкновение с рельефом на скорости ' + Math.round(speedKmh) + ' км/ч: фюзеляж разорвало, обломки разбросало по местности.';
    if (speedKmh > 180) return 'Удар о землю на большой скорости разрушил планер; двигатели и крылья оторваны.';
    return 'Жёсткое приземление вне аэродрома: стойки шасси пробили фюзеляж, начался пожар.';
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function showCrashReport() {
    const sim = game.sim; if (!sim) return;
    if (!crashInfo) crashInfo = { speed: sim.telemetry.kmh, reason: pickCrashReason(sim, sim.telemetry.kmh) };
    hud.crashReason.textContent = crashInfo.reason;
    hud.stTime.textContent = fmtTime(sim.airborneTime());
    hud.stParts.textContent = String(sim.partsDetached);
    hud.stG.textContent = Math.max(1, sim.maxG).toFixed(1) + ' G';
    hud.stImp.textContent = Math.round(sim.maxImpact) + ' м/с';
    hud.stSpeed.textContent = Math.round(crashInfo.speed) + ' км/ч';
    hud.stDebris.textContent = String(debris.activeCount);
    hud.crash.classList.remove('hidden');
  }

  function beginOrbit(center, fallbackAngle = 0.4) {
    let hd = Math.hypot(camera.position.x - center.x, camera.position.z - center.z);
    let ang = Math.atan2(camera.position.x - center.x, camera.position.z - center.z);
    if (!isFinite(hd) || hd > 140 || hd < 14) { hd = 40; ang = fallbackAngle; }
    let hgt = camera.position.y - center.y;
    if (!isFinite(hgt) || hgt > 45 || hgt < 7) hgt = 16;
    cam.orbit = {
      center: center.clone(),
      angle: ang,
      radius: clamp(hd, 24, 80),
      height: clamp(hgt, 8, 28),
      t: 0,
    };
  }

  /* ---------------- sim events ---------------- */
  function handleEvent(type, data) {
    const sim = game.sim; if (!sim) return;
    if (type === 'impact') {
      sim.shake = Math.max(sim.shake, clamp((data.speed || 0) / 60, 0.05, 0.55));
      if (data.speed > 14) integrityAcc = 99; // refresh HUD integrity immediately
    } else if (type === 'detach') {
      integrityAcc = 99;
    } else if (type === 'fire') {
      integrityAcc = 99;
    } else if (type === 'destroyed') {
      const speedKmh = sim.vel.length() * 3.6;
      crashInfo = { speed: speedKmh, reason: pickCrashReason(sim, speedKmh) };
      crashTimer = 2.1;
      beginOrbit(data.pos || sim.crashPos || sim.pos);
      integrityAcc = 99;
      if (hintTimer > 0) hintTimer = 0.01;
    } else if (type === 'touchdown') {
      sim.shake = Math.max(sim.shake, clamp(Math.abs(data.vs || 0) / 6, 0.05, 0.4));
    }
  }

  debris.onExplosion = (x, y, z, speed) => {
    if (audio.ready) audio.explosion(clamp(0.5 + (speed || 0) * 0.02, 0.4, 1.0));
    const sim = game.sim;
    if (sim) sim.shake = Math.max(sim.shake, clamp((speed || 10) / 40, 0.15, 0.85));
  };

  /* ---------------- build / reset the aircraft ---------------- */
  function disposeSim(sim) {
    if (!sim) return;
    debris.clear();
    for (const p of sim.parts) {
      p.obj.traverse((o) => { if (o.isMesh && o.geometry) o.geometry.dispose(); });
    }
    scene.remove(sim.root);
  }

  function resetMode(mode) {
    mode = mode === 'runway' ? 'runway' : 'air';
    paused = false;
    debugInput = null;
    clockLast = performance.now() / 1000;
    if (game.sim) disposeSim(game.sim);
    fx.clear();
    game.mode = mode;
    const model = buildA320(mats);
    const sim = new AircraftSim({
      model, scene, world, fx, debris, audio,
      onEvent: handleEvent, rng: mulberry32(0x0a320 ^ (mode === 'runway' ? 0x1234 : 0x9e37)),
    });
    game.sim = sim;
    const start = mode === 'runway' ? getRunwayStart(world) : getAirStart(world);
    sim.reset(start);
    // reasonable initial game state on first build
    sim.recomputeAero();
    sim.updateTelemetry(0, 0, 0, sim.vel.length());

    controls.resetInputs(start.throttle ?? 0);
    sim.setThrottle(start.throttle ?? 0);
    sim.setControls({ pitch: 0, roll: 0, yaw: 0, brake: 0 });

    // camera snap to the new aircraft
    cam.inited = false; cam.orbit = null; cam.boost = 0; cam.mode = 0;
    acc = 0;
    crashTimer = -1; crashInfo = null;
    hud.crash.classList.add('hidden');
    integrity = 100; integrityAcc = 0; hudAcc = 0;
    lastGearClass = ''; lastEngineState = '';
    lastWarn = { stall: null, pull: null, over: null, fire: null };
    hintTimer = 14;
    if (hud.hint) hud.hint.classList.remove('fade');
    if (hud.btnView) hud.btnView.title = 'Вид: ' + VIEW_LABELS[cam.mode];

    // drop altitude shadow frustum & camera onto plane
    sun.target.position.copy(sim.pos);
    sun.position.copy(sim.pos).addScaledVector(sunDir, 520);
    updateCamera(0.016, true);
    updateHud();
  }

  /* ---------------- camera ---------------- */
  function updateCamera(dt, snap = false) {
    const sim = game.sim; if (!sim) return;
    const rdt = Math.max(0.0001, Math.min(0.12, dt));

    if (!cam.inited || snap) {
      cam.inited = true;
    }

    let lambda;
    if (!sim.alive) {
      if (!cam.orbit) beginOrbit(sim.crashPos || sim.pos);
      const o = cam.orbit;
      o.t += rdt;
      o.angle += rdt * 0.17;
      o.radius = damp(o.radius, 66, 0.35, rdt);
      o.height = damp(o.height, 25, 0.35, rdt);
      _desired.set(o.center.x + Math.sin(o.angle) * o.radius, o.center.y + o.height, o.center.z + Math.cos(o.angle) * o.radius);
      _look.copy(o.center); _look.y += 3.0;
      // on wide screens the report card sits on the right, so pan the wreck to the left
      if ((camera.aspect || 1.6) > 1.25) {
        const shift = 0.34 * o.radius;
        const rx = Math.cos(o.angle), rz = -Math.sin(o.angle);
        _desired.x += rx * shift; _desired.z += rz * shift;
        _look.x += rx * shift; _look.z += rz * shift;
      }
      lambda = 1.5;
    } else {
      cam.orbit = null;
      _tmpQ.copy(sim.quat);
      // pull the camera back on narrow / portrait screens so the whole aircraft fits
      const asp = camera.aspect || 1.6;
      const fit = asp < 0.75 ? 1.48 : (asp < 1.0 ? 1.3 : (asp < 1.35 ? 1.12 : 1));
      if (cam.mode === 0) {
        _desired.set(6.5 * fit, 9.6 * fit, 39 * fit).applyQuaternion(_tmpQ).add(sim.pos);
        _look.set(0, 2.2, -9).applyQuaternion(_tmpQ).add(sim.pos);
        lambda = 4.2;
      } else if (cam.mode === 1) {
        _desired.set(27 * fit, 8.5 * fit, 11 * fit).applyQuaternion(_tmpQ).add(sim.pos);
        _look.set(0, 1.2, -1).applyQuaternion(_tmpQ).add(sim.pos);
        lambda = 3.2;
      } else {
        _desired.set(0, 2.15, -20.2).applyQuaternion(_tmpQ).add(sim.pos);
        _look.set(0, 1.4, -85).applyQuaternion(_tmpQ).add(sim.pos);
        lambda = 16;
      }
    }

    // terrain clearance
    const minY = world.heightAt(_desired.x, _desired.z) + 2.2;
    if (_desired.y < minY) _desired.y = minY;

    if (snap || (cam.orbit && cam.orbit.t < 0.001 && !cam.inited)) {
      cam.pos.copy(_desired); cam.look.copy(_look);
    } else if (!cam.inited) {
      cam.pos.copy(_desired); cam.look.copy(_look); cam.inited = true;
    }
    cam.boost = Math.max(0, cam.boost - rdt * 2.5);
    const kPos = 1 - Math.exp(-(lambda + cam.boost * 6) * rdt);
    const kLook = 1 - Math.exp(-(lambda * 1.6 + cam.boost * 8) * rdt);
    cam.pos.lerp(_desired, snap ? 1 : kPos);
    cam.look.lerp(_look, snap ? 1 : kLook);
    const floor = world.heightAt(cam.pos.x, cam.pos.z) + 2.0;
    if (cam.pos.y < floor) cam.pos.y = floor;

    camera.position.copy(cam.pos);
    if (sim.shake > 0.002) {
      const s = sim.shake;
      camera.position.x += (Math.random() - 0.5) * s * 2.4;
      camera.position.y += (Math.random() - 0.5) * s * 2.0;
      camera.position.z += (Math.random() - 0.5) * s * 2.4;
      if (!paused || dt > 0) sim.shake *= Math.exp(-3.4 * rdt);
      if (sim.shake < 0.002) sim.shake = 0;
    }
    camera.lookAt(cam.look);
    camera.updateMatrixWorld();
  }

  /* ---------------- simulation stepping ---------------- */
  function stepAll(dt) {
    const sim = game.sim; if (!sim) return;
    const inp = controls.read(dt);
    if (debugInput) {
      for (const k of ['pitch', 'roll', 'yaw', 'brake']) {
        if (debugInput[k] !== undefined) inp[k] = debugInput[k];
      }
    }
    sim.setControls({ pitch: inp.pitch, roll: inp.roll, yaw: inp.yaw, brake: inp.brake });
    sim.step(dt);
    debris.update(dt);
  }

  function updateFlow(dt) {
    const sim = game.sim; if (!sim) return;
    // crash report countdown
    if (crashTimer > 0) {
      crashTimer -= dt;
      if (crashTimer <= 0) {
        crashTimer = -1;
        showCrashReport();
      }
    }
    // hint fade
    if (hintTimer > 0) {
      hintTimer -= dt;
      if (hintTimer <= 0 && hud.hint) hud.hint.classList.add('fade');
    }
    // sun shadow follows the aircraft / crash site
    const focus = sim.alive ? sim.pos : (sim.crashPos || sim.pos);
    sun.target.position.copy(focus);
    sun.position.copy(focus).addScaledVector(sunDir, 520);
    sun.target.updateMatrixWorld();
    // audio
    const t = sim.telemetry;
    audio.update({
      throttle: sim.throttlePos, speed: sim.vel.length(), alive: sim.alive,
      stall: sim.alive && t.stall, thL: sim.aero.thL, thR: sim.aero.thR,
    });
  }

  function updateReal(dt) {
    const sim = game.sim; if (!sim) return;
    // controls -> throttle & inputs
    acc += dt;
    let steps = 0;
    while (acc >= FIXED_DT && steps < 4) {
      stepAll(FIXED_DT); acc -= FIXED_DT; steps++;
    }
    if (acc > FIXED_DT * 2) acc = 0;
    fx.update(dt);
    updateFlow(dt);
    updateCamera(dt);
    // HUD at ~20 Hz
    hudAcc += dt; integrityAcc += dt;
    if (integrityAcc > 0.12) { integrityAcc = 0; integrity = computeIntegrity(sim); }
    if (hudAcc > 0.045) { hudAcc = 0; updateHud(); }
  }

  /* ---------------- input wiring ---------------- */
  const controls = new Controls({
    onFirstGesture: () => { audio.init(); },
    onThrottle: (v) => { game.sim?.setThrottle(v); },
    onBrake: (v) => { game.sim?.setControls({ brake: v }); },
    onJoy: () => { /* read every frame in controls.read() */ },
    onClick: () => { audio.click(); },
    onGear: () => {
      const sim = game.sim; if (!sim || !sim.alive) return;
      const down = sim.toggleGear();
      if (hud.btnGear) { hud.btnGear.classList.toggle('down', down && sim.gearPos > 0.98); hud.btnGear.classList.toggle('transit', sim.gearPos < 0.98 && sim.gearPos > 0.02); }
      lastGearClass = '';
    },
    onView: () => {
      cam.mode = (cam.mode + 1) % VIEW_NAMES.length;
      cam.boost = 1.0;
      if (hud.btnView) hud.btnView.title = 'Вид: ' + VIEW_LABELS[cam.mode];
    },
    onSound: () => {
      audio.init();
      const muted = audio.toggleMute();
      hud.btnSound?.classList.toggle('off', muted);
    },
    onRestart: (mode) => { audio.init(); resetMode(mode); },
    lastMode: () => game.mode,
  });

  window.addEventListener('pointerdown', () => audio.init(), { capture: true, passive: true });
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', () => { clockLast = performance.now() / 1000; });

  function onResize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setPixelRatio(lowQuality ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    fx.setProjection(renderer.domElement.height, camera.fov);
  }
  fx.setProjection(renderer.domElement.height, camera.fov);

  /* ---------------- RAF loop ---------------- */
  function frame(nowMs) {
    requestAnimationFrame(frame);
    const now = nowMs / 1000;
    let dt = now - clockLast;
    clockLast = now;
    if (!(dt > 0)) dt = 0.016;
    dt = Math.min(dt, 0.08);

    if (paused) return; // debug pause: render only on demand via __A320.advance()

    updateReal(dt);
    renderer.render(scene, camera);
    renderFrames++;
    if (renderFrames === 3 && !loadingHidden) {
      loadingHidden = true;
      loadingEl?.classList.add('hidden');
      started = true;
    }
  }

  /* ---------------- debug / test hooks ---------------- */
  const api = {
    info: { renderer: glInfo.renderer, software: glInfo.software, lowQuality },
    get sim() { return game.sim; },
    get world() { return world; },
    get scene() { return scene; },
    get camera() { return camera; },
    get renderer() { return renderer; },
    get fx() { return fx; },
    get debris() { return debris; },
    get audio() { return audio; },
    get controls() { return controls; },
    get cam() { return cam; },
    get paused() { return paused; },
    reset(mode) { paused = false; resetMode(mode || 'air'); },
    pause(v = true) { paused = !!v; clockLast = performance.now() / 1000; },
    advance(seconds) {
      paused = true;
      let left = Math.max(0, seconds);
      while (left > 1e-6) {
        const s = Math.min(FIXED_DT, left);
        stepAll(s); fx.update(s); updateFlow(s); left -= s;
      }
      const camDt = Math.max(0.016, seconds / 8);
      for (let i = 0; i < 8; i++) updateCamera(camDt);
      integrity = computeIntegrity(game.sim); hudAcc = 0; updateHud();
      renderer.render(scene, camera);
    },
    setView(i) { cam.mode = ((i % VIEW_NAMES.length) + VIEW_NAMES.length) % VIEW_NAMES.length; cam.boost = 1.0; },
    setThrottle(t) { controls.setThrottle(t, true); },
    setInput(c) {
      debugInput = c ? { ...c } : null;
      if (debugInput) game.sim?.setControls(debugInput);
    },
    setPose({ x, y, z, yaw, pitch, roll, speed = 110, throttle, gearDown } = {}) {
      const sim = game.sim; if (!sim) return;
      if (x !== undefined) sim.pos.x = x;
      if (y !== undefined) sim.pos.y = y;
      if (z !== undefined) sim.pos.z = z;
      if (yaw !== undefined || pitch !== undefined || roll !== undefined) {
        const e = new THREE.Euler(pitch ?? sim.telemetry.pitch * Math.PI / 180, yaw ?? 0, roll ?? 0, 'YXZ');
        sim.quat.setFromEuler(e);
      }
      sim.vel.set(0, 0, -speed).applyQuaternion(sim.quat);
      sim.omega.set(0, 0, 0);
      if (throttle !== undefined) { sim.setThrottle(throttle); controls.setThrottle(throttle, false); }
      if (gearDown !== undefined) { sim.gearDown = gearDown; sim.gearPos = gearDown ? 1 : 0; }
      sim.syncRoot(0);
    },
    forceBreakup() { game.sim?.beginBreakup(); },
    state() {
      const sim = game.sim; if (!sim) return null;
      const t = sim.telemetry;
      return {
        mode: game.mode, alive: sim.alive, destroyed: sim.destroyed,
        pos: sim.pos.toArray(), speed: sim.vel.length(), kmh: t.kmh, agl: t.agl,
        altM: t.altM, vs: t.vs, pitch: t.pitch, roll: t.roll, hdg: t.hdg,
        grounded: sim.grounded, airborne: sim.airborne, gearPos: sim.gearPos, gearDown: sim.gearDown,
        integrity, partsDetached: sim.partsDetached, partsAttached: sim.parts.filter((p) => p.attached).length,
        debris: debris.activeCount, burningBodies: debris.bodies.filter((b) => b.burning).length,
        burningParts: sim.burningParts.length, maxImpact: sim.maxImpact, maxG: sim.maxG,
        crashOverlay: !hud.crash.classList.contains('hidden'),
        view: VIEW_NAMES[cam.mode], paused, frames: renderFrames,
      };
    },
  };
  window.__A320 = api;

  /* ---------------- go ---------------- */
  resetMode('air');
  if (hud.btnView) hud.btnView.title = 'Вид: ' + VIEW_LABELS[cam.mode];
  setLoad(100, 'Готово');
  requestAnimationFrame((t) => { clockLast = t / 1000; requestAnimationFrame(frame); });
  console.log('[A320 CRASH LAB] ready. renderer:', glInfo.renderer, 'software:', glInfo.software, 'quality:', lowQuality ? 'low' : 'high');
}
