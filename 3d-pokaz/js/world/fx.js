// Reusable GPU effects for forest places: fire (flames, embers/sparks, smoke, glow), fireflies, light shafts,
// dust motes, low mist, dew glints and an "ember" material for burning logs.
// Every factory returns { object, update(t, dt), ...uniforms }. All animation runs in shaders (stateless,
// driven by the `t` uniform), so update() only writes a couple of uniforms — no allocations, no CPU particles.
// Every effect is ONE draw call (instanced quads). Shaders output linear HDR colour and include three's
// tone-mapping + colour-space chunks, so they look the same with direct rendering or an EffectComposer.
import * as THREE from 'three';

// ---------------------------------------------------------------- shared GLSL
export const GLSL_NOISE = /* glsl */`
float fxHash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float fxNoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(fxHash(i), fxHash(i + vec2(1.0, 0.0)), u.x), mix(fxHash(i + vec2(0.0, 1.0)), fxHash(i + vec2(1.0, 1.0)), u.x), u.y); }
float fxFbm(vec2 p){ float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++){ s += a * fxNoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return s; }
float fxNoise3(vec3 p){ return mix(fxNoise(p.xy + floor(p.z) * 17.13), fxNoise(p.xy + (floor(p.z) + 1.0) * 17.13), smoothstep(0.0, 1.0, fract(p.z))); }
`;
const OUT = /* glsl */`
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

// seeded RNG so builds are deterministic (screenshots comparable between runs)
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Instanced unit quad (x,y ∈ [-0.5, 0.5]) with per-instance attributes [{name, size, array}]. */
function quads(count, attrs, segX = 1, segY = 1) {
  const base = new THREE.PlaneGeometry(1, 1, segX, segY);
  const g = new THREE.InstancedBufferGeometry();
  g.index = base.index;
  g.setAttribute('position', base.attributes.position);
  g.setAttribute('uv', base.attributes.uv);
  for (const a of attrs) g.setAttribute(a.name, new THREE.InstancedBufferAttribute(a.array, a.size));
  g.instanceCount = count;
  return g;
}
function fxMesh(geo, mat, renderOrder = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.frustumCulled = false; m.castShadow = false; m.receiveShadow = false; m.renderOrder = renderOrder;
  m.userData.fx = true; // tells batchers to leave it alone
  return m;
}
function seeds4(n, r) { const a = new Float32Array(n * 4); for (let i = 0; i < a.length; i++) a[i] = r(); return a; }
const col = (c) => new THREE.Color(c);

// ---------------------------------------------------------------- flames
/**
 * Flames: a cluster of camera-facing (cylindrical) billboards with a procedural flame shader.
 * opts: { count=6, radius=0.28, height=1.1, width=0.55, intensity=1, seed }
 * returns { object, update(t), uniforms }  — object origin = base of the fire.
 */
export function createFlames({ count = 6, radius = 0.28, height = 1.1, width = 0.55, intensity = 1, seed = 7 } = {}) {
  const r = rng(seed);
  const off = new Float32Array(count * 3), size = new Float32Array(count * 2), sd = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const main = i === 0;
    const a = (i / count) * Math.PI * 2 + r() * 0.8, d = main ? 0 : radius * (0.35 + 0.65 * r());
    off.set([Math.cos(a) * d, main ? 0 : -0.02, Math.sin(a) * d], i * 3);
    const k = main ? 1 : 0.55 + 0.4 * r() * (1 - d / (radius * 1.2));
    size.set([width * (main ? 1.15 : 0.55 + 0.35 * r()), height * k], i * 2);
    sd[i] = r();
  }
  const geo = quads(count, [{ name: 'iOff', size: 3, array: off }, { name: 'iSize', size: 2, array: size }, { name: 'iSeed', size: 1, array: sd }], 1, 6);
  const uniforms = { uTime: { value: 0 }, uIntensity: { value: intensity }, uWind: { value: new THREE.Vector2(0.05, 0) } };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: /* glsl */`
      attribute vec3 iOff; attribute vec2 iSize; attribute float iSeed;
      uniform float uTime; uniform vec2 uWind;
      varying vec2 vUv; varying float vSeed;
      void main(){
        vUv = uv; vSeed = iSeed;
        vec3 c = (modelMatrix * vec4(iOff, 1.0)).xyz;
        float sc = length(modelMatrix[0].xyz);
        vec3 toCam = cameraPosition - c; toCam.y = 0.0; toCam = normalize(toCam);
        vec3 right = vec3(toCam.z, 0.0, -toCam.x);
        float y = uv.y;
        float sway = (sin(uTime * 2.7 + iSeed * 20.0) + 0.6 * sin(uTime * 4.9 + iSeed * 7.0)) * 0.05 * y * y;
        float pulse = 1.0 + 0.12 * sin(uTime * 6.3 + iSeed * 31.0) + 0.08 * sin(uTime * 11.7 + iSeed * 13.0);
        vec3 p = c + right * (position.x * iSize.x + sway) * sc + vec3(uWind.x, 0.0, uWind.y) * y * y * iSize.y * sc;
        p.y += uv.y * iSize.y * pulse * sc;
        p += toCam * 0.05 * sc * (iSeed - 0.5); // tiny depth spread
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime, uIntensity;
      varying vec2 vUv; varying float vSeed;
      ${GLSL_NOISE}
      void main(){
        float y = vUv.y, x = vUv.x * 2.0 - 1.0, t = uTime;
        float n1 = fxFbm(vec2(vUv.x * 2.2 + vSeed * 13.0, y * 1.9 - t * 1.7));
        float n2 = fxFbm(vec2(vUv.x * 4.6 - vSeed * 7.0, y * 3.8 - t * 3.1));
        float bend = (n1 - 0.5) * 1.1 * y;
        float xx = abs(x + bend);
        float w = 0.78 * pow(max(1.0 - y, 0.0), 0.8) * smoothstep(-0.06, 0.22, y) + 0.03;
        float body = 1.0 - smoothstep(w * 0.25, w, xx);
        float heat = body * (1.25 - y * 1.05);
        heat += (n2 - 0.52) * (0.55 + 0.9 * y);
        heat *= smoothstep(0.0, 0.1, y) * (1.0 - smoothstep(0.62, 0.97, y));
        heat *= 1.0 - smoothstep(0.75, 1.0, abs(x));
        heat = clamp(heat, 0.0, 1.0);
        vec3 c = mix(vec3(0.55, 0.06, 0.005), vec3(2.6, 0.62, 0.07), smoothstep(0.08, 0.45, heat));
        c = mix(c, vec3(4.2, 2.1, 0.55), smoothstep(0.45, 0.78, heat));
        c = mix(c, vec3(5.0, 3.9, 2.2), smoothstep(0.8, 1.0, heat));
        float a = smoothstep(0.04, 0.4, heat);
        gl_FragColor = vec4(c * a * uIntensity * 0.55, 1.0);
        ${OUT}
      }`,
  });
  const object = fxMesh(geo, mat, 3);
  return { object, uniforms, update(t) { uniforms.uTime.value = t; } };
}

// ---------------------------------------------------------------- embers / sparks
/**
 * Rising embers or sparks: velocity-stretched glowing billboards (motion-blur streaks).
 * opts: { count=70, rate=0.45 (cycles/s), height=3.2, spread=0.35, size=0.022, swirl=0.6, wind=[0.25,0], hot, cool, brightness=1, seed }
 */
export function createEmbers({ count = 70, rate = 0.45, height = 3.2, spread = 0.35, size = 0.022, swirl = 0.6, wind = [0.25, 0], brightness = 1, hot = '#ffd27a', cool = '#ff3a08', seed = 11 } = {}) {
  const geo = quads(count, [{ name: 'iR', size: 4, array: seeds4(count, rng(seed)) }]);
  const uniforms = {
    uTime: { value: 0 }, uRate: { value: rate }, uHeight: { value: height }, uSpread: { value: spread }, uSize: { value: size },
    uSwirl: { value: swirl }, uWind: { value: new THREE.Vector2(...wind) }, uBright: { value: brightness },
    uHot: { value: col(hot) }, uCool: { value: col(cool) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      attribute vec4 iR;
      uniform float uTime, uRate, uHeight, uSpread, uSize, uSwirl; uniform vec2 uWind;
      varying vec2 vUv; varying float vAge; varying float vFlick;
      vec3 epos(float age, float t, vec4 r){
        float ang = r.z * 6.2831, rad = sqrt(r.w) * uSpread;
        vec3 p = vec3(cos(ang) * rad, 0.1, sin(ang) * rad);
        float rise = 1.0 - (1.0 - age) * (1.0 - age) * 0.55;
        p.y += age * rise * uHeight * (0.45 + 0.9 * r.x);
        float sw = age * uSwirl * (0.4 + r.w);
        p.x += sin(t * (1.1 + r.x * 2.3) + r.y * 40.0) * sw * 0.5 + uWind.x * age * age * 2.0 + cos(ang) * age * 0.4;
        p.z += cos(t * (0.9 + r.z * 2.1) + r.w * 40.0) * sw * 0.5 + uWind.y * age * age * 2.0 + sin(ang) * age * 0.4;
        return p;
      }
      void main(){
        float speed = uRate * (0.6 + 0.8 * iR.x);
        float ph = uTime * speed + iR.y;
        float cyc = floor(ph), age = ph - cyc;
        vec4 r = fract(iR + cyc * vec4(0.618, 0.414, 0.732, 0.236));
        r.y = iR.y;
        float dt = 0.045;
        vec3 p0 = epos(age, uTime, r), p1 = epos(max(age - dt * speed, 0.0), uTime - dt, r);
        vec4 v0 = modelViewMatrix * vec4(p0, 1.0), v1 = modelViewMatrix * vec4(p1, 1.0);
        vec2 d = v0.xy - v1.xy; float len = length(d); d = len > 1e-5 ? d / len : vec2(0.0, 1.0);
        vec2 nrm = vec2(-d.y, d.x);
        float s = uSize * (0.5 + 1.0 * r.x) * (1.0 - age * 0.5);
        float L = max(s, len * 1.3);
        vec4 vp = v0; vp.xy += nrm * position.x * s + d * (position.y - 0.3) * L;
        vUv = uv; vAge = age;
        vFlick = 0.55 + 0.45 * sin(uTime * (14.0 + 30.0 * r.z) + r.w * 60.0);
        gl_Position = projectionMatrix * vp;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uHot, uCool; uniform float uBright;
      varying vec2 vUv; varying float vAge; varying float vFlick;
      void main(){
        vec2 q = (vUv - 0.5) * 2.0;
        float d = length(q);
        float core = smoothstep(1.0, 0.0, d);
        core *= core;
        vec3 c = mix(uHot * 5.0, uCool * 2.2, smoothstep(0.0, 0.75, vAge));
        float fade = smoothstep(0.0, 0.06, vAge) * pow(clamp(1.0 - vAge, 0.0, 1.0), 1.4);
        gl_FragColor = vec4(c * core * fade * vFlick * uBright, 1.0);
        ${OUT}
      }`,
  });
  const object = fxMesh(geo, mat, 4);
  return { object, uniforms, update(t) { uniforms.uTime.value = t; } };
}

// ---------------------------------------------------------------- smoke
/**
 * Soft rising smoke puffs (normal blending). opts: { count=26, rate=0.09, height=5.5, size0=0.35, size1=2.6,
 * opacity=0.22, wind=[0.6,-0.1], base='#6a5444' (lit from below), top='#2a2e36', seed }
 */
export function createSmoke({ count = 26, rate = 0.09, height = 5.5, size0 = 0.35, size1 = 2.6, opacity = 0.22, wind = [0.6, -0.1], base = '#6a5444', top = '#2a2e36', seed = 5 } = {}) {
  const geo = quads(count, [{ name: 'iR', size: 4, array: seeds4(count, rng(seed)) }]);
  const uniforms = {
    uTime: { value: 0 }, uRate: { value: rate }, uHeight: { value: height }, uS0: { value: size0 }, uS1: { value: size1 },
    uOpacity: { value: opacity }, uWind: { value: new THREE.Vector2(...wind) }, uBase: { value: col(base) }, uTop: { value: col(top) },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false,
    vertexShader: /* glsl */`
      attribute vec4 iR;
      uniform float uTime, uRate, uHeight, uS0, uS1; uniform vec2 uWind;
      varying vec2 vUv; varying float vAge; varying vec4 vR;
      void main(){
        float ph = uTime * uRate * (0.8 + 0.4 * iR.x) + iR.y;
        float age = fract(ph);
        vec3 p = vec3((iR.z - 0.5) * 0.25, 0.3, (iR.w - 0.5) * 0.25);
        p.y += age * uHeight * (0.85 + 0.3 * iR.x);
        p.xz += uWind * pow(max(age, 0.0), 1.5) * uHeight * 0.5;
        p.x += sin(uTime * 0.4 + iR.z * 9.0) * 0.35 * age;
        p.z += cos(uTime * 0.33 + iR.w * 9.0) * 0.35 * age;
        float s = mix(uS0, uS1, pow(max(age, 0.0), 0.7));
        float a = iR.z * 6.28 + uTime * (iR.w - 0.5) * 0.4;
        vec2 q = mat2(cos(a), -sin(a), sin(a), cos(a)) * position.xy * s;
        vec4 mv = modelViewMatrix * vec4(p, 1.0); mv.xy += q;
        vUv = uv; vAge = age; vR = iR;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform float uOpacity, uTime; uniform vec3 uBase, uTop;
      varying vec2 vUv; varying float vAge; varying vec4 vR;
      ${GLSL_NOISE}
      void main(){
        vec2 q = (vUv - 0.5) * 2.0;
        float n = fxFbm(vUv * 2.6 + vR.xy * 17.0 + vec2(0.0, -uTime * 0.05));
        float d = length(q) + (n - 0.5) * 0.85;
        float a = smoothstep(1.0, 0.15, d);
        a *= smoothstep(0.0, 0.18, vAge) * (1.0 - smoothstep(0.45, 1.0, vAge));
        vec3 c = mix(uBase, uTop, smoothstep(0.0, 0.5, vAge)) * (0.75 + 0.5 * n);
        gl_FragColor = vec4(c, a * uOpacity);
        ${OUT}
      }`,
  });
  const object = fxMesh(geo, mat, 2);
  return { object, uniforms, update(t) { uniforms.uTime.value = t; } };
}

// ---------------------------------------------------------------- glow sprite
/** Soft additive halo billboard (fire glow, lantern halo). opts: { size=2.4, color='#ff7a2a', intensity=0.6, flicker=0.15 } */
export function createGlow({ size = 2.4, color = '#ff7a2a', intensity = 0.6, flicker = 0.15, seed = 3 } = {}) {
  const geo = quads(1, [{ name: 'iR', size: 4, array: seeds4(1, rng(seed)) }]);
  const uniforms = { uTime: { value: 0 }, uSize: { value: size }, uColor: { value: col(color) }, uI: { value: intensity }, uFlick: { value: flicker } };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      uniform float uSize; varying vec2 vUv;
      void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0); mv.xy += position.xy * uSize; mv.z += uSize * 0.3; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform float uI, uTime, uFlick; varying vec2 vUv;
      void main(){
        float d = length(vUv - 0.5) * 2.0;
        float g = exp(-d * d * 5.0) * 0.8 + exp(-d * 10.0) * 0.5;
        g *= 1.0 - smoothstep(0.85, 1.0, d);
        float f = 1.0 + uFlick * (sin(uTime * 7.3) * 0.6 + sin(uTime * 13.1 + 1.3) * 0.4);
        gl_FragColor = vec4(uColor * g * uI * f, 1.0);
        ${OUT}
      }`,
  });
  const object = fxMesh(geo, mat, 5);
  return { object, uniforms, update(t) { uniforms.uTime.value = t; } };
}

// ---------------------------------------------------------------- ground glow (fire bounce on the floor)
/** Flat additive light pool on the ground. opts: { radius=3.2, color='#ff6a1e', intensity=0.35 } */
export function createGroundGlow({ radius = 3.2, color = '#ff6a1e', intensity = 0.35 } = {}) {
  const geo = new THREE.PlaneGeometry(radius * 2, radius * 2); geo.rotateX(-Math.PI / 2);
  const uniforms = { uTime: { value: 0 }, uColor: { value: col(color) }, uI: { value: intensity } };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform float uI, uTime; varying vec2 vUv;
      void main(){ float d = length(vUv - 0.5) * 2.0; float g = pow(max(1.0 - d, 0.0), 2.2);
        float f = 0.85 + 0.15 * sin(uTime * 9.0) * sin(uTime * 5.3 + 2.0);
        gl_FragColor = vec4(uColor * g * uI * f, 1.0); ${OUT} }`,
  });
  const object = fxMesh(geo, mat, 1);
  object.position.y = 0.03;
  return { object, uniforms, update(t) { uniforms.uTime.value = t; } };
}

// ---------------------------------------------------------------- burning-log material
/**
 * Wraps a MeshStandardMaterial so its surface glows like charcoal: animated glowing cracks, stronger near `center`
 * and low down. opts: { center: Vector3 in the mesh's OBJECT space (e.g. place-group space for merged meshes), radius=0.7, strength=3 }.
 * Returns { material, update(t) }.
 */
export function createEmberMaterial(base, { center = new THREE.Vector3(), radius = 0.7, strength = 3, height = 0.5 } = {}) {
  const material = base.clone();
  const uniforms = { uTime: { value: 0 }, uC: { value: center.clone() }, uR: { value: radius }, uS: { value: strength }, uH: { value: height } };
  material.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vEmP;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvEmP = transformed;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vEmP; uniform float uTime, uR, uS, uH; uniform vec3 uC;\n${GLSL_NOISE}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          vec3 d = vEmP - uC; float r = length(d.xz);
          float near = (1.0 - smoothstep(uR * 0.25, uR, r)) * (1.0 - smoothstep(0.0, uH, d.y));
          float cr = fxNoise(vEmP.xz * 26.0 + vEmP.y * 19.0) * 0.6 + fxNoise(vEmP.xy * 61.0 + vEmP.z * 37.0) * 0.4;
          float pulse = 0.65 + 0.35 * fxNoise(vec2(uTime * 1.6, (vEmP.x + vEmP.z) * 4.0));
          float glow = smoothstep(0.48, 0.85, cr + near * 0.35) * near * pulse;
          diffuseColor.rgb *= 1.0 - near * 0.93;
          totalEmissiveRadiance += vec3(1.0, 0.32, 0.06) * glow * uS + vec3(0.6, 0.12, 0.02) * near * near * pulse * uS * 0.25;
        }`);
  };
  material.customProgramCacheKey = () => 'emberMat';
  return { material, uniforms, update(t) { uniforms.uTime.value = t; } };
}

// ---------------------------------------------------------------- campfire (composite)
/**
 * Complete fire: flames + glow + embers + sparks + smoke + ground glow. Put the returned object at the fire base.
 * opts: { scale=1, smoke=true, high=true, flames:{}, embers:{}, sparks:{}, smokeOpts:{} }
 * returns { object, update(t, dt), parts }
 */
export function createCampfire({ scale = 1, smoke = true, high = true, flames = {}, embers = {}, sparks = {}, smokeOpts = {}, glow = {}, ground = {} } = {}) {
  const object = new THREE.Group();
  const parts = {
    flames: createFlames({ count: high ? 7 : 5, ...flames }),
    glow: createGlow({ size: 2.6, intensity: 0.42, ...glow }),
    embers: createEmbers({ count: high ? 70 : 34, ...embers }),
    sparks: createEmbers({ count: high ? 26 : 12, rate: 0.9, height: 2.2, spread: 0.25, size: 0.012, swirl: 1.2, brightness: 1.6, hot: '#fff0c0', cool: '#ff8a2a', seed: 23, ...sparks }),
    ground: createGroundGlow(ground),
  };
  if (smoke) parts.smoke = createSmoke(smokeOpts);
  parts.glow.object.position.y = 0.45;
  for (const k in parts) object.add(parts[k].object);
  object.scale.setScalar(scale);
  return { object, parts, update(t, dt) { for (const k in parts) parts[k].update(t, dt); } };
}

// ---------------------------------------------------------------- fireflies
/**
 * Blinking fireflies wandering around home points. opts: { count=40, area:{x,z,w,d,y0,y1}, color='#c6ff5a', size=0.05, seed }
 */
export function createFireflies({ count = 40, area = { x: 5, z: -12, w: 14, d: 12, y0: 0.3, y1: 2.6 }, color = '#c8ff63', size = 0.05, intensity = 1, seed = 31 } = {}) {
  const r = rng(seed);
  const home = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) home.set([area.x + (r() - 0.5) * area.w, area.y0 + r() * (area.y1 - area.y0), area.z + (r() - 0.5) * area.d], i * 3);
  const geo = quads(count, [{ name: 'iHome', size: 3, array: home }, { name: 'iR', size: 4, array: seeds4(count, r) }]);
  const uniforms = { uTime: { value: 0 }, uColor: { value: col(color) }, uSize: { value: size }, uI: { value: intensity } };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      attribute vec3 iHome; attribute vec4 iR;
      uniform float uTime, uSize; varying vec2 vUv; varying float vB;
      void main(){
        float t = uTime;
        vec3 p = iHome + vec3(sin(t * (0.21 + 0.2 * iR.x) + iR.y * 30.0) * 0.9 + sin(t * 0.7 + iR.z * 9.0) * 0.25,
                              sin(t * (0.3 + 0.2 * iR.z) + iR.w * 20.0) * 0.35,
                              cos(t * (0.17 + 0.2 * iR.w) + iR.x * 30.0) * 0.9 + cos(t * 0.63 + iR.y * 9.0) * 0.25);
        float ph = t * (0.35 + 0.35 * iR.y) + iR.x * 10.0;
        float b = pow(max(sin(ph * 3.14159), 0.0), 6.0);
        b = max(b, 0.06 + 0.06 * sin(t * 2.0 + iR.z * 20.0));
        vB = b;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        mv.xy += position.xy * uSize * 6.0;
        vUv = uv; gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform float uI; varying vec2 vUv; varying float vB;
      void main(){
        float d = length(vUv - 0.5) * 2.0;
        float core = smoothstep(0.17, 0.0, d), halo = exp(-d * d * 9.0) * 0.45;
        gl_FragColor = vec4(uColor * (core * 5.0 + halo) * vB * uI, 1.0);
        ${OUT}
      }`,
  });
  const object = fxMesh(geo, mat, 6);
  return { object, uniforms, update(t) { uniforms.uTime.value = t; } };
}

// ---------------------------------------------------------------- light shafts (god rays)
/**
 * Volumetric-looking sun shafts: axial billboards along `dir` (direction the light travels), brightest when
 * looking towards the light (forward scattering). opts: { shafts:[{x,y,z,len,w,i}] (start points high in the
 * canopy), dir:[x,y,z], color='#ffd9a0', intensity=1 }
 */
export function createLightShafts({ shafts, dir = [-0.8, -0.5, 0.3], color = '#ffd6a0', intensity = 1, seed = 41 } = {}) {
  const n = shafts.length, r = rng(seed);
  const a0 = new Float32Array(n * 4), a1 = new Float32Array(n * 4);
  shafts.forEach((s, i) => { a0.set([s.x, s.y, s.z, s.len || 18], i * 4); a1.set([s.w || 1, s.i ?? 1, r(), s.taper ?? 1.6], i * 4); });
  const geo = quads(n, [{ name: 'iA', size: 4, array: a0 }, { name: 'iB', size: 4, array: a1 }], 1, 8);
  const uniforms = { uTime: { value: 0 }, uDir: { value: new THREE.Vector3(...dir).normalize() }, uColor: { value: col(color) }, uI: { value: intensity } };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: /* glsl */`
      attribute vec4 iA, iB;
      uniform vec3 uDir; uniform float uTime;
      varying vec2 vUv; varying float vI; varying float vSeed; varying float vView; varying float vLen; varying float vNear;
      void main(){
        vec3 s = (modelMatrix * vec4(iA.xyz, 1.0)).xyz;
        float along = uv.y;            // 0 at the top (start), 1 at the far end
        vec3 c = s + uDir * along * iA.w;
        vec3 V = normalize(cameraPosition - c);
        vec3 side = normalize(cross(uDir, V));
        float w = iB.x * mix(1.0, iB.w, along);
        vec3 p = c + side * position.x * w;
        vUv = vec2(uv.x, along); vI = iB.y; vSeed = iB.z; vLen = iA.w;
        vView = max(dot(-V, -uDir), 0.0);
        vNear = smoothstep(1.5, 6.0, distance(cameraPosition, c));
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform float uI, uTime;
      varying vec2 vUv; varying float vI; varying float vSeed; varying float vView; varying float vLen; varying float vNear;
      ${GLSL_NOISE}
      void main(){
        float x = abs(vUv.x - 0.5) * 2.0;
        float across = exp(-x * x * 3.2) * (1.0 - smoothstep(0.75, 1.0, x));
        float l = vUv.y;
        float ends = smoothstep(0.0, 0.2, l) * (1.0 - smoothstep(0.72, 1.0, l)) * (0.6 + 0.4 * l);
        float streak = 0.55 + 0.6 * fxFbm(vec2(vUv.x * 4.0 + vSeed * 30.0, l * vLen * 0.12 - uTime * 0.03));
        float dust = 0.85 + 0.3 * fxNoise(vec2(vUv.x * 18.0 + vSeed * 9.0, l * vLen * 1.4 + uTime * 0.25));
        float scatter = 0.35 + 1.4 * pow(clamp(vView, 0.0, 1.0), 5.0);
        float a = across * ends * streak * dust * scatter * vI * vNear;
        gl_FragColor = vec4(uColor * a * uI * 0.16, 1.0);
        ${OUT}
      }`,
  });
  const object = fxMesh(geo, mat, 7);
  return { object, uniforms, update(t) { uniforms.uTime.value = t; } };
}

// ---------------------------------------------------------------- dust motes
/** Tiny drifting motes that sparkle when seen against the light. opts: { count=160, area:{x,z,w,d,y0,y1}, sunDir:[x,y,z] (towards the sun), size=0.012 } */
export function createDustMotes({ count = 160, area = { x: 5, z: -11, w: 12, d: 10, y0: 0.3, y1: 4 }, sunDir = [0.8, 0.5, -0.3], color = '#ffe2b0', size = 0.012, intensity = 1, seed = 51 } = {}) {
  const r = rng(seed);
  const home = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) home.set([area.x + (r() - 0.5) * area.w, area.y0 + r() * (area.y1 - area.y0), area.z + (r() - 0.5) * area.d], i * 3);
  const geo = quads(count, [{ name: 'iHome', size: 3, array: home }, { name: 'iR', size: 4, array: seeds4(count, r) }]);
  const uniforms = { uTime: { value: 0 }, uSun: { value: new THREE.Vector3(...sunDir).normalize() }, uColor: { value: col(color) }, uSize: { value: size }, uI: { value: intensity } };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      attribute vec3 iHome; attribute vec4 iR;
      uniform float uTime, uSize; uniform vec3 uSun; varying vec2 vUv; varying float vB;
      void main(){
        float t = uTime;
        vec3 p = iHome + vec3(sin(t * 0.13 + iR.x * 40.0) * 0.5, sin(t * 0.09 + iR.y * 40.0) * 0.4 + t * 0.01 * (iR.z - 0.5), cos(t * 0.11 + iR.z * 40.0) * 0.5);
        vec3 wp = (modelMatrix * vec4(p, 1.0)).xyz;
        vec3 V = normalize(wp - cameraPosition);
        float fwd = pow(max(dot(V, uSun), 0.0), 4.0);
        float tw = 0.5 + 0.5 * sin(t * (1.0 + iR.w * 3.0) + iR.x * 50.0);
        vB = (0.15 + 2.2 * fwd) * (0.4 + 0.6 * tw) * smoothstep(3.0, 1.0, abs(distance(wp, cameraPosition) - 9.0) * 0.25 + 0.5);
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        mv.xy += position.xy * uSize * (0.6 + 0.8 * iR.y) * 4.0;
        vUv = uv; gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform float uI; varying vec2 vUv; varying float vB;
      void main(){ float d = length(vUv - 0.5) * 2.0; float g = smoothstep(1.0, 0.0, d); g *= g;
        gl_FragColor = vec4(uColor * g * vB * uI, 1.0); ${OUT} }`,
  });
  const object = fxMesh(geo, mat, 8);
  return { object, uniforms, update(t) { uniforms.uTime.value = t; } };
}

// ---------------------------------------------------------------- low mist
/**
 * Low-lying mist: upright camera-facing soft noise sheets, faded at their bottom edge (no hard ground line) and
 * near the camera. opts: { banks:[{x,z,w,h,y,a}], color='#d8d2c4', sunColor='#ffd0a0', sunDir:[x,y,z], opacity=0.5 }
 */
export function createMist({ banks, color = '#d6d0c2', sunColor = '#ffc890', sunDir = [0.9, 0.1, -0.2], opacity = 0.5, seed = 61 } = {}) {
  const n = banks.length, r = rng(seed);
  const a0 = new Float32Array(n * 4), a1 = new Float32Array(n * 4);
  banks.forEach((b, i) => { a0.set([b.x, b.y ?? -0.2, b.z, b.a ?? 1], i * 4); a1.set([b.w || 10, b.h || 2.5, r(), r()], i * 4); });
  const geo = quads(n, [{ name: 'iA', size: 4, array: a0 }, { name: 'iB', size: 4, array: a1 }]);
  const uniforms = { uTime: { value: 0 }, uColor: { value: col(color) }, uSunC: { value: col(sunColor) }, uSun: { value: new THREE.Vector3(...sunDir).normalize() }, uOp: { value: opacity } };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false,
    vertexShader: /* glsl */`
      attribute vec4 iA, iB; uniform float uTime;
      varying vec2 vUv; varying vec4 vB; varying float vA; varying float vNear; varying float vSunF;
      uniform vec3 uSun;
      void main(){
        vec3 c = (modelMatrix * vec4(iA.xyz, 1.0)).xyz;
        vec3 toCam = cameraPosition - c; toCam.y = 0.0; float dist = length(toCam); toCam /= max(dist, 1e-3);
        vec3 right = vec3(toCam.z, 0.0, -toCam.x);
        vec3 p = c + right * position.x * iB.x + vec3(0.0, uv.y * iB.y, 0.0);
        p.x += sin(uTime * 0.05 + iB.z * 6.0) * 0.6;
        vUv = uv; vB = iB; vA = iA.w;
        vNear = smoothstep(2.0, 7.0, distance(cameraPosition, p));
        vSunF = pow(max(dot(normalize(p - cameraPosition), uSun), 0.0), 3.0);
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */`
      uniform float uTime, uOp; uniform vec3 uColor, uSunC;
      varying vec2 vUv; varying vec4 vB; varying float vA; varying float vNear; varying float vSunF;
      ${GLSL_NOISE}
      void main(){
        vec2 q = vec2(vUv.x * vB.x * 0.16, vUv.y * vB.y * 0.35);
        float n = fxFbm(q + vec2(uTime * 0.025 + vB.z * 10.0, vB.w * 10.0));
        n = fxFbm(q * 1.3 + n * 1.6 + vec2(-uTime * 0.015, 0.0));
        float edge = smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x);
        float vert = smoothstep(0.0, 0.22, vUv.y) * pow(clamp(1.0 - vUv.y, 0.0, 1.0), 1.6);
        float a = smoothstep(0.25, 0.75, n) * edge * vert * vA * uOp * vNear;
        vec3 c = mix(uColor, uSunC, vSunF * 0.6) * (0.9 + 0.25 * n);
        gl_FragColor = vec4(c, a);
        ${OUT}
      }`,
  });
  const object = fxMesh(geo, mat, 1);
  return { object, uniforms, update(t) { uniforms.uTime.value = t; } };
}

// ---------------------------------------------------------------- dew / glints
/** View-dependent sparkles (dew on grass, frost, wet stones). opts: { points: Float32Array xyz, size=0.01, color, intensity } */
export function createGlints({ points, size = 0.012, color = '#fff4e0', intensity = 1, sunDir = [0.9, 0.1, -0.2], seed = 71 } = {}) {
  const count = points.length / 3;
  const geo = quads(count, [{ name: 'iP', size: 3, array: points }, { name: 'iR', size: 4, array: seeds4(count, rng(seed)) }]);
  const uniforms = { uTime: { value: 0 }, uColor: { value: col(color) }, uSize: { value: size }, uI: { value: intensity }, uSun: { value: new THREE.Vector3(...sunDir).normalize() } };
  const mat = new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */`
      attribute vec3 iP; attribute vec4 iR; uniform float uTime, uSize; uniform vec3 uSun;
      varying vec2 vUv; varying float vB;
      void main(){
        vec3 wp = (modelMatrix * vec4(iP, 1.0)).xyz;
        vec3 V = normalize(cameraPosition - wp);
        vec3 nrm = normalize(vec3(iR.x - 0.5, 0.6 + iR.y, iR.z - 0.5));
        vec3 H = normalize(V + uSun);
        float spec = pow(max(dot(nrm, H), 0.0), 40.0);
        float tw = 0.6 + 0.4 * sin(uTime * (2.0 + iR.w * 4.0) + iR.x * 60.0);
        vB = (spec * 3.0 + 0.04) * tw * smoothstep(30.0, 6.0, length(cameraPosition - wp));
        vec4 mv = viewMatrix * vec4(wp, 1.0);
        mv.xy += position.xy * uSize * (1.0 + 2.0 * spec);
        vUv = uv; gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform float uI; varying vec2 vUv; varying float vB;
      void main(){ vec2 q = abs(vUv - 0.5) * 2.0; float d = length(q);
        float g = smoothstep(1.0, 0.0, d); g = g * g + max(0.0, 1.0 - q.x * 8.0) * max(0.0, 1.0 - q.y) * 0.4 + max(0.0, 1.0 - q.y * 8.0) * max(0.0, 1.0 - q.x) * 0.4;
        gl_FragColor = vec4(uColor * g * vB * uI, 1.0); ${OUT} }`,
  });
  const object = fxMesh(geo, mat, 8);
  return { object, uniforms, update(t) { uniforms.uTime.value = t; } };
}

/** Group several effects into one updater. */
export function fxGroup(list) {
  return (t, dt) => { for (let i = 0; i < list.length; i++) list[i].update(t, dt); };
}
