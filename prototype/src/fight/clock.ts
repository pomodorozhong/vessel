// The render clock for the combat feel scene. Snapshots wait in a short queue and are played back a fixed lag behind the
// sim, each over the span the worker stamped on it and then held for its hit stop, so hit stop and slow motion look the
// same on screen as they ran in the sim. Entries from two snapshots are never blended and nothing is extrapolated: when
// the next snapshot is late, the scene holds at the end of the current one.
//
// The lag is steered by how many sim steps are waiting (the rest of the current snapshot plus the queue), not by arrival
// times and not in milliseconds: the worker deliberately stops sending during a hit stop and sends slowly in slow motion,
// and neither is the clock falling behind.
import { H_HOLD, H_SPAN, H_TICK1 } from './protocol';


export class FightClock {
  current: ArrayBuffer | null = null;
  alpha = 0;                 // 0..1 inside the current snapshot
  changed = false;           // current was replaced this frame: the renderer uploads it
  holding = false;           // inside a hit stop
  simDt = 0;                 // sim seconds the screen advanced this frame (0 during a hit stop)
  rate = 1;                  // sim seconds per real second of the current snapshot
  // Metrics.
  starved = 0; dropped = 0; maxQueue = 0; snapshots = 0;
  private queue: ArrayBuffer[] = [];
  private pos = 0;           // ms into the current snapshot's span + hold
  private span = 33.3; private hold = 0;
  private started = false;
  onTake: ((b: ArrayBuffer) => void) | null = null;   // called once per snapshot, when it starts playing
  onEnd: ((b: ArrayBuffer) => void) | null = null;    // called once per snapshot, when its span has played (before any hold)
  private endFired = true;
  // Called for a snapshot that is played through inside one frame and so never drawn (sim faster than the display, or
  // catching up): the renderer still has to see its one-step flags.
  onSkip: ((b: ArrayBuffer) => void) | null = null;
  private drawn = true;

  constructor(public hz: number, public lagSteps: number, private maxQueue_: number, private release: (b: ArrayBuffer) => void) {}

  get queueLength() { return this.queue.length; }
  // Sim steps still to play: what is left of the current snapshot plus the queue.
  get ahead() { return (this.current ? 1 - Math.min(this.pos, this.span) / this.span : 0) + this.queue.length; }
  get tickEnd() { return this.current ? new Uint32Array(this.current, 0, 2)[H_TICK1] : 0; }

  onSnapshot(b: ArrayBuffer) {
    this.snapshots++;
    this.queue.push(b);
    if (this.queue.length > this.maxQueue_) { this.release(this.queue.shift()!); this.dropped++; }
    if (this.queue.length > this.maxQueue) this.maxQueue = this.queue.length;
  }
  private take(b: ArrayBuffer) {
    if (this.current) { if (!this.drawn) this.onSkip?.(this.current); if (!this.endFired) this.onEnd?.(this.current); this.release(this.current); }
    this.current = b; this.changed = true; this.endFired = false; this.drawn = false;
    const f = new Float32Array(b, 0, 32);
    this.span = Math.max(1, f[H_SPAN]); this.hold = Math.max(0, f[H_HOLD]);
    this.rate = (1000 / this.hz) / this.span;
    this.onTake?.(b);
  }
  // Advances by dt ms of real time for one drawn frame.
  frame(dt: number) {
    this.changed = false; this.simDt = 0;
    if (!this.started) {
      if (this.queue.length < this.lagSteps) return;
      this.take(this.queue.shift()!); this.pos = 0; this.started = true;
    }
    // More than two and a half steps over the target lag (a stall on this thread): skip to the target at once, so the
    // delay to the screen is back to normal on the next frame. A hit stop cannot trigger this: nothing arrives during one.
    if (this.ahead - this.lagSteps > 2.5) while (this.queue.length > this.lagSteps) { this.take(this.queue.shift()!); this.pos = 0; this.dropped++; }
    // Otherwise steer gently: slow down by at most 5%, speed up by at most 12%. Nothing is steered during a hit stop: the
    // hold has a set length.
    const err = this.ahead - this.lagSteps;
    const adv = this.pos >= this.span ? dt : dt * (1 + Math.max(-0.05, Math.min(0.12, err * 0.12)));
    let before = Math.min(this.pos, this.span);
    this.pos += adv;
    while (this.pos >= this.span + this.hold && this.queue.length) {
      this.simDt += (this.span - before) / this.span / this.hz;
      this.pos -= this.span + this.hold;
      this.take(this.queue.shift()!);
      before = 0;
    }
    if (this.pos >= this.span + this.hold) { this.pos = this.span + this.hold; this.starved++; }
    if (!this.endFired && this.pos >= this.span && this.current) { this.endFired = true; this.onEnd?.(this.current); }
    const inSpan = Math.min(this.pos, this.span);
    this.simDt += Math.max(0, inSpan - before) / this.span / this.hz;
    this.alpha = inSpan / this.span;
    this.holding = this.pos >= this.span && this.hold > 0 && this.pos < this.span + this.hold;
    this.drawn = true;
  }
  reset() { for (const b of this.queue) this.release(b); this.queue.length = 0; if (this.current) this.release(this.current); this.current = null; this.started = false; this.pos = 0; this.endFired = true; this.drawn = true; }
}
