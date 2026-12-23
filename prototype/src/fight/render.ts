// The combat feel scene's renderer: raw WebGPU, no engine. Per frame the CPU writes one uniform block and a few small effect
// lists, uploads a snapshot only when a new one starts playing, and encodes a fixed set of passes:
//   compute   animation (snapshot -> interpolated units -> pose -> part matrices) and particles
//   shadow    the sun's shadow map (units only)
//   scene     ground, units, outline hulls, ground effects, particles, into a texture at the internal resolution
//   upscale   that texture to the canvas with sharpening, the impact frame, fringing, radial blur and vignette; then the UI
// Draw calls do not grow with the unit count: every unit's boxes are one instanced draw, the heads another.
import { mat4, vec3 } from 'wgpu-matrix';
import type { Gpu } from '../gpu';
import { GpuTimer } from '../gpu';
import { A, A_KEYS } from './anim-params';
import { HEADER_F32, UNIT_F32 } from './protocol';
import { BOX_PARTS, DECALS, EMITTERS, NUMBERS, PARTICLES, PARTS, STATE_VEC4, animWgsl, decalWgsl, groundWgsl, particleDrawWgsl, particleWgsl, postWgsl, uiWgsl, unitDepthWgsl, unitWgsl } from './shaders';

export const PASSES = ['compute', 'shadow', 'scene', 'upscale'] as const;
const FRAME_FLOATS = 128;
const O = { vp: 0, light: 16, cam: 32, sun: 36, a: 40, b: 44, act: 48, act2: 52, p: 56, p2: 60, p3: 64, post: 68, post2: 72, misc: 76, an: 80 };
const SHADOW_SIZE = 2048;
const SKY = { r: 0.56, g: 0.66, b: 0.74, a: 1 };

function cube(): Float32Array {
  const f: number[] = [];
  const faces: [number[], number[], number[]][] = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 0, 1], [0, 1, 0]], [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
  ];
  for (const [n, u, v] of faces) for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]])
    f.push((n[0] + u[0] * a + v[0] * b) / 2, (n[1] + u[1] * a + v[1] * b) / 2, (n[2] + u[2] * a + v[2] * b) / 2, n[0], n[1], n[2]);
  return new Float32Array(f);
}
function sphere(seg = 14, rings = 9): Float32Array {
  const f: number[] = [];
  const pt = (i: number, j: number) => { const th = (j / rings) * Math.PI, ph = (i / seg) * Math.PI * 2; return [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)]; };
  for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) {
    const a = pt(i, j), b = pt(i + 1, j), c = pt(i + 1, j + 1), d = pt(i, j + 1);
    for (const p of [a, b, c, a, c, d]) f.push(p[0] / 2, p[1] / 2, p[2] / 2, p[0], p[1], p[2]);
  }
  return new Float32Array(f);
}

export interface FrameIn {
  alpha: number; simDt: number; realDt: number; holding: boolean; tickEnd: number; poseTick: boolean; time: number;
  units: number; eye: [number, number, number]; target: [number, number, number]; roll: number; fov: number;
  act: Float32Array;   // the current snapshot's header
  hz: number;
  P: Record<string, number>;
  impact: boolean; chroma: number; blur: number;
}

export class FightRenderer {
  private device: GPUDevice;
  private frameData = new Float32Array(FRAME_FLOATS);
  private frameBuf: GPUBuffer; private unitsBuf: GPUBuffer; private stateBuf: GPUBuffer; private partsBuf: GPUBuffer; private tintBuf: GPUBuffer;
  private particleBuf: GPUBuffer; private emitterBuf: GPUBuffer; private decalBuf: GPUBuffer; private numBuf: GPUBuffer;
  private cubeBuf: GPUBuffer; private sphereBuf: GPUBuffer; private sphereVerts: number;
  private shadowTex: GPUTexture; private sceneTex!: GPUTexture; private depthTex!: GPUTexture;
  private pl!: Record<string, GPURenderPipeline>; private cpl!: Record<string, GPUComputePipeline>;
  private bg: Record<string, GPUBindGroup> = {};
  private linear: GPUSampler; private cmp: GPUSampler;
  timer: GpuTimer;
  // CPU-side effect lists: small, fixed size, written whole when they change.
  private emitters = new Float32Array(EMITTERS * 12); private emitterCount = 0; private particleHead = 0;
  private decals = new Float32Array(DECALS * 12); private decalLife = new Float32Array(DECALS * 2); private decalNext = 0; private decalsLive = false;
  private nums = new Float32Array(NUMBERS * 8); private numVel = new Float32Array(NUMBERS); private numNext = 0; private numsLive = false;
  private vp = mat4.create(); private view = mat4.create(); private proj = mat4.create(); private light = mat4.create(); private inv = mat4.create();
  private up = vec3.create(0, 0, 1);
  iw = 1; ih = 1; cw = 1; ch = 1;
  drawCalls = 0;

  private constructor(private gpu: Gpu, private canvas: HTMLCanvasElement, readonly maxUnits: number) {
    const d = this.device = gpu.device;
    const buf = (size: number, usage: number) => d.createBuffer({ size, usage });
    const S = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    this.frameBuf = buf(FRAME_FLOATS * 4, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    this.unitsBuf = buf(maxUnits * UNIT_F32 * 4, S);
    this.stateBuf = buf(maxUnits * STATE_VEC4 * 16, S);
    this.partsBuf = buf(maxUnits * PARTS * 64, S);
    this.tintBuf = buf(maxUnits * 16, S);
    this.particleBuf = buf(PARTICLES * 64, S);
    this.emitterBuf = buf(EMITTERS * 48, S);
    this.decalBuf = buf(DECALS * 48, S);
    this.numBuf = buf(NUMBERS * 32, S);
    const c = cube(), s = sphere();
    this.cubeBuf = buf(c.byteLength, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST); d.queue.writeBuffer(this.cubeBuf, 0, c);
    this.sphereBuf = buf(s.byteLength, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST); d.queue.writeBuffer(this.sphereBuf, 0, s);
    this.sphereVerts = s.length / 6;
    this.shadowTex = d.createTexture({ size: [SHADOW_SIZE, SHADOW_SIZE], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    this.linear = d.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.cmp = d.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' });
    this.timer = new GpuTimer(d, gpu.features.timestamp, PASSES.length);
  }

  // Every pipeline is created up front and asynchronously, so no shader compiles mid-fight.
  static async create(gpu: Gpu, canvas: HTMLCanvasElement, maxUnits: number): Promise<FightRenderer> {
    const r = new FightRenderer(gpu, canvas, maxUnits), d = gpu.device;
    const mod = (label: string, code: string) => d.createShaderModule({ label, code });
    const mAnim = mod('anim', animWgsl()), mUnit = mod('unit', unitWgsl()), mDepth = mod('unitDepth', unitDepthWgsl()), mGround = mod('ground', groundWgsl()), mPart = mod('particles', particleWgsl()),
      mPartDraw = mod('particleDraw', particleDrawWgsl()), mDecal = mod('decal', decalWgsl()), mPost = mod('post', postWgsl()), mUi = mod('ui', uiWgsl());
    const vbPN: GPUVertexBufferLayout = { arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }, { shaderLocation: 1, offset: 12, format: 'float32x3' }] };
    const vbP: GPUVertexBufferLayout = { arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] };
    const sceneDepth: GPUDepthStencilState = { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' };
    const noWrite: GPUDepthStencilState = { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' };
    const color = [{ format: 'rgba8unorm' as GPUTextureFormat }];
    const blendOver: GPUBlendState = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } };
    const blendAlpha: GPUBlendState = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } };
    const rp = (o: Partial<GPURenderPipelineDescriptor> & { vertex: GPUVertexState }) => d.createRenderPipelineAsync({ layout: 'auto', primitive: { topology: 'triangle-list', cullMode: 'back' }, ...o });
    const shadowDs: GPUDepthStencilState = { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 2 };
    const canvasColor = [{ format: gpu.format, blend: blendAlpha }];
    const [anim, particles, shBox, shHead, box, head, hullBox, hullHead, ground, partDraw, decal, post, bar, num] = await Promise.all([
      d.createComputePipelineAsync({ layout: 'auto', compute: { module: mAnim, entryPoint: 'anim' } }),
      d.createComputePipelineAsync({ layout: 'auto', compute: { module: mPart, entryPoint: 'update' } }),
      rp({ vertex: { module: mDepth, entryPoint: 'shBox', buffers: [vbP] }, depthStencil: shadowDs, primitive: { topology: 'triangle-list', cullMode: 'none' } }),
      rp({ vertex: { module: mDepth, entryPoint: 'shHead', buffers: [vbP] }, depthStencil: shadowDs, primitive: { topology: 'triangle-list', cullMode: 'none' } }),
      rp({ vertex: { module: mUnit, entryPoint: 'vsBox', buffers: [vbPN] }, fragment: { module: mUnit, entryPoint: 'fs', targets: color }, depthStencil: sceneDepth }),
      rp({ vertex: { module: mUnit, entryPoint: 'vsHead', buffers: [vbPN] }, fragment: { module: mUnit, entryPoint: 'fs', targets: color }, depthStencil: sceneDepth }),
      rp({ vertex: { module: mDepth, entryPoint: 'hullBox', buffers: [vbP] }, fragment: { module: mDepth, entryPoint: 'hullFs', targets: color }, depthStencil: sceneDepth, primitive: { topology: 'triangle-list', cullMode: 'front' } }),
      rp({ vertex: { module: mDepth, entryPoint: 'hullHead', buffers: [vbP] }, fragment: { module: mDepth, entryPoint: 'hullFs', targets: color }, depthStencil: sceneDepth, primitive: { topology: 'triangle-list', cullMode: 'front' } }),
      rp({ vertex: { module: mGround, entryPoint: 'vs' }, fragment: { module: mGround, entryPoint: 'fs', targets: color }, depthStencil: sceneDepth, primitive: { topology: 'triangle-list', cullMode: 'none' } }),
      rp({ vertex: { module: mPartDraw, entryPoint: 'vs' }, fragment: { module: mPartDraw, entryPoint: 'fs', targets: color }, depthStencil: sceneDepth, primitive: { topology: 'triangle-list', cullMode: 'none' } }),
      rp({ vertex: { module: mDecal, entryPoint: 'vs' }, fragment: { module: mDecal, entryPoint: 'fs', targets: [{ format: 'rgba8unorm', blend: blendOver }] }, depthStencil: noWrite, primitive: { topology: 'triangle-list', cullMode: 'none' } }),
      rp({ vertex: { module: mPost, entryPoint: 'vs' }, fragment: { module: mPost, entryPoint: 'fs', targets: [{ format: gpu.format }] }, primitive: { topology: 'triangle-list', cullMode: 'none' } }),
      rp({ vertex: { module: mUi, entryPoint: 'barVs' }, fragment: { module: mUi, entryPoint: 'barFs', targets: canvasColor }, primitive: { topology: 'triangle-list', cullMode: 'none' } }),
      rp({ vertex: { module: mUi, entryPoint: 'numVs' }, fragment: { module: mUi, entryPoint: 'numFs', targets: canvasColor }, primitive: { topology: 'triangle-list', cullMode: 'none' } }),
    ]);
    r.cpl = { anim, particles };
    r.pl = { shBox, shHead, box, head, hullBox, hullHead, ground, partDraw, decal, post, bar, num };
    const B = (i: number, b: GPUBuffer): GPUBindGroupEntry => ({ binding: i, resource: { buffer: b } });
    const g = (p: GPUPipelineBase, entries: GPUBindGroupEntry[]) => d.createBindGroup({ layout: p.getBindGroupLayout(0), entries });
    const sv = r.shadowTex.createView();
    const F = B(0, r.frameBuf), SH: GPUBindGroupEntry[] = [{ binding: 1, resource: sv }, { binding: 2, resource: r.cmp }];
    r.bg.anim = g(anim, [F, B(1, r.unitsBuf), B(2, r.stateBuf), B(3, r.partsBuf), B(4, r.tintBuf)]);
    r.bg.particles = g(particles, [F, B(1, r.particleBuf), B(2, r.emitterBuf)]);
    for (const k of ['shBox', 'shHead', 'hullBox', 'hullHead']) r.bg[k] = g(r.pl[k], [F, B(3, r.partsBuf)]);
    for (const k of ['box', 'head']) r.bg[k] = g(r.pl[k], [F, ...SH, B(3, r.partsBuf), B(4, r.tintBuf)]);
    r.bg.ground = g(ground, [F, ...SH]);
    r.bg.partDraw = g(partDraw, [F, B(1, r.particleBuf)]);
    r.bg.decal = g(decal, [F, B(1, r.decalBuf)]);
    r.bg.bar = g(bar, [F, B(1, r.unitsBuf)]);
    r.bg.num = g(num, [F, B(2, r.numBuf)]);
    return r;
  }

  // The canvas takes the size of its box; the scene is drawn at most 1080 lines tall and scaled by the resolution slider.
  resize(scale: number) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.max(2, Math.round(this.canvas.clientWidth * dpr)), ch = Math.max(2, Math.round(this.canvas.clientHeight * dpr));
    const k = Math.min(1, 1080 / ch) * scale;
    const iw = Math.max(2, Math.round(cw * k)), ih = Math.max(2, Math.round(ch * k));
    if (cw === this.cw && ch === this.ch && iw === this.iw && ih === this.ih && this.sceneTex) return;
    this.cw = cw; this.ch = ch; this.iw = iw; this.ih = ih;
    this.canvas.width = cw; this.canvas.height = ch;
    this.sceneTex?.destroy(); this.depthTex?.destroy();
    this.sceneTex = this.device.createTexture({ size: [iw, ih], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    this.depthTex = this.device.createTexture({ size: [iw, ih], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    this.bg.post = this.device.createBindGroup({ layout: this.pl.post.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: this.frameBuf } }, { binding: 1, resource: this.sceneTex.createView() }, { binding: 2, resource: this.linear }] });
  }

  // The snapshot's unit table goes to the GPU as it is: one copy, once per snapshot.
  uploadSnapshot(b: ArrayBuffer, units: number) {
    this.device.queue.writeBuffer(this.unitsBuf, 0, b, HEADER_F32 * 4, Math.min(units, this.maxUnits) * UNIT_F32 * 4);
  }

  // A snapshot that is played through without being drawn still carries one-step flags (hit, strike, landed, got up).
  // It is uploaded and the animation pass run once with no time passing, so those flags reach the animation state; the
  // frame's own upload and passes follow in queue order.
  ingest(b: ArrayBuffer, units: number, tickEnd: number) {
    const d = this.device, D = this.frameData, n = Math.min(units, this.maxUnits);
    this.uploadSnapshot(b, n);
    D[O.a] = 1; D[O.a + 1] = 0; D[O.a + 2] = 0; D[O.a + 3] = n; D[O.b] = tickEnd; D[O.b + 1] = 0; D[O.b + 2] = 0; D[O.b + 3] = 0;
    d.queue.writeBuffer(this.frameBuf, 0, D);
    const enc = d.createCommandEncoder(), cp = enc.beginComputePass();
    cp.setPipeline(this.cpl.anim); cp.setBindGroup(0, this.bg.anim); cp.dispatchWorkgroups(Math.ceil(n / 64)); cp.end();
    d.queue.submit([enc.finish()]);
  }

  // ---- effects fed from events
  sparks(x: number, y: number, z: number, count: number, speed: number, r: number, g: number, b: number, dx = 0, dy = 0, dust = false) {
    if (count <= 0 || this.emitterCount >= EMITTERS) return;
    const e = this.emitters, o = this.emitterCount++ * 12;
    count = Math.min(count, 256);
    e[o] = x; e[o + 1] = y; e[o + 2] = z; e[o + 3] = count;
    e[o + 4] = dx; e[o + 5] = dy; e[o + 6] = speed; e[o + 7] = dust ? 1 : 0;
    e[o + 8] = r; e[o + 9] = g; e[o + 10] = b; e[o + 11] = this.particleHead;
    this.particleHead = (this.particleHead + count) % PARTICLES;
  }
  decal(kind: number, x: number, y: number, rot: number, s1: number, s2: number, arc: number, life: number, r: number, g: number, b: number, opacity: number) {
    if (life <= 0) return;
    const i = this.decalNext; this.decalNext = (i + 1) % DECALS;
    const d = this.decals, o = i * 12;
    d[o] = x; d[o + 1] = y; d[o + 2] = kind; d[o + 3] = rot; d[o + 4] = s1; d[o + 5] = s2; d[o + 6] = arc; d[o + 7] = 1;
    d[o + 8] = r; d[o + 9] = g; d[o + 10] = b; d[o + 11] = opacity;
    this.decalLife[i * 2] = life; this.decalLife[i * 2 + 1] = life; this.decalsLive = true;
  }
  number(x: number, y: number, z: number, value: number, kill: boolean, size: number) {
    const i = this.numNext; this.numNext = (i + 1) % NUMBERS;
    const n = this.nums, o = i * 8;
    n[o] = x + (Math.random() - 0.5) * 0.8; n[o + 1] = y; n[o + 2] = z + 2.1; n[o + 3] = Math.round(value);
    n[o + 4] = 0.7; n[o + 5] = kill ? 1 : 0; n[o + 6] = size * (kill ? 1.35 : 1); n[o + 7] = 0;
    this.numVel[i] = 3.5; this.numsLive = true;
  }
  clearEffects() {
    this.decals.fill(0); this.nums.fill(0); this.decalsLive = this.numsLive = true; this.emitterCount = 0;
    this.device.queue.writeBuffer(this.particleBuf, 0, new Float32Array(PARTICLES * 16));
    this.device.queue.writeBuffer(this.stateBuf, 0, new Float32Array(this.maxUnits * STATE_VEC4 * 4));
  }
  private stepEffects(dt: number) {
    if (this.decalsLive) {
      let live = false; const d = this.decals, l = this.decalLife;
      for (let i = 0; i < DECALS; i++) { if (l[i * 2] <= 0) continue; l[i * 2] -= dt; d[i * 12 + 7] = Math.max(0, l[i * 2] / l[i * 2 + 1]); live = true; }
      this.device.queue.writeBuffer(this.decalBuf, 0, d); this.decalsLive = live;
    }
    if (this.numsLive) {
      let live = false; const n = this.nums;
      for (let i = 0; i < NUMBERS; i++) {
        const o = i * 8; if (n[o + 4] <= 0) continue;
        n[o + 4] = Math.max(0, n[o + 4] - dt); n[o + 2] += this.numVel[i] * dt; this.numVel[i] *= 1 - Math.min(1, 3 * dt); live = true;
      }
      this.device.queue.writeBuffer(this.numBuf, 0, n); this.numsLive = live;
    }
  }

  // Where a point on the canvas (-1..1) meets the ground, for aiming with the mouse. Uses the last frame's camera.
  ground(nx: number, ny: number, out: Float32Array): boolean {
    const m = this.inv;
    const w0 = m[3] * nx + m[7] * ny + m[15], w1 = m[3] * nx + m[7] * ny + m[11] + m[15];
    const p = (r: number, z: number, w: number) => (m[r] * nx + m[4 + r] * ny + m[8 + r] * z + m[12 + r]) / w;
    const ax = p(0, 0, w0), ay = p(1, 0, w0), az = p(2, 0, w0), bx = p(0, 1, w1), by = p(1, 1, w1), bz = p(2, 1, w1);
    if (Math.abs(az - bz) < 1e-6) return false;
    const t = az / (az - bz); if (t < 0) return false;
    out[0] = ax + (bx - ax) * t; out[1] = ay + (by - ay) * t; return true;
  }

  frame(f: FrameIn): number {
    const t0 = performance.now(), d = this.device, D = this.frameData, P = f.P;
    // ---- camera and sun
    mat4.perspective(f.fov * Math.PI / 180, this.cw / this.ch, 0.5, 400, this.proj);
    this.up[0] = Math.sin(f.roll); this.up[1] = 0; this.up[2] = Math.cos(f.roll);
    mat4.lookAt(f.eye, f.target, this.up, this.view);
    mat4.multiply(this.proj, this.view, this.vp); mat4.inverse(this.vp, this.inv);
    D.set(this.vp, O.vp);
    const sx = 0.5, sy = -0.46, sz = 0.733, tx = f.target[0], ty = f.target[1];
    mat4.ortho(-48, 48, -48, 48, 1, 200, this.proj);
    mat4.lookAt([tx + sx * 90, ty + sy * 90, sz * 90], [tx, ty, 0], [0, 0, 1], this.view);
    mat4.multiply(this.proj, this.view, this.light); D.set(this.light, O.light);
    D[O.cam] = f.eye[0]; D[O.cam + 1] = f.eye[1]; D[O.cam + 2] = f.eye[2]; D[O.cam + 3] = f.time;
    D[O.sun] = sx; D[O.sun + 1] = sy; D[O.sun + 2] = sz; D[O.sun + 3] = P.shadows;
    D[O.a] = f.alpha; D[O.a + 1] = f.simDt; D[O.a + 2] = f.holding ? 1 : 0; D[O.a + 3] = f.units;
    D[O.b] = f.tickEnd; D[O.b + 1] = f.poseTick ? 1 : 0; D[O.b + 2] = f.simDt; D[O.b + 3] = this.emitterCount;
    const h = f.act, mv = h[16] | 0, ph = h[17];
    D[O.act] = mv; D[O.act + 1] = ph; D[O.act + 2] = h[18] + (h[19] - h[18]) * f.alpha; D[O.act + 3] = h[20] + (h[21] - h[20]) * f.alpha;
    const key = mv === 1 ? 'a1' : mv === 2 ? 'a2' : 'a3';
    D[O.act2] = h[22]; D[O.act2 + 1] = P[key + '_wind'] / 1000; D[O.act2 + 2] = P[key + '_rec'] / 1000; D[O.act2 + 3] = P.a3_air / 1000;
    D[O.p] = P.hitSquash; D[O.p + 1] = P.hsWiggle; D[O.p + 2] = P.a1_arc * Math.PI / 180; D[O.p + 3] = P.a1_range;
    D[O.p2] = P.pSpeed; D[O.p2 + 1] = P.soldierSpeed; D[O.p2 + 2] = P.corpseTime; D[O.p2 + 3] = P.hitFlash;
    D[O.p3] = P.outline; D[O.p3 + 1] = P.hpBars; D[O.p3 + 2] = this.cw; D[O.p3 + 3] = this.ch;
    D[O.post] = f.impact ? 1 : 0; D[O.post + 1] = P.ifStyle; D[O.post + 2] = f.chroma; D[O.post + 3] = f.blur;
    D[O.post2] = P.vignette; D[O.post2 + 1] = this.iw; D[O.post2 + 2] = this.ih; D[O.post2 + 3] = f.realDt;
    mat4.perspective(f.fov * Math.PI / 180, this.cw / this.ch, 0.5, 400, this.proj);
    D[O.misc] = this.proj[0]; D[O.misc + 1] = this.proj[5];
    for (let i = 0; i < A_KEYS.length; i++) D[O.an + i] = A[A_KEYS[i]];
    d.queue.writeBuffer(this.frameBuf, 0, D);
    if (this.emitterCount) d.queue.writeBuffer(this.emitterBuf, 0, this.emitters, 0, this.emitterCount * 12);
    this.stepEffects(f.simDt);

    const n = Math.min(f.units, this.maxUnits);
    const enc = d.createCommandEncoder();
    let calls = 0;
    const cp = enc.beginComputePass({ timestampWrites: this.timer.writes(0) as GPUComputePassTimestampWrites | undefined });
    cp.setPipeline(this.cpl.anim); cp.setBindGroup(0, this.bg.anim); cp.dispatchWorkgroups(Math.ceil(n / 64));
    cp.setPipeline(this.cpl.particles); cp.setBindGroup(0, this.bg.particles); cp.dispatchWorkgroups(PARTICLES / 64);
    cp.end();
    const sp = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: this.shadowTex.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' }, timestampWrites: this.timer.writes(1) });
    if (P.shadows) {
      sp.setVertexBuffer(0, this.cubeBuf); sp.setPipeline(this.pl.shBox); sp.setBindGroup(0, this.bg.shBox); sp.draw(36, n * BOX_PARTS);
      sp.setVertexBuffer(0, this.sphereBuf); sp.setPipeline(this.pl.shHead); sp.setBindGroup(0, this.bg.shHead); sp.draw(this.sphereVerts, n); calls += 2;
    }
    sp.end();
    const rpass = enc.beginRenderPass({
      colorAttachments: [{ view: this.sceneTex.createView(), clearValue: SKY, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: { view: this.depthTex.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
      timestampWrites: this.timer.writes(2),
    });
    rpass.setVertexBuffer(0, this.cubeBuf); rpass.setPipeline(this.pl.box); rpass.setBindGroup(0, this.bg.box); rpass.draw(36, n * BOX_PARTS);
    rpass.setVertexBuffer(0, this.sphereBuf); rpass.setPipeline(this.pl.head); rpass.setBindGroup(0, this.bg.head); rpass.draw(this.sphereVerts, n);
    rpass.setPipeline(this.pl.ground); rpass.setBindGroup(0, this.bg.ground); rpass.draw(6); calls += 3;
    if (P.outline) {
      rpass.setVertexBuffer(0, this.cubeBuf); rpass.setPipeline(this.pl.hullBox); rpass.setBindGroup(0, this.bg.hullBox); rpass.draw(36, n * BOX_PARTS);
      rpass.setVertexBuffer(0, this.sphereBuf); rpass.setPipeline(this.pl.hullHead); rpass.setBindGroup(0, this.bg.hullHead); rpass.draw(this.sphereVerts, n); calls += 2;
    }
    rpass.setPipeline(this.pl.decal); rpass.setBindGroup(0, this.bg.decal); rpass.draw(6, DECALS);
    rpass.setPipeline(this.pl.partDraw); rpass.setBindGroup(0, this.bg.partDraw); rpass.draw(6, PARTICLES); calls += 2;
    rpass.end();
    const up = enc.beginRenderPass({ colorAttachments: [{ view: this.gpu.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }], timestampWrites: this.timer.writes(3) });
    up.setPipeline(this.pl.post); up.setBindGroup(0, this.bg.post); up.draw(3);
    up.setPipeline(this.pl.bar); up.setBindGroup(0, this.bg.bar); up.draw(6, n);
    up.setPipeline(this.pl.num); up.setBindGroup(0, this.bg.num); up.draw(6, NUMBERS); calls += 3;
    up.end();
    const read = this.timer.endFrame(enc, PASSES.length);
    d.queue.submit([enc.finish()]);
    read?.();
    this.emitterCount = 0;
    this.drawCalls = calls;
    return performance.now() - t0;
  }
}
