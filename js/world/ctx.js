// Shared build context for forest places: cached glTF + texture loading, quality flag.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

export function makeCtx({ renderer, quality = 'high', base }) {
  const root = base || new URL('../../assets/', import.meta.url).href;
  const gltf = new GLTFLoader();
  const tl = new THREE.TextureLoader();
  const models = new Map(), textures = new Map();
  const aniso = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 1;

  /** Load a Poly Haven model from assets/models/<name>/<name>.gltf. Returns a clone (geometry/materials shared). */
  async function loadModel(name) {
    if (!models.has(name)) {
      models.set(name, gltf.loadAsync(`${root}models/${name}/${name}.gltf`).then((g) => {
        g.scene.traverse((o) => {
          if (o.isMesh) {
            o.castShadow = true; o.receiveShadow = true;
            const m = o.material; if (m && m.map) m.map.anisotropy = aniso;
          }
        });
        return g.scene;
      }));
    }
    const s = await models.get(name);
    return s.clone(true);
  }

  /** Texture from assets/tex/<name>.jpg, e.g. tex('leafy_grass_diff', { repeat: 8, srgb: true }). Cached per name+repeat. */
  function tex(name, { repeat = 1, srgb = false } = {}) {
    const k = name + '|' + repeat + '|' + srgb;
    if (!textures.has(k)) {
      const t = tl.load(`${root}tex/${name}.jpg`);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(repeat, repeat);
      t.anisotropy = aniso;
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      textures.set(k, t);
    }
    return textures.get(k);
  }

  return { THREE, quality, loadModel, tex, aniso, high: quality === 'high' };
}
