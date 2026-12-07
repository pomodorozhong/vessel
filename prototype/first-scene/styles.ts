// 畫面草稿，不是引擎程式。見 first-scene/README.md。
// 十種畫面風格。每一種由配色、單位的造型、打光方式、地面的畫法、佈景、後製 shader 與介面主題組成。
// 所有東西都在程式裡產生：基本幾何、shader、用 canvas 畫出來的貼圖。沒有外部的美術、模型、貼圖或字型。
import { FIELD } from './sim';

/** 地面貼圖的範圍：場地四周各多留 40 個世界單位，每單位 8 像素。 */
export const GROUND = { margin: 40, scale: 8, w: (FIELD.w + 80) * 8, h: (FIELD.h + 80) * 8 };
export interface Paint { g: CanvasRenderingContext2D; R: () => number; X: (x: number) => number; Y: (y: number) => number; S: number; W: number; H: number }

export type UnitKind = 'figure' | 'pawn' | 'cutout' | 'blob';
export type TreeKind = 'cone' | 'lowpoly' | 'pillar' | 'block' | 'pine' | 'card' | 'tier' | 'crystal' | 'dead' | 'peg';

export interface Style {
  id: number;
  name: string;
  /** 出發點。 */
  from: string;
  /** 這個畫面和別的版本差在哪裡。 */
  look: string;
  /** 看的時候要判斷什麼。 */
  judge: string;
  pal: {
    hero: number; ally: number; foe: number; heavy: number;
    essence: number; shot: number; hit: number; shadow: number;
    altar: number; glow: number; crown: number[]; trunk: number; rock: number; ring: number;
    /** 草叢的顏色。 */
    grass: number;
  };
  unit: UnitKind;
  tree: TreeKind;
  shade: {
    /** 明暗分成幾階，0 是連續。 */
    bands: number;
    /** 暗面乘上的顏色。 */
    dark: number;
    rim: number; rimK: number; spec: number;
    /** 完全不打光，只有平塗的顏色。 */
    flat: boolean;
  };
  /** 腳下的影子：不透明度與拉長的倍數。 */
  shadow: { a: number; len: number };
  /** 草叢的數量（會隨風擺動）。 */
  grass: number;
  weather: { kind: 'none' | 'snow' | 'ember' | 'petal' | 'dust'; n: number; color: number; size: number };
  /** 陣亡時留在地上的痕跡。 */
  stain: { color: number; life: number; size: number } | null;
  /** 單位的動作每秒更新幾次，0 是每一格都更新。漫畫風格是一拍二。 */
  poseFps: number;
  /** 擊殺時是否跳出漫畫式的字。 */
  impact: boolean;
  /** 神眷者擊殺時整個畫面閃一下的強度。 */
  flash: number;
  flashCol: number;
  fov: number;
  ground: (p: Paint) => void;
  /** 後製：GLSL 的 `vec3 stylize(vec2 uv)`。可用的函式見 render.ts 的 POST_HEAD。 */
  post: string;
  hud: { bg: string; fg: string; accent: string; hp: string; font: string; radius: string; border: string; tablet: string; tabletFg: string };
}

const F = {
  serif: '"Noto Serif TC","Source Han Serif TC","PMingLiU","Songti TC",serif',
  sans: '"Noto Sans TC","Microsoft JhengHei","PingFang TC",sans-serif',
  kai: '"DFKai-SB","BiauKai","Kaiti TC","KaiTi",serif',
  mono: 'ui-monospace,Consolas,"Microsoft JhengHei",monospace',
};
const css = (n: number) => '#' + n.toString(16).padStart(6, '0');
const blobs = (p: Paint, n: number, cols: string[], r0: number, r1: number) => {
  for (let i = 0; i < n; i++) { p.g.fillStyle = cols[Math.floor(p.R() * cols.length)]; p.g.beginPath(); p.g.ellipse(p.R() * p.W, p.R() * p.H, r0 + p.R() * r1, (r0 + p.R() * r1) * 0.6, p.R() * 3.14, 0, 6.283); p.g.fill(); }
};
const road = (p: Paint, col: string, w: number, dash?: number[]) => {
  const g = p.g; g.strokeStyle = col; g.lineWidth = w * p.S; g.lineCap = 'round'; g.setLineDash(dash ?? []);
  g.beginPath(); g.moveTo(p.X(FIELD.altarX), p.Y(FIELD.altarY)); g.bezierCurveTo(p.X(40), p.Y(20), p.X(60), p.Y(28), p.X(FIELD.w + 30), p.Y(24)); g.stroke(); g.setLineDash([]);
};

export const STYLES: Style[] = [
  {
    id: 1, name: '風原', from: 'Breath of the Wild',
    look: '厚塗感的卡通明暗、柔和的漸層天光、遠處泛藍的霧、隨風擺動的草',
    judge: '開闊、明亮、有空氣感的世界，會不會讓「神權之戰」顯得太溫和',
    pal: { hero: 0xf4c95a, ally: 0x5fa8e8, foe: 0xd9573f, heavy: 0x9c2d33, essence: 0xffe48a, shot: 0xfff3b0, hit: 0xffffff, shadow: 0x24405a, altar: 0xb9b4a2, glow: 0xffe08a, crown: [0x4c9a52, 0x62ab4a, 0x3d8a5e], trunk: 0x7b5a3d, rock: 0x9a9a8c, ring: 0xfff0b0, grass: 0x7fc254 },
    unit: 'figure', tree: 'cone',
    shade: { bands: 3, dark: 0x8fa3d6, rim: 0xffffff, rimK: 0.22, spec: 0, flat: false },
    shadow: { a: 0.26, len: 1.3 }, grass: 3800,
    weather: { kind: 'petal', n: 120, color: 0xffffff, size: 0.12 },
    stain: null, poseFps: 0, impact: false, flash: 0, flashCol: 0xffffff, fov: 40,
    ground: (p) => {
      const g = p.g, gr = g.createLinearGradient(0, 0, p.W, p.H); gr.addColorStop(0, '#9ccf62'); gr.addColorStop(0.5, '#7dbb58'); gr.addColorStop(1, '#5aa66a');
      g.fillStyle = gr; g.fillRect(0, 0, p.W, p.H);
      blobs(p, 520, ['rgba(120,190,90,.28)', 'rgba(70,150,96,.22)', 'rgba(190,220,120,.2)', 'rgba(240,235,150,.1)'], 18, 70);
      road(p, 'rgba(214,196,140,.55)', 4.5); road(p, 'rgba(236,222,170,.5)', 2.6);
      for (let i = 0; i < 1600; i++) { const x = p.R() * p.W, y = p.R() * p.H; g.strokeStyle = p.R() < 0.5 ? 'rgba(60,130,70,.45)' : 'rgba(200,230,130,.5)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 3, y - 7 - p.R() * 5); g.stroke(); }
    },
    post: `vec3 stylize(vec2 uv){
      vec2 w = (vec2(noise(uv*uRes/5.), noise(uv*uRes/5.+17.))-.5)*2.5/uRes;
      vec3 c = mix(scene(uv+w), blur(uv+w, 2.), .5);
      c = sat(c, 1.15);
      c = mix(c, c*vec3(.35,.42,.55), edge(uv, 1.2)*.7);
      c = mix(c, vec3(.78,.88,.96), smoothstep(30., 80., ld(uv))*.8);
      c += vec3(1.,.9,.6)*pow(max(0., 1.-length(uv-vec2(.08,.98))), 3.)*.38;
      return c*vig(uv,.25);
    }`,
    hud: { bg: 'rgba(28,44,52,.55)', fg: '#f7f4e6', accent: '#ffe48a', hp: '#e8674f', font: F.sans, radius: '14px', border: '1px solid rgba(255,255,255,.35)', tablet: 'rgba(240,244,236,.82)', tabletFg: '#2b3b3a' },
  },
  {
    id: 2, name: '棋盤', from: 'For the King',
    look: '低面數的桌上模型：六角格的棋盤、平塗的顏色、棋子造型的單位，棋盤外面是木桌',
    judge: '像在看一盤桌遊：很容易讀懂局勢，但會不會離「身在戰場」太遠',
    pal: { hero: 0xe9c46a, ally: 0x457b9d, foe: 0xc8553d, heavy: 0x7a2e2a, essence: 0xf2e9b0, shot: 0xf6f1d1, hit: 0xfff7d6, shadow: 0x2a2620, altar: 0xa39c8c, glow: 0xf4d58d, crown: [0x5a8f4e, 0x76a04a, 0x3f7d5c], trunk: 0x6b4f3a, rock: 0x8c8678, ring: 0xf6f1d1, grass: 0 },
    unit: 'pawn', tree: 'lowpoly',
    shade: { bands: 0, dark: 0x8c8498, rim: 0, rimK: 0, spec: 0, flat: false },
    shadow: { a: 0.3, len: 1 }, grass: 0,
    weather: { kind: 'none', n: 0, color: 0, size: 0 },
    stain: null, poseFps: 0, impact: false, flash: 0, flashCol: 0xffffff, fov: 24,
    ground: (p) => {
      const g = p.g; g.fillStyle = '#5a3d2a'; g.fillRect(0, 0, p.W, p.H);
      for (let i = 0; i < 900; i++) { g.strokeStyle = p.R() < 0.5 ? 'rgba(40,24,14,.35)' : 'rgba(120,84,54,.3)'; g.lineWidth = 1 + p.R() * 2; const y = p.R() * p.H, x = p.R() * p.W; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 80 + p.R() * 300, y + (p.R() - 0.5) * 6); g.stroke(); }
      const x0 = p.X(-6), y0 = p.Y(-6), x1 = p.X(FIELD.w + 6), y1 = p.Y(FIELD.h + 6);
      g.fillStyle = '#2b2118'; g.fillRect(x0 - 22, y0 - 22, x1 - x0 + 44, y1 - y0 + 44);
      g.fillStyle = '#d8c9a3'; g.fillRect(x0 - 10, y0 - 10, x1 - x0 + 20, y1 - y0 + 20);
      g.save(); g.beginPath(); g.rect(x0, y0, x1 - x0, y1 - y0); g.clip();
      const r = 2.3 * p.S, cols = ['#8fae5d', '#7fa155', '#9ab866', '#86a85a', '#b9b27a', '#5f8a57'];
      for (let row = -1; row * r * 0.866 < y1 - y0 + r; row++) for (let col = -1; col * r * 1.5 < x1 - x0 + r; col++) {
        const cx = x0 + col * r * 1.5, cy = y0 + row * r * 1.732 + (col & 1 ? r * 0.866 : 0);
        g.fillStyle = cols[Math.floor(p.R() * cols.length)]; g.beginPath();
        for (let k = 0; k < 6; k++) { const a = (k * Math.PI) / 3; g.lineTo(cx + Math.cos(a) * (r - 1.5), cy + Math.sin(a) * (r - 1.5)); }
        g.closePath(); g.fill(); g.strokeStyle = 'rgba(50,60,36,.55)'; g.lineWidth = 2; g.stroke();
      }
      g.restore();
    },
    post: `vec3 stylize(vec2 uv){
      vec3 c = scene(uv);
      c *= 1.-edge(uv, 1.5)*.28;
      c = sat(c,.95);
      c *= .95+.1*noise(uv*uRes/2.);
      return c*vig(uv,.6);
    }`,
    hud: { bg: '#e7dcc0', fg: '#3a2c1e', accent: '#b0782a', hp: '#b8432f', font: F.serif, radius: '3px', border: '2px solid #3a2c1e', tablet: '#e7dcc0', tabletFg: '#3a2c1e' },
  },
  {
    id: 3, name: '冥火', from: 'Hades',
    look: '粗黑的描邊、戲劇性的橘紅輪廓光、飽和的暗部、會發光的地縫，擊殺時畫面閃白',
    judge: '高對比、每一下都很重的動作感，長時間看會不會太吵',
    pal: { hero: 0xffd88a, ally: 0x35c9a5, foe: 0xe23b4e, heavy: 0x8f1d5a, essence: 0xffb347, shot: 0xfff0b0, hit: 0xffffff, shadow: 0x050208, altar: 0x4a3a66, glow: 0xff7b3a, crown: [0x3b2a5c, 0x54306a, 0x2c2450], trunk: 0x2a1f3d, rock: 0x3a3050, ring: 0xff9a4a, grass: 0 },
    unit: 'figure', tree: 'pillar',
    shade: { bands: 2, dark: 0x40286e, rim: 0xff6a2a, rimK: 1.1, spec: 0, flat: false },
    shadow: { a: 0.6, len: 1.1 }, grass: 0,
    weather: { kind: 'ember', n: 160, color: 0xff8a3a, size: 0.14 },
    stain: { color: 0x5a0a1e, life: 4, size: 1.1 }, poseFps: 0, impact: false, flash: 0.22, flashCol: 0xfff0d0, fov: 40,
    ground: (p) => {
      const g = p.g; g.fillStyle = '#1b1230'; g.fillRect(0, 0, p.W, p.H);
      for (let y = 0; y < p.H; y += 44) for (let x = (y / 44) % 2 ? -40 : 0; x < p.W; x += 80) { g.fillStyle = `rgb(${30 + p.R() * 18},${20 + p.R() * 12},${52 + p.R() * 26})`; g.fillRect(x + 2, y + 2, 76, 40); }
      g.shadowColor = '#ff4a1e'; g.shadowBlur = 16; g.lineCap = 'round';
      for (let i = 0; i < 46; i++) { let x = p.R() * p.W, y = p.R() * p.H; g.strokeStyle = p.R() < 0.7 ? '#ff6a2a' : '#ffb347'; g.lineWidth = 2 + p.R() * 3; g.beginPath(); g.moveTo(x, y); for (let k = 0; k < 7; k++) { x += (p.R() - 0.5) * 90; y += (p.R() - 0.5) * 60; g.lineTo(x, y); } g.stroke(); }
      g.shadowColor = '#35c9a5'; g.strokeStyle = '#35c9a5'; g.lineWidth = 4;
      for (const r of [5, 7.5]) { g.beginPath(); g.arc(p.X(FIELD.altarX), p.Y(FIELD.altarY), r * p.S, 0, 6.283); g.stroke(); }
      g.shadowBlur = 0;
    },
    post: `vec3 stylize(vec2 uv){
      vec3 c = scene(uv);
      vec3 g = max(blur(uv, 7.)-.5, 0.)*1.5;
      c = pow(c, vec3(1.2))*1.3 + g;
      c = sat(c, 1.3);
      c = mix(c, vec3(.02,.0,.04), max(edge(uv, 2.6), edge(uv, 1.3)));
      float v = vig(uv, 1.2); c *= v; c += vec3(.3,.0,.06)*(1.-v)*.7;
      return c;
    }`,
    hud: { bg: 'rgba(14,6,22,.85)', fg: '#f4e6d0', accent: '#ff9a3a', hp: '#e23b4e', font: F.serif, radius: '0', border: '2px solid #ff7b3a', tablet: '#1a0d28', tabletFg: '#ffcf8a' },
  },
  {
    id: 4, name: '漫畫', from: 'Spider-Man: Into the Spider-Verse',
    look: '印刷網點、套色沒對準的紅藍邊、暗部排線、動作一拍二，擊殺時跳出大字',
    judge: '最有個性也最不寫實：這種張揚的圖像感和東方神話的題材搭不搭',
    pal: { hero: 0xffe14a, ally: 0x21c5e8, foe: 0xf0388a, heavy: 0x7a2bd0, essence: 0xfff36a, shot: 0xffffff, hit: 0xffffff, shadow: 0x1a1040, altar: 0xb7a7ff, glow: 0xffe14a, crown: [0x7a4de0, 0x3a6cf0, 0xff7a3a], trunk: 0x2a1c5a, rock: 0x6a5ac0, ring: 0xffffff, grass: 0 },
    unit: 'figure', tree: 'block',
    shade: { bands: 2, dark: 0x6a58c8, rim: 0xffffff, rimK: 0.35, spec: 0, flat: false },
    shadow: { a: 0.55, len: 1.5 }, grass: 0,
    weather: { kind: 'none', n: 0, color: 0, size: 0 },
    stain: null, poseFps: 12, impact: true, flash: 0.1, flashCol: 0xffffff, fov: 40,
    ground: (p) => {
      const g = p.g; g.fillStyle = '#8f8be8'; g.fillRect(0, 0, p.W, p.H);
      g.save(); g.translate(p.W / 2, p.H / 2); g.rotate(-0.42);
      for (let i = -14; i < 14; i++) { g.fillStyle = ['#a59cf2', '#7f7ae0', '#f2a0c8', '#8f8be8', '#74c6e8'][((i % 5) + 5) % 5]; if (i % 3 === 0) g.fillRect(i * 130, -p.H, 70 + ((i * 37) % 60), p.H * 2); }
      g.restore();
      road(p, '#f6e36a', 3.4); road(p, '#2a1c5a', 0.5, [30, 26]);
    },
    post: `vec3 stylize(vec2 uv){
      vec2 px = uv*uRes - uPan;
      vec2 off = (3.+2.5*hash(vec2(floor(uTime*12.),1.)))/uRes*vec2(1.,.4);
      vec3 c = vec3(scene(uv+off).r, scene(uv).g, scene(uv-off).b);
      float l = lum(c);
      c = floor(c*4.+.5)/4.;
      vec2 q = mat2(.707,-.707,.707,.707)*px/7.;
      float tone = smoothstep(.8,.25,l);
      c = mix(c, c*.5, step(length(fract(q)-.5), tone*.5)*step(.02,tone));
      c = mix(c, vec3(.06,.03,.14), step(.5, fract((px.x+px.y)/5.))*smoothstep(.32,.12,l)*.8);
      c = mix(c, vec3(.04,.02,.1), edge(uv, 2.));
      return c*vec3(1.,.98,.92);
    }`,
    hud: { bg: '#fff36a', fg: '#14082e', accent: '#f0388a', hp: '#f0388a', font: F.sans, radius: '0', border: '3px solid #14082e', tablet: '#ffffff', tabletFg: '#14082e' },
  },
  {
    id: 5, name: '水墨', from: '水墨畫',
    look: '宣紙上的黑白濃淡：墨色分三層、筆觸粗細不一還會飛白，只有殘響與源質是朱紅',
    judge: '題材上最貼近設定，但只有黑白時，敵我與戰況還分不分得清楚',
    pal: { hero: 0x2e2e33, ally: 0x8a8a8a, foe: 0x1e1e22, heavy: 0x101013, essence: 0xff2a10, shot: 0x3a3a40, hit: 0xf2f0ea, shadow: 0x9a9890, altar: 0xa8a6a0, glow: 0xff2a10, crown: [0x4a4a4e, 0x6c6c6e, 0x38383c], trunk: 0x2c2c30, rock: 0x9c9a94, ring: 0x77756e, grass: 0x8e8c86 },
    unit: 'figure', tree: 'pine',
    shade: { bands: 2, dark: 0x9a9aa0, rim: 0, rimK: 0, spec: 0, flat: false },
    shadow: { a: 0, len: 1 }, grass: 500,
    weather: { kind: 'none', n: 0, color: 0, size: 0 },
    stain: { color: 0x4a4a50, life: 6, size: 1.4 }, poseFps: 0, impact: false, flash: 0, flashCol: 0xffffff, fov: 40,
    ground: (p) => {
      const g = p.g; g.fillStyle = '#f1eee6'; g.fillRect(0, 0, p.W, p.H);
      blobs(p, 90, ['rgba(120,120,120,.10)', 'rgba(90,90,96,.08)', 'rgba(170,170,165,.14)'], 40, 160);
      // 遠山：場地北邊的幾抹淡墨
      for (let i = 0; i < 9; i++) { const cx = p.X(-20 + i * 17 + p.R() * 8), cy = p.Y(-10 - p.R() * 10), w = (14 + p.R() * 14) * p.S, h = (7 + p.R() * 6) * p.S; const gr = g.createLinearGradient(0, cy - h, 0, cy + h * 0.4); gr.addColorStop(0, 'rgba(40,40,46,.85)'); gr.addColorStop(1, 'rgba(120,120,124,0)'); g.fillStyle = gr; g.beginPath(); g.moveTo(cx - w, cy + h * 0.4); g.quadraticCurveTo(cx - w * 0.3, cy - h * 1.6, cx, cy - h); g.quadraticCurveTo(cx + w * 0.4, cy - h * 0.2, cx + w, cy + h * 0.4); g.fill(); }
      road(p, 'rgba(100,100,104,.22)', 5); road(p, 'rgba(241,238,230,.8)', 2.6);
    },
    post: `vec3 stylize(vec2 uv){
      vec2 w = (vec2(fbm(uv*uRes/40.), fbm(uv*uRes/40.+9.))-.5)*10./uRes;
      float l = lum(blur(uv+w, 2.5));
      vec3 paper = vec3(.94,.91,.84) - fbm(uv*uRes/3.)*.06 - fbm(uv*uRes/90.)*.08;
      float ink = smoothstep(.78,.2,l);
      ink = floor(ink*3.+.5)/3.*.6 + ink*.4;
      ink *= .75+.5*fbm(uv*uRes/14.);
      float bw = 1.4 + 2.4*fbm(uv*uRes/60.);
      float e = edge(uv+w*.5, bw)*step(.3, fbm(uv*uRes/9.)+.15);
      ink = max(ink*.85, e*.95);
      vec3 c = mix(paper, vec3(.07,.07,.09), clamp(ink,0.,1.));
      vec3 o = scene(uv); float sa = max(o.r,max(o.g,o.b))-min(o.r,min(o.g,o.b));
      c = mix(c, vec3(.78,.13,.1), smoothstep(.45,.7,sa)*step(o.b,o.r));
      return c*vig(uv,.35);
    }`,
    hud: { bg: 'rgba(241,238,230,.9)', fg: '#1c1c20', accent: '#c7281c', hp: '#1c1c20', font: F.kai, radius: '2px', border: '1px solid #1c1c20', tablet: 'rgba(241,238,230,.92)', tabletFg: '#1c1c20' },
  },
  {
    id: 6, name: '皮影', from: '皮影戲與剪紙',
    look: '燈後的布幕：所有人物都是立起來的鏤空剪影，只有琥珀色的燈光與深色的影',
    judge: '最像一場演給人看的戲：平面的剪影在俯視的戰場上讀不讀得出前後與方向',
    pal: { hero: 0x1a0c06, ally: 0x1f4a52, foe: 0x7a1c14, heavy: 0x3a0a08, essence: 0xfff2b0, shot: 0x2a1408, hit: 0xfff6d0, shadow: 0x5a2c0c, altar: 0x3a1c0c, glow: 0xfff2b0, crown: [0x3a2410, 0x4a2c12, 0x2c1a0c], trunk: 0x2c1a0c, rock: 0x5a3414, ring: 0x6a3a10, grass: 0 },
    unit: 'cutout', tree: 'card',
    shade: { bands: 0, dark: 0xffffff, rim: 0, rimK: 0, spec: 0, flat: true },
    shadow: { a: 0.18, len: 2 }, grass: 0,
    weather: { kind: 'dust', n: 80, color: 0xfff0c0, size: 0.08 },
    stain: null, poseFps: 8, impact: false, flash: 0, flashCol: 0xffffff, fov: 40,
    ground: (p) => {
      const g = p.g; g.fillStyle = '#f0b060'; g.fillRect(0, 0, p.W, p.H);
      blobs(p, 160, ['rgba(255,214,140,.25)', 'rgba(214,140,60,.18)'], 30, 120);
      // 剪紙的雲紋與邊框
      g.strokeStyle = 'rgba(120,58,16,.5)'; g.lineWidth = 5;
      for (let i = 0; i < 70; i++) { const x = p.R() * p.W, y = p.R() * p.H, r = 10 + p.R() * 16; g.beginPath(); for (let a = 0; a < 9; a += 0.3) g.lineTo(x + Math.cos(a) * r * (a / 9), y + Math.sin(a) * r * (a / 9)); g.stroke(); g.beginPath(); g.moveTo(x + r, y); g.lineTo(x + r * 3.2, y); g.stroke(); }
      g.strokeStyle = 'rgba(96,40,10,.7)'; g.lineWidth = 8; g.setLineDash([36, 12]); g.strokeRect(p.X(-3), p.Y(-3), (FIELD.w + 6) * p.S, (FIELD.h + 6) * p.S); g.setLineDash([]);
    },
    post: `vec3 stylize(vec2 uv){
      vec3 c = blur(uv, 1.8);
      float lamp = smoothstep(.95, 0., length((uv-vec2(.5,.52))*vec2(1.,1.25)));
      c *= mix(.2, 1.25, lamp)*(.92+.08*noise(vec2(uTime*7.,0.)));
      c *= .93+.07*sin(uv.y*uRes.y*1.6)*sin(uv.x*uRes.x*1.6);
      c += vec3(.25,.12,.0)*lamp*lamp*.35;
      return c;
    }`,
    hud: { bg: 'rgba(40,16,6,.82)', fg: '#ffdf9a', accent: '#fff2b0', hp: '#d84a2a', font: F.kai, radius: '0', border: '2px double #ffb85a', tablet: 'rgba(40,16,6,.85)', tabletFg: '#ffdf9a' },
  },
  {
    id: 7, name: '版畫', from: '木刻版畫與年畫',
    look: '只有五個顏色的套色木刻：靛藍、朱紅、赭黃、石青與紙白，粗刻線、看得到木紋與漏印',
    judge: '限色與平塗的圖案感：遠看像一張畫，但動起來時木紋固定在畫面上會不會干擾',
    pal: { hero: 0xd29e40, ally: 0x213361, foe: 0xc73324, heavy: 0x14121a, essence: 0xd29e40, shot: 0x14121a, hit: 0xede3c7, shadow: 0x5c85a0, altar: 0x5c85a0, glow: 0xc73324, crown: [0x213361, 0x5c85a0, 0x213361], trunk: 0x14121a, rock: 0x5c85a0, ring: 0xc73324, grass: 0 },
    unit: 'figure', tree: 'tier',
    shade: { bands: 2, dark: 0x8894b8, rim: 0, rimK: 0, spec: 0, flat: false },
    shadow: { a: 0.9, len: 1.2 }, grass: 0,
    weather: { kind: 'snow', n: 220, color: 0xede3c7, size: 0.2 },
    stain: null, poseFps: 0, impact: false, flash: 0, flashCol: 0xffffff, fov: 40,
    ground: (p) => {
      const g = p.g; g.fillStyle = '#ede3c7'; g.fillRect(0, 0, p.W, p.H);
      // 青海波：一排一排交錯的同心弧
      g.strokeStyle = '#5c85a0'; g.lineWidth = 3;
      const r = 44; for (let row = 0; row * r * 0.5 < p.H + r; row++) for (let col = -1; col * r * 2 < p.W + r; col++) { if (p.R() < 0.55) continue; const cx = col * r * 2 + (row & 1 ? r : 0), cy = row * r * 0.5; for (const k of [1, 0.66, 0.33]) { g.beginPath(); g.arc(cx, cy, r * k, Math.PI, 0); g.stroke(); } }
      g.fillStyle = '#c73324'; g.beginPath(); g.arc(p.X(70), p.Y(-14), 9 * p.S, 0, 6.283); g.fill();
      road(p, '#d29e40', 3.2);
    },
    post: `vec3 pick(vec3 s){
      vec3 b = vec3(.93,.89,.78); float bd = 9.; vec3 p; float d;
      #define TRY(col) p = col; d = dot(s-p,s-p); if(d<bd){ bd=d; b=p; }
      TRY(vec3(.93,.89,.78)) TRY(vec3(.13,.2,.38)) TRY(vec3(.78,.2,.14)) TRY(vec3(.82,.62,.25)) TRY(vec3(.36,.52,.63)) TRY(vec3(.08,.07,.1))
      return b;
    }
    vec3 stylize(vec2 uv){
      vec3 c = pick(scene(uv));
      float grain = fbm(vec2(uv.x*uRes.x/170., uv.y*uRes.y/3.) + fbm(uv*uRes/120.)*4.);
      c = mix(c, vec3(.08,.07,.12), edge(uv, 2.2));
      c = mix(c, vec3(.93,.89,.78), smoothstep(.6,.76,grain)*.6);
      return c*(.94+.06*fbm(uv*uRes/2.));
    }`,
    hud: { bg: '#ede3c7', fg: '#14121a', accent: '#c73324', hp: '#c73324', font: F.kai, radius: '0', border: '3px solid #14121a', tablet: '#213361', tabletFg: '#ede3c7' },
  },
  {
    id: 8, name: '琉璃', from: '彩繪玻璃與馬賽克',
    look: '整個畫面碎成一片片透光的色塊，中間是黑色的鉛條，顏色像寶石一樣濃',
    judge: '神聖、莊嚴的感覺最強，但細節全被色塊吃掉：兩三百個單位時還看不看得懂',
    pal: { hero: 0xffd23a, ally: 0x2a6cf0, foe: 0xe02a3a, heavy: 0x8a1ad0, essence: 0xfff6a0, shot: 0xffffff, hit: 0xffffff, shadow: 0x0a0a2a, altar: 0xe8e2c8, glow: 0xffe46a, crown: [0x1aa860, 0x18c0a0, 0x58c030], trunk: 0x5a3a8a, rock: 0x7a6ad0, ring: 0xffffff, grass: 0 },
    unit: 'figure', tree: 'crystal',
    shade: { bands: 0, dark: 0x7070c0, rim: 0xffffff, rimK: 0.3, spec: 0.4, flat: false },
    shadow: { a: 0.45, len: 1 }, grass: 0,
    weather: { kind: 'none', n: 0, color: 0, size: 0 },
    stain: null, poseFps: 0, impact: false, flash: 0.08, flashCol: 0xfff6c0, fov: 40,
    ground: (p) => {
      const g = p.g; g.fillStyle = '#1a2a8a'; g.fillRect(0, 0, p.W, p.H);
      const cx = p.X(FIELD.w / 2), cy = p.Y(FIELD.h / 2), cols = ['#1a3ab0', '#3a1a9a', '#0e7a6a', '#24509c', '#5a2ab0', '#1a6ab8'];
      for (let ring = 14; ring >= 0; ring--) { const r0 = ring * 60, n = 6 + ring * 4; for (let k = 0; k < n; k++) { g.fillStyle = cols[Math.floor(p.R() * cols.length)]; g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, r0 + 60, (k / n) * 6.283, ((k + 1) / n) * 6.283); g.closePath(); g.fill(); } }
      road(p, '#e8d48a', 3.6);
      g.strokeStyle = '#f0e6b0'; g.lineWidth = 10; g.strokeRect(p.X(-2), p.Y(-2), (FIELD.w + 4) * p.S, (FIELD.h + 4) * p.S);
    },
    post: `vec3 stylize(vec2 uv){
      vec2 px = uv*uRes - uPan; float S = 15.;
      vec2 g = floor(px/S), f = fract(px/S); float d1 = 9., d2 = 9.; vec2 site = vec2(0.), cell = vec2(0.);
      for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){
        vec2 o = vec2(float(x),float(y)); vec2 p = o + vec2(hash(g+o), hash(g+o+7.3)) - f; float d = dot(p,p);
        if(d<d1){ d2=d1; d1=d; site=p; cell=g+o; } else if(d<d2) d2=d;
      }
      vec3 c = scene(uv + site*S/uRes);
      c = sat(c, 1.5)*(.75+.55*hash(cell+3.1));
      c *= smoothstep(.0,.1, sqrt(d2)-sqrt(d1));
      c += pow(lum(c),3.)*.45;
      return c*vig(uv,.6);
    }`,
    hud: { bg: 'rgba(10,10,30,.88)', fg: '#f6efc8', accent: '#ffd23a', hp: '#e02a3a', font: F.serif, radius: '10px 10px 0 0', border: '3px solid #0a0a14', tablet: 'rgba(26,42,138,.9)', tabletFg: '#fff6a0' },
  },
  {
    id: 9, name: '霜寂', from: '泣霜露冬（聖歌耗盡後的寒冰期）',
    look: '冷的單色：雪地、霧與長長的影子全是藍灰，畫面上唯一有顏色的是殘響與源質的橘金',
    judge: '「殘響是時鐘」最直接的畫法：唯一的暖色就是你在搶的東西。氣氛夠不夠撐起單調的色彩',
    pal: { hero: 0x6a6a6a, ally: 0x8e8e8e, foe: 0x2a2a2a, heavy: 0x101010, essence: 0xff7a00, shot: 0xff7a00, hit: 0xffffff, shadow: 0x2a3440, altar: 0x8a8a8a, glow: 0xff7a00, crown: [0x4a4a4a, 0x606060, 0x3a3a3a], trunk: 0x2e2e2e, rock: 0x7c7c7c, ring: 0x9a9a9a, grass: 0xc8c8c8 },
    unit: 'figure', tree: 'dead',
    shade: { bands: 3, dark: 0x70788a, rim: 0xffffff, rimK: 0.15, spec: 0, flat: false },
    shadow: { a: 0.4, len: 3.2 }, grass: 700,
    weather: { kind: 'snow', n: 520, color: 0xffffff, size: 0.11 },
    stain: { color: 0x555555, life: 8, size: 0.9 }, poseFps: 0, impact: false, flash: 0, flashCol: 0xffffff, fov: 40,
    ground: (p) => {
      const g = p.g; g.fillStyle = '#d8d8d8'; g.fillRect(0, 0, p.W, p.H);
      blobs(p, 260, ['rgba(255,255,255,.35)', 'rgba(150,150,150,.16)', 'rgba(110,110,110,.10)'], 30, 140);
      for (let i = 0; i < 500; i++) { g.strokeStyle = p.R() < 0.5 ? 'rgba(255,255,255,.5)' : 'rgba(120,120,120,.22)'; g.lineWidth = 1 + p.R() * 2; const x = p.R() * p.W, y = p.R() * p.H; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 60 + p.R() * 240, y + (p.R() - 0.5) * 10); g.stroke(); }
      road(p, 'rgba(120,120,120,.28)', 3.2);
    },
    post: `vec3 stylize(vec2 uv){
      vec3 o = scene(uv); float l = lum(o);
      vec3 c = mix(vec3(.07,.1,.16), vec3(.86,.91,.96), smoothstep(.05,.95,l));
      c = mix(c, vec3(.03,.05,.09), edge(uv, 1.3)*.85);
      float fog = smoothstep(30., 85., ld(uv))*.6 + fbm(uv*vec2(3.,6.)+vec2(uTime*.03,0.))*.16;
      c = mix(c, vec3(.62,.69,.78), clamp(fog, 0., .9));
      float sa = max(o.r,max(o.g,o.b))-min(o.r,min(o.g,o.b));
      c = mix(c, vec3(1.,.62,.12), smoothstep(.4,.65,sa)*step(o.b,o.r));
      vec3 b = blur(uv, 6.); float sb = max(b.r,max(b.g,b.b))-min(b.r,min(b.g,b.b));
      c += vec3(1.,.5,.1)*smoothstep(.12,.45,sb)*step(b.b,b.r)*.4;
      c += (hash(uv*uRes+uTime)-.5)*.05;
      return c*vig(uv,.7);
    }`,
    hud: { bg: 'rgba(14,20,30,.6)', fg: '#dfe6ee', accent: '#ff9a2a', hp: '#dfe6ee', font: F.mono, radius: '0', border: '1px solid rgba(223,230,238,.5)', tablet: 'rgba(14,20,30,.7)', tabletFg: '#ff9a2a' },
  },
  {
    id: 10, name: '泥偶', from: '黏土與玩具模型',
    look: '圓滾滾、有反光的黏土小人站在陶土色的黏土板上，上下邊緣失焦，像在拍桌上的微縮模型',
    judge: '最親切、最不嚇人的版本：可愛的質感能不能和「落敗就失去一切」的戰爭共存',
    pal: { hero: 0xffcf4a, ally: 0x6ab8f0, foe: 0xf0705a, heavy: 0xa04a8a, essence: 0xfff0a0, shot: 0xffffff, hit: 0xffffff, shadow: 0x6a3a2a, altar: 0xf4ead8, glow: 0xffe890, crown: [0x6ac06a, 0x8ad05a, 0x4ab080], trunk: 0xb08050, rock: 0xc8c0b8, ring: 0xffffff, grass: 0 },
    unit: 'blob', tree: 'peg',
    shade: { bands: 0, dark: 0xb08a9a, rim: 0xffffff, rimK: 0.18, spec: 0.55, flat: false },
    shadow: { a: 0.32, len: 1.1 }, grass: 0,
    weather: { kind: 'none', n: 0, color: 0, size: 0 },
    stain: null, poseFps: 10, impact: false, flash: 0, flashCol: 0xffffff, fov: 30,
    ground: (p) => {
      const g = p.g; g.fillStyle = '#a8d4e6'; g.fillRect(0, 0, p.W, p.H);
      for (let i = 0; i < 500; i++) { g.strokeStyle = 'rgba(255,255,255,.25)'; g.lineWidth = 2; const y = p.R() * p.H, x = p.R() * p.W; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 200 + p.R() * 300, y + (p.R() - 0.5) * 8); g.stroke(); }
      const x0 = p.X(-8), y0 = p.Y(-8), w = (FIELD.w + 16) * p.S, h = (FIELD.h + 16) * p.S;
      g.fillStyle = '#e8a878'; g.beginPath(); g.roundRect(x0, y0, w, h, 60); g.fill();
      for (let i = 0; i < 26000; i++) { g.fillStyle = p.R() < 0.5 ? 'rgba(255,214,170,.4)' : 'rgba(190,120,80,.3)'; g.beginPath(); g.ellipse(x0 + p.R() * w, y0 + p.R() * h, 2 + p.R() * 5, 1 + p.R() * 2, p.R() * 3, 0, 6.283); g.fill(); }
      g.strokeStyle = '#f4f0d8'; g.lineWidth = 4; g.setLineDash([16, 12]); g.beginPath(); g.roundRect(x0 + 18, y0 + 18, w - 36, h - 36, 46); g.stroke(); g.setLineDash([]);
      road(p, '#fff4d8', 0.9, [8, 22]);
    },
    post: `vec3 stylize(vec2 uv){
      float r = smoothstep(.3, 1., abs(uv.y-.52)*2.)*8.;
      vec3 c = r > .2 ? (blur(uv, r)+blur(uv, r*.5))*.5 : scene(uv);
      c = pow(sat(c, 1.2), vec3(.92));
      c *= 1.-edge(uv, 3.)*.2;
      return c*vig(uv,.55);
    }`,
    hud: { bg: '#fff8e6', fg: '#4a3a2a', accent: '#f0a030', hp: '#f0705a', font: F.sans, radius: '18px', border: '3px solid #4a3a2a', tablet: '#fff8e6', tabletFg: '#4a3a2a' },
  },
];

export const cssColor = css;
