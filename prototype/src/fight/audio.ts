// Sound for the combat feel scene, main-thread side. It only turns events into small voice descriptions and sends them to
// the mixer in the AudioWorklet (mixer.worklet.ts), which does all the synthesis and mixing on the audio thread.
// One batch per frame at most; batch buffers come from a small pool and the worklet hands them back.
import workletUrl from './mixer.worklet.ts?worker&url';
import { P } from './params';

const CAP = 48, STRIDE = 8;
let ctx: AudioContext | null = null, node: AudioWorkletNode | null = null, starting = false;
const pool: ArrayBuffer[] = [];
let cur: Float32Array | null = null, n = 0;
let muted = false;
const last: Record<string, number> = {};
export const audioStats = { active: 0, stolen: 0, started: 0, dropped: 0, outputLatencyMs: 0 };

// Audio can only start from a key press or a click.
export async function startAudio() {
  if (ctx) { if (ctx.state === 'suspended') void ctx.resume(); return; }
  if (starting) return;
  starting = true;
  try {
    const c = new AudioContext({ latencyHint: 'interactive' });
    await c.audioWorklet.addModule(workletUrl);
    node = new AudioWorkletNode(c, 'fight-mixer', { numberOfInputs: 0, outputChannelCount: [2] });
    node.port.onmessage = (e) => {
      const d = e.data;
      if (d instanceof ArrayBuffer) { if (pool.length < 8) pool.push(d); return; }
      audioStats.active = d.active; audioStats.stolen = d.stolen; audioStats.started = d.started;
    };
    node.connect(c.destination);
    for (let i = 0; i < 4; i++) pool.push(new ArrayBuffer((1 + CAP * STRIDE) * 4));
    ctx = c; setVolume();
    audioStats.outputLatencyMs = ((c.outputLatency || 0) + (c.baseLatency || 0)) * 1000;
  } catch (e) { console.warn('audio did not start:', e); }
  starting = false;
}
export function setVolume() { node?.port.postMessage(muted ? 0 : P.vol); }
export function toggleMute() { muted = !muted; setVolume(); return muted; }

function voice(kind: number, f0: number, f1: number, dur: number, vol: number, shape: number, q: number, att: number) {
  if (!node || vol < 0.004) return;
  if (!cur) { const b = pool.pop(); if (!b) { audioStats.dropped++; return; } cur = new Float32Array(b); n = 0; }
  if (n >= CAP) { audioStats.dropped++; return; }
  const o = 1 + n++ * STRIDE, c = cur;
  c[o] = kind; c[o + 1] = f0; c[o + 2] = f1; c[o + 3] = dur; c[o + 4] = vol; c[o + 5] = shape; c[o + 6] = q; c[o + 7] = att;
}
const SINE = 0, TRI = 1, SQUARE = 2, LOW = 0, HIGH = 1, BAND = 2;
const tone = (f0: number, f1: number, dur: number, vol: number, shape = SINE) => voice(0, f0, f1, dur, vol, shape, 1, 0.004);
const noise = (dur: number, vol: number, type: number, f0: number, f1: number, q = 0.8, att = 0.004) => voice(1, f0, f1, dur, vol, type, q, att);
const limit = (k: string, ms: number) => { const t = performance.now(); if (t - (last[k] || 0) < ms) return false; last[k] = t; return true; };

// Called once per frame after the frame's events: sends the batch.
export function flushAudio() {
  if (!cur || !node) return;
  if (n > 0) { cur[0] = n; const b = cur.buffer as ArrayBuffer; node.port.postMessage(b, [b]); cur = null; n = 0; }
}

// How loud something is from where the camera looks.
let earX = 0, earY = 0;
export function setEar(x: number, y: number) { earX = x; earY = y; }
const near = (x: number, y: number) => Math.max(0.12, 1 - Math.hypot(x - earX, y - earY) / 45);

export const sfx = {
  swing(t: number) {
    const v = P.swingVol;
    if (t === 1) noise(0.16, v * 0.5, BAND, 500, 2400, 1.4, 0.03); else if (t === 2) noise(0.26, v * 0.6, BAND, 300, 3200, 1.1, 0.04); else noise(0.4, v * 0.5, BAND, 900, 220, 1, 0.08);
  },
  hit(count: number, kills: number, type: number, combo: number) {
    const v = P.hitVol * (0.55 + 0.45 * Math.min(1, Math.log2(1 + count) / 4)), heavy = type === 3 ? 1.5 : type === 2 ? 1.15 : 1;
    const f = P.hitPitch * (1 + (Math.random() - 0.5) * 2 * P.pitchVar) * (1 + P.comboPitch * Math.min(combo, 40)) / Math.sqrt(heavy);
    tone(f * 1.6, f * 0.5, 0.11 * heavy, v * 0.7, TRI);
    tone(Math.min(95, f * 0.6), 32, 0.22 * heavy, v * P.hitBass * heavy);
    noise(0.05 * heavy, v * P.hitCrack * 0.8, HIGH, 2600, 1800, 0.7);
    noise(0.1 * heavy, v * 0.5, LOW, 1100, 300, 0.7);
    if (kills > 0) tone(700 * (1 + Math.min(kills, 8) * 0.06), 1400, 0.09, P.killVol * 0.35, TRI);
  },
  boom() { tone(70, 24, 0.5, P.hitVol * P.hitBass * 0.9); noise(0.3, P.hitVol * 0.35, LOW, 500, 80, 0.7); },
  thud(x: number, y: number) { if (limit('thud', 35)) { const k = near(x, y); tone(160, 60, 0.09, P.hitVol * 0.4 * k, TRI); noise(0.06, P.hitVol * 0.25 * k, LOW, 900, 300, 0.7); } },
  land(k: number, x: number, y: number) { if (P.landVol <= 0 || !limit('land', 40)) return; const v = P.landVol * k * near(x, y); tone(95, 38, 0.14, v * 0.6); noise(0.1, v * 0.4, LOW, 500, 120, 0.7); },
  clash(x: number, y: number) { if (P.armyVol <= 0 || !limit('clash', 45)) return; const v = P.armyVol * near(x, y); noise(0.035, v * 0.5, BAND, 3200 + Math.random() * 2200, 2500, 7); tone(1300 + Math.random() * 900, 900, 0.04, v * 0.12, SQUARE); },
};
