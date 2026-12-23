// The combat feel scene's snapshot layout, shared by the sim (prototype/fight/src/lib.rs), the worker, the render clock,
// the renderer and the audio. Little endian, indexed as f32/u32 slots.
//
// Header (32 slots, 128 bytes):
//   u32[0] tickStart   u32[1] tickEnd   u32[2] unit count N (slot 0 is the player)   u32[3] input seq applied (JS)
//   u32[4] event count E
//   u32[5] flags: bit 0 the fight is over, bits 1-2 winner + 1, bit 3 slow motion starts after this step, bit 4 player is down
//   f32[6] hit stop after this step, ms   f32[7] slow motion length, s   f32[8] slow motion speed
//   f32[9] player hp 0..1   f32[10] combo   f32[11] knock-outs   f32[12] blue left   f32[13] red left   f32[14] fight time, s
//   f32[15] step cost, ms (JS)
//   f32[16] player move (0 none, 1 sweep, 2 dash, 3 slam)   f32[17] its phase (0 wind-up, 1 active, 2 recovery)
//   f32[18], f32[19] time in the phase at the start and end of the step, s   f32[20], f32[21] progress of the active part
//   f32[22] sweep side (+1/-1)   f32[23] attack id
//   f32[24] span: how long this step lasts on screen, ms (JS; step length / time scale)
//   f32[25] how late the step ran, ms (JS)   f32[26] the hold after this step, ms (JS; the hit stop)
//   f64 @ byte 112 (slots 28-29) wall time the snapshot was sent (JS)
//
// Units at slot 32, 16 slots (64 bytes) each. Slots never move, so the GPU keeps animation state per slot.
//   f32 x0, y0, z0, facing0, x1, y1, z1, facing1, tumble0, tumble1, tumble axis x, y, hp 0..1, vertical speed,
//   u32 packed: bits 0-3 state (ST_*), then the F_* flags,
//   f32 wind: a soldier's wind-up progress 0..1, -1 when not winding up, below -1 for a corpse (-1 - seconds left)
// Events after the units, 6 slots (24 bytes) each: u32 packed (bits 0-7 type, 8-15 sub, 16-31 n), f32 x, y, a, b, c.
export const HEADER_F32 = 32;
export const UNIT_F32 = 16;
export const EVENT_F32 = 6;
export const MAX_EVENTS = 1024;
export const snapshotBytes = (units: number) => 4 * (HEADER_F32 + UNIT_F32 * units + EVENT_F32 * MAX_EVENTS);

export const H_TICK0 = 0, H_TICK1 = 1, H_N = 2, H_SEQ = 3, H_EVENTS = 4, H_FLAGS = 5, H_FREEZE = 6, H_SLOW_DUR = 7, H_SLOW_SCALE = 8,
  H_HP = 9, H_COMBO = 10, H_KO = 11, H_BLUE = 12, H_RED = 13, H_TIME = 14, H_STEP_MS = 15,
  H_ACT = 16, H_PH = 17, H_T0 = 18, H_T1 = 19, H_PROG0 = 20, H_PROG1 = 21, H_SIDE = 22, H_ACT_ID = 23,
  H_SPAN = 24, H_LATE = 25, H_HOLD = 26, H_SENT_F64 = 14 /* index into a Float64Array view */;

export const ST_OK = 0, ST_STAG = 1, ST_AIR = 2, ST_DOWN = 3, ST_DEAD = 4;
export const F_TEAM = 1 << 4, F_MOVING = 1 << 5, F_HIT = 1 << 6, F_STRIKE = 1 << 7, F_PLAYER = 1 << 8, F_GONE = 1 << 9,
  F_LANDED = 1 << 10, F_GOTUP = 1 << 11, F_BYPLAYER = 1 << 12;

export const EV_HIT = 0, EV_IMPACT = 1, EV_SWING = 2, EV_DASH_END = 3, EV_SLAM = 4, EV_LAND = 5, EV_CLASH = 6, EV_CHAIN = 7, EV_PLAYER_HURT = 8;

// Worker messages.
//   to worker:   { type: 'init', module, capPerSide, params: Float32Array, hz, seed, epoch }
//                { type: 'params', params: Float32Array, restart?: boolean, rescale?: boolean, seed, epoch }
//                { type: 'clock', hz?, timeScale?, paused? }
//                { type: 'input', seq, mx, my, aimX, aimY, hasAim, attack }
//                { type: 'return', buffer }   { type: 'idle', seeds, hz, seed, epoch }
//   from worker: { type: 'ready', paramCount }   { type: 'snapshot', buffer, epoch }   { type: 'idle', times: Float32Array, epoch }
// epoch numbers the fight: the page raises it on every restart and ignores snapshots that carry an older one, because
// snapshots of the old fight can still be in flight when the page has already reset its clock.
