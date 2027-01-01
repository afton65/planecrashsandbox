import * as THREE from 'three';
import { makeCanvas, canvasTexture, TAU, lerp } from '../utils.js';

export const LIVERY = { zTail: 12.1, zNose: -12.65, thTop: 40, thBot: 150, W: 4096, H: 512 };

function drawLivery(g, W, H, mirror = false) {
  g.save();
  if (mirror) { g.translate(W, 0); g.scale(-1, 1); }
  g.clearRect(0, 0, W, H);
  const { zTail, zNose, thTop, thBot } = LIVERY;
  const xOfZ = (z) => ((zTail - z) / (zTail - zNose)) * W;
  const yOfTh = (th) => ((th - thTop) / (thBot - thTop)) * H;
  const boundary = (u) => 125.5 + 5.0 * Math.sin(u * TAU * 1.15 + 0.8) - 7.5 * u + 2.0 * Math.sin(u * TAU * 2.6 + 0.2);

  // deep navy belly with a gentle wave
  g.beginPath();
  for (let i = 0; i <= 128; i++) {
    const u = i / 128, x = u * W, y = yOfTh(boundary(u));
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  g.lineTo(W, H + 10); g.lineTo(0, H + 10); g.closePath();
  g.fillStyle = '#0b2340'; g.fill();
  // teal ribbon along the belly boundary
  const ribbon = (offset, width, color) => {
    g.beginPath();
    for (let i = 0; i <= 128; i++) { const u = i / 128, x = u * W, y = yOfTh(boundary(u)) - offset; if (i === 0) g.moveTo(x, y); else g.lineTo(x, y); }
    g.strokeStyle = color; g.lineWidth = width; g.lineJoin = 'round'; g.stroke();
  };
  ribbon(17, 13, '#12aec2');
  ribbon(35, 4.5, '#e98a2b');
  ribbon(-1, 3, 'rgba(255,255,255,0.35)');

  // a subtle tail sweep on the rear fuselage (left side of the canvas)
  g.beginPath();
  g.moveTo(xOfZ(12.1), yOfTh(96));
  g.bezierCurveTo(xOfZ(9.2), yOfTh(91), xOfZ(7.6), yOfTh(99), xOfZ(6.1), yOfTh(114));
  g.bezierCurveTo(xOfZ(8.0), yOfTh(108), xOfZ(9.6), yOfTh(102), xOfZ(12.1), yOfTh(108));
  g.closePath();
  g.fillStyle = '#12aec2'; g.fill();

  // NORDLINE title on the forward fuselage
  g.save();
  g.fillStyle = '#0b2340';
  g.font = '400 152px "Russo One", "Arial Black", sans-serif';
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  const titleX = xOfZ(-4.55), titleY = yOfTh(70.5);
  try { g.letterSpacing = '7px'; } catch (e) { /* older engines */ }
  g.fillText('NORDLINE', titleX, titleY);
  // teal accent behind the end of the title
  const tw = g.measureText('NORDLINE').width;
  g.fillStyle = '#12aec2';
  g.fillRect(titleX + tw + 18, titleY - 44, 10, 88);
  g.fillStyle = '#e98a2b';
  g.fillRect(titleX + tw + 34, titleY - 44, 4, 88);
  g.restore();

  // registration on the rear fuselage
  g.save();
  g.fillStyle = '#0b2340';
  g.font = '700 58px "Manrope", "Arial", sans-serif';
  g.textAlign = 'left'; g.textBaseline = 'middle';
  try { g.letterSpacing = '5px'; } catch (e) { /* noop */ }
  g.fillText('RA-320ND', xOfZ(9.95), yOfTh(84.5));
  g.fillStyle = '#12aec2';
  g.fillRect(xOfZ(9.95) - 10, yOfTh(84.5) - 31, 5, 62);
  g.restore();

  // small type near the nose
  g.save();
  g.fillStyle = '#0b2340';
  g.font = '700 28px "Manrope", "Arial", sans-serif';
  g.textAlign = 'right'; g.textBaseline = 'middle';
  g.fillText('AIRBUS A320', xOfZ(-12.25), yOfTh(88.5));
  g.restore();

  g.restore();
}

function drawLogo(g, S) {
  g.clearRect(0, 0, S, S);
  const cx = S * 0.5, cy = S * 0.48;
  // compass ring
  g.strokeStyle = '#16b6c9'; g.lineWidth = S * 0.042; g.beginPath(); g.arc(cx, cy, S * 0.35, 0, TAU); g.stroke();
  g.strokeStyle = '#ffffff'; g.lineWidth = S * 0.018; g.beginPath(); g.arc(cx, cy, S * 0.395, -0.55, 0.55, false); g.stroke();
  g.strokeStyle = '#e98a2b'; g.lineWidth = S * 0.018; g.beginPath(); g.arc(cx, cy, S * 0.395, Math.PI - 0.55, Math.PI + 0.55, false); g.stroke();
  // north arrow sweeping behind the N
  g.save();
  g.translate(cx, cy); g.rotate(-0.62);
  const spike = (len, half) => {
    g.beginPath(); g.moveTo(0, -len); g.lineTo(half, 0); g.lineTo(0, len); g.lineTo(-half, 0); g.closePath();
  };
  g.fillStyle = '#16b6c9'; spike(S * 0.45, S * 0.09); g.fill();
  g.fillStyle = '#ffffff'; spike(S * 0.30, S * 0.045); g.fill();
  g.restore();
  // big N
  g.save();
  g.fillStyle = '#ffffff';
  g.font = '400 236px "Russo One", "Arial Black", sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('N', cx, cy + 4);
  g.restore();
  // tiny stars
  g.fillStyle = '#ffffff';
  for (const [dx, dy, r] of [[-0.34, -0.35, 8], [0.34, -0.35, 8], [0, 0.37, 6]]) {
    g.beginPath(); g.arc(cx + dx * S, cy + dy * S, r, 0, TAU); g.fill();
  }
  // airline name under the emblem
  g.fillStyle = '#ffffff';
  g.font = '400 48px "Russo One", "Arial Black", sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  try { g.letterSpacing = '5px'; } catch (e) { /* noop */ }
  g.fillText('NORDLINE', cx, S * 0.925);
}

export function createLivery(mats) {
  const { W, H } = LIVERY;
  const cR = makeCanvas(W, H), gR = cR.getContext('2d');
  drawLivery(gR, W, H, false);
  const cL = makeCanvas(W, H), gL = cL.getContext('2d');
  drawLivery(gL, W, H, true);
  const tR = canvasTexture(cR, { flipY: false, srgb: true, aniso: 16 });
  const tL = canvasTexture(cL, { flipY: false, srgb: true, aniso: 16 });
  tR.wrapS = tR.wrapT = THREE.ClampToEdgeWrapping;
  tL.wrapS = tL.wrapT = THREE.ClampToEdgeWrapping;
  mats.liveryRight.map = tR; mats.liveryRight.needsUpdate = true;
  mats.liveryLeft.map = tL; mats.liveryLeft.needsUpdate = true;

  const S = 512;
  const cl = makeCanvas(S, S), gl = cl.getContext('2d');
  drawLogo(gl, S);
  const tl = canvasTexture(cl, { flipY: false, srgb: true, aniso: 16 });
  mats.logoMat.map = tl; mats.logoMat.needsUpdate = true;
  return { liveryRight: tR, liveryLeft: tL, logo: tl };
}
