// 角色動畫的參數表與八組預設。和打擊手感分開的另一本參數：只管角色怎麼動，不進模擬。
// 表裡的順序就是送進 GPU 的順序（animIndexWgsl 產生 shader 用的 A_* 常數）。
import type { Group, Preset, Row } from './params';

export const AGROUPS: Group[] = [
 ['風格','',[
  ['t_exag','整體誇張倍率',0,2.5,0.05,1,'倍','乘在下面所有擺動、扭身、拉伸的幅度上'],
  ['t_fps','姿勢更新率','s',[[60,'每一格都更新'],[30,'每秒 30 次'],[24,'每秒 24 次'],[12,'每秒 12 次（一拍二）'],[8,'每秒 8 次（一拍三）']],0,60,'','只影響關節的姿勢，角色的位置照常每格更新'],
 ]],
 ['出招：預備與跟隨','玩家三招與小兵出手共用',[
  ['k_antic','預備時反向扭身',0,1.8,0.05,0.7,'弧度'],
  ['k_crouch','預備時下蹲',0,0.5,0.01,0.15,'公尺'],
  ['k_twist','揮擊時扭身',0,2,0.05,1,'弧度'],
  ['k_follow','收招時過衝',0,1.2,0.05,0.35,''],
  ['k_ease','揮擊曲線的銳利度',1,5,0.1,2,'','越大越是一開始就甩出去、後段慢下來'],
  ['k_wfreq','武器跟手的鬆緊',4,40,1,22,'赫茲','越小武器越拖在後面'],
  ['k_wdamp','武器晃動的阻尼',0.15,1.4,0.05,0.6,'','越小停下來時晃越久'],
  ['k_smear','揮擊時武器拉寬',0,4,0.1,1,'','用拉寬的刀身代替動態模糊'],
  ['k_stretch','突進時身體拉長',0,0.8,0.02,0.2,''],
  ['k_slamTuck','躍擊時收腿',0,1.8,0.05,1,'弧度'],
  ['k_slamFlip','躍擊時前空翻',0,2,0.5,0,'圈'],
  ['k_land','落地時下蹲',0,0.6,0.02,0.3,'公尺'],
 ]],
 ['彈性與次要動作','',[
  ['s_freq','身體彈簧的頻率',1,12,0.1,4.5,'赫茲','傾斜與壓扁回彈的快慢'],
  ['s_damp','身體彈簧的阻尼',0.1,1.5,0.05,0.45,'','小於 1 會來回晃，越小晃越久'],
  ['s_head','頭部延遲',0,1.5,0.05,0.5,''],
  ['s_stretch','上升下墜時拉長',0,0.7,0.02,0.2,''],
  ['s_landSquash','落地壓扁',0,0.7,0.02,0.3,''],
 ]],
 ['受擊與倒地','',[
  ['h_flinch','受擊時上身甩開',0,1.6,0.05,0.7,'弧度'],
  ['h_head','受擊時頭部甩動',0,1.6,0.05,0.8,'弧度'],
  ['h_freezePose','打擊停頓時姿勢加大',0,1.5,0.05,0.4,'','停頓的那幾格把受擊姿勢再推出去一點'],
  ['h_flail','空中四肢亂甩',0,1.6,0.05,0.8,''],
  ['h_loose','四肢鬆散度',0,1,0.05,0.5,'','越大四肢越慢跟上，看起來越軟'],
  ['h_splay','倒地時四肢攤開',0,1.5,0.05,0.7,''],
  ['h_fall','倒下的快慢',2,20,0.5,9,'赫茲'],
  ['h_getup','爬起來花多久',0.05,1.5,0.05,0.45,'秒','只是畫面；多久之後能動由打擊手感的「倒地到爬起來」決定'],
 ]],
 ['行走與跑步','',[
  ['w_stride','步幅',0.3,1.8,0.05,0.75,'公尺','跨一步走多遠；腳步跟著實際移動的距離走，不會滑步'],
  ['w_leg','腿的擺幅',0,1.4,0.05,0.7,'弧度'],
  ['w_knee','抬膝',0,1.8,0.05,0.9,'弧度'],
  ['w_arm','手臂擺幅',0,1.5,0.05,0.6,'弧度'],
  ['w_bob','上下起伏',0,0.25,0.01,0.06,'公尺'],
  ['w_sway','走路時轉肩',0,0.6,0.02,0.15,'弧度'],
  ['w_lean','跑步前傾',0,0.8,0.02,0.18,'弧度'],
  ['w_accLean','加減速時的傾斜',0,1.2,0.05,0.35,''],
 ]],
 ['待機','',[
  ['i_guard','備戰時蹲低',0,0.3,0.01,0.08,'公尺'],
  ['i_breath','呼吸幅度',0,0.08,0.005,0.02,''],
  ['i_rate','呼吸速度',0.1,2,0.05,0.35,'赫茲'],
  ['i_sway','重心搖晃',0,0.2,0.01,0.04,'弧度'],
 ]],
 ['體型','',[
  ['b_player','玩家體型',1,2.2,0.05,1.45,'倍'],
  ['b_head','頭的大小',0.6,2,0.05,1,'倍'],
  ['b_shoulder','肩寬',0.6,1.6,0.05,1,'倍'],
  ['b_torso','身體厚度',0.6,1.8,0.05,1,'倍'],
  ['b_limb','四肢粗細',0.5,2,0.05,1,'倍'],
  ['b_leg','腿長',0.6,1.5,0.05,1,'倍'],
  ['b_blade','玩家武器寬度',0.5,3,0.1,1,'倍','長度跟著打擊手感的橫掃距離'],
 ]],
];
export const APRESETS: Preset[] = [
 {name:'標準',ref:'平衡',desc:'每一項都在中間：有預備、有過衝、有一點彈性，當作比較的基準。',o:{}},
 {name:'寫實沉穩',ref:'動作捕捉的感覺',desc:'幅度收斂、阻尼大，幾乎不拉伸；身體有重量，起身慢。',o:{
  t_exag:0.7,w_bob:0.04,w_lean:0.12,k_antic:0.45,k_follow:0.2,k_smear:0.4,k_wfreq:14,k_wdamp:0.9,
  s_freq:3.2,s_damp:0.8,s_stretch:0.05,s_landSquash:0.12,h_flail:0.5,h_getup:0.8}},
 {name:'卡通彈性',ref:'橡皮管動畫',desc:'大預備、大過衝，身體像果凍一樣壓扁拉長、晃很久才停；頭比較大。',o:{
  t_exag:1.5,k_antic:1.1,k_crouch:0.3,k_follow:0.7,k_smear:2,k_wdamp:0.35,
  s_freq:3.5,s_damp:0.22,s_stretch:0.45,s_landSquash:0.5,w_bob:0.12,h_flail:1.2,b_head:1.35}},
 {name:'動畫定格',ref:'日式有限動畫',desc:'每秒只更新 12 次姿勢，姿勢之間直接跳；揮擊靠拉寬的刀身帶過，停頓時姿勢推到底。',o:{
  t_fps:12,t_exag:1.3,k_antic:1,k_follow:0.15,k_ease:4,k_smear:3,k_stretch:0.45,
  s_freq:8,s_damp:0.9,h_flinch:1.1,h_freezePose:1}},
 {name:'僵硬木偶',ref:'沒有次要動作',desc:'把預備、過衝、彈性幾乎都關掉，用來對照其他幾組到底多了什麼。',o:{
  t_exag:0.5,w_arm:0.2,w_knee:0.3,w_bob:0.01,w_lean:0,w_accLean:0,w_sway:0,k_antic:0.1,k_follow:0,k_smear:0,k_stretch:0,
  s_freq:10,s_damp:1.4,s_stretch:0,s_landSquash:0,s_head:0,h_flinch:0.2,h_head:0.1,h_flail:0.1,h_loose:0,h_splay:0.2,i_breath:0,i_sway:0}},
 {name:'鬆軟布偶',ref:'布娃娃物理的感覺',desc:'四肢很鬆、慢半拍才跟上，被打飛時甩得很開，倒地攤成大字。',o:{
  h_loose:1,h_flail:1.4,h_splay:1.3,h_head:1.4,h_flinch:1.3,h_getup:0.9,h_fall:4,
  s_freq:2.5,s_damp:0.15,w_arm:1,w_accLean:0.8,k_wfreq:9,k_wdamp:0.3}},
 {name:'敏捷忍者',ref:'輕快俐落',desc:'跑步壓低前傾、手臂幾乎不擺，出招一瞬間就到位，躍擊帶一圈前空翻。',o:{
  w_lean:0.55,w_stride:1.1,w_arm:0.15,w_bob:0.03,i_guard:0.2,k_antic:0.4,k_crouch:0.25,k_ease:4,k_follow:0.25,k_wfreq:30,k_stretch:0.4,
  k_slamFlip:1,k_slamTuck:1.5,s_freq:8,s_damp:0.6,h_getup:0.2,b_limb:0.8}},
 {name:'重甲巨漢',ref:'笨重有份量',desc:'步幅小、每一步都往下沉，肩膀跟著轉；預備很大、落地蹲很深，四肢粗、肩寬。',o:{
  w_stride:0.55,w_bob:0.11,w_leg:0.5,w_arm:0.35,w_lean:0.08,w_sway:0.35,k_antic:1,k_crouch:0.25,k_follow:0.5,k_wfreq:10,k_wdamp:0.5,k_land:0.5,
  s_freq:2.6,s_damp:0.5,s_landSquash:0.15,h_flail:0.4,h_getup:1.2,h_fall:5,b_limb:1.5,b_torso:1.5,b_shoulder:1.35,b_head:0.85}},
];

export const ADEF: Record<string, number> = {};
export const AMETA: Record<string, Row> = {};
export const A_KEYS: string[] = [];
for (const g of AGROUPS) for (const d of g[2]) { ADEF[d[0]] = d[5]; AMETA[d[0]] = d; A_KEYS.push(d[0]); }
export const A: Record<string, number> = Object.assign({}, ADEF);
// WGSL 常數：每個動畫參數在 uniform 陣列裡的位置。
export const animIndexWgsl = () => A_KEYS.map((k, i) => `const A_${k}: u32 = ${i}u;`).join('\n');
