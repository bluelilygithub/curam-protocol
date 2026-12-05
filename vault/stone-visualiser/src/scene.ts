// The three.js view: a template built in millimetres (geometry.ts), mapped from the real slab photo, rendered on demand.
// Renders at pixel ratio 1 while anything moves, then sharpens ~300 ms after it stops ("settle when still").
// Moving the cut only rewrites the UV attribute; the geometry stays put.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { build, ISLAND, STUDIO, T, type EdgeId, type Template } from './geometry';
import { computeUVs, type Cut, type Slab, type V2 } from './mapping';

export type Finish = 'honed' | 'polished';
export type LightPreset = 'daylight' | 'evening' | 'raking' | 'low';
export type ViewPreset = 'front' | 'corner' | 'edge' | 'top';

const BASE = import.meta.env.BASE_URL;
const WARM_2700K = 0xffb46b;
interface Box { L: number; D: number; H: number } // the template's extent in mm, for lights and cameras

interface LightSpec { hdri: string; env: number; lights: (b: Box) => THREE.Light[] }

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

/** Camera position and target in metres for each view preset. */
function cameraFor(t: Template, v: ViewPreset): [number[], number[]] {
  if (t.kind === 'island') {
    const L = t.L / 1000, D = ISLAND.D / 1000, H = ISLAND.H / 1000;
    return {
      front: [[L / 2, 1.0, D + 3.6], [L / 2, 0.55, D / 2]],
      corner: [[L + 1.9, 1.75, D + 2.6], [L / 2 + 0.3, 0.6, D / 2]],
      edge: [[L + 0.28, H + 0.14, D + 0.38], [L - 0.04, H - 0.05, D]],
      top: [[L / 2, 4.4, D / 2 + 0.01], [L / 2, H, D / 2]],
    }[v] as [number[], number[]];
  }
  const W = STUDIO.W / 1000, H = STUDIO.H / 1000;
  return {
    front: [[W / 2, H + 0.25, W + 1.1], [W / 2, H - 0.05, W / 2]],
    corner: [[W + 0.6, H + 0.45, W + 0.6], [W - 0.12, H - 0.03, W - 0.12]],
    edge: [[W + 0.13, H + 0.035, W + 0.13], [W, H - 0.012, W]],
    top: [[W / 2, H + 1.5, W / 2 + 0.01], [W / 2, H, W / 2]],
  }[v] as [number[], number[]];
}

/** Soft dark patch on the floor (mm footprint), standing in for ambient occlusion where a piece meets it. */
function contactShadow(x0: number, x1: number, z0: number, z1: number) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.filter = 'blur(18px)'; ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(40, 40, 176, 176);
  const pad = 260, k = 256 / 176; // mm of blur beyond the footprint
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
  plane.rotation.x = -Math.PI / 2;
  plane.scale.set((x1 - x0 + pad) * k, (z1 - z0 + pad) * k, 1);
  plane.position.set((x0 + x1) / 2, 0.5, (z0 + z1) / 2);
  return plane;
}

// phones and tablets get the 2048 px photo (less memory, quicker load)
const SMALL_SCREEN = matchMedia('(pointer: coarse)').matches || screen.width < 1024;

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

  const camera = new THREE.PerspectiveCamera(35, 1, 0.02, 50);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.maxPolarAngle = Math.PI / 2 - 0.03; // stay above the floor
  controls.minDistance = 0.08; controls.maxDistance = 9;

  const group = new THREE.Group(); group.scale.setScalar(0.001); // built in mm, shown in metres
  scene.add(group);

  // Stone material. Where the net crosses a slab edge (UV hits a whole number) a thin dark seam is drawn.
  const material = new THREE.MeshPhysicalMaterial({ color: 0xffffff });
  const slabMm = { value: new THREE.Vector2(1, 1) };
  material.onBeforeCompile = (sh) => {
    sh.uniforms.slabMm = slabMm;
    sh.fragmentShader = 'uniform vec2 slabMm;\n' + sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
#ifdef USE_MAP
{ vec2 e = abs(vMapUv - floor(vMapUv + 0.5)) * slabMm; float m = min(e.x, e.y);
  diffuseColor.rgb *= mix(0.3, 1.0, smoothstep(0.4, 0.8 + fwidth(m), m)); }
#endif`);
  };
  const hairMat = new THREE.LineBasicMaterial({ color: 0x2a2520, transparent: true, opacity: 0.5 });
  const cabinetMat = new THREE.MeshStandardMaterial({ color: 0xcfc8bd, roughness: 0.85 });

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envCache = new Map<string, Promise<THREE.Texture>>();
  let activeLights: THREE.Light[] = [];
  let lightPreset: LightPreset = 'daylight';
  let box: Box = { L: 2200, D: ISLAND.D, H: ISLAND.H };
  let template: Template = { kind: 'island', L: 2200 };
  let slab: Slab | null = null;
  let stone: THREE.Mesh | null = null, net = new Float32Array(0), bookLines = new THREE.Group();
  let cut: Cut = { x: 0, y: 0, rot: 0, fine: 0 }, pivot: V2 = [0, 0], seamZ: number | null = null;

  // render on demand; fast while moving, sharp once still
  let settleTimer = 0;
  const render = () => renderer.render(scene, camera);
  const sharpen = () => { renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); render(); };
  const kick = () => {
    if (renderer.getPixelRatio() !== 1) renderer.setPixelRatio(1);
    render();
    clearTimeout(settleTimer); settleTimer = window.setTimeout(sharpen, 300);
  };
  controls.addEventListener('change', kick);
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); sharpen();
  };
  const ro = new ResizeObserver(resize); ro.observe(container);

  function applyUVs() {
    if (!stone || !slab) return;
    const uv = stone.geometry.attributes.uv as THREE.BufferAttribute;
    computeUVs(net, cut, pivot, slab, seamZ, uv.array as Float32Array);
    uv.needsUpdate = true;
    bookLines.visible = seamZ !== null;
  }

  function applyLights() {
    activeLights.forEach((l) => { scene.remove(l); if ('target' in l) scene.remove((l as THREE.SpotLight).target); l.dispose(); });
    activeLights = LIGHTS[lightPreset].lights(box);
    activeLights.forEach((l) => { scene.add(l); if ('target' in l) scene.add((l as THREE.SpotLight).target); });
  }

  return {
    async setSlab(next: Slab & { texture: string }) {
      const tex = await new THREE.TextureLoader().loadAsync(BASE + (SMALL_SCREEN ? next.texture.replace(/\.jpg$/, '-2048.jpg') : next.texture));
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = tex.wrapT = THREE.MirroredRepeatWrapping; // past the edge: the next slab in the bundle, never tiled
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      material.map?.dispose(); material.map = tex; material.needsUpdate = true;
      slab = next; slabMm.value.set(next.widthMm, next.heightMm);
      applyUVs(); sharpen();
    },
    /** Rebuild the geometry (template, length or edge changed). Call setCut afterwards. */
    setTemplate(t: Template, edge: EdgeId) {
      group.children.forEach((c) => (c as THREE.Mesh).geometry?.dispose());
      group.clear();
      const changedKind = t.kind !== template.kind;
      template = t;
      const b = build(t, edge);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(b.net.length), 2));
      g.setIndex(b.idx);
      net = new Float32Array(b.net);
      stone = new THREE.Mesh(g, material); stone.castShadow = stone.receiveShadow = true;
      group.add(stone);
      const line = (pts: number[]) => new THREE.Line(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), hairMat);
      b.lines.forEach((l) => group.add(line(l)));
      bookLines = new THREE.Group(); b.bookLines.forEach((l) => bookLines.add(line(l)));
      group.add(bookLines);
      if (t.kind === 'island') {
        box = { L: t.L, D: ISLAND.D, H: ISLAND.H };
        group.add(contactShadow(t.L - T, t.L, 0, ISLAND.D)); // only the waterfall end touches the floor
      } else {
        const { W, H } = STUDIO, c = W - 30; // a plain cabinet under the benchtop, set back from the edges
        box = { L: W, D: W, H };
        const cab = new THREE.Mesh(new THREE.BoxGeometry(c, H - T, c), cabinetMat);
        cab.position.set(c / 2, (H - T) / 2, c / 2); cab.castShadow = cab.receiveShadow = true;
        group.add(cab, contactShadow(0, c, 0, c));
      }
      applyLights();
      if (changedKind) this.setView('corner');
      kick();
    },
    setCut(next: Cut, nextPivot: V2, nextSeamZ: number | null) {
      cut = next; pivot = nextPivot; seamZ = nextSeamZ;
      applyUVs(); kick();
    },
    setView(v: ViewPreset) {
      const [p, t] = cameraFor(template, v);
      camera.position.set(p[0], p[1], p[2]); controls.target.set(t[0], t[1], t[2]);
      controls.update(); // fires 'change', which renders
    },
    /** Camera position then target, in whole centimetres (for the design code). */
    getCamera(): number[] {
      return [...camera.position.toArray(), ...controls.target.toArray()].map((m) => Math.round(m * 100));
    },
    setCamera(cm: number[]) {
      camera.position.fromArray(cm.slice(0, 3).map((c) => c / 100)); controls.target.fromArray(cm.slice(3).map((c) => c / 100));
      controls.update(); // also enforces the distance and above-the-floor limits
    },
    setFinish(f: Finish) {
      Object.assign(material, f === 'polished'
        ? { roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.03 }
        : { roughness: 0.62, clearcoat: 0, clearcoatRoughness: 0 });
      sharpen();
    },
    async setLight(p: LightPreset) {
      lightPreset = p;
      const spec = LIGHTS[p];
      if (!envCache.has(spec.hdri)) envCache.set(spec.hdri, new HDRLoader().loadAsync(BASE + 'hdri/' + spec.hdri).then((hdr) => {
        const env = pmrem.fromEquirectangular(hdr).texture; hdr.dispose(); return env;
      }));
      const env = await envCache.get(spec.hdri)!;
      scene.environment = env; scene.environmentIntensity = spec.env;
      applyLights(); sharpen();
    },
    dispose() {
      clearTimeout(settleTimer); ro.disconnect(); controls.dispose(); pmrem.dispose(); renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
