// WGSL for the combat feel scene. Everything per unit happens on the GPU: one compute pass reads the snapshot, interpolates
// each unit inside it, advances that unit's animation state and writes the world matrices of its twelve body parts; the
// draws then only read those matrices. The CPU never loops over units.
import { animIndexWgsl } from './anim-params';

export const PARTS = 12;        // per unit: 0 torso, 1 pelvis, 2-3 upper arms, 4-5 forearms, 6-7 thighs, 8-9 shins, 10 weapon, 11 head
export const BOX_PARTS = 11;    // parts 0-10 are boxes; the head is a sphere drawn separately
export const STATE_VEC4 = 17;   // animation state per unit, in vec4s
export const PARTICLES = 8192, EMITTERS = 48, DECALS = 24, NUMBERS = 64;

const FRAME = /* wgsl */`
struct Frame {
  vp: mat4x4f, light: mat4x4f,
  cam: vec4f,    // eye xyz, time s
  sun: vec4f,    // direction to the sun xyz, shadows on
  a: vec4f,      // alpha inside the snapshot, sim dt this frame, hit stop (0/1), unit count
  b: vec4f,      // tick at the snapshot's end, pose tick (0/1), pose dt, emitter count
  act: vec4f,    // player move, phase, time in phase, progress
  act2: vec4f,   // sweep side, wind-up s, recovery s, air time s
  p: vec4f,      // hitSquash, hsWiggle, a1_arc rad, a1_range
  p2: vec4f,     // pSpeed, soldierSpeed, corpseTime, hitFlash
  p3: vec4f,     // outline on, hp bars mode, canvas w, canvas h
  post: vec4f,   // impact frame (0/1), style, chroma, radial blur
  post2: vec4f,  // vignette, internal w, internal h, real dt
  misc: vec4f,   // projection x and y scale, -, -
  an: array<vec4f, 12>,
}
@group(0) @binding(0) var<uniform> frame: Frame;
`;

const UNITS = /* wgsl */`
// One snapshot entry (protocol.ts). The flags are a real u32 here: read through an f32 they would be denormal bit patterns,
// which a GPU is allowed to flush to zero.
struct Unit { a: vec4f, b: vec4f, c: vec4f, hp: f32, vz: f32, flags: u32, wind: f32 }
const F_TEAM = 16u; const F_MOVING = 32u; const F_HIT = 64u; const F_STRIKE = 128u; const F_PLAYER = 256u; const F_GONE = 512u;
const F_LANDED = 1024u; const F_GOTUP = 2048u; const F_BYPLAYER = 4096u;
`;

// ---------------------------------------------------------------- animation (compute)
export const animWgsl = () => /* wgsl */`
${FRAME}
${UNITS}
${animIndexWgsl()}
struct AnimS { v: array<vec4f, ${STATE_VEC4}> }
@group(0) @binding(1) var<storage, read> units: array<Unit>;
@group(0) @binding(2) var<storage, read_write> state: array<AnimS>;
@group(0) @binding(3) var<storage, read_write> parts: array<mat4x4f>;
@group(0) @binding(4) var<storage, read_write> tint: array<vec4f>;

const TAU = 6.2831853; const PI = 3.14159265;
const LEG = 0.78; const TOR = 0.5; const UA = 0.3; const FA = 0.3; const CEN = 0.8;
fn AN(i: u32) -> f32 { return frame.an[i / 4u][i % 4u]; }
fn sstep(a: f32, b: f32, v: f32) -> f32 { let t = clamp((v - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
fn spring(xv: vec2f, tgt: f32, freq: f32, damp: f32, dt: f32) -> vec2f {
  if (dt <= 0.0) { return xv; }
  let w = freq * TAU; let n = clamp(u32(ceil(dt * w / 0.7)), 1u, 24u); let h = dt / f32(n);
  var x = xv.x; var v = xv.y;
  for (var k = 0u; k < n; k++) { v += (-2.0 * damp * w * v - w * w * (x - tgt)) * h; x += v * h; }
  return vec2f(x, v);
}
fn hash(n: u32) -> f32 { var s = n * 747796405u + 2891336453u; let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return f32((w >> 22u) ^ w) / 4294967295.0; }
fn tr(v: vec3f) -> mat4x4f { return mat4x4f(1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, v.x, v.y, v.z, 1.0); }
fn sc(v: vec3f) -> mat4x4f { return mat4x4f(v.x, 0.0, 0.0, 0.0, 0.0, v.y, 0.0, 0.0, 0.0, 0.0, v.z, 0.0, 0.0, 0.0, 0.0, 1.0); }
fn rx(a: f32) -> mat4x4f { let c = cos(a); let s = sin(a); return mat4x4f(1.0, 0.0, 0.0, 0.0, 0.0, c, s, 0.0, 0.0, -s, c, 0.0, 0.0, 0.0, 0.0, 1.0); }
fn ry(a: f32) -> mat4x4f { let c = cos(a); let s = sin(a); return mat4x4f(c, 0.0, -s, 0.0, 0.0, 1.0, 0.0, 0.0, s, 0.0, c, 0.0, 0.0, 0.0, 0.0, 1.0); }
fn rz(a: f32) -> mat4x4f { let c = cos(a); let s = sin(a); return mat4x4f(c, s, 0.0, 0.0, -s, c, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0); }
fn axisAngle(k: vec3f, a: f32) -> mat4x4f {
  let c = cos(a); let s = sin(a); let t = 1.0 - c;
  return mat4x4f(t * k.x * k.x + c, t * k.x * k.y + s * k.z, t * k.x * k.z - s * k.y, 0.0,
                 t * k.x * k.y - s * k.z, t * k.y * k.y + c, t * k.y * k.z + s * k.x, 0.0,
                 t * k.x * k.z + s * k.y, t * k.y * k.z - s * k.x, t * k.z * k.z + c, 0.0, 0.0, 0.0, 0.0, 1.0);
}
// A rotation that takes "down" (0, -1, 0) to e. The twist around e is free: limbs are symmetric.
fn alignDown(e: vec3f) -> mat4x4f {
  let y = -e; let h = select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(e.z) > 0.95);
  let x = normalize(cross(y, h)); let z = cross(x, y);
  return mat4x4f(vec4f(x, 0.0), vec4f(y, 0.0), vec4f(z, 0.0), vec4f(0.0, 0.0, 0.0, 1.0));
}
// A limb segment hanging down from its joint: a unit cube stretched to w x len x w.
fn limb(m: mat4x4f, w: f32, len: f32) -> mat4x4f { return m * tr(vec3f(0.0, -len * 0.5, 0.0)) * sc(vec3f(w, len, w)); }
struct Arm { j: mat4x4f, k: mat4x4f }
// Two-bone IK in torso space: shoulder and elbow matrices that put the hand on the target.
fn ikArm(shoulder: vec3f, goal: vec3f, side: f32) -> Arm {
  let t = goal - shoulder; let dl = max(length(t), 1e-4); let tn = t / dl;
  let d = clamp(dl, 0.05, UA + FA - 0.002);
  let cosA = clamp((UA * UA + d * d - FA * FA) / (2.0 * UA * d), -1.0, 1.0); let sinA = sqrt(1.0 - cosA * cosA);
  var pole = vec3f(side * 0.7, -1.0, -0.5); pole -= tn * dot(pole, tn);
  if (dot(pole, pole) < 1e-6) { pole = vec3f(side, 0.0, 0.0); }
  let e = normalize(tn * cosA + normalize(pole) * sinA);
  let f = normalize(tn * d - e * UA);
  var o: Arm; o.j = tr(shoulder) * alignDown(e); o.k = tr(shoulder + e * UA) * alignDown(f); return o;
}

@compute @workgroup_size(64) fn anim(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; let count = u32(frame.a.w);
  if (i >= count) { return; }
  let u = units[i]; var s = state[i];
  let flags = u.flags; let st = flags & 15u; let isP = (flags & F_PLAYER) != 0u;
  let base = i * ${PARTS}u;
  if ((flags & F_GONE) != 0u) {
    for (var k = 0u; k < ${PARTS}u; k++) { parts[base + k] = mat4x4f(vec4f(0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0, 0.0, -100.0, 1.0)); }
    s.v[9].w = 0.0; state[i] = s; tint[i] = vec4f(0.0); return;
  }
  let al = frame.a.x; let dt = frame.a.y; let frozen = frame.a.z > 0.5; let time = frame.cam.w;
  let pos = mix(u.a.xyz, u.b.xyz, al); let face = mix(u.a.w, u.b.w, al); let rot = mix(u.c.x, u.c.y, al);
  let X = AN(A_t_exag); let scl = select(1.0, AN(A_b_player), isP);
  let sf = sin(face); let cf = cos(face);
  let Fw = vec3f(sf, cf, 0.0); let Sd = vec3f(-cf, sf, 0.0);
  let air = st == 2u; let lying = st == 3u || st == 4u;
  let moving = (flags & F_MOVING) != 0u;
  let init = s.v[9].w > 0.5;
  let fresh = !init || s.v[9].z != frame.b.x;   // first frame of this snapshot: one-shot flags fire once
  let id = f32(i);

  // ---- how far it really moved this frame
  var dd = pos.xy - s.v[0].xy;
  if (!init || dot(dd, dd) > 9.0) { dd = vec2f(0.0); }
  s.v[0].x = pos.x; s.v[0].y = pos.y;
  let dist = length(dd);
  var phase = s.v[0].z; var mv = s.v[0].w;
  var leanF = s.v[1].zw; var leanS = s.v[2].xy; var fl = s.v[2].zw; var sq = s.v[3].zw; var tiltS = s.v[4].xy;
  var strike = s.v[4].z; var getT = s.v[4].w; var wyS = s.v[5].xy; var wxS = s.v[5].zw;
  var flashT = s.v[16].x; var squashT = s.v[16].y; var pPh = s.v[16].z; var pvz = s.v[16].w;
  if (!init) { phase = hash(i * 7u + 3u) * TAU; mv = 0.0; leanF = vec2f(0.0); leanS = vec2f(0.0); fl = vec2f(0.0); sq = vec2f(0.0);
    tiltS = vec2f(rot, 0.0); strike = 0.0; getT = 0.0; wyS = vec2f(0.5, 0.0); wxS = vec2f(-1.05, 0.0); flashT = 0.0; squashT = 0.0; pPh = -1.0; pvz = 0.0; }
  if (fresh) {
    if ((flags & F_HIT) != 0u) {
      flashT = frame.p2.w; fl = vec2f(1.0, 0.0);
      // Pushed away from whoever hit it: the player for the player's hits, otherwise straight back.
      var dir = -Fw.xy;
      if ((flags & F_BYPLAYER) != 0u) { squashT = 1.0; let pp = mix(units[0].a.xy, units[0].b.xy, al); let dv = pos.xy - pp; if (dot(dv, dv) > 0.01) { dir = normalize(dv); } }
      s.v[3].x = dot(dir, Fw.xy); s.v[3].y = dot(dir, Sd.xy);
    }
    if ((flags & F_LANDED) != 0u) { sq.y -= AN(A_s_landSquash) * X * 10.0; }
    if ((flags & F_GOTUP) != 0u) { getT = AN(A_h_getup); }
    if ((flags & F_STRIKE) != 0u && !isP) { strike = 0.24; }
  }
  if (dt > 0.0) {
    let k = min(1.0, dt * 14.0);
    let vf = dot(dd, Fw.xy) / dt; let vs = dot(dd, Sd.xy) / dt;
    let refv = select(frame.p2.y, frame.p2.x, isP);
    let acc = clamp((vf - s.v[1].x) / dt / 60.0, -0.6, 0.6);
    s.v[1].x += (vf - s.v[1].x) * k; s.v[1].y += (vs - s.v[1].y) * k;
    if (moving) { phase += dist / (AN(A_w_stride) * scl) * PI; }
    mv += (select(0.0, 1.0, moving) - mv) * min(1.0, dt * 10.0);
    fl = spring(fl, 0.0, AN(A_s_freq), AN(A_s_damp), dt);
    let grounded = !air && !lying;
    let lf = select(0.0, AN(A_w_lean) * X * clamp(s.v[1].x / refv, -1.2, 1.2) + AN(A_w_accLean) * X * acc, grounded);
    let ls = select(0.0, AN(A_w_accLean) * X * clamp(s.v[1].y / refv, -1.0, 1.0) * 0.5 + AN(A_i_sway) * X * sin(time * 0.9 + id * 1.7) * (1.0 - mv), grounded);
    leanF = spring(leanF, lf, AN(A_s_freq), AN(A_s_damp), dt); leanS = spring(leanS, ls, AN(A_s_freq), AN(A_s_damp), dt);
    sq = spring(sq, select(0.0, AN(A_s_stretch) * X * clamp(abs(u.vz) / 18.0, 0.0, 1.0), air), AN(A_s_freq) * 1.6, AN(A_s_damp), dt);
    // Tumble: in the air the sim's own rotation; on the ground a spring to lying flat or standing up.
    if (air) { tiltS = vec2f(rot, 0.0); }
    else {
      let tg = select(TAU * round(tiltS.x / TAU), PI * 0.5 + TAU * round((tiltS.x - PI * 0.5) / TAU), lying);
      tiltS = spring(tiltS, tg, select(0.9 / max(0.05, AN(A_h_getup)), AN(A_h_fall), lying), select(1.0, 0.7, lying), dt);
    }
    getT = max(0.0, getT - dt); strike = max(0.0, strike - dt); flashT = max(0.0, flashT - dt); squashT = max(0.0, squashT - dt * 9.0);
  }

  // ---- the pose: where every joint wants to be
  var T: array<f32, 14>;
  let s1 = sin(phase); let c1 = cos(phase);
  var crouch = 0.0; var twist = 0.0; var headX = 0.0; var flip = 0.0; var leanX = 0.0; var stretchZ = 1.0;
  var wy = 0.5; var wx = -1.05; var wz = 0.0; var useIK = false;
  let br = AN(A_i_breath) * sin(time * TAU * AN(A_i_rate) + id * 2.1);
  if (air) {
    let fa = AN(A_h_flail) * X; let t = time * 8.0 + id * 3.3;
    T[0] = 0.7 * fa * sin(t); T[1] = -0.7 * fa * sin(t + 0.9); T[2] = 0.8 * fa; T[3] = 0.8 * fa;
    T[4] = 2.3 * fa + 0.5 * fa * sin(t * 1.3); T[5] = 2.3 * fa + 0.5 * fa * sin(t * 1.3 + 2.0); T[6] = 0.9 * fa; T[7] = 0.9 * fa; T[8] = 0.5; T[9] = 0.5;
    headX = -0.4 * fa;
  } else if (lying) {
    let sp = AN(A_h_splay) * X;
    T[0] = 0.25 * sp; T[1] = -0.15 * sp; T[2] = 0.4 * sp; T[3] = 0.2 * sp; T[4] = 1.4 * sp; T[5] = 0.6 * sp; T[6] = 1.1 * sp; T[7] = 1.2 * sp; T[8] = 0.6; T[9] = 0.3; headX = -0.3 * sp;
  } else {
    // Walking: legs swing in turn and lift the knee on the way forward, arms swing against them.
    let leg = AN(A_w_leg) * X; let knee = AN(A_w_knee) * X; let arm = AN(A_w_arm) * X; let guard = AN(A_i_guard);
    T[0] = leg * s1 * mv + (1.0 - mv) * 0.14; T[1] = -leg * s1 * mv - (1.0 - mv) * 0.14;
    T[2] = knee * max(0.0, c1) * mv + (1.0 - mv) * guard * 2.2; T[3] = knee * max(0.0, -c1) * mv + (1.0 - mv) * guard * 2.2;
    T[4] = -arm * s1 * mv + br * 2.0; T[8] = 0.3 + 0.4 * mv;
    T[5] = select(0.55 + arm * 0.3 * s1 * mv, arm * s1 * mv, isP); T[9] = select(1.2, 0.3 + 0.4 * mv, isP);
    T[6] = 0.08; T[7] = 0.08;
    crouch = (1.0 - mv) * guard + AN(A_w_bob) * X * mv * abs(s1);
    twist = AN(A_w_sway) * X * s1 * mv;
    if (getT > 0.0) { let g = sin(PI * clamp(getT / max(0.05, AN(A_h_getup)), 0.0, 1.0)); crouch += 0.3 * g; T[2] += 1.1 * g; T[3] += 1.1 * g; T[4] += 0.8 * g; T[5] += 0.8 * g; }
    if (!isP) {
      if (u.wind >= 0.0) {
        // A soldier strikes: raise the sword, twist back, sink a little.
        let e = sstep(0.0, 1.0, u.wind);
        T[5] = mix(T[5], 2.85, e); T[9] = mix(1.2, 0.6, e); twist -= AN(A_k_antic) * X * 0.6 * e; crouch += AN(A_k_crouch) * X * 0.6 * e;
      } else if (strike > 0.0) {
        let q = 1.0 - strike / 0.24; let e = 1.0 - pow(1.0 - q, AN(A_k_ease));
        T[5] = mix(2.85, 0.1, e); T[9] = 0.25; twist += AN(A_k_twist) * X * 0.5 * sin(PI * min(1.0, q * 1.2)); leanX += 0.3 * X * sin(PI * q);
        T[0] += 0.35 * (1.0 - q); T[1] -= 0.35 * (1.0 - q);
      }
    }
  }
  if (isP && st == 0u) {
    useIK = true;
    let act = u32(frame.act.x); let ph = u32(frame.act.y); let at = frame.act.z;
    if (mv > 0.05 && act == 0u) { wy = 0.9; wx = -0.75; }
    if (act > 0u) {
      let wind = max(0.001, frame.act2.y); let rec = max(0.001, frame.act2.z);
      let w = select(1.0, clamp(at / wind, 0.0, 1.0), ph == 0u); let rr = select(0.0, clamp(at / rec, 0.0, 1.0), ph == 2u); let ew = sstep(0.0, 1.0, w);
      let antic = AN(A_k_antic) * X; let kc = AN(A_k_crouch) * X; let follow = AN(A_k_follow) * X;
      if (act == 1u) {
        // Sweep: twist away first, carry the whole upper body through, overshoot on the way out and settle.
        let arc = frame.p.z; let sd = -frame.act2.x; wx = 0.0;   // local turns run opposite to the sim's angles
        if (ph == 0u) { wy = (-arc * 0.5 - 0.3 * antic * ew) * sd; twist = -sd * antic * ew; crouch += kc * ew; T[0] = 0.4 * ew; T[1] = -0.4 * ew; }
        else if (ph == 1u) {
          let e = 1.0 - pow(1.0 - clamp(frame.act.w, 0.0, 1.0), AN(A_k_ease));
          wy = (-arc * 0.5 + arc * e) * sd; twist = sd * mix(-antic, AN(A_k_twist) * X, e); crouch += kc * (1.0 - e) * 0.6;
          T[0] = 0.55; T[1] = -0.45; T[2] = 0.5; leanX += 0.2 * X;
        } else {
          let os = follow * sin(PI * min(1.0, rr * 1.6)) * (1.0 - rr);
          wy = (arc * 0.5 + os * 0.8) * sd; twist = sd * (AN(A_k_twist) * X * pow(1.0 - rr, 1.5) + os); T[0] = 0.55 * (1.0 - rr); T[1] = -0.45 * (1.0 - rr);
        }
      } else if (act == 2u) {
        // Dash: load up backwards, flatten and stretch while moving, lean back when it stops.
        wy = 0.0; wx = 0.0;
        if (ph == 0u) { crouch += kc * 2.0 * ew; leanX -= 0.3 * antic * ew; wz = -0.35 * ew; T[0] = -0.4 * ew; T[1] = 0.5 * ew; T[2] = 0.6 * ew; T[3] = 0.6 * ew; }
        else if (ph == 1u) { leanX += min(1.15, 0.9 * X); stretchZ = 1.0 + AN(A_k_stretch) * X; wz = 0.45; T[0] = 1.05; T[1] = -1.05; T[2] = 0.4; T[3] = 0.5; headX = -0.5; }
        else { let os = sin(PI * min(1.0, rr * 1.4)) * (1.0 - rr); leanX -= 0.6 * follow * os; crouch += 0.2 * X * (1.0 - rr); wz = 0.45 * (1.0 - rr); T[0] = 0.7 * (1.0 - rr); T[1] = -0.5 * (1.0 - rr); T[3] = 0.7 * (1.0 - rr); }
      } else {
        // Leap slam: deep crouch, legs tucked with the weapon overhead, swung down before landing, deep landing.
        wy = 0.0;
        if (ph == 0u) { crouch += kc * 2.5 * ew; wx = mix(-1.05, -1.7, ew); T[2] = 1.2 * ew; T[3] = 1.2 * ew; T[0] = 0.5 * ew; T[1] = 0.5 * ew; leanX += 0.25 * ew; }
        else if (ph == 1u) {
          let sa = clamp(at / max(0.001, frame.act2.w), 0.0, 1.0); let tk = AN(A_k_slamTuck) * X * sin(PI * sa);
          T[0] = tk; T[1] = tk * 0.8; T[2] = 1.5 * tk; T[3] = 1.4 * tk; wx = mix(-2.3, 1.35, sstep(0.62, 1.0, sa));
          flip = TAU * AN(A_k_slamFlip) * sstep(0.05, 0.9, sa); leanX += 0.35 * sstep(0.6, 1.0, sa);
        } else {
          let k2 = pow(1.0 - rr, 2.0); let land = AN(A_k_land) * X;
          crouch += land * k2; T[2] = 1.6 * k2 * min(1.0, land * 3.0); T[3] = T[2]; T[0] = 0.7 * k2; T[1] = 0.7 * k2;
          wx = mix(1.4, -1.05, sstep(0.45, 1.0, rr)); leanX += 0.45 * k2;
        }
      }
      if (act == 3u && pPh == 1.0 && ph == 2u) { sq.y -= (AN(A_s_landSquash) + AN(A_k_land)) * X * 8.0; }
      pPh = f32(ph);
    } else { pPh = -1.0; }
  }
  // The flinch from a hit; during the hit stop the pose is pushed a little further.
  let wig = frozen && (flags & (F_HIT | F_BYPLAYER)) == (F_HIT | F_BYPLAYER);
  let flv = fl.x * select(1.0, 1.0 + AN(A_h_freezePose), wig);
  let fF = AN(A_h_flinch) * X * flv * s.v[3].x; let fS = AN(A_h_flinch) * X * flv * s.v[3].y;
  headX += AN(A_h_head) * X * flv * s.v[3].x - leanF.y * 0.03 * AN(A_s_head);
  T[10] = twist; T[11] = crouch; T[12] = headX; T[13] = flip;

  // Limbs follow a beat late (looser = later); none of that while the player attacks.
  var rate = mix(34.0, 14.0, AN(A_h_loose));
  if (air || lying) { rate = mix(30.0, 5.0, AN(A_h_loose)); }
  if (isP && frame.act.x > 0.5) { rate = 60.0; }
  var kj = select(0.0, 1.0 - exp(-rate * dt), dt > 0.0);
  if (!init) { kj = 1.0; }
  var J: array<f32, 14>;
  for (var q = 0u; q < 14u; q++) { let prev = s.v[6u + q / 4u][q % 4u]; J[q] = prev + (T[q] - prev) * select(kj, 1.0, q == 13u); }
  if (isP && dt > 0.0) { wyS = spring(wyS, wy, AN(A_k_wfreq), AN(A_k_wdamp), dt); wxS = spring(wxS, wx, AN(A_k_wfreq), AN(A_k_wdamp), dt); }
  if (!init) { wyS = vec2f(wy, 0.0); wxS = vec2f(wx, 0.0); }

  // ---- hold the pose between pose ticks (animating on twos or threes); the root below always moves
  var H: array<f32, 24>;
  if (frame.b.y > 0.5 || !init) {
    for (var q = 0u; q < 14u; q++) { H[q] = J[q]; }
    H[14] = clamp(leanF.x + leanX + fF, -1.3, 1.3); H[15] = clamp(-(leanS.x + fS), -1.0, 1.0);
    H[16] = clamp(1.0 + sq.x, 0.45, 1.9); H[17] = stretchZ; H[18] = wyS.x; H[19] = wxS.x; H[20] = wz; H[21] = select(0.0, 1.0, useIK); H[22] = br;
    H[23] = 1.0 + squashT * frame.p.x;
    for (var q = 0u; q < 24u; q++) { s.v[10u + q / 4u][q % 4u] = H[q]; }
  } else { for (var q = 0u; q < 24u; q++) { H[q] = s.v[10u + q / 4u][q % 4u]; } }

  // ---- write the state back
  s.v[0].z = phase; s.v[0].w = mv; s.v[1].z = leanF.x; s.v[1].w = leanF.y; s.v[2] = vec4f(leanS, fl); s.v[3].z = sq.x; s.v[3].w = sq.y;
  s.v[4] = vec4f(tiltS, strike, getT); s.v[5] = vec4f(wyS, wxS);
  for (var q = 0u; q < 14u; q++) { s.v[6u + q / 4u][q % 4u] = J[q]; }
  s.v[9].z = frame.b.x; s.v[9].w = 1.0;
  s.v[16] = vec4f(flashT, squashT, pPh, u.vz);
  state[i] = s;

  // ---- root: position, facing, tumble (every frame)
  let tilt = tiltS.x;
  var p = pos; p.z += scl * (0.3 + 0.5 * abs(cos(tilt)));
  if (u.wind < -1.0) { p.z -= 0.7 * max(0.0, 1.0 - (-1.0 - u.wind) / min(0.6, frame.p2.z)); }
  if (wig && !isP) { let seed = i * 131u + u32(time * 240.0); p.x += (hash(seed) - 0.5) * 2.0 * frame.p.y; p.y += (hash(seed + 7u) - 0.5) * 2.0 * frame.p.y; }
  var axis = vec3f(u.c.z, u.c.w, 0.0);
  if (isP || dot(axis, axis) < 1e-6) { axis = Sd; }
  let basis = mat4x4f(vec4f(Sd, 0.0), vec4f(0.0, 0.0, 1.0, 0.0), vec4f(Fw, 0.0), vec4f(0.0, 0.0, 0.0, 1.0));
  let root = tr(p) * axisAngle(normalize(axis), tilt) * basis * sc(vec3f(scl));

  // ---- the skeleton: root -> tum (flips) -> body (leans and squashes around the feet) -> hips -> torso -> head, arms; hips -> legs
  let L = LEG * AN(A_b_leg); let th = L * 0.5; let lt = 0.15 * AN(A_b_limb); let at2 = 0.11 * AN(A_b_limb); let hd = 0.42 * AN(A_b_head);
  let shw = 0.2 * AN(A_b_shoulder) + at2 * 0.5; let torH = TOR * (1.0 + H[22]);
  let cr = clamp(H[11], 0.0, L * 0.55);
  let sy = H[16]; let sxz = 1.0 / sqrt(sy); let hs = H[23];
  let body = root * rx(H[13]) * tr(vec3f(0.0, -CEN, 0.0)) * rx(H[14]) * rz(H[15]) * sc(vec3f(sxz * hs, sy / hs, sxz * hs * H[17]));
  let hips = body * tr(vec3f(0.0, L - cr, 0.0));
  let torso = hips * ry(H[10]);
  parts[base] = torso * tr(vec3f(0.0, torH * 0.5, 0.0)) * sc(vec3f(0.4 * AN(A_b_shoulder), torH, 0.24 * AN(A_b_torso)));
  parts[base + 1u] = hips * tr(vec3f(0.0, -0.06, 0.0)) * sc(vec3f(0.3 * AN(A_b_shoulder), 0.12, 0.22 * AN(A_b_torso)));
  parts[base + 11u] = torso * tr(vec3f(0.0, torH + 0.03, 0.0)) * rx(H[12]) * tr(vec3f(0.0, hd * 0.5, 0.0)) * sc(vec3f(hd));
  let lyingK = select(0.0, 0.25 * AN(A_h_splay), air || lying);
  var hand = mat4x4f(vec4f(1.0, 0.0, 0.0, 0.0), vec4f(0.0, 1.0, 0.0, 0.0), vec4f(0.0, 0.0, 1.0, 0.0), vec4f(0.0, 0.0, 0.0, 1.0));
  let pvx = H[19]; let len = max(1.0, (frame.p.w - 0.3) / scl);
  let piv = tr(vec3f(0.0, L - cr + 0.3, H[20])) * ry(H[18]);      // the player's weapon pivot, in body space
  for (var k = 0u; k < 2u; k++) {
    let sd = select(-1.0, 1.0, k == 0u);
    let shoulder = vec3f(sd * shw, TOR - 0.05, 0.0);
    var a: Arm;
    if (H[21] > 0.5) {
      // The hand's grip on the weapon, taken from body space into torso space.
      let g = select(0.0, 0.42, k == 0u);
      let gp = (piv * vec4f(0.0, -sin(pvx) * g, 0.3 + cos(pvx) * g, 1.0)).xyz - vec3f(0.0, L - cr, 0.0);
      a = ikArm(shoulder, (ry(-H[10]) * vec4f(gp, 1.0)).xyz, sd);
    } else {
      a.j = tr(shoulder) * rx(-H[4u + k]) * rz(sd * H[6u + k]);
      a.k = a.j * tr(vec3f(0.0, -UA, 0.0)) * rx(-H[8u + k]);
    }
    parts[base + 2u + k] = limb(torso * a.j, at2, UA);
    parts[base + 4u + k] = limb(torso * a.k, at2 * 0.9, FA);
    if (k == 1u) { hand = torso * a.k; }
    let hj = hips * tr(vec3f(sd * 0.1 * max(0.8, AN(A_b_shoulder)), 0.0, 0.0)) * rx(-H[k]) * rz(sd * lyingK);
    parts[base + 6u + k] = limb(hj, lt, th);
    parts[base + 8u + k] = limb(hj * tr(vec3f(0.0, -th, 0.0)) * rx(H[2u + k]), lt * 0.88, th);
  }
  if (isP) {
    // The weapon's angle around the body comes from the sim (followed with a spring, so it drags and overshoots).
    let bw = 0.14 * AN(A_b_blade) * (1.0 + AN(A_k_smear) * min(3.0, abs(wyS.y) / 14.0));
    parts[base + 10u] = body * piv * tr(vec3f(0.0, -sin(pvx) * len * 0.5, 0.35 + cos(pvx) * len * 0.5)) * rx(pvx) * sc(vec3f(bw, 0.34, len));
  } else {
    parts[base + 10u] = hand * tr(vec3f(0.0, -FA, 0.42)) * rx(0.25) * sc(vec3f(0.06, 0.06, 1.05));
  }
  var col = select(vec3f(0.31, 0.56, 0.85), vec3f(0.83, 0.31, 0.25), (flags & F_TEAM) != 0u);
  if (isP) { col = vec3f(0.94, 0.77, 0.41); }
  tint[i] = vec4f(col, select(0.0, 0.85, flashT > 0.0));
}
`;

// ---------------------------------------------------------------- shading shared by the scene passes
const SHADE = /* wgsl */`
@group(0) @binding(1) var shadowMap: texture_depth_2d;
@group(0) @binding(2) var shadowSamp: sampler_comparison;
fn shadowAt(world: vec3f, n: vec3f) -> f32 {
  if (frame.sun.w < 0.5) { return 1.0; }
  let q = frame.light * vec4f(world + n * 0.06, 1.0);
  let uv = q.xy * vec2f(0.5, -0.5) + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return 1.0; }
  return textureSampleCompareLevel(shadowMap, shadowSamp, uv, q.z - 0.0015);
}
// The cel look: three bands of light with slightly soft edges, plus a rim.
fn band(x: f32) -> f32 { return 0.52 * smoothstep(0.36, 0.40, x) + 0.48 * smoothstep(0.60, 0.64, x); }
fn shade(albedo: vec3f, n: vec3f, world: vec3f, sh: f32) -> vec3f {
  let l = clamp(dot(n, frame.sun.xyz) * 0.5 + 0.5, 0.0, 1.0) * mix(0.45, 1.0, sh);
  let v = normalize(frame.cam.xyz - world);
  let rim = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0) * 0.25 * sh;
  return albedo * mix(vec3f(0.46, 0.52, 0.7), vec3f(1.16, 1.13, 1.04), band(l)) + vec3f(rim);
}
`;

export const unitWgsl = () => /* wgsl */`
${FRAME}
${SHADE}
@group(0) @binding(3) var<storage, read> parts: array<mat4x4f>;
@group(0) @binding(4) var<storage, read> tint: array<vec4f>;
struct VOut { @builtin(position) pos: vec4f, @location(0) world: vec3f, @location(1) normal: vec3f, @location(2) color: vec4f }
fn place(position: vec3f, normal: vec3f, unit: u32, part: u32) -> VOut {
  let m = parts[unit * ${PARTS}u + part];
  let w = m * vec4f(position, 1.0);
  var o: VOut; o.pos = frame.vp * w; o.world = w.xyz; o.normal = normalize((m * vec4f(normal, 0.0)).xyz + vec3f(0.0, 0.0, 1e-6));
  let t = tint[unit];
  var c = t.rgb;
  if (part >= 2u && part <= 9u) { c *= 0.72; }
  if (part == 10u) { c = vec3f(0.86, 0.88, 0.9); }
  o.color = vec4f(c, t.a); return o;
}
@vertex fn vsBox(@location(0) position: vec3f, @location(1) normal: vec3f, @builtin(instance_index) inst: u32) -> VOut { return place(position, normal, inst / ${BOX_PARTS}u, inst % ${BOX_PARTS}u); }
@vertex fn vsHead(@location(0) position: vec3f, @location(1) normal: vec3f, @builtin(instance_index) inst: u32) -> VOut { return place(position, normal, inst, 11u); }
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let n = normalize(in.normal);
  let c = shade(in.color.rgb, n, in.world, shadowAt(in.world, n));
  return vec4f(mix(c, vec3f(1.0), in.color.a), 1.0);
}
`;

// Depth only, for the sun's shadow map, and the inverted hull for outlines.
export const unitDepthWgsl = () => /* wgsl */`
${FRAME}
@group(0) @binding(3) var<storage, read> parts: array<mat4x4f>;
@vertex fn shBox(@location(0) position: vec3f, @builtin(instance_index) inst: u32) -> @builtin(position) vec4f { return frame.light * parts[(inst / ${BOX_PARTS}u) * ${PARTS}u + inst % ${BOX_PARTS}u] * vec4f(position, 1.0); }
@vertex fn shHead(@location(0) position: vec3f, @builtin(instance_index) inst: u32) -> @builtin(position) vec4f { return frame.light * parts[inst * ${PARTS}u + 11u] * vec4f(position, 1.0); }
fn hull(m: mat4x4f, position: vec3f) -> vec4f {
  let w = m * vec4f(position, 1.0); let c = m * vec4f(0.0, 0.0, 0.0, 1.0);
  let d = w.xyz - c.xyz; let l = length(d);
  if (l < 1e-5) { return vec4f(0.0, 0.0, 2.0, 1.0); }
  let width = 0.0022 * distance(frame.cam.xyz, w.xyz);
  return frame.vp * vec4f(w.xyz + d / l * width, 1.0);
}
@vertex fn hullBox(@location(0) position: vec3f, @builtin(instance_index) inst: u32) -> @builtin(position) vec4f { return hull(parts[(inst / ${BOX_PARTS}u) * ${PARTS}u + inst % ${BOX_PARTS}u], position); }
@vertex fn hullHead(@location(0) position: vec3f, @builtin(instance_index) inst: u32) -> @builtin(position) vec4f { return hull(parts[inst * ${PARTS}u + 11u], position); }
@fragment fn hullFs() -> @location(0) vec4f { return vec4f(0.07, 0.06, 0.1, 1.0); }
`;

export const groundWgsl = () => /* wgsl */`
${FRAME}
${SHADE}
struct GOut { @builtin(position) pos: vec4f, @location(0) world: vec3f }
const QUAD = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1));
@vertex fn vs(@builtin(vertex_index) vi: u32) -> GOut { let w = vec3f(QUAD[vi] * 160.0, 0.0); var o: GOut; o.pos = frame.vp * vec4f(w, 1.0); o.world = w; return o; }
fn h2(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453); }
fn vnoise(p: vec2f) -> f32 { let i = floor(p); let f = fract(p); let u = f * f * (3.0 - 2.0 * f); return mix(mix(h2(i), h2(i + vec2f(1, 0)), u.x), mix(h2(i + vec2f(0, 1)), h2(i + vec2f(1, 1)), u.x), u.y); }
@fragment fn fs(in: GOut) -> @location(0) vec4f {
  let p = in.world.xy;
  // Patches and a 10 m grid, so speed and distance read when bodies fly.
  var c = vec3f(0.38, 0.5, 0.3) * (0.9 + 0.16 * vnoise(p * 0.35) + 0.06 * vnoise(p * 1.7));
  let g = abs(fract(p / 10.0 + 0.5) - 0.5) * 10.0; let line = 1.0 - smoothstep(0.03, 0.09, min(g.x, g.y));
  c = mix(c, c * 0.72, line * 0.5);
  let r = length(p); c = mix(c, vec3f(0.18, 0.23, 0.15), (1.0 - smoothstep(0.0, 0.3, abs(r - 46.8))) * 0.7);
  let n = vec3f(0.0, 0.0, 1.0);
  let lit = shade(c, n, in.world, shadowAt(in.world, n));
  let fog = 1.0 - exp(-max(0.0, distance(frame.cam.xyz, in.world) - 60.0) * 0.02);
  return vec4f(mix(lit, vec3f(0.56, 0.66, 0.74), fog), 1.0);
}
`;

// ---------------------------------------------------------------- particles (compute + draw) and ground effects
export const particleWgsl = () => /* wgsl */`
${FRAME}
struct Particle { pos: vec4f, vel: vec4f, col: vec4f, k: vec4f }   // pos.w life, vel.w max life, col.a size, k: gravity, drag, streak, -
struct Emitter { pos: vec4f, dir: vec4f, col: vec4f }               // pos.w count, dir: x, y, speed, kind (0 spark, 1 dust), col.a first slot
@group(0) @binding(1) var<storage, read_write> ps: array<Particle>;
@group(0) @binding(2) var<storage, read> ems: array<Emitter>;
fn pcg(v: u32) -> u32 { let s = v * 747796405u + 2891336453u; let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
fn rnd3(seed: u32) -> vec3f { let a = pcg(seed); let b = pcg(a); let c = pcg(b); return vec3f(f32(a), f32(b), f32(c)) / 4294967295.0; }
@compute @workgroup_size(64) fn update(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x; if (i >= ${PARTICLES}u) { return; }
  var p = ps[i];
  let n = u32(frame.b.w);
  for (var e = 0u; e < n; e++) {
    let em = ems[e];
    let rel = (i + ${PARTICLES}u - u32(em.col.a)) % ${PARTICLES}u;
    if (rel < u32(em.pos.w)) {
      let r = rnd3(i * 31u + u32(frame.cam.w * 1000.0) + e * 977u); let r2 = rnd3(i * 17u + e * 131u + 5u);
      let ang = r.x * 6.2831853;
      if (em.dir.w < 0.5) {
        let el = r.y * 1.2; let sp = em.dir.z * (0.3 + r.z * 0.9);
        p.pos = vec4f(em.pos.xyz, 0.18 + r2.x * 0.3);
        p.vel = vec4f(cos(ang) * cos(el) * sp + em.dir.x * em.dir.z * 0.5, sin(ang) * cos(el) * sp + em.dir.y * em.dir.z * 0.5, sin(el) * sp + 2.0, 0.48);
        p.col = vec4f(em.col.rgb, 0.1 + r2.y * 0.12); p.k = vec4f(26.0, 1.5, 1.0, 0.0);
      } else {
        let sp = 1.5 + r.z * 4.0 * em.dir.z;
        p.pos = vec4f(em.pos.xy, 0.15, 0.35 + r2.x * 0.45);
        p.vel = vec4f(cos(ang) * sp, sin(ang) * sp, 0.6 + r.y * 1.8, 0.8);
        p.col = vec4f(em.col.rgb, 0.07 + r2.y * 0.11); p.k = vec4f(1.5, 3.0, 0.0, 0.0);
      }
    }
  }
  let dt = frame.a.y;
  if (p.pos.w > 0.0 && dt > 0.0) {
    p.pos.w -= dt;
    p.vel.z -= p.k.x * dt; let d = max(0.0, 1.0 - p.k.y * dt);
    p.vel = vec4f(p.vel.xy * d, p.vel.z, p.vel.w);
    p.pos = vec4f(p.pos.xyz + p.vel.xyz * dt, p.pos.w);
    if (p.pos.z < 0.05) { p.pos.z = 0.05; p.vel.z *= -0.35; }
  }
  ps[i] = p;
}
`;
export const particleDrawWgsl = () => /* wgsl */`
${FRAME}
struct Particle { pos: vec4f, vel: vec4f, col: vec4f, k: vec4f }
@group(0) @binding(1) var<storage, read> ps: array<Particle>;
struct POut { @builtin(position) pos: vec4f, @location(0) col: vec3f }
const QUAD = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1));
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> POut {
  let p = ps[inst]; var o: POut; o.col = p.col.rgb;
  if (p.pos.w <= 0.0) { o.pos = vec4f(0.0, 0.0, 2.0, 1.0); return o; }
  let size = p.col.a * min(1.0, p.pos.w / p.vel.w * 2.0);
  let c = frame.vp * vec4f(p.pos.xyz, 1.0);
  // A streak along the on-screen velocity for sparks, a square for dust. Offsets are in view units, scaled by the projection.
  let c2 = frame.vp * vec4f(p.pos.xyz + p.vel.xyz * 0.02, 1.0);
  var along = (c2.xy / c2.w - c.xy / c.w) / frame.misc.xy; let al = length(along);
  along = select(vec2f(0.0, 1.0), along / max(al, 1e-9), al > 1e-9 && p.k.z > 0.5);
  let side = vec2f(-along.y, along.x);
  let stretch = select(1.0, 1.0 + min(6.0, length(p.vel.xyz) * 0.25), p.k.z > 0.5);
  let q = QUAD[vi];
  let off = (side * q.x + along * q.y * stretch) * size * 0.5;
  o.pos = vec4f(c.xy + off * frame.misc.xy, c.z, c.w);
  return o;
}
@fragment fn fs(in: POut) -> @location(0) vec4f { return vec4f(in.col, 1.0); }
`;
export const decalWgsl = () => /* wgsl */`
${FRAME}
struct Decal { a: vec4f, b: vec4f, c: vec4f }   // a: x, y, kind, rotation; b: size 1, size 2, arc, life 0..1; c: rgb, opacity
@group(0) @binding(1) var<storage, read> decals: array<Decal>;
struct DOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) id: u32 }
const QUAD = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1));
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> DOut {
  let d = decals[inst]; var o: DOut; o.id = inst; o.uv = QUAD[vi];
  if (d.b.w <= 0.0) { o.pos = vec4f(0.0, 0.0, 2.0, 1.0); return o; }
  let kind = u32(d.a.z);
  var half = vec2f(d.b.x);                          // sweep, ring and crack: a square around the centre
  if (kind == 1u) { half = vec2f(d.b.x * 0.5, d.b.y * 0.5); }   // dash: width x length
  let c = cos(d.a.w); let s = sin(d.a.w);
  let l = QUAD[vi] * half; let w = vec2f(l.x * c + l.y * s, -l.x * s + l.y * c);   // local +y is "forward" (facing 0 = +y)
  let z = select(1.0, 0.07, kind >= 2u);
  o.pos = frame.vp * vec4f(d.a.xy + w, select(z, 0.9, kind == 1u), 1.0); return o;
}
@fragment fn fs(in: DOut) -> @location(0) vec4f {
  let d = decals[in.id]; let kind = u32(d.a.z); let life = d.b.w;
  var a = 0.0;
  if (kind == 0u) {          // sweep: a ring sector in front, d.b.z wide
    let r = length(in.uv); let ang = atan2(in.uv.x, in.uv.y);
    a = step(0.35, r) * step(r, 1.0) * step(abs(ang), d.b.z * 0.5) * (0.35 + 0.65 * r) * life;
  } else if (kind == 1u) {   // dash: a strip fading at the tail
    a = (1.0 - abs(in.uv.x)) * (0.4 + 0.6 * (in.uv.y * 0.5 + 0.5)) * life;
  } else if (kind == 2u) {   // slam: a ring growing outwards
    let grow = 0.15 + 0.85 * (1.0 - life * life); let r = length(in.uv) / grow;
    a = step(0.82, r) * step(r, 1.0) * life;
  } else {                   // crack: a dark disc
    a = step(length(in.uv), 1.0) * life;
    return vec4f(d.c.rgb * a * d.c.a, a * d.c.a);
  }
  return vec4f(d.c.rgb * a * d.c.a, 0.0);   // additive
}
`;

// ---------------------------------------------------------------- upscale (the one post pass) and the UI on top
export const postWgsl = () => /* wgsl */`
${FRAME}
@group(0) @binding(1) var scene: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VOut { let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u)); var o: VOut; o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0); o.uv = vec2f(p.x, 1.0 - p.y); return o; }
@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let d = in.uv - 0.5; let r2 = dot(d, d);
  let ca = frame.post.z * 0.012; let blur = frame.post.w;
  var c = vec3f(0.0);
  // Radial blur and colour fringing share the same taps; with both at zero this is one plain sample.
  if (blur > 0.001 || ca > 0.0001) {
    for (var i = 0; i < 6; i++) {
      let s = 1.0 - blur * 0.022 * f32(i);
      c.r += textureSampleLevel(scene, samp, 0.5 + d * s * (1.0 + ca), 0.0).r;
      c.g += textureSampleLevel(scene, samp, 0.5 + d * s, 0.0).g;
      c.b += textureSampleLevel(scene, samp, 0.5 + d * s * (1.0 - ca), 0.0).b;
    }
    c /= 6.0;
  } else {
    // The sharpening half of the upscale: centre against its four neighbours.
    let px = 1.0 / frame.post2.yz;
    let m = textureSampleLevel(scene, samp, in.uv, 0.0).rgb;
    let n = textureSampleLevel(scene, samp, in.uv + vec2f(0.0, -px.y), 0.0).rgb + textureSampleLevel(scene, samp, in.uv + vec2f(0.0, px.y), 0.0).rgb
          + textureSampleLevel(scene, samp, in.uv + vec2f(-px.x, 0.0), 0.0).rgb + textureSampleLevel(scene, samp, in.uv + vec2f(px.x, 0.0), 0.0).rgb;
    c = clamp(m + (m - n * 0.25) * 0.35, vec3f(0.0), vec3f(1.0));
  }
  let l = dot(c, vec3f(0.299, 0.587, 0.114));
  // Impact frame: figures and sparks are more saturated than the ground, so saturation picks them out.
  let mx = max(c.r, max(c.g, c.b)); let sat = (mx - min(c.r, min(c.g, c.b))) / max(mx, 0.05);
  let fig = clamp(smoothstep(0.44, 0.54, sat) + step(0.86, l), 0.0, 1.0);
  let imp = frame.post.x; let style = frame.post.y;
  if (style > 2.5) { c = mix(c, mix(vec3f(0.42, 0.02, 0.06), vec3f(1.0, 0.95, 0.62), fig), imp); }
  else if (style > 1.5) { c = mix(c, vec3f(fig), imp); }
  else if (style > 0.5) { c = mix(c, vec3f(1.0) - (1.0 - c) * (1.0 - c) * 0.5, imp * 0.6); }
  c *= 1.0 - frame.post2.x * smoothstep(0.12, 0.62, r2) * 1.6;
  return vec4f(c, 1.0);
}
`;
export const uiWgsl = () => /* wgsl */`
${FRAME}
${UNITS}
@group(0) @binding(1) var<storage, read> units: array<Unit>;
struct Num { a: vec4f, b: vec4f }   // a: world xyz, value; b: life 0..1, kill, size px, -
@group(0) @binding(2) var<storage, read> nums: array<Num>;
const QUAD = array<vec2f, 6>(vec2f(0, 0), vec2f(1, 0), vec2f(1, 1), vec2f(0, 0), vec2f(1, 1), vec2f(0, 1));
struct BOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) hp: f32 }
fn px(p: vec2f) -> vec2f { return p * 2.0 / frame.p3.zw; }
@vertex fn barVs(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> BOut {
  let u = units[inst]; let flags = u.flags; var o: BOut; o.uv = QUAD[vi]; o.hp = u.hp;
  let mode = frame.p3.y;
  let hide = mode < 0.5 || (flags & (F_PLAYER | F_GONE)) != 0u || (flags & F_TEAM) == 0u || u.hp <= 0.0 || (mode < 1.5 && u.hp >= 1.0);
  if (hide) { o.pos = vec4f(0.0, 0.0, 2.0, 1.0); return o; }
  let c = frame.vp * vec4f(mix(u.a.xyz, u.b.xyz, frame.a.x) + vec3f(0.0, 0.0, 2.0), 1.0);
  let n = c.xy / c.w + px((QUAD[vi] - vec2f(0.5, 0.5)) * vec2f(36.0, 6.0));
  o.pos = vec4f(n, 0.0, 1.0); if (c.w <= 0.0) { o.pos = vec4f(0.0, 0.0, 2.0, 1.0); } return o;
}
@fragment fn barFs(in: BOut) -> @location(0) vec4f {
  let edge = in.uv.x < 0.03 || in.uv.x > 0.97 || in.uv.y < 0.17 || in.uv.y > 0.83;
  if (edge) { return vec4f(0.0, 0.0, 0.0, 0.7); }
  return select(vec4f(0.0, 0.0, 0.0, 0.7), vec4f(0.89, 0.38, 0.3, 1.0), in.uv.x < in.hp);
}
struct NOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) id: u32 }
@vertex fn numVs(@builtin(vertex_index) vi: u32, @builtin(instance_index) inst: u32) -> NOut {
  let n = nums[inst]; var o: NOut; o.uv = QUAD[vi]; o.id = inst;
  if (n.b.x <= 0.0) { o.pos = vec4f(0.0, 0.0, 2.0, 1.0); return o; }
  let c = frame.vp * vec4f(n.a.xyz, 1.0);
  let digits = select(select(1.0, 2.0, n.a.w >= 10.0), 3.0, n.a.w >= 100.0);
  let h = n.b.z * 1.5 * (1.0 + 0.5 * clamp((n.b.x - 0.55) / 0.15, 0.0, 1.0)); let w = h * 0.62 * digits;
  o.uv = vec2f(QUAD[vi].x * digits, QUAD[vi].y);
  o.pos = vec4f(c.xy / c.w + px((QUAD[vi] - vec2f(0.5, 0.0)) * vec2f(w, h)), 0.0, 1.0);
  if (c.w <= 0.0) { o.pos = vec4f(0.0, 0.0, 2.0, 1.0); } return o;
}
// Seven-segment digits, drawn in the shader: no font, no atlas.
const SEG = array<u32, 10>(0x3Fu, 0x06u, 0x5Bu, 0x4Fu, 0x66u, 0x6Du, 0x7Du, 0x07u, 0x7Fu, 0x6Fu);
fn box(p: vec2f, lo: vec2f, hi: vec2f, grow: f32) -> bool { return p.x >= lo.x - grow && p.x <= hi.x + grow && p.y >= lo.y - grow && p.y <= hi.y + grow; }
fn segs(p: vec2f, m: u32, g: f32) -> bool {
  var on = false;
  if ((m & 1u) != 0u) { on = on || box(p, vec2f(0.2, 0.8), vec2f(0.8, 0.92), g); }
  if ((m & 2u) != 0u) { on = on || box(p, vec2f(0.66, 0.5), vec2f(0.8, 0.92), g); }
  if ((m & 4u) != 0u) { on = on || box(p, vec2f(0.66, 0.08), vec2f(0.8, 0.5), g); }
  if ((m & 8u) != 0u) { on = on || box(p, vec2f(0.2, 0.08), vec2f(0.8, 0.2), g); }
  if ((m & 16u) != 0u) { on = on || box(p, vec2f(0.2, 0.08), vec2f(0.34, 0.5), g); }
  if ((m & 32u) != 0u) { on = on || box(p, vec2f(0.2, 0.5), vec2f(0.34, 0.92), g); }
  if ((m & 64u) != 0u) { on = on || box(p, vec2f(0.2, 0.44), vec2f(0.8, 0.56), g); }
  return on;
}
@fragment fn numFs(in: NOut) -> @location(0) vec4f {
  let n = nums[in.id]; let v = u32(min(999.0, n.a.w));
  let digits = select(select(1u, 2u, v >= 10u), 3u, v >= 100u);
  let k = min(digits - 1u, u32(in.uv.x));
  var div = 1u; for (var j = 0u; j < digits - 1u - k; j++) { div *= 10u; }
  let m = SEG[(v / div) % 10u];
  let p = vec2f(fract(in.uv.x), in.uv.y);
  let alpha = min(1.0, n.b.x * 4.0);
  if (segs(p, m, 0.0)) { return vec4f(select(vec3f(1.0), vec3f(1.0, 0.82, 0.29), n.b.y > 0.5), alpha); }
  if (segs(p, m, 0.07)) { return vec4f(0.05, 0.05, 0.05, alpha); }
  discard;
  return vec4f(0.0);
}
`;
