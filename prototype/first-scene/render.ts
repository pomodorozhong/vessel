// 畫面草稿，不是引擎程式。見 first-scene/README.md。
// 用 three.js 把 2D 的模擬畫成 3D：固定角度的俯視鏡頭、一支共用的單位 shader、每種風格各自的後製。
// 效能沒有量過，也不代表引擎的做法（引擎的繪製在 prototype/src/）。
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FIELD, rng, type Ev, type Sim, type Unit } from './sim';
import { GROUND, type Style } from './styles';

// 顏色一律當成顯示用的 sRGB 數值直接寫出去，不做色彩空間轉換：這樣 canvas 畫的貼圖和 shader 裡的顏色對得起來。
THREE.ColorManagement.enabled = false;

const PITCH = (58 * Math.PI) / 180;
const LIGHT = new THREE.Vector3(-0.5, 0.8, 0.45).normalize();

const VERT = /* glsl */ `
uniform float uTime; uniform float uWind;
varying vec3 vN; varying vec3 vC; varying vec2 vUv; varying vec3 vW;
void main(){
  mat4 m = modelMatrix;
  #ifdef USE_INSTANCING
  m = m * instanceMatrix;
  #endif
  vC = vec3(1.);
  #ifdef USE_INSTANCING_COLOR
  vC = instanceColor;
  #endif
  vec4 wp = m * vec4(position, 1.);
  wp.x += sin(uTime*1.7 + wp.x*.35 + wp.z*.3) * uWind * position.y;
  wp.z += cos(uTime*1.3 + wp.x*.3) * uWind * position.y * .5;
  vN = normalize(mat3(m) * normal); vUv = uv; vW = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}`;
const FRAG = /* glsl */ `
uniform vec3 uColor; uniform vec3 uLight; uniform vec3 uDark; uniform vec3 uRim;
uniform float uBands; uniform float uRimK; uniform float uSpec; uniform float uFlat; uniform float uUseMap;
uniform sampler2D uMap;
varying vec3 vN; varying vec3 vC; varying vec2 vUv; varying vec3 vW;
void main(){
  vec3 base = uColor * vC;
  if(uUseMap > .5){ vec4 t = texture2D(uMap, vUv); if(t.a < .5) discard; base *= t.rgb; }
  if(max(vC.r, max(vC.g, vC.b)) > 1.5){ gl_FragColor = vec4(vC/4., 1.); return; }   // 受擊閃一下：實例顏色乘 4 當作記號
  if(uFlat > .5){ gl_FragColor = vec4(base, 1.); return; }
  vec3 n = normalize(vN); vec3 v = normalize(cameraPosition - vW);
  float l = dot(n, uLight)*.5+.5;
  if(uBands > 1.5) l = min(1., floor(l*uBands)/(uBands-1.));
  vec3 c = mix(base*uDark, base, l);
  c += uRim*uRimK*pow(1.-max(dot(n, v), 0.), 2.5);
  c += uSpec*pow(max(dot(reflect(-uLight, n), v), 0.), 24.);
  gl_FragColor = vec4(c, 1.);
}`;
/** 後製 shader 的共用部分。每種風格只寫自己的 stylize()。 */
const POST_HEAD = /* glsl */ `
uniform sampler2D tColor; uniform sampler2D tDepth; uniform vec2 uRes; uniform vec2 uPan;
uniform float uTime; uniform float uFlash; uniform vec3 uFlashCol; uniform float uNear; uniform float uFar;
varying vec2 vUv;
float hash(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.-2.*f); return mix(mix(hash(i), hash(i+vec2(1.,0.)), f.x), mix(hash(i+vec2(0.,1.)), hash(i+vec2(1.,1.)), f.x), f.y); }
float fbm(vec2 p){ float a = .5, s = 0.; for(int i=0;i<4;i++){ s += a*noise(p); p *= 2.03; a *= .5; } return s; }
float lum(vec3 c){ return dot(c, vec3(.299,.587,.114)); }
vec3 sat(vec3 c, float k){ return mix(vec3(lum(c)), c, k); }
vec3 scene(vec2 uv){ return texture2D(tColor, uv).rgb; }
float ld(vec2 uv){ float z = texture2D(tDepth, uv).x*2.-1.; return 2.*uNear*uFar/(uFar+uNear-z*(uFar-uNear)); }
// 描邊：深度的二階差分，平的地面是 0，只有物體的輪廓會跳出來
float edge(vec2 uv, float w){ vec2 o = w/uRes; float c = ld(uv);
  float e = abs(ld(uv+vec2(o.x,0.))+ld(uv-vec2(o.x,0.))-2.*c) + abs(ld(uv+vec2(0.,o.y))+ld(uv-vec2(0.,o.y))-2.*c);
  return smoothstep(.004, .012, e/c); }
float vig(vec2 uv, float k){ vec2 d = uv-.5; return 1.-k*dot(d,d)*2.; }
vec3 blur(vec2 uv, float r){ vec2 o = r/uRes; vec3 c = scene(uv)*.25;
  c += (scene(uv+o*vec2(1.,0.))+scene(uv-o*vec2(1.,0.))+scene(uv+o*vec2(0.,1.))+scene(uv-o*vec2(0.,1.)))*.125;
  c += (scene(uv+o*vec2(.7,.7))+scene(uv-o*vec2(.7,.7))+scene(uv+o*vec2(.7,-.7))+scene(uv-o*vec2(.7,-.7)))*.0625;
  return c; }
`;
const POST_MAIN = /* glsl */ `
void main(){ gl_FragColor = vec4(mix(stylize(vUv), uFlashCol, uFlash), 1.); }`;

interface Part { x: number; y: number; z: number; vx: number; vy: number; vz: number; t: number; life: number; col: number }
interface Arc { x: number; z: number; face: number; t: number; col: number; big: boolean }
interface Stain { x: number; z: number; t: number; s: number }
interface Word { x: number; z: number; t: number; s: string; rot: number; big: boolean }
type Inst = THREE.InstancedMesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.computeVertexNormals(); return n; };
const at = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);
const lathe = (pts: number[][]) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), 12);
const merge = (gs: THREE.BufferGeometry[]) => mergeGeometries(gs.map((g) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; }))!;

/** 三種角色的幾何：己方瘦長帶矛，敵軍矮壯有角，神眷者較高、拿杖。單看輪廓就要分得出敵我。 */
function unitGeo(kind: Style['unit']): { hero: THREE.BufferGeometry; ally: THREE.BufferGeometry; foe: THREE.BufferGeometry } {
  if (kind === 'cutout') {
    const g = () => { const p = new THREE.PlaneGeometry(1.7, 2.1); p.translate(0, 1.05, 0); p.rotateX(-0.5); return p; };
    return { hero: g(), ally: g(), foe: g() };
  }
  if (kind === 'pawn') {
    const base = () => flat(at(new THREE.CylinderGeometry(0.4, 0.46, 0.16, 6), 0, 0.08, 0));
    const ally = merge([base(), flat(at(new THREE.ConeGeometry(0.3, 0.85, 5), 0, 0.58, 0)), flat(at(new THREE.IcosahedronGeometry(0.2, 0), 0, 1.08, 0)), flat(at(new THREE.CylinderGeometry(0.03, 0.03, 1.5, 4), 0.3, 0.85, 0))]);
    const foe = merge([base(), flat(at(new THREE.CylinderGeometry(0.24, 0.38, 0.62, 4), 0, 0.47, 0)), flat(at(new THREE.OctahedronGeometry(0.25, 0), 0, 0.98, 0))]);
    const hero = merge([base(), flat(at(new THREE.ConeGeometry(0.34, 1.0, 6), 0, 0.66, 0)), flat(at(new THREE.IcosahedronGeometry(0.22, 0), 0, 1.22, 0)), flat(at(new THREE.OctahedronGeometry(0.12, 0), 0, 1.56, 0))]);
    return { hero, ally, foe };
  }
  if (kind === 'blob') {
    const s = (r: number, x: number, y: number, z: number) => at(new THREE.SphereGeometry(r, 14, 10), x, y, z);
    const ally = merge([s(0.42, 0, 0.4, 0), s(0.27, 0, 0.98, 0), s(0.13, 0, 1.28, 0)]);
    const foe = merge([s(0.48, 0, 0.44, 0), s(0.3, 0, 1.0, 0), s(0.13, 0, 1.26, 0.2), s(0.13, 0, 1.26, -0.2)]);
    const hero = merge([s(0.46, 0, 0.44, 0), s(0.3, 0, 1.08, 0), s(0.16, 0, 1.42, 0), s(0.1, 0.4, 0.7, 0)]);
    return { hero, ally, foe };
  }
  const horn = (z: number) => { const c = new THREE.ConeGeometry(0.07, 0.34, 5); c.rotateX(z > 0 ? 0.6 : -0.6); return at(c, 0, 1.08, z); };
  const ally = merge([lathe([[0, 0], [0.3, 0], [0.34, 0.25], [0.24, 0.62], [0.13, 0.74], [0.21, 0.84], [0.22, 0.97], [0.13, 1.1], [0, 1.14]]), at(new THREE.CylinderGeometry(0.03, 0.03, 1.7, 5), 0.34, 0.9, 0), at(new THREE.ConeGeometry(0.07, 0.22, 5), 0.34, 1.86, 0)]);
  const foe = merge([lathe([[0, 0], [0.42, 0], [0.48, 0.28], [0.42, 0.58], [0.23, 0.7], [0.28, 0.78], [0.31, 0.9], [0.2, 1.0], [0, 1.04]]), horn(0.22), horn(-0.22)]);
  const hero = merge([lathe([[0, 0], [0.4, 0], [0.36, 0.3], [0.2, 0.7], [0.12, 0.8], [0.2, 0.9], [0.21, 1.02], [0.12, 1.14], [0, 1.18]]), at(new THREE.CylinderGeometry(0.035, 0.035, 1.5, 5), 0.38, 0.75, 0), at(new THREE.OctahedronGeometry(0.11, 0), 0.38, 1.6, 0)]);
  return { hero, ally, foe };
}

/** 皮影風格的剪影貼圖：白色的形狀加鏤空，顏色由材質乘上去。 */
function puppetTex(role: 'hero' | 'ally' | 'foe' | 'tree'): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = 128; c.height = 160; const g = c.getContext('2d')!;
  g.fillStyle = g.strokeStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
  const tri = (...p: number[]) => { g.beginPath(); g.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]); g.closePath(); g.fill(); };
  const seg = (w: number, ...p: number[]) => { g.lineWidth = w; g.beginPath(); g.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]); g.stroke(); };
  if (role === 'tree') {
    seg(10, 64, 158, 64, 80);
    for (const [x, y, r] of [[64, 60, 34], [36, 84, 24], [92, 84, 24], [64, 30, 22]]) { g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }
    g.globalCompositeOperation = 'destination-out';
    for (const [x, y] of [[64, 58], [40, 84], [90, 84], [64, 30]]) for (let a = 0; a < 6.2; a += 1.05) { g.beginPath(); g.ellipse(x + Math.cos(a) * 11, y + Math.sin(a) * 11, 5, 2.5, a, 0, 7); g.fill(); }
  } else {
    const wide = role === 'foe' ? 40 : role === 'hero' ? 36 : 30;
    tri(64, 50, 64 + wide, 152, 64 - wide, 152);
    g.beginPath(); g.arc(64, 38, role === 'foe' ? 17 : 14, 0, 7); g.fill();
    seg(8, 60, 72, 100, 86);
    if (role === 'ally') { tri(36, 30, 92, 30, 64, 8); seg(4, 102, 154, 106, 6); tri(106, 0, 114, 22, 98, 22); }
    if (role === 'foe') { seg(6, 50, 26, 40, 6, 52, 12); seg(6, 78, 26, 88, 6, 76, 12); g.lineWidth = 7; g.beginPath(); g.arc(92, 62, 30, -1.5, 0.5); g.stroke(); }
    if (role === 'hero') { tri(48, 28, 52, 4, 60, 22, 64, 0, 68, 22, 76, 4, 80, 28); tri(60, 66, 14, 110, 34, 116); tri(68, 66, 122, 104, 104, 116); seg(4, 104, 156, 104, 30); g.lineWidth = 4; g.beginPath(); g.arc(104, 22, 10, 0, 7); g.stroke(); }
    g.globalCompositeOperation = 'destination-out';
    for (let row = 0; row < 4; row++) for (let k = -row - 1; k <= row + 1; k++) { const x = 64 + k * 13, y = 84 + row * 17; g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x + 4, y); g.lineTo(x, y + 5); g.lineTo(x - 4, y); g.closePath(); g.fill(); }
    g.beginPath(); g.ellipse(70, 36, 5, 2, 0, 0, 7); g.fill();
  }
  const t = new THREE.CanvasTexture(c); t.anisotropy = 4; return t;
}

export class View {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private cam = new THREE.PerspectiveCamera(40, 1, 1, 400);
  private rt: THREE.WebGLRenderTarget;
  private postScene = new THREE.Scene();
  private postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private post!: THREE.ShaderMaterial;
  private quad: THREE.Mesh;
  private uTime = { value: 0 };
  private o2: CanvasRenderingContext2D;
  private vw = 1; private vh = 1;
  private style!: Style;
  private tx = 0; private tz = 0;
  private flash = 0; private flashCol = new THREE.Color();
  private parts: Part[] = []; private arcs: Arc[] = []; private stains: Stain[] = []; private words: Word[] = [];
  private lastWord = 0; private poseTick = -1; private wall = 0;
  private m!: {
    allies: Inst; foes: Inst; hero: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; halo: THREE.Mesh; core: THREE.Mesh; shadows: THREE.InstancedMesh;
    shots: Inst; orbs: Inst; parts: Inst; arcs: Inst; stains: Inst | null; ring: THREE.Mesh; weather: THREE.Points | null; wv: Float32Array | null;
  };
  private M = new THREE.Matrix4(); private Q = new THREE.Quaternion(); private Q2 = new THREE.Quaternion(); private V = new THREE.Vector3(); private S = new THREE.Vector3(); private C = new THREE.Color();
  private readonly Y = new THREE.Vector3(0, 1, 0); private readonly Z = new THREE.Vector3(0, 0, 1);

  constructor(private gl: HTMLCanvasElement, private overlay: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas: gl, antialias: false, preserveDrawingBuffer: true });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.rt = new THREE.WebGLRenderTarget(4, 4, { samples: 4, depthTexture: new THREE.DepthTexture(4, 4) });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)); this.quad.frustumCulled = false; this.postScene.add(this.quad);
    this.o2 = overlay.getContext('2d')!;
  }

  private mat(color: number, o: { flat?: boolean; wind?: number; map?: THREE.Texture; side?: THREE.Side; plain?: boolean } = {}): THREE.ShaderMaterial {
    const s = this.style.shade;
    return new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, side: o.side ?? THREE.FrontSide,
      uniforms: {
        uTime: this.uTime, uWind: { value: o.wind ?? 0 }, uColor: { value: new THREE.Color(color) }, uLight: { value: LIGHT }, uDark: { value: new THREE.Color(s.dark) },
        uRim: { value: new THREE.Color(s.rim) }, uBands: { value: s.bands }, uRimK: { value: o.plain ? 0 : s.rimK }, uSpec: { value: o.plain ? 0 : s.spec },
        uFlat: { value: o.flat || s.flat ? 1 : 0 }, uUseMap: { value: o.map ? 1 : 0 }, uMap: { value: o.map ?? null },
      },
    });
  }
  private inst(geo: THREE.BufferGeometry, mat: THREE.ShaderMaterial, n: number, order = 0): Inst {
    const m = new THREE.InstancedMesh(geo, mat, n); m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3).fill(1), 3);
    m.frustumCulled = false; m.count = 0; m.renderOrder = order; this.scene.add(m); return m;
  }
  private add<T extends THREE.Object3D>(o: T, x = 0, y = 0, z = 0, s = 1, ry = 0, parent: THREE.Object3D = this.scene): T { o.position.set(x, y, z); o.scale.setScalar(s); o.rotation.y = ry; parent.add(o); return o; }

  /** 換風格：整個場景重建。佈景的位置由同一個種子決定，所以每種風格看到的是同一個地方。 */
  setStyle(st: Style) {
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh; m.geometry?.dispose();
      for (const mat of Array.isArray(m.material) ? m.material : m.material ? [m.material] : []) { const u = (mat as THREE.ShaderMaterial).uniforms; u?.uMap?.value?.dispose?.(); (mat as THREE.Material & { map?: THREE.Texture }).map?.dispose(); mat.dispose(); }
    });
    this.scene.clear(); this.post?.dispose();
    this.style = st; this.parts = []; this.arcs = []; this.stains = []; this.words = []; this.poseTick = -1; this.flash = 0;
    const pal = st.pal, R = rng(7);
    this.cam.fov = st.fov;

    // 地面：一張用 canvas 畫出來的貼圖
    const gc = document.createElement('canvas'); gc.width = GROUND.w; gc.height = GROUND.h; const g2 = gc.getContext('2d')!;
    st.ground({ g: g2, R: rng(11), X: (x) => (x + GROUND.margin) * GROUND.scale, Y: (y) => (y + GROUND.margin) * GROUND.scale, S: GROUND.scale, W: GROUND.w, H: GROUND.h });
    const px = g2.getImageData(3, 3, 1, 1).data; this.renderer.setClearColor(new THREE.Color(px[0] / 255, px[1] / 255, px[2] / 255), 1);
    const gt = new THREE.CanvasTexture(gc); gt.anisotropy = 8;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(GROUND.w / GROUND.scale, GROUND.h / GROUND.scale).rotateX(-Math.PI / 2), this.mat(0xffffff, { flat: true, map: gt }));
    this.add(ground, FIELD.w / 2, 0, FIELD.h / 2);

    const decal = (geo: THREE.BufferGeometry, color: number, opacity: number, order: number) => { const m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }); const o = new THREE.Mesh(geo.rotateX(-Math.PI / 2), m); o.renderOrder = order; return o; };
    const ring = this.add(decal(new THREE.RingGeometry(0.97, 1, 80), pal.ring, 0.55, 2), 0, 0.03, 0);

    // 佈景：場地南北兩側的樹與石頭
    const crown = pal.crown.map((c) => this.mat(c, { wind: st.grass ? 0.035 : 0, plain: true })), trunk = this.mat(pal.trunk, { plain: true }), rock = this.mat(pal.rock, { plain: true });
    const cyl = (a: number, b: number, h: number, n: number, y: number) => at(new THREE.CylinderGeometry(a, b, h, n), 0, y, 0);
    const cone = (r: number, h: number, n: number, y: number) => at(new THREE.ConeGeometry(r, h, n), 0, y, 0);
    const card = st.tree === 'card' ? this.mat(pal.crown[0], { map: puppetTex('tree'), side: THREE.DoubleSide }) : null;
    const G: Record<string, THREE.BufferGeometry> = {
      rock: new THREE.DodecahedronGeometry(1, 0),
      cone0: cyl(0.16, 0.24, 1.3, 6, 0.65), cone1: cone(1, 1.7, 7, 1.85), cone2: cone(0.78, 1.3, 7, 2.75),
      low0: flat(cyl(0.2, 0.28, 1, 5, 0.5)), low1: flat(cone(1.1, 2.3, 5, 2.1)),
      pil0: cyl(0.5, 0.56, 1, 8, 0.5), pil1: at(new THREE.BoxGeometry(1.4, 0.3, 1.4), 0, 1.15, 0),
      block: at(new THREE.BoxGeometry(1.5, 1, 1.5), 0, 0.5, 0),
      pine0: cyl(0.07, 0.12, 2.4, 5, 1.2), pine1: cone(1.25, 0.5, 9, 1.3), pine2: cone(0.95, 0.5, 9, 1.9), pine3: cone(0.6, 0.6, 9, 2.5),
      card: (() => { const p = new THREE.PlaneGeometry(3.2, 4); p.translate(0, 2, 0); p.rotateX(-0.5); return p; })(),
      tier1: flat(cone(1.4, 0.9, 6, 1.4)), tier2: flat(cone(1.05, 0.9, 6, 2.1)), tier3: flat(cone(0.7, 0.9, 6, 2.8)),
      crystal: flat(at(new THREE.OctahedronGeometry(1, 0).scale(0.55, 1.7, 0.55), 0, 1.6, 0)),
      dead0: cyl(0.06, 0.17, 2.8, 5, 1.4), dead1: at(new THREE.CylinderGeometry(0.03, 0.06, 1.2, 4).rotateZ(0.9), -0.5, 2.0, 0), dead2: at(new THREE.CylinderGeometry(0.03, 0.05, 1, 4).rotateZ(-1), 0.45, 2.4, 0),
      peg0: cyl(0.1, 0.1, 1.2, 8, 0.6), peg1: at(new THREE.SphereGeometry(0.85, 14, 10), 0, 1.75, 0),
    };
    const tree = (x: number, z: number, s: number) => {
      const grp = this.add(new THREE.Group(), x, 0, z, s, st.tree === 'card' ? 0 : R() * 6.283), c = crown[Math.floor(R() * 3)];
      const put = (k: string, m: THREE.Material, sy = 1) => { const o = new THREE.Mesh(G[k], m); o.scale.y = sy; grp.add(o); };
      if (st.tree === 'cone') { put('cone0', trunk); put('cone1', c); put('cone2', c); }
      else if (st.tree === 'lowpoly') { put('low0', trunk); put('low1', c); }
      else if (st.tree === 'pillar') { const h = 1.2 + R() * 3; put('pil0', rock, h); if (R() < 0.6) { const cap = new THREE.Mesh(G.pil1, c); cap.position.y = h - 1; grp.add(cap); } }
      else if (st.tree === 'block') put('block', c, 1.5 + R() * 4);
      else if (st.tree === 'pine') { put('pine0', trunk); put('pine1', c); put('pine2', c); put('pine3', c); }
      else if (st.tree === 'card') put('card', card!);
      else if (st.tree === 'tier') { put('cone0', trunk); put('tier1', c); put('tier2', c); put('tier3', c); }
      else if (st.tree === 'crystal') put('crystal', c);
      else if (st.tree === 'dead') { put('dead0', trunk); put('dead1', trunk); put('dead2', trunk); }
      else { put('peg0', trunk); put('peg1', c); }
    };
    for (let x = -30; x < FIELD.w + 34; x += 3.2) for (const side of [-1, 1]) {
      const z = side < 0 ? -3 - R() * 15 : FIELD.h + 3 + R() * 11, xx = x + (R() - 0.5) * 2.4, s = 0.85 + R() * 0.7;
      if (R() < 0.78) tree(xx, z, s); else if (st.unit !== 'cutout') this.add(new THREE.Mesh(G.rock, rock), xx, 0.3 * s, z, 0.5 + R() * 0.7, R() * 3);
    }
    // 場地裡面靠南北兩邊也放一些，鏡頭跟著神眷者時才看得到佈景；中間的通道留空
    for (let i = 0; i < 64; i++) { const x = 4 + R() * 100, z = R() < 0.5 ? 1 + R() * 13 : FIELD.h - 1 - R() * 13, s = 0.25 + R() * 0.35; if (R() < 0.6) tree(x, z, 0.8 + R() * 0.6); else if (st.unit !== 'cutout') this.add(new THREE.Mesh(G.rock, rock), x, s * 0.5, z, s, R() * 3); }

    // 祭壇
    const stone = this.mat(pal.altar, { plain: true }), A = FIELD.altarX, B = FIELD.altarY;
    this.add(new THREE.Mesh(cyl(2.6, 2.9, 0.5, 8, 0.25), stone), A, 0, B); this.add(new THREE.Mesh(cyl(1.8, 2.0, 0.5, 8, 0.75), stone), A, 0, B);
    for (const [dx, dz] of [[1.3, 1.3], [-1.3, 1.3], [1.3, -1.3], [-1.3, -1.3]]) this.add(new THREE.Mesh(cyl(0.18, 0.22, 2.2, 6, 2.1), stone), A + dx, 0, B + dz);
    const core = this.add(new THREE.Mesh(new THREE.OctahedronGeometry(0.62), this.mat(pal.glow, { flat: true })), A, 2.4, B);

    // 草叢
    if (st.grass) {
      const tg = new THREE.ConeGeometry(0.08, 0.5, 3); tg.translate(0, 0.25, 0);
      const tufts = this.inst(tg, this.mat(0xffffff, { wind: 0.22, flat: true }), st.grass), base = new THREE.Color(pal.grass);
      for (let i = 0; i < st.grass; i++) { const k = 0.7 + R() * 0.9; this.put(tufts, i, -20 + R() * (FIELD.w + 44), 0, -12 + R() * (FIELD.h + 22), R() * 6.283, k, k, k, 0); tufts.setColorAt(i, this.C.copy(base).multiplyScalar(0.8 + R() * 0.4)); }
      tufts.count = st.grass;
    }

    // 單位、影子與效果
    const ug = unitGeo(st.unit), cut = st.unit === 'cutout', um = (role: 'hero' | 'ally' | 'foe', c: number) => this.mat(c, cut ? { map: puppetTex(role), side: THREE.DoubleSide } : {});
    const shadows = new THREE.InstancedMesh(new THREE.CircleGeometry(0.5, 14).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: pal.shadow, transparent: true, opacity: st.shadow.a, depthWrite: false }), 900);
    shadows.frustumCulled = false; shadows.count = 0; shadows.renderOrder = 3; shadows.visible = st.shadow.a > 0; this.scene.add(shadows);
    const stains = st.stain ? this.inst(new THREE.CircleGeometry(1, 12).rotateX(-Math.PI / 2), this.mat(st.stain.color, { flat: true }), 240, 1) : null;
    if (stains) stains.material.depthWrite = false;
    const allies = this.inst(ug.ally, um('ally', 0xffffff), 256), foes = this.inst(ug.foe, um('foe', 0xffffff), 640);
    const hero = this.add(new THREE.Mesh(ug.hero, um('hero', pal.hero)));
    const halo = this.add(new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.055, 6, 24).rotateX(Math.PI / 2), this.mat(pal.glow, { flat: true })));
    const shots = this.inst(new THREE.OctahedronGeometry(0.2).scale(3, 0.6, 0.6), this.mat(pal.shot, { flat: true }), 256);
    const orbs = this.inst(new THREE.OctahedronGeometry(0.2), this.mat(pal.essence, { flat: true }), 640);
    const parts = this.inst(new THREE.TetrahedronGeometry(0.13), this.mat(0xffffff, { flat: true }), 900);
    const arcs = this.inst(new THREE.RingGeometry(0.5, 0.95, 10, 1, -0.8, 1.6).rotateX(-Math.PI / 2), this.mat(0xffffff, { flat: true, side: THREE.DoubleSide }), 160);

    // 天氣：雪、火星、花瓣、灰塵
    let weather: THREE.Points | null = null, wv: Float32Array | null = null;
    if (st.weather.n) {
      const n = st.weather.n, pos = new Float32Array(n * 3); wv = new Float32Array(n);
      for (let i = 0; i < n; i++) { pos[i * 3] = R() * 90 - 45; pos[i * 3 + 1] = R() * 14; pos[i * 3 + 2] = R() * 60 - 30; wv[i] = R(); }
      const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const dot = document.createElement('canvas'); dot.width = dot.height = 16; const dg = dot.getContext('2d')!; dg.fillStyle = '#fff'; dg.beginPath(); dg.arc(8, 8, 7, 0, 7); dg.fill();
      weather = new THREE.Points(bg, new THREE.PointsMaterial({ color: st.weather.color, size: st.weather.size * 3, map: new THREE.CanvasTexture(dot), alphaTest: 0.5, depthWrite: false }));
      weather.frustumCulled = false; this.scene.add(weather);
    }
    this.m = { allies, foes, hero, halo, core, shadows, shots, orbs, parts, arcs, stains, ring, weather, wv };

    this.post = new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: POST_HEAD + st.post + POST_MAIN, depthTest: false, depthWrite: false,
      uniforms: { tColor: { value: this.rt.texture }, tDepth: { value: this.rt.depthTexture }, uRes: { value: new THREE.Vector2(1, 1) }, uPan: { value: new THREE.Vector2() }, uTime: this.uTime, uFlash: { value: 0 }, uFlashCol: { value: this.flashCol }, uNear: { value: 1 }, uFar: { value: 400 } },
    });
    this.quad.material = this.post;
    this.resize();
  }

  resize() {
    const r = this.gl.getBoundingClientRect(), d = Math.min(2, window.devicePixelRatio || 1);
    this.vw = Math.max(1, r.width); this.vh = Math.max(1, r.height);
    this.renderer.setPixelRatio(d); this.renderer.setSize(this.vw, this.vh, false);
    this.rt.setSize(Math.round(this.vw * d), Math.round(this.vh * d));
    this.overlay.width = this.vw * d; this.overlay.height = this.vh * d; this.o2.setTransform(d, 0, 0, d, 0, 0);
    this.cam.aspect = this.vw / this.vh; this.cam.updateProjectionMatrix();
    if (this.post) this.post.uniforms.uRes.value.set(this.vw * d, this.vh * d);
  }

  private put(mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, ry: number, sx: number, sy: number, sz: number, tilt: number) {
    this.Q.setFromAxisAngle(this.Y, ry); if (tilt) this.Q.multiply(this.Q2.setFromAxisAngle(this.Z, -tilt));
    this.V.set(x, y, z); this.S.set(sx, sy, sz); this.M.compose(this.V, this.Q, this.S); mesh.setMatrixAt(i, this.M);
  }
  private sparks(x: number, z: number, col: number, n: number, power = 1) {
    for (let i = 0; i < n && this.parts.length < 900; i++) { const a = Math.random() * 6.283, v = (1 + Math.random() * 3) * power; this.parts.push({ x, y: 0.8, z, vx: Math.cos(a) * v, vz: Math.sin(a) * v, vy: 2 + Math.random() * 4 * power, t: 0, life: 0.35 + Math.random() * 0.4, col }); }
  }

  /** 模擬發生的事，轉成畫面上的效果。 */
  onEvent(e: Ev) {
    const st = this.style, pal = st.pal;
    if (e.type === 'hit') this.sparks(e.x, e.y, pal.hit, e.byHero ? 4 : 2);
    else if (e.type === 'melee') this.arcs.push({ x: e.x, z: e.y, face: e.face ?? 0, t: 0, col: e.side ? pal.foe : pal.ally, big: !!e.heavy });
    else if (e.type === 'allyDown') this.sparks(e.x, e.y, pal.ally, 10, 1.1);
    else if (e.type === 'pickup') this.sparks(e.x, e.y, pal.essence, 2, 0.6);
    else if (e.type === 'level') { this.sparks(e.x, e.y, pal.essence, 50, 1.8); this.flash = Math.max(this.flash, 0.25); this.flashCol.set(pal.glow); }
    else if (e.type === 'heroHurt') { this.flash = Math.max(this.flash, 0.16); this.flashCol.set(pal.foe); }
    else if (e.type === 'kill') {
      this.sparks(e.x, e.y, e.heavy ? pal.heavy : pal.foe, e.heavy ? 60 : 14, e.heavy ? 2 : 1.3);
      if (st.stain && this.stains.length < 240) this.stains.push({ x: e.x, z: e.y, t: 0, s: st.stain.size * (e.heavy ? 2.4 : 0.7 + Math.random() * 0.6) });
      if (e.byHero && st.flash) { this.flash = Math.max(this.flash, st.flash * (e.heavy ? 2.5 : 1)); this.flashCol.set(st.flashCol); }
      if (st.impact && e.byHero && (e.heavy || this.wall - this.lastWord > 0.22)) { this.lastWord = this.wall; const W = ['砰', '斬', '破', '轟', '喝', '碎']; this.words.push({ x: e.x, z: e.y, t: 0, s: W[Math.floor(Math.random() * W.length)] + '！', rot: (Math.random() - 0.5) * 0.7, big: !!e.heavy }); }
    }
  }

  /** 鏡頭直接跳到神眷者身上（重來時用）。 */
  snap(sim: Sim) { this.tx = sim.hero.x + 3; this.tz = sim.hero.y; this.parts = []; this.arcs = []; this.stains = []; this.words = []; }

  private project(x: number, y: number, z: number) { this.V.set(x, y, z).project(this.cam); return { x: (this.V.x * 0.5 + 0.5) * this.vw, y: (-this.V.y * 0.5 + 0.5) * this.vh }; }

  render(sim: Sim, alpha: number, dt: number, cam: { dist: number; follow: number; shake: number }) {
    const st = this.style, pal = st.pal, m = this.m, lerp = (a: number, b: number) => a + (b - a) * alpha;
    this.wall += dt; this.uTime.value = this.wall; const t = this.wall;
    const hx = lerp(sim.hero.ox, sim.hero.x), hz = lerp(sim.hero.oy, sim.hero.y);

    // 鏡頭：固定俯角，跟著神眷者，跟得多快由節奏決定
    const k = 1 - Math.exp(-cam.follow * dt); this.tx += (hx + 3 - this.tx) * k; this.tz += (hz - this.tz) * k;
    const dist = (cam.dist * 0.8 * Math.tan((20 * Math.PI) / 180)) / Math.tan((st.fov * Math.PI) / 360);
    const sx = this.tx + (Math.random() - 0.5) * cam.shake * 2, sz = this.tz + (Math.random() - 0.5) * cam.shake * 2;
    this.cam.position.set(sx, dist * Math.sin(PITCH), sz + dist * Math.cos(PITCH)); this.cam.lookAt(sx, 0, sz);
    this.cam.near = Math.max(1, dist - 60); this.cam.far = dist + 130; this.cam.updateProjectionMatrix(); this.cam.updateMatrixWorld();
    const d = Math.min(2, window.devicePixelRatio || 1), ppu = ((this.vh * d) / 2) / (Math.tan((st.fov * Math.PI) / 360) * dist);
    const u = this.post.uniforms; u.uNear.value = this.cam.near; u.uFar.value = this.cam.far; u.uPan.value.set(-this.tx * ppu, this.tz * ppu * Math.sin(PITCH));

    // 單位。漫畫等風格的動作不是每一格都更新（一拍二），鏡頭照樣平順。
    const tick = st.poseFps ? Math.floor(t * st.poseFps) : -2;
    if (tick !== this.poseTick || !st.poseFps) {
      this.poseTick = tick;
      const cut = st.unit === 'cutout'; let ns = 0;
      const pose = (o: Unit, mesh: THREE.InstancedMesh | null, i: number, scale: number) => {
        const l = o.lunge > 0 ? Math.sin(Math.min(1, o.lunge / 0.18) * Math.PI) : 0;
        const x = lerp(o.ox, o.x) + Math.cos(o.face) * l * 0.35, z = lerp(o.oy, o.y) + Math.sin(o.face) * l * 0.35, y = o.moved ? Math.abs(Math.sin(t * 11 + o.ph)) * 0.13 : 0;
        if (m.shadows.visible && ns < 900) { this.put(m.shadows, ns++, x + 0.25 * st.shadow.len * scale, 0.02, z - 0.12 * st.shadow.len * scale, 0.45, scale * (0.9 + st.shadow.len * 0.5), 1, scale * 0.9, 0); }
        if (cut) { const fl = Math.cos(o.face) < 0 ? -1 : 1; if (mesh) this.put(mesh, i, x, y, z, 0, scale * fl, scale, scale, 0); return { x, y, z, ry: 0, tilt: 0, fl }; }
        const tilt = l * 0.55 + (o.moved ? 0.1 : 0);
        if (mesh) this.put(mesh, i, x, y, z, -o.face, scale, scale, scale, tilt);
        return { x, y, z, ry: -o.face, tilt, fl: 1 };
      };
      const hit4 = this.C.set(pal.hit).multiplyScalar(4).clone(), ca = new THREE.Color(pal.ally), cf = new THREE.Color(pal.foe), ch = new THREE.Color(pal.heavy);
      sim.allies.forEach((o, i) => { if (i >= 256) return; pose(o, m.allies, i, 1); m.allies.setColorAt(i, o.flash > 0 ? hit4 : ca); });
      sim.foes.forEach((o, i) => { if (i >= 640) return; pose(o, m.foes, i, o.heavy ? 2.1 : 1.08); m.foes.setColorAt(i, o.flash > 0 ? hit4 : o.heavy ? ch : cf); });
      m.allies.count = Math.min(256, sim.allies.length); m.foes.count = Math.min(640, sim.foes.length);
      for (const im of [m.allies, m.foes]) { im.instanceMatrix.needsUpdate = true; im.instanceColor!.needsUpdate = true; }
      const hp = pose(sim.hero, null, 0, 1.5);
      m.hero.position.set(hp.x, hp.y, hp.z); m.hero.scale.set(1.5 * hp.fl, 1.5, 1.5);
      m.hero.quaternion.setFromAxisAngle(this.Y, hp.ry); if (hp.tilt) m.hero.quaternion.multiply(this.Q2.setFromAxisAngle(this.Z, -hp.tilt));
      m.hero.material.uniforms.uColor.value.set(sim.hero.flash > 0 ? pal.hit : pal.hero);
      m.hero.visible = !sim.over;
      m.halo.position.set(hp.x, hp.y + (cut ? 3.3 : 2.1) + Math.sin(t * 3) * 0.05, hp.z - (cut ? 1.2 : 0)); m.halo.rotation.y = t * 1.5; m.halo.visible = !sim.over;
      m.shadows.count = ns; m.shadows.instanceMatrix.needsUpdate = true;
    }
    m.ring.position.set(hx, 0.03, hz); m.ring.scale.setScalar(sim.p.heroRange);
    m.core.position.y = 2.4 + Math.sin(t * 2) * 0.12; m.core.rotation.y = t * 0.9;

    // 攻擊、源質、粒子、揮砍、地上的痕跡
    sim.shots.forEach((s, i) => { if (i < 256) this.put(m.shots, i, lerp(s.ox, s.x), 0.85, lerp(s.oy, s.y), -Math.atan2(s.vy, s.vx), 1, 1, 1, 0); });
    m.shots.count = Math.min(256, sim.shots.length); m.shots.instanceMatrix.needsUpdate = true;
    sim.orbs.forEach((o, i) => { if (i < 640) this.put(m.orbs, i, lerp(o.ox, o.x), 0.55 + Math.sin(t * 7 + i) * 0.15, lerp(o.oy, o.y), t * 3 + i, 1, 1.4, 1, 0); });
    m.orbs.count = Math.min(640, sim.orbs.length); m.orbs.instanceMatrix.needsUpdate = true;
    for (let i = this.parts.length - 1; i >= 0; i--) { const q = this.parts[i]; q.t += dt; if (q.t >= q.life) { this.parts[i] = this.parts[this.parts.length - 1]; this.parts.pop(); continue; } q.vy -= 14 * dt; q.x += q.vx * dt; q.z += q.vz * dt; q.y = Math.max(0.06, q.y + q.vy * dt); }
    this.parts.forEach((q, i) => { const s = 1 - (q.t / q.life) * 0.7; this.put(m.parts, i, q.x, q.y, q.z, q.t * 9, s, s, s, 0); m.parts.setColorAt(i, this.C.set(q.col)); });
    m.parts.count = this.parts.length; m.parts.instanceMatrix.needsUpdate = true; m.parts.instanceColor!.needsUpdate = true;
    this.arcs = this.arcs.filter((a) => (a.t += dt) < 0.16);
    this.arcs.forEach((a, i) => { if (i < 160) { const s = (0.7 + a.t * 5) * (a.big ? 2 : 1); this.put(m.arcs, i, a.x, 0.62, a.z, -a.face, s, s, s, 0); m.arcs.setColorAt(i, this.C.set(a.col)); } });
    m.arcs.count = Math.min(160, this.arcs.length); m.arcs.instanceMatrix.needsUpdate = true; m.arcs.instanceColor!.needsUpdate = true;
    if (m.stains && st.stain) {
      const life = st.stain.life; this.stains = this.stains.filter((s) => (s.t += dt) < life);
      this.stains.forEach((s, i) => { const k2 = Math.min(1, s.t * 6) * Math.min(1, (life - s.t) * 1.2) * s.s; this.put(m.stains!, i, s.x, 0.015, s.z, i, k2, 1, k2 * 0.8, 0); });
      m.stains.count = this.stains.length; m.stains.instanceMatrix.needsUpdate = true;
    }
    if (m.weather && m.wv) {
      const p = m.weather.geometry.attributes.position as THREE.BufferAttribute, a = p.array as Float32Array, kind = st.weather.kind;
      for (let i = 0; i < m.wv.length; i++) {
        const w = m.wv[i], j = i * 3;
        if (kind === 'snow') { a[j] -= (1.5 + w * 2) * dt; a[j + 1] -= (1.5 + w * 2) * dt; a[j + 2] += Math.sin(t + w * 9) * 0.4 * dt; }
        else if (kind === 'ember') { a[j] += Math.sin(t * 2 + w * 30) * 0.8 * dt; a[j + 1] += (0.8 + w * 1.6) * dt; }
        else if (kind === 'petal') { a[j] += (2 + w * 2) * dt; a[j + 1] -= (0.3 + w * 0.6) * dt; a[j + 2] += Math.sin(t * 1.5 + w * 20) * dt; }
        else { a[j] += Math.sin(t * 0.6 + w * 30) * 0.3 * dt; a[j + 1] += Math.cos(t * 0.5 + w * 20) * 0.2 * dt; }
        if (a[j + 1] < 0) a[j + 1] += 14; if (a[j + 1] > 14) a[j + 1] -= 14; if (a[j] < -45) a[j] += 90; if (a[j] > 45) a[j] -= 90;
      }
      p.needsUpdate = true; m.weather.position.set(this.tx, 0, this.tz);
    }

    this.flash = Math.max(0, this.flash - dt * 2.2); u.uFlash.value = this.flash;
    this.renderer.setRenderTarget(this.rt); this.renderer.render(this.scene, this.cam);
    this.renderer.setRenderTarget(null); this.renderer.render(this.postScene, this.postCam);

    // 疊在最上面的 2D：漫畫式的擊殺大字
    const o = this.o2; o.clearRect(0, 0, this.vw, this.vh);
    this.words = this.words.filter((w) => (w.t += dt) < 0.55);
    for (const w of this.words) {
      const s = this.project(w.x, 1.6, w.z), pop = Math.min(1, w.t * 12), size = (w.big ? 84 : 44) * (0.6 + pop * 0.4);
      o.save(); o.translate(s.x, s.y - w.t * 30); o.rotate(w.rot); o.globalAlpha = Math.min(1, (0.55 - w.t) * 6);
      o.fillStyle = '#fff36a'; o.strokeStyle = '#14082e'; o.lineWidth = 5; o.beginPath();
      for (let i = 0; i < 18; i++) { const a = (i / 18) * 6.283, r = size * (i % 2 ? 0.75 : 1.15); o.lineTo(Math.cos(a) * r, Math.sin(a) * r * 0.8); }
      o.closePath(); o.fill(); o.stroke();
      o.font = `900 ${size}px "Microsoft JhengHei","PingFang TC",sans-serif`; o.textAlign = 'center'; o.textBaseline = 'middle'; o.lineJoin = 'round'; o.lineWidth = 8; o.strokeText(w.s, 4, 4); o.fillStyle = '#f0388a'; o.fillText(w.s, 0, 0);
      o.restore();
    }
  }
}
