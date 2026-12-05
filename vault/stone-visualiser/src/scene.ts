// The three.js view: a waterfall island built in millimetres, mapped from the real slab photo, rendered on demand.
// Renders at pixel ratio 1 while the camera moves, then sharpens ~300 ms after it stops ("settle when still").
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { netPos, toUV, waterfallSeamY, type Cut, type Island, type Piece, type Slab } from './mapping';

export type Finish = 'honed' | 'polished';
export type LightPreset = 'daylight' | 'evening' | 'raking' | 'low';

const BASE = import.meta.env.BASE_URL;
const WARM_2700K = 0xffb46b;
const ARRIS = 1; // mm: even "square" edges are eased so they catch a line of light

interface LightSpec {
  hdri: string; env: number;
  lights: (island: Island) => THREE.Light[];
}

function spot(color: number, intensity: number, pos: [number, number, number], target: [number, number, number], angle: number, shadow: boolean) {
  const s = new THREE.SpotLight(color, intensity, 0, angle, 0.6, 2);
  s.position.set(...pos); s.target.position.set(...target);
  if (shadow) { s.castShadow = true; s.shadow.mapSize.set(2048, 2048); s.shadow.radius = 4; s.shadow.bias = -0.0002; }
  return s;
}

const LIGHTS: Record<LightPreset, LightSpec> = {
  daylight: {
    hdri: 'lebombo_1k.hdr', env: 1,
    lights: (i) => {
      const sun = new THREE.DirectionalLight(0xfff4e6, 1.2);
      sun.position.set(-2.5, 3.5, 3); sun.target.position.set(i.L / 2000, 0, i.D / 2000);
      sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); sun.shadow.radius = 8; sun.shadow.bias = -0.0002;
      Object.assign(sun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 0.5, far: 12 });
      return [sun];
    },
  },
  evening: {
    hdri: 'hotel_room_1k.hdr', env: 0.35,
    lights: (i) => [0.25, 0.75].map((f) => spot(WARM_2700K, 40, [i.L * f / 1000, 2.4, i.D / 2000], [i.L * f / 1000, 0, i.D / 2000], 0.6, f === 0.25)),
  },
  raking: {
    hdri: 'studio_small_09_1k.hdr', env: 0.25,
    lights: (i) => [spot(0xffffff, 150, [i.L / 1000 + 1.6, i.H / 1000 + 0.12, i.D / 1000 + 0.9], [i.L / 2000, i.H / 1000, i.D / 2000], 0.35, true)],
  },
  low: {
    hdri: 'hotel_room_1k.hdr', env: 0.08,
    lights: (i) => [spot(WARM_2700K, 18, [i.L / 2000, 2.4, i.D / 2000], [i.L / 2000, 0, i.D / 2000], 0.7, true)],
  },
};

/** A rounded box (1 mm arris) placed in island mm, with every vertex's UV taken from the slab. */
function pieceMesh(piece: Piece, size: [number, number, number], centre: [number, number, number], island: Island, cut: Cut, slab: Slab, mat: THREE.Material) {
  const g = new RoundedBoxGeometry(...size, 2, ARRIS);
  g.translate(...centre);
  const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
  for (let k = 0; k < pos.count; k++) {
    const [u, v] = toUV(netPos(piece, island, [pos.getX(k), pos.getY(k), pos.getZ(k)], [nor.getX(k), nor.getY(k), nor.getZ(k)]), cut, slab);
    uv.setXY(k, u, v);
  }
  const m = new THREE.Mesh(g, mat);
  m.castShadow = m.receiveShadow = true;
  return m;
}

/** Soft dark patch under the island, standing in for ambient occlusion where it meets the floor. */
function contactShadow(island: Island) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.filter = 'blur(18px)'; ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(40, 40, 176, 176);
  const tex = new THREE.CanvasTexture(c);
  const pad = 260; // mm of blur beyond the footprint
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  plane.rotation.x = -Math.PI / 2;
  // only the waterfall end touches the floor; the rest is open underneath
  plane.scale.set((island.T + pad) * (256 / 176), (island.D + pad) * (256 / 176), 1);
  plane.position.set(island.L - island.T / 2, 0.5, island.D / 2);
  return plane;
}

export function createStoneScene(container: HTMLElement) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setPixelRatio(1);
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe8e3db); // neutral warm studio, not the HDRI
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.MeshStandardMaterial({ color: 0xd8d2c8, roughness: 0.95 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
  scene.add(floor);

  const camera = new THREE.PerspectiveCamera(35, 1, 0.05, 50);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.maxPolarAngle = Math.PI / 2 - 0.03; // stay above the floor
  controls.minDistance = 0.15; controls.maxDistance = 9;

  const island: Island = { L: 2400, D: 1000, H: 900, T: 20 };
  const islandGroup = new THREE.Group(); islandGroup.scale.setScalar(0.001); // built in mm, shown in metres
  scene.add(islandGroup);
  camera.position.set(island.L / 1000 + 1.9, 1.75, island.D / 1000 + 2.6);
  controls.target.set(island.L / 2000 + 0.3, 0.6, island.D / 2000);
  controls.update();

  const material = new THREE.MeshPhysicalMaterial({ color: 0xffffff });
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envCache = new Map<string, Promise<THREE.Texture>>();
  let activeLights: THREE.Light[] = [];
  let slab: Slab | null = null;
  const cut: Cut = { x: 0, y: 0 };

  // render on demand; fast while moving, sharp once still
  let settleTimer = 0;
  const render = () => renderer.render(scene, camera);
  const sharpen = () => { renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); render(); };
  controls.addEventListener('change', () => {
    if (renderer.getPixelRatio() !== 1) renderer.setPixelRatio(1);
    render();
    clearTimeout(settleTimer); settleTimer = window.setTimeout(sharpen, 300);
  });
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); sharpen();
  };
  const ro = new ResizeObserver(resize); ro.observe(container);

  function buildIsland() {
    islandGroup.children.forEach((c) => (c as THREE.Mesh).geometry?.dispose());
    islandGroup.clear();
    if (!slab) return;
    const { L, D, H, T } = island;
    islandGroup.add(pieceMesh('top', [L, T, D], [L / 2, H - T / 2, D / 2], island, cut, slab, material));
    islandGroup.add(pieceMesh('waterfall', [T, H - T, D], [L - T / 2, (H - T) / 2, D / 2], island, cut, slab, material));
    islandGroup.add(contactShadow(island));
    const seamY = waterfallSeamY(island, cut, slab);
    if (seamY !== null) { // where the net runs onto the next slab
      const seam = new THREE.Mesh(new THREE.PlaneGeometry(D, 0.8), new THREE.MeshBasicMaterial({ color: 0x3a3530 }));
      seam.rotation.y = Math.PI / 2; seam.position.set(L + 0.1, seamY, D / 2);
      islandGroup.add(seam);
    }
  }

  return {
    async setSlab(next: Slab & { texture: string }, defaultCut: Cut) {
      const tex = await new THREE.TextureLoader().loadAsync(BASE + next.texture);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = tex.wrapT = THREE.MirroredRepeatWrapping;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      material.map?.dispose(); material.map = tex; material.needsUpdate = true;
      slab = next; Object.assign(cut, defaultCut);
      buildIsland(); render(); sharpen();
    },
    setFinish(f: Finish) {
      Object.assign(material, f === 'polished'
        ? { roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.03 }
        : { roughness: 0.62, clearcoat: 0, clearcoatRoughness: 0 });
      sharpen();
    },
    async setLight(p: LightPreset) {
      const spec = LIGHTS[p];
      if (!envCache.has(spec.hdri)) envCache.set(spec.hdri, new HDRLoader().loadAsync(BASE + 'hdri/' + spec.hdri).then((hdr) => {
        const env = pmrem.fromEquirectangular(hdr).texture; hdr.dispose(); return env;
      }));
      const env = await envCache.get(spec.hdri)!;
      scene.environment = env; scene.environmentIntensity = spec.env;
      activeLights.forEach((l) => { scene.remove(l); if ('target' in l) scene.remove((l as THREE.SpotLight).target); l.dispose(); });
      activeLights = spec.lights(island);
      activeLights.forEach((l) => { scene.add(l); if ('target' in l) scene.add((l as THREE.SpotLight).target); });
      sharpen();
    },
    dispose() {
      clearTimeout(settleTimer); ro.disconnect(); controls.dispose(); pmrem.dispose(); renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
