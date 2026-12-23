// The combat feel scene's mixer: every voice is synthesised and mixed here, on the audio thread, so a busy main thread
// cannot make the sound late. There are no sample files: a voice is either a tone that slides between two pitches or
// filtered noise, each with a short attack and an exponential tail.
//
// The main thread sends batches as Float32Arrays (transferred, and sent back for reuse): [count, then 8 floats per voice]
//   kind (0 tone, 1 noise), f0, f1, seconds, volume, shape (tone: 0 sine, 1 triangle, 2 square; noise: 0 low-pass,
//   1 high-pass, 2 band-pass), q, attack seconds
// A single float is the master volume.
const VOICES = 96, STRIDE = 8;

class FightMixer extends AudioWorkletProcessor {
  private kind = new Uint8Array(VOICES); private on = new Uint8Array(VOICES);
  private f0 = new Float32Array(VOICES); private f1 = new Float32Array(VOICES); private dur = new Float32Array(VOICES); private vol = new Float32Array(VOICES);
  private shape = new Uint8Array(VOICES); private q = new Float32Array(VOICES); private att = new Float32Array(VOICES);
  private t = new Float32Array(VOICES); private phase = new Float32Array(VOICES);
  private z1 = new Float32Array(VOICES); private z2 = new Float32Array(VOICES);
  private b0 = new Float32Array(VOICES); private b1 = new Float32Array(VOICES); private b2 = new Float32Array(VOICES); private a1 = new Float32Array(VOICES); private a2 = new Float32Array(VOICES);
  private master = 0.7; private seed = 22222; private next = 0;
  private active = 0; private stolen = 0; private started = 0; private quanta = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent) => {
      const d = e.data;
      if (typeof d === 'number') { this.master = d; return; }
      const f = new Float32Array(d as ArrayBuffer), n = f[0];
      for (let i = 0; i < n; i++) this.start(f, 1 + i * STRIDE);
      this.port.postMessage(d, [d]);   // hand the buffer back to the pool
    };
  }
  private start(f: Float32Array, o: number) {
    // A free voice if there is one; otherwise the oldest is stolen.
    let v = -1;
    for (let k = 0; k < VOICES; k++) { const i = (this.next + k) % VOICES; if (!this.on[i]) { v = i; break; } }
    if (v < 0) { v = this.next; this.stolen++; }
    this.next = (v + 1) % VOICES; this.started++;
    this.on[v] = 1; this.kind[v] = f[o]; this.f0[v] = Math.max(20, f[o + 1]); this.f1[v] = Math.max(20, f[o + 2]); this.dur[v] = Math.max(0.01, f[o + 3]);
    this.vol[v] = f[o + 4]; this.shape[v] = f[o + 5]; this.q[v] = Math.max(0.3, f[o + 6]); this.att[v] = Math.max(0.002, f[o + 7]);
    this.t[v] = 0; this.phase[v] = 0; this.z1[v] = 0; this.z2[v] = 0;
  }
  private coeffs(v: number, freq: number) {
    const w = 2 * Math.PI * Math.min(freq, sampleRate * 0.45) / sampleRate, c = Math.cos(w), al = Math.sin(w) / (2 * this.q[v]), a0 = 1 + al;
    const s = this.shape[v];
    if (s === 0) { this.b0[v] = (1 - c) / 2 / a0; this.b1[v] = (1 - c) / a0; this.b2[v] = this.b0[v]; }
    else if (s === 1) { this.b0[v] = (1 + c) / 2 / a0; this.b1[v] = -(1 + c) / a0; this.b2[v] = this.b0[v]; }
    else { this.b0[v] = al / a0; this.b1[v] = 0; this.b2[v] = -al / a0; }
    this.a1[v] = -2 * c / a0; this.a2[v] = (1 - al) / a0;
  }
  process(_in: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0], L = out[0], n = L.length, dt = 1 / sampleRate;
    L.fill(0);
    let active = 0;
    for (let v = 0; v < VOICES; v++) {
      if (!this.on[v]) continue;
      active++;
      const dur = this.dur[v], att = this.att[v], vol = this.vol[v], ratio = this.f1[v] / this.f0[v];
      let t = this.t[v], ph = this.phase[v], z1 = this.z1[v], z2 = this.z2[v];
      const noise = this.kind[v] === 1;
      if (noise) this.coeffs(v, this.f0[v] * Math.pow(ratio, Math.min(1, t / dur)));
      const b0 = this.b0[v], b1 = this.b1[v], b2 = this.b2[v], a1 = this.a1[v], a2 = this.a2[v], shape = this.shape[v];
      // Pitch and envelope change slowly: one value per render quantum is enough.
      const freq = this.f0[v] * Math.pow(ratio, Math.min(1, t / dur)), inc = freq * dt;
      for (let i = 0; i < n; i++) {
        const env = t < att ? t / att : Math.exp(-9.2 * (t - att) / dur);
        let x: number;
        if (noise) {
          this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
          const w = this.seed / 2147483648 - 1;
          const y = b0 * w + z1; z1 = b1 * w - a1 * y + z2; z2 = b2 * w - a2 * y; x = y;
        } else {
          ph += inc; if (ph >= 1) ph -= 1;
          x = shape === 0 ? Math.sin(ph * 6.2831853) : shape === 1 ? 1 - 4 * Math.abs(ph - 0.5) : ph < 0.5 ? 0.6 : -0.6;
        }
        L[i] += x * env * vol;
        t += dt;
      }
      this.t[v] = t; this.phase[v] = ph; this.z1[v] = z1; this.z2[v] = z2;
      if (t > att + dur) this.on[v] = 0;
    }
    // Master volume and a soft limit, so a pile of hits saturates instead of clipping.
    const m = this.master;
    for (let i = 0; i < n; i++) { const s = L[i] * m; L[i] = s / (1 + Math.abs(s) * 0.6); }
    for (let c = 1; c < out.length; c++) out[c].set(L);
    this.active = active;
    if (++this.quanta % 128 === 0) this.port.postMessage({ active: this.active, stolen: this.stolen, started: this.started });
    return true;
  }
}
registerProcessor('fight-mixer', FightMixer);
