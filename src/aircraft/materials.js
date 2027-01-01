import * as THREE from 'three';

/**
 * Aircraft material set.
 * `simple: true` builds cheaper MeshStandardMaterials (used on software renderers).
 */
export function createAircraftMaterials({ simple = false } = {}) {
  const phys = (o) => {
    if (!simple) return new THREE.MeshPhysicalMaterial(o);
    const { clearcoat, clearcoatRoughness, ...rest } = o;
    if (rest.metalness !== undefined && rest.metalness > 0.5) rest.envMapIntensity = (rest.envMapIntensity ?? 1) * 0.9;
    return new THREE.MeshStandardMaterial(rest);
  };
  const std = (o) => new THREE.MeshStandardMaterial(o);
  const basic = (o) => new THREE.MeshBasicMaterial(o);
  const M = {
    white: phys({ color: 0xf2f4f2, roughness: 0.3, metalness: 0.08, clearcoat: 0.8, clearcoatRoughness: 0.16, envMapIntensity: 0.95 }),
    whiteDull: std({ color: 0xdde1e1, roughness: 0.5, metalness: 0.08 }),
    navy: phys({ color: 0x0b213e, roughness: 0.3, metalness: 0.38, clearcoat: 0.65, clearcoatRoughness: 0.17, envMapIntensity: 1.0 }),
    teal: phys({ color: 0x0ea6bb, roughness: 0.3, metalness: 0.3, clearcoat: 0.6, clearcoatRoughness: 0.2 }),
    wing: phys({ color: 0xb4bdc3, roughness: 0.34, metalness: 0.62, clearcoat: 0.38, clearcoatRoughness: 0.24, envMapIntensity: 1.0 }),
    control: phys({ color: 0xc3cacf, roughness: 0.33, metalness: 0.58, clearcoat: 0.4, clearcoatRoughness: 0.22, envMapIntensity: 1.0 }),
    edge: phys({ color: 0xdde2e5, roughness: 0.17, metalness: 0.96, clearcoat: 0.2, envMapIntensity: 1.2 }),
    seam: std({ color: 0x6f7d86, roughness: 0.45, metalness: 0.6 }),
    belly: std({ color: 0xa9b3ba, roughness: 0.42, metalness: 0.48, envMapIntensity: 0.9 }),
    darkMetal: std({ color: 0x24282d, roughness: 0.42, metalness: 0.82, envMapIntensity: 0.9 }),
    midMetal: std({ color: 0x555d64, roughness: 0.38, metalness: 0.85, envMapIntensity: 1.0 }),
    chrome: std({ color: 0xf2f4f5, roughness: 0.08, metalness: 1.0, envMapIntensity: 1.4 }),
    steel: std({ color: 0xa8afb4, roughness: 0.25, metalness: 0.95, envMapIntensity: 1.2 }),
    gearPaint: std({ color: 0x9ba4aa, roughness: 0.48, metalness: 0.55 }),
    tire: std({ color: 0x131517, roughness: 0.92, metalness: 0.0 }),
    hub: std({ color: 0x8e979d, roughness: 0.32, metalness: 0.85, envMapIntensity: 1.0 }),
    brake: std({ color: 0x3a3f44, roughness: 0.6, metalness: 0.7 }),
    heat: std({ color: 0x534b47, roughness: 0.4, metalness: 0.9, envMapIntensity: 1.0 }),
    exhaust: std({ color: 0x302b29, roughness: 0.5, metalness: 0.85, side: THREE.DoubleSide }),
    glass: phys({ color: 0x06121d, roughness: 0.045, metalness: 0.55, clearcoat: 1.0, clearcoatRoughness: 0.04, envMapIntensity: 1.7, side: THREE.DoubleSide }),
    windowGlass: phys({ color: 0x081a29, roughness: 0.06, metalness: 0.55, clearcoat: 1.0, clearcoatRoughness: 0.05, envMapIntensity: 1.6 }),
    windowFrame: std({ color: 0x12171c, roughness: 0.45, metalness: 0.35 }),
    rubber: std({ color: 0x14171a, roughness: 0.85, metalness: 0.05 }),
    blackMatte: std({ color: 0x070b10, roughness: 0.72, metalness: 0.18 }),
    interior: std({ color: 0x15181b, roughness: 0.85, metalness: 0.1 }),
    fanBlade: std({ color: 0x3e474e, roughness: 0.25, metalness: 0.95, envMapIntensity: 1.3, side: THREE.DoubleSide }),
    fanSpinner: phys({ color: 0xd9dde0, roughness: 0.18, metalness: 0.85, clearcoat: 0.6, envMapIntensity: 1.2 }),
    slat: phys({ color: 0xd2d8dc, roughness: 0.22, metalness: 0.9, clearcoat: 0.3, envMapIntensity: 1.15 }),
    doorFrame: std({ color: 0x6f7c85, roughness: 0.45, metalness: 0.45 }),
    doorPanel: phys({ color: 0xeef1f0, roughness: 0.3, metalness: 0.1, clearcoat: 0.6, clearcoatRoughness: 0.18 }),
    handle: std({ color: 0x2b3238, roughness: 0.35, metalness: 0.7 }),
    redLight: basic({ color: 0xff2d1f, toneMapped: false }),
    greenLight: basic({ color: 0x2aff74, toneMapped: false }),
    whiteLight: basic({ color: 0xffffff, toneMapped: false }),
    beaconLight: basic({ color: 0xff3a1a, toneMapped: false }),
    landingLight: basic({ color: 0xfff4d6, toneMapped: false }),
    logoMat: std({ color: 0xffffff, roughness: 0.38, metalness: 0.25, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
    liveryRight: std({ color: 0xffffff, roughness: 0.32, metalness: 0.2, transparent: true, depthWrite: false, alphaTest: 0.02, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    liveryLeft: std({ color: 0xffffff, roughness: 0.32, metalness: 0.2, transparent: true, depthWrite: false, alphaTest: 0.02, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
  };
  for (const k of Object.keys(M)) M[k].userData.shared = true;
  M.liveryRight.map = null; M.liveryLeft.map = null; M.logoMat.map = null;
  return M;
}
