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
const WARM_2700K = 0xffc08a; // a softened warm (~2700K) so honed stone reads warm tan, not tangerine
interface Box { L: number; D: number; H: number } // the template's extent in mm, for lights and cameras

interface LightSpec { hdri: string; env: number; lights: (b: Box) => THREE.Light[] }

function spot(color: number, intensity: number, pos: [number, number, number], target: [number, number, number], angle: number, shadow: boolean, distance = 0) {
  const s = new THREE.SpotLight(color, intensity, distance, angle, 0.6, 2);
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
      Object.assign(sun.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 0.5, far: 14 });
      return [sun];
    },
  },
  evening: {
    hdri: 'hotel_room_1k.hdr', env: 0.4,
    lights: (i) => [0.25, 0.75].map((f) => spot(WARM_2700K, 14, [i.L * f / 1000, 2.4, i.D / 2000], [i.L * f / 1000, 0, i.D / 2000], 0.6, f === 0.25)),
  },
  raking: {
    hdri: 'studio_small_09_1k.hdr', env: 0.25,
    // from beyond the left end, 4 cm above the top and a little in front: grazes the top, rakes along the front edge
    lights: (i) => [spot(0xffffff, 150, [-1.2, i.H / 1000 + 0.04, i.D / 1000 + 0.3], [i.L / 1000, i.H / 1000, i.D / 1000], 0.18, true, i.L / 1000 + 2.5)],
  },
  low: {
    hdri: 'hotel_room_1k.hdr', env: 0.08,
    lights: (i) => [spot(WARM_2700K, 18, [i.L / 2000, 2.4, i.D / 2000], [i.L / 2000, 0, i.D / 2000], 0.7, true)],
  },
};

/** Direction from the target towards the camera for each view preset. The distance comes from fitting the piece. */
const DIRS: Record<Template['kind'], Record<ViewPreset, [number, number, number]>> = {
  island: { front: [0, 0.18, 1], corner: [0.62, 0.38, 0.7], edge: [0.6, 0.4, 0.7], top: [0, 1, 0.002] },
  studio: { front: [0, 0.3, 1], corner: [0.7, 0.45, 0.7], edge: [0.7, 0.2, 0.7], top: [0, 1, 0.002] },
};
const STUDIO_TONE = 0xffffff; // white, to match the page (owner's mockup)
const FILL = 0.8; // the piece fills about 80% of the view

/** A seamless curved studio backdrop: flat floor curving up into the wall all round, one unlit tone, no horizon line. */
function backdrop() {
  const pts: THREE.Vector2[] = [new THREE.Vector2(0, 0)];
  const R0 = 6, Rc = 4; // flat floor radius, then the curve, in metres
  for (let i = 0; i <= 16; i++) { const t = (i / 16) * Math.PI / 2; pts.push(new THREE.Vector2(R0 + Rc * Math.sin(t), Rc - Rc * Math.cos(t))); }
  pts.push(new THREE.Vector2(R0 + Rc, 40));
  const bowl = new THREE.Mesh(new THREE.LatheGeometry(pts, 64), new THREE.MeshBasicMaterial({ color: STUDIO_TONE, side: THREE.BackSide, toneMapped: false }));
  // shadows only: an invisible floor that darkens where shadows fall
  const catcher = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.ShadowMaterial({ opacity: 0.22 }));
  catcher.rotation.x = -Math.PI / 2; catcher.position.y = 0.0002; catcher.receiveShadow = true;
  return { bowl, catcher };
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

/** The Decorate scene, in mm (island top at ISLAND.H, front edge at z = D), styled on the owner's reference photo: a quiet kitchen
 *  (soft-grey floor, a pale cabinet run and wall behind), two small place settings on the back of the top and two charcoal stools.
 *  Neutral pieces only, so the stone supplies the colour and stays mostly uncovered. 'props' is what the camera frames. */
function dinnerSetting(L: number) {
  const { D, H } = ISLAND, g = new THREE.Group(), props = new THREE.Group(); props.name = 'props'; g.add(props);
  const china = new THREE.MeshStandardMaterial({ color: 0xf7f6f3, roughness: 0.3 });
  const steel = new THREE.MeshStandardMaterial({ color: 0xd0d0d0, metalness: 1, roughness: 0.25 });
  const black = new THREE.MeshStandardMaterial({ color: 0x1e1e1e, metalness: 0.6, roughness: 0.45 });
  const fabric = new THREE.MeshStandardMaterial({ color: 0x3a3b3d, roughness: 0.95, side: THREE.DoubleSide });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.02, transparent: true, opacity: 0.22, specularIntensity: 1, clearcoat: 1, side: THREE.DoubleSide, depthWrite: false });
  const floor = new THREE.MeshStandardMaterial({ color: 0xd8d5cf, roughness: 0.8 });
  const pale = new THREE.MeshStandardMaterial({ color: 0xe7e4df, roughness: 0.7 });
  const add = (to: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
    const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; to.add(m); return m;
  };
  const lathe = (pts: number[][], seg = 48) => new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), seg);
  // the room
  const fl = add(g, new THREE.PlaneGeometry(30000, 30000), floor, L / 2, 0, 0); fl.rotation.x = -Math.PI / 2; fl.castShadow = false;
  const z0 = -1100, depth = 600; // a low cabinet run across the aisle, then the wall
  add(g, new THREE.BoxGeometry(L + 3000, 880, depth), pale, L / 2, 440, z0 - depth / 2);
  add(g, new THREE.BoxGeometry(L + 3000, 20, depth + 20), pale, L / 2, 890, z0 - depth / 2 + 10);
  add(g, new THREE.BoxGeometry(L + 3000, 80, depth - 60), new THREE.MeshStandardMaterial({ color: 0x8a8782, roughness: 0.8 }), L / 2, 40, z0 - depth / 2 - 40); // shadow-gap kick
  for (let x = -1500; x <= L + 1500; x += 600) add(g, new THREE.BoxGeometry(3, 860, 2), floor, x, 450, z0 + 1); // door joints
  const wall = add(g, new THREE.PlaneGeometry(30000, 6000), pale, L / 2, 3000, z0 - depth); wall.castShadow = false;
  // two small place settings on the back half of the top
  const plate = lathe([[0, 0], [60, 0], [62, 2], [85, 4], [112, 11], [114, 13], [112, 14], [84, 6], [60, 3], [0, 3]], 64);
  const bowl = lathe([[0, 0], [35, 0], [55, 20], [70, 55], [67, 56], [52, 23], [33, 4], [0, 4]], 48);
  const tumbler = lathe([[0, 0], [33, 0], [35, 4], [38, 100], [39, 104]]);
  for (const f of [0.3, 0.62]) {
    const x = L * f, z = 260;
    add(props, plate, china, x, H, z); add(props, bowl, china, x, H + 6, z);
    add(props, new THREE.BoxGeometry(8, 3, 180), steel, x - 150, H + 1.5, z); // fork
    add(props, new THREE.BoxGeometry(8, 3, 200), steel, x + 150, H + 1.5, z).rotation.y = 0.15; // knife
    add(props, tumbler, glass, x - 140, H, z - 150);
  }
  // two charcoal stools at the front: upholstered seat and curved back, thin black legs, footrest frame
  for (const f of [0.28, 0.58]) {
    const x = L * f, sz = D + 230, seatY = 650, s = new THREE.Group(); s.position.set(x, 0, sz); props.add(s);
    add(s, new THREE.CylinderGeometry(215, 200, 60, 48), fabric, 0, seatY, 0).scale.set(1, 1, 0.9);
    const back = add(s, new THREE.CylinderGeometry(225, 215, 260, 48, 1, true, -Math.PI * 0.4, Math.PI * 0.8), fabric, 0, seatY + 150, 0);
    back.rotation.y = 0; back.scale.set(1, 1, 0.9); // the open side faces -z towards the bench; the back faces the viewer
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const leg = add(s, new THREE.CylinderGeometry(8, 8, seatY + 10, 10), black, dx * 165, seatY / 2, dz * 155);
      leg.rotation.z = dx * 0.06; leg.rotation.x = -dz * 0.06;
    }
    for (const [w, d2, px, pz] of [[360, 8, 0, -165], [360, 8, 0, 165], [8, 340, -175, 0], [8, 340, 175, 0]]) add(s, new THREE.BoxGeometry(w, 8, d2), black, px, 260, pz);
  }
  return g;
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
  scene.background = new THREE.Color(STUDIO_TONE); // matches the backdrop exactly (neither is tone mapped); neutral warm studio, not the HDRI
  const { bowl, catcher } = backdrop();
  scene.add(bowl, catcher);

  const camera = new THREE.PerspectiveCamera(35, 1, 0.02, 50);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.maxPolarAngle = Math.PI / 2 - 0.03; // stay above the floor
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.12, zoomSpeed: 0.5, zoomToCursor: true });

  // plain scroll scrolls the page; Ctrl/⌘ + scroll (and trackpad pinch, which sends ctrlKey) zooms. Touch pinch is untouched.
  const hint = document.createElement('div');
  hint.textContent = navigator.platform.startsWith('Mac') ? 'Use ⌘ + scroll to zoom' : 'Use Ctrl + scroll to zoom';
  Object.assign(hint.style, { position: 'absolute', left: '50%', bottom: '16px', transform: 'translateX(-50%)', padding: '6px 12px', borderRadius: '6px',
    background: 'rgba(43,39,34,0.8)', color: '#fff', fontSize: '14px', pointerEvents: 'none', opacity: '0', transition: 'opacity 200ms' });
  container.appendChild(hint);
  let hintTimer = 0;
  // the pointer shows what a drag will do: open hand over the view, closed while rotating, move arrows while panning, a zoom glass while zooming
  const cv = renderer.domElement; cv.style.cursor = 'grab';
  let dragging = false, cursorTimer = 0;
  const onDown = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    dragging = true; cv.style.cursor = e.button === 2 || e.button === 1 || e.shiftKey || e.ctrlKey || e.metaKey ? 'move' : 'grabbing';
  };
  const onUp = () => { if (dragging) { dragging = false; cv.style.cursor = 'grab'; } };
  cv.addEventListener('pointerdown', onDown);
  window.addEventListener('pointerup', onUp);
  // a faint, permanent reminder of the controls in the corner of the view
  const help = document.createElement('div');
  const mac = navigator.platform.startsWith('Mac');
  help.textContent = matchMedia('(pointer: coarse)').matches ? 'Drag to rotate · Pinch to zoom · Two fingers to pan'
    : `Drag to rotate · Right-drag to pan · ${mac ? '⌘' : 'Ctrl'}+scroll to zoom`;
  Object.assign(help.style, { position: 'absolute', left: '12px', bottom: '10px', fontSize: '11px', color: 'rgba(43,39,34,0.55)', pointerEvents: 'none', userSelect: 'none' });
  container.appendChild(help);
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      if (!dragging) { cv.style.cursor = e.deltaY < 0 ? 'zoom-in' : 'zoom-out'; clearTimeout(cursorTimer); cursorTimer = window.setTimeout(() => (cv.style.cursor = 'grab'), 400); }
      return;
    }
    e.stopPropagation(); // capture phase on the container, so OrbitControls on the canvas never sees it
    hint.style.opacity = '1'; clearTimeout(hintTimer); hintTimer = window.setTimeout(() => (hint.style.opacity = '0'), 1200);
  };
  container.addEventListener('wheel', onWheel, { capture: true });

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
  // damping needs controls.update() every frame until the motion dies away
  let raf = 0;
  const loop = () => { raf = controls.update() ? requestAnimationFrame(loop) : 0; };
  // panning can't take the target out of the piece's box (plus a margin); the camera moves with it
  const panBox = new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 1, 1));
  const before = new THREE.Vector3();
  const kick = () => {
    before.copy(controls.target); controls.target.clamp(panBox.min, panBox.max);
    camera.position.add(before.subVectors(controls.target, before));
    if (camera.position.y < 0.02) camera.position.y = 0.02;
    if (renderer.getPixelRatio() !== 1) renderer.setPixelRatio(1);
    render();
    clearTimeout(settleTimer); settleTimer = window.setTimeout(sharpen, 300);
    if (!raf) raf = requestAnimationFrame(loop);
  };
  controls.addEventListener('change', kick);
  let fitted = true, current: ViewPreset = 'corner'; // fitted: no one has moved the camera since the last fit
  controls.addEventListener('start', () => { fitted = false; });
  renderer.domElement.addEventListener('dblclick', () => { if (!decor) fit(current); });
  const resize = () => {
    const { clientWidth: w, clientHeight: h } = container;
    if (!w || !h) return;
    renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
    if (decor && stone) { fit(current, DECOR_DIR); fitted = false; } else if (fitted && stone) fit(current); else sharpen();
  };
  const ro = new ResizeObserver(resize); ro.observe(container);

  /** Put the camera on the preset's direction at the distance where the piece fills FILL of the view. */
  function fit(v: ViewPreset, dir?: [number, number, number]) {
    if (!stone) return;
    current = v; fitted = true;
    const piece = new THREE.Box3().setFromObject(stone);
    if (dir) piece.union(new THREE.Box3().setFromObject(decor!.getObjectByName('props')!));
    piece.min.y = 0; // include where it meets the floor
    // edge close-up frames a 24 cm cube on the front corner
    const box = v === 'edge' ? new THREE.Box3().setFromCenterAndSize(piece.max, new THREE.Vector3(0.24, 0.24, 0.24)) : piece;
    const target = v === 'edge' ? piece.max.clone() : box.getCenter(new THREE.Vector3());
    const back = new THREE.Vector3(...(dir ?? DIRS[template.kind][v])).normalize();
    const right = new THREE.Vector3(0, 1, 0).cross(back).normalize(), up = back.clone().cross(right);
    const tanV = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * FILL, tanH = tanV * camera.aspect;
    let dist = 0;
    for (let i = 0; i < 8; i++) {
      const p = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(target);
      const z = p.dot(back);
      dist = Math.max(dist, z + Math.abs(p.dot(right)) / tanH, z + Math.abs(p.dot(up)) / tanV);
    }
    const size = piece.getSize(new THREE.Vector3()).length();
    controls.minDistance = size * 0.04; // close enough to read an arris
    controls.maxDistance = Math.min(Math.max(size * 2.5, dist * 1.3), 9); // stays inside the backdrop
    panBox.copy(piece).expandByScalar(size * 0.15); panBox.min.y = 0;
    camera.position.copy(target).addScaledVector(back, dist); controls.target.copy(target);
    controls.update(); // fires 'change', which renders
  }

  // Decorate: a dinner setting and one fixed camera; the visitor cannot rotate or zoom until it is turned off
  let decor: THREE.Group | null = null, saved: number[] = [];
  const DECOR_DIR: [number, number, number] = [0.6, 0.3, 1]; // a low three-quarter view: top, front edge and waterfall end together
  function showDecor() {
    if (decor) { scene.remove(decor); decor.traverse((o) => (o as THREE.Mesh).geometry?.dispose()); }
    decor = dinnerSetting(template.kind === 'island' ? template.L : 2200); decor.scale.setScalar(0.001); scene.add(decor);
    decor.updateMatrixWorld(true); // else the first fit measures the props in mm, not metres, and the camera ends up ~800 m away
    fit(current, DECOR_DIR); fitted = false;
  }

  function applyUVs() {
    if (!stone || !slab) return;
    const uv = stone.geometry.attributes.uv as THREE.BufferAttribute;
    computeUVs(net, cut, pivot, slab, seamZ, uv.array as Float32Array);
    uv.needsUpdate = true;
    bookLines.visible = seamZ !== null;
  }

  async function applyEnv(p: LightPreset) {
    const spec = LIGHTS[p];
    if (!envCache.has(spec.hdri)) envCache.set(spec.hdri, new HDRLoader().loadAsync(BASE + 'hdri/' + spec.hdri).then((hdr) => {
      const env = pmrem.fromEquirectangular(hdr).texture; hdr.dispose(); return env;
    }));
    const env = await envCache.get(spec.hdri)!;
    scene.environment = env; scene.environmentIntensity = spec.env;
    applyLights(); sharpen();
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
      const changedLen = t.kind === 'island' && template.kind === 'island' && t.L !== template.L;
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
      // a new template or a new length refits the camera; changing only the edge or the corner radius keeps the camera exactly where
      // it is, so the object updates in place rather than resizing or repositioning under the view
      if (decor && changedLen) showDecor();
      else if (changedKind) fit('corner');
      else if (changedLen) fit(current);
      kick();
    },
    setCut(next: Cut, nextPivot: V2, nextSeamZ: number | null) {
      cut = next; pivot = nextPivot; seamZ = nextSeamZ;
      applyUVs(); kick();
    },
    setView(v: ViewPreset) { if (!decor) fit(v); else current = v; },
    /** Refit the current preset (Fit button, double-click). */
    fit() { if (!decor) fit(current); },
    /** Decorate on: a dinner setting, in the chosen light, from one fixed viewpoint. Off: everything back as it was. */
    async setDecor(on: boolean) {
      if (on === !!decor) return;
      if (on) {
        saved = this.getCamera(); controls.enabled = false; cv.style.cursor = 'default'; help.style.display = 'none';
        bowl.visible = catcher.visible = false; scene.background = new THREE.Color(0xe7e4df); // the room's own floor and wall take over
        showDecor(); sharpen();
      } else {
        scene.remove(decor!); decor!.traverse((o) => (o as THREE.Mesh).geometry?.dispose()); decor = null;
        controls.enabled = true; cv.style.cursor = 'grab'; help.style.display = '';
        bowl.visible = catcher.visible = true; scene.background = new THREE.Color(STUDIO_TONE);
        this.setCamera(saved);
      }
    },
    /** Zoom buttons: factor < 1 moves closer. */
    zoom(factor: number) {
      if (decor) return;
      const off = camera.position.clone().sub(controls.target);
      off.setLength(THREE.MathUtils.clamp(off.length() * factor, controls.minDistance, controls.maxDistance));
      camera.position.copy(controls.target).add(off); fitted = false;
      controls.update();
    },
    /** Camera position then target, in whole centimetres (for the design code). */
    getCamera(): number[] {
      return [...camera.position.toArray(), ...controls.target.toArray()].map((m) => Math.round(m * 100));
    },
    setCamera(cm: number[]) {
      camera.position.fromArray(cm.slice(0, 3).map((c) => c / 100)); controls.target.fromArray(cm.slice(3).map((c) => c / 100));
      fitted = false;
      controls.update(); // also enforces the distance and above-the-floor limits
    },
    /** A PNG of the current view, for the design PDF. Render at full sharpness first. */
    snapshot(): string {
      sharpen();
      return renderer.domElement.toDataURL('image/png');
    },
    setFinish(f: Finish) {
      Object.assign(material, f === 'polished'
        ? { roughness: 0.06, clearcoat: 1, clearcoatRoughness: 0.03 }
        : { roughness: 0.62, clearcoat: 0, clearcoatRoughness: 0 });
      sharpen();
    },
    async setLight(p: LightPreset) {
      lightPreset = p;
      await applyEnv(p);
    },
    dispose() {
      clearTimeout(settleTimer); clearTimeout(hintTimer); clearTimeout(cursorTimer); cancelAnimationFrame(raf); container.removeEventListener('wheel', onWheel, { capture: true }); hint.remove(); help.remove();
      cv.removeEventListener('pointerdown', onDown); window.removeEventListener('pointerup', onUp); ro.disconnect(); controls.dispose(); pmrem.dispose(); renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
