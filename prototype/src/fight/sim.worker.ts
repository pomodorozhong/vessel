// The sim worker: the Rust/WASM sim (fight.wasm) on a fixed timestep. One call steps the whole sim; the snapshot is copied
// out of WASM memory into a pooled buffer and transferred to the main thread. Nothing is allocated per step once the pool
// is warm (the postMessage is the accepted exception).
//
// Time: the sim reports hit stop and slow motion in the snapshot header and this scheduler applies them. Hit stop delays
// the next step by that many milliseconds; slow motion and the time scale stretch the gap between steps. Each snapshot
// carries how long it should play (span) and how long to hold after it (hold), so the render clock replays the same
// timeline a fixed lag behind.
import { H_FLAGS, H_FREEZE, H_HOLD, H_LATE, H_SENT_F64, H_SEQ, H_SLOW_DUR, H_SLOW_SCALE, H_SPAN, H_STEP_MS } from './protocol';
export {};
const scope = self as unknown as { postMessage(m: unknown, t?: Transferable[]): void; onmessage: ((e: MessageEvent) => void) | null };

let ex: any, mem: WebAssembly.Memory;
const pool: ArrayBuffer[] = [];
let hz = 30, timeScale = 1, paused = false, running = false;
let next = 0, timer: ReturnType<typeof setTimeout> | 0 = 0;
let slowLeft = 0, slowScale = 1;      // slow motion still to play, in real ms
let seq = 0, mx = 0, my = 0, aimX = 0, aimY = 0, hasAim = 0, attack = 0;
let poolMisses = 0;
let epoch = 0;                        // which fight this is; the page ignores snapshots of an earlier one
let early: unknown[] | null = [];     // messages that arrived while the module was still loading
const MAX_CATCHUP = 4, DROP_AFTER = 8;

function setParams(p: Float32Array) { new Float32Array(mem.buffer, ex.params_ptr(), p.length).set(p); }

function send(spanMs: number, lateMs: number, stepMs: number): number {
  const used = ex.snapshot_bytes() as number;
  let buf = pool.pop();
  if (!buf || buf.byteLength < used) { poolMisses++; buf = new ArrayBuffer(Math.max(used, 1 << 16)); }
  new Uint8Array(buf, 0, used).set(new Uint8Array(mem.buffer, ex.snapshot_ptr(), used));
  const f = new Float32Array(buf, 0, 32), u = new Uint32Array(buf, 0, 32);
  const hold = f[H_FREEZE];
  u[H_SEQ] = seq; f[H_STEP_MS] = stepMs; f[H_SPAN] = spanMs; f[H_LATE] = lateMs; f[H_HOLD] = hold;
  if (u[H_FLAGS] & 8) { slowLeft = f[H_SLOW_DUR] * 1000; slowScale = Math.max(0.05, f[H_SLOW_SCALE]); }
  new Float64Array(buf, 0, 16)[H_SENT_F64] = performance.timeOrigin + performance.now();
  scope.postMessage({ type: 'snapshot', buffer: buf, used, epoch }, [buf]);
  return hold;
}

function stepOnce(due: number) {
  const period = 1000 / hz;
  // Slow motion and the time scale stretch how long this step lasts on screen; the sim's own dt never changes.
  let rate = timeScale;
  if (slowLeft > 0) { rate *= slowScale; slowLeft -= period / rate; }
  const span = period / rate;
  ex.set_input(mx, my, aimX, aimY, hasAim, attack);
  attack = 0;
  const t0 = performance.now();
  ex.step(1 / hz);
  const t1 = performance.now();
  const hold = send(span, t0 - due, t1 - t0);
  next += span + hold;
}

function loop() {
  if (!running) return;
  let now = performance.now();
  if (paused) { next = now; timer = setTimeout(loop, 50); return; }
  if (now - next > DROP_AFTER * (1000 / hz)) next = now;   // far behind (a stalled tab): drop the lost time
  let k = 0;
  while (now >= next && k < MAX_CATCHUP) { stepOnce(next); k++; now = performance.now(); }
  timer = setTimeout(loop, Math.max(0, next - performance.now()));
}

// A new fight: the schedule starts now, and nothing pressed or pending in the old fight carries over.
function newFight(seed: number, n: number) { ex.restart(seed); epoch = n; slowLeft = 0; attack = 0; next = performance.now(); }

scope.onmessage = (e: MessageEvent) => void handle(e.data);
async function handle(d: any) {
  if (d.type !== 'init' && !ex) { early?.push(d); return; }
  if (d.type === 'init') {
    const inst = await WebAssembly.instantiate(d.module as WebAssembly.Module, {});
    ex = inst.exports; mem = ex.memory;
    ex.init(d.capPerSide);
    setParams(d.params); hz = d.hz;
    newFight(d.seed, d.epoch);
    scope.postMessage({ type: 'ready', paramCount: ex.param_count() });
    running = true; loop();
    const waiting = early ?? []; early = null;
    for (const m of waiting) await handle(m);
  } else if (d.type === 'params') {
    setParams(d.params);
    if (d.restart) newFight(d.seed, d.epoch);
    else if (d.rescale) ex.rescale_hp();
  } else if (d.type === 'clock') {
    if (d.hz) hz = d.hz;
    if (d.timeScale) timeScale = d.timeScale;
    if (d.paused !== undefined) paused = d.paused;
  } else if (d.type === 'input') {
    seq = d.seq; mx = d.mx; my = d.my; aimX = d.aimX; aimY = d.aimY; hasAim = d.hasAim ? 1 : 0;
    if (d.attack) attack = d.attack;
  } else if (d.type === 'return') {
    if (pool.length < 12) pool.push(d.buffer);
  } else if (d.type === 'idle') {
    // Check runs: fights with no input, as fast as the sim goes. The live fight is restarted afterwards.
    const seeds = d.seeds as number[], times = new Float32Array(seeds.length);
    const t0 = performance.now();
    for (let i = 0; i < seeds.length; i++) times[i] = ex.run_idle(seeds[i], d.hz, 1500);
    const ms = performance.now() - t0;
    newFight(d.seed ?? 1, d.epoch);
    scope.postMessage({ type: 'idle', times, ms, poolMisses, epoch });
  }
}
