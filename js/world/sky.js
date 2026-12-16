// Time-of-day: a fog-matched sky dome with sun glow and stars, a hazy far tree line on the horizon,
// sun + hemisphere light, fog and image-based lighting (from a physical sky rendered off-screen).
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';

// elev/az in degrees. Colours as hex strings so they can be lerped.
// fog = horizon colour (the sky fades into it), zen = colour high up in the sky.
export const TOD = {
  dawn:      { elev: 3,   az: 100, sun: '#ffb47e', sunI: 1.7, sky: '#9fb1cf', ground: '#2b2b1f', hemiI: 0.75, fog: '#a99f93', zen: '#5d7393', fogD: 0.020, exp: 0.62, turb: 6,  ray: 2.6, mie: 0.010, mieG: 0.88, stars: 0 },
  morning:   { elev: 17,  az: 115, sun: '#ffe2bc', sunI: 2.7, sky: '#b8cde6', ground: '#39392a', hemiI: 0.85, fog: '#93a59f', zen: '#6a8fb8', fogD: 0.013, exp: 0.52, turb: 4,  ray: 1.8, mie: 0.006, mieG: 0.85, stars: 0 },
  noon:      { elev: 50,  az: 165, sun: '#fff5e6', sunI: 3.2, sky: '#c4d9ef', ground: '#44462e', hemiI: 0.9,  fog: '#9bb0b5', zen: '#6f9bcb', fogD: 0.010, exp: 0.47, turb: 3,  ray: 1.2, mie: 0.005, mieG: 0.8,  stars: 0 },
  afternoon: { elev: 30,  az: 215, sun: '#ffe8c6', sunI: 2.9, sky: '#bccee2', ground: '#41402a', hemiI: 0.85, fog: '#a0aca4', zen: '#7698bd', fogD: 0.012, exp: 0.49, turb: 4,  ray: 1.6, mie: 0.006, mieG: 0.85, stars: 0 },
  golden:    { elev: 8,   az: 245, sun: '#ffb266', sunI: 2.6, sky: '#c7b6a6', ground: '#3a3022', hemiI: 0.7,  fog: '#b38f68', zen: '#7d7f96', fogD: 0.016, exp: 0.56, turb: 8,  ray: 2.8, mie: 0.009, mieG: 0.9,  stars: 0 },
  sunset:    { elev: 1.5, az: 255, sun: '#ff7b3e', sunI: 1.8, sky: '#8a7f99', ground: '#2a2220', hemiI: 0.55, fog: '#82605a', zen: '#3f3d5e', fogD: 0.020, exp: 0.62, turb: 10, ray: 3.2, mie: 0.012, mieG: 0.92, stars: 0.15 },
  night:     { elev: -16, az: 270, sun: '#93a9d8', sunI: 0.45, sky: '#2a3a5c', ground: '#0a0d10', hemiI: 0.32, fog: '#0b1220', zen: '#04070f', fogD: 0.026, exp: 0.95, turb: 2,  ray: 0.6, mie: 0.004, mieG: 0.8,  stars: 1 },
};

const _a = new THREE.Color(), _b = new THREE.Color();
export function mixTOD(A, B, f) {
  const o = {};
  for (const k in A) {
    if (typeof A[k] === 'number') o[k] = A[k] + (B[k] - A[k]) * f;
    else o[k] = '#' + _a.set(A[k]).lerp(_b.set(B[k] ?? A[k]), f).getHexString();
  }
  return o;
}

function treelineTexture() {
  const W = 2048, H = 256, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d'); g.fillStyle = '#fff';
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  g.fillRect(0, H * 0.72, W, H * 0.28);
  for (let x = -20; x < W + 20; x += 6 + rnd() * 14) {
    const h = H * (0.32 + rnd() * 0.42), w = h * (0.2 + rnd() * 0.12), base = H * 0.76;
    if (rnd() < 0.18) { // rounded broadleaf crown
      g.beginPath(); g.ellipse(x, base - h * 0.55, w * 1.3, h * 0.42, 0, 0, Math.PI * 2); g.fill();
      g.fillRect(x - 2, base - h * 0.3, 4, h * 0.3);
      continue;
    }
    // spruce: tip + jagged tiers
    g.beginPath(); g.moveTo(x, base - h);
    const tiers = 6 + Math.floor(rnd() * 4);
    for (let t = 1; t <= tiers; t++) { const y = base - h + (h * t) / tiers, ww = (w * t) / tiers; g.lineTo(x + ww, y); g.lineTo(x + ww * 0.45, y - h / tiers * 0.25); }
    for (let t = tiers; t >= 1; t--) { const y = base - h + (h * t) / tiers, ww = (w * t) / tiers; g.lineTo(x - ww * 0.45, y - h / tiers * 0.25); g.lineTo(x - ww, y); }
    g.closePath(); g.fill();
  }
  const t = new THREE.CanvasTexture(c); t.wrapS = THREE.RepeatWrapping; t.repeat.set(5, 1); t.anisotropy = 4;
  return t;
}

export function createSky(scene, renderer, { shadows = true, shadowSize = 2048 } = {}) {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  // sky dome: horizon = fog colour, so distant forest and sky meet without a bright seam
  const domeU = { uHorizon: { value: new THREE.Color() }, uZenith: { value: new THREE.Color() }, uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: new THREE.Color() }, uSunVis: { value: 1 } };
  const dome = new THREE.Mesh(new THREE.SphereGeometry(900, 48, 24), new THREE.ShaderMaterial({
    uniforms: domeU, side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `
      uniform vec3 uHorizon, uZenith, uSunColor, uSunDir; uniform float uSunVis; varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir); float h = d.y;
        vec3 col = mix(uHorizon, uZenith, smoothstep(0.0, 0.55, h));
        col = mix(col, uHorizon * 0.8, smoothstep(0.0, -0.2, h));
        float s = max(dot(d, normalize(uSunDir)), 0.0);
        col += uSunColor * (pow(s, 6.0) * 0.22 + pow(s, 64.0) * 0.5) * uSunVis;
        col += uSunColor * smoothstep(0.9995, 0.99975, s) * 6.0 * uSunVis;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  dome.renderOrder = -10; dome.frustumCulled = false; scene.add(dome);

  // hazy far tree line all around the horizon (two rings for depth)
  const tl = typeof document !== 'undefined' ? treelineTexture() : null;
  const rings = [{ r: 300, h: 70, mix: 0.12 }, { r: 380, h: 90, mix: 0.06 }].map((o) => {
    const m = new THREE.MeshBasicMaterial({ map: tl, alphaTest: 0.5, side: THREE.BackSide, fog: false, color: 0x223024 });
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(o.r, o.r, o.h, 96, 1, true), m);
    mesh.renderOrder = -9; mesh.frustumCulled = false; scene.add(mesh);
    return { mesh, m, ...o };
  });

  // stars for dusk and night
  const SN = 1800, sp = new Float32Array(SN * 3);
  for (let i = 0; i < SN; i++) {
    const u = Math.random(), v = Math.random() * 0.92 + 0.08;
    const th = u * Math.PI * 2, y = v, r = Math.sqrt(1 - y * y);
    sp.set([Math.cos(th) * r * 800, y * 800, Math.sin(th) * r * 800], i * 3);
  }
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
  const starMat = new THREE.PointsMaterial({ color: 0xffffff, size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false });
  const stars = new THREE.Points(sg, starMat); stars.frustumCulled = false; stars.renderOrder = -8; scene.add(stars);

  const hemi = new THREE.HemisphereLight(0xffffff, 0x333322, 0.8); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 2.5);
  sun.castShadow = shadows;
  if (shadows) {
    sun.shadow.mapSize.set(shadowSize, shadowSize);
    const c = sun.shadow.camera; c.left = -28; c.right = 28; c.top = 28; c.bottom = -28; c.near = 1; c.far = 160;
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
  }
  scene.add(sun); scene.add(sun.target);
  scene.fog = new THREE.FogExp2(0x9fb0b0, 0.014);

  const sunDir = new THREE.Vector3(), moonDir = new THREE.Vector3();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene(); const envSky = new Sky(); envSky.scale.setScalar(100); envScene.add(envSky);
  let envRT = null, lastEnvKey = '';
  const dark = new THREE.Color(0x1a2620), tmpC = new THREE.Color();

  function apply(p, { env = true } = {}) {
    const phi = THREE.MathUtils.degToRad(90 - p.elev), th = THREE.MathUtils.degToRad(p.az);
    sunDir.setFromSphericalCoords(1, phi, th);
    sun.color.set(p.sun); sun.intensity = p.sunI * (p.elev < -2 ? 1 : THREE.MathUtils.smoothstep(p.elev, -2, 6) * 0.85 + 0.15);
    hemi.color.set(p.sky); hemi.groundColor.set(p.ground); hemi.intensity = p.hemiI;
    scene.fog.color.set(p.fog); scene.fog.density = p.fogD;
    renderer.toneMappingExposure = p.exp;
    starMat.opacity = p.stars;
    domeU.uHorizon.value.set(p.fog); domeU.uZenith.value.set(p.zen || p.sky);
    domeU.uSunDir.value.copy(sunDir); domeU.uSunColor.value.set(p.sun);
    domeU.uSunVis.value = THREE.MathUtils.smoothstep(p.elev, -6, 2);
    rings.forEach((R) => R.m.color.copy(tmpC.set(p.fog).lerp(dark, p.elev < -2 ? 0.55 : R.mix)));
    // image-based lighting from a physical sky, refreshed only when the light changes noticeably
    const key = Math.round(p.elev * 2) + ':' + Math.round(p.az / 4);
    if (env && key !== lastEnvKey) {
      lastEnvKey = key;
      const eu = envSky.material.uniforms;
      eu.sunPosition.value.copy(sunDir); eu.turbidity.value = p.turb; eu.rayleigh.value = p.ray; eu.mieCoefficient.value = p.mie; eu.mieDirectionalG.value = p.mieG;
      const rt = pmrem.fromScene(envScene, 0, 0.1, 200);
      if (envRT) envRT.dispose();
      envRT = rt; scene.environment = rt.texture;
      scene.environmentIntensity = p.elev < -2 ? 0.18 : 0.5;
    }
  }

  /** Keep the sky, horizon tree line and the sun's shadow frustum centred on what the camera looks at. */
  // the shadow frustum moves in whole shadow-map texels: a sub-texel shift (camera sway, a slow glide) would make every
  // shadow edge on the ground shimmer
  const ax = new THREE.Vector3(), ay = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), snapped = new THREE.Vector3();
  const texel = shadows ? (sun.shadow.camera.right - sun.shadow.camera.left) / shadowSize : 0;
  function follow(target, elev) {
    const d = elev < -2 ? moonDir.copy(sunDir).multiplyScalar(-1).setY(Math.abs(sunDir.y) + 0.6).normalize() : sunDir;
    snapped.copy(target);
    if (texel > 0) {
      ax.crossVectors(up, d); if (ax.lengthSq() < 1e-6) ax.set(1, 0, 0); ax.normalize(); ay.crossVectors(d, ax).normalize();
      const a = target.dot(ax), b = target.dot(ay), c = target.dot(d);
      const sa = Math.round(a / texel) * texel, sb = Math.round(b / texel) * texel;
      snapped.copy(ax).multiplyScalar(sa).addScaledVector(ay, sb).addScaledVector(d, c);
    }
    sun.position.copy(snapped).addScaledVector(d, 70);
    sun.target.position.copy(snapped);
    dome.position.copy(target); stars.position.copy(target);
    rings.forEach((R) => { R.mesh.position.set(target.x, target.y + R.h * 0.5 - 14, target.z); });
  }

  return { sky: dome, sun, hemi, stars, sunDir, apply, follow };
}
