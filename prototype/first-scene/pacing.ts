// 畫面草稿，不是引擎程式。見 first-scene/README.md。
// 十種戰鬥節奏。全部由同一組參數組成，所以任何一種節奏都能配任何一種畫面風格。

/** 敵軍怎麼到場。 */
export type Arrival =
  | 'trickle'  // 穩定地一個一個來
  | 'bursts'   // 一批一批來，中間有空檔
  | 'clash'    // 一次到齊，排成陣線壓過來
  | 'build';   // 越來越密

/** 己方軍隊的行為。 */
export type AllyMode =
  | 'follow'   // 圍在神眷者周圍跟著走
  | 'line'     // 在神眷者前方排成橫隊
  | 'loose'    // 散開，各自找敵人
  | 'guard';   // 貼身護衛，只打靠近的

export interface Pacing {
  id: number;
  name: string;
  /** 一句話說明這個節奏的感覺。 */
  feel: string;
  /** 一輪的長度（秒）。清場後會提早重來。 */
  loop: number;

  // 敵軍
  enemyCount: number;
  arrival: Arrival;
  /** 第一個敵人出現的時間，以及最後一個敵人出現的時間（秒）。 */
  arriveFrom: number;
  arriveTo: number;
  /** bursts 用：分成幾批。 */
  bursts: number;
  /** 從南北兩側出現的比例（0 到 1）。其餘從東邊來。 */
  flank: number;
  enemySpeed: number;
  enemyHp: number;
  enemyDmg: number;
  /** 重型敵人的比例。重型的血量是 6 倍、體型較大、走得較慢。 */
  heavy: number;

  // 神眷者（基本攻擊全自動）
  heroSpeed: number;
  /** 攻擊間隔（秒）。 */
  heroRate: number;
  heroRange: number;
  heroDmg: number;
  /** 一發可以貫穿幾個敵人。 */
  pierce: number;

  // 己方軍隊
  allyCount: number;
  allyMode: AllyMode;
  allyHp: number;
  allyDmg: number;
  /** 每隔幾秒從祭壇補兩名兵，0 是不補。 */
  reinforce: number;

  // 打擊感
  /** 神眷者命中時畫面停住的時間（毫秒）。擊殺是 1.5 倍。 */
  hitStop: number;
  /** 鏡頭震動的幅度（世界單位）。 */
  shake: number;
  /** 命中時把敵人推開的速度。 */
  knockback: number;
  /** 大場面的慢動作：時間倍率、持續秒數、觸發條件。 */
  slowMo: { scale: number; dur: number; on: 'none' | 'heavyKill' | 'everyKills' | 'clash' | 'level'; n?: number };

  // 鏡頭
  /** 鏡頭距離，越大看得越廣。 */
  camDist: number;
  /** 鏡頭跟隨的速度，越小越慢（拖得越久）。 */
  camFollow: number;

  // 源質
  /** 擊殺掉落源質的機率。 */
  dropRate: number;
  dropValue: number;
}

const base: Omit<Pacing, 'id' | 'name' | 'feel'> = {
  loop: 75, enemyCount: 120, arrival: 'trickle', arriveFrom: 2, arriveTo: 60, bursts: 4, flank: 0,
  enemySpeed: 2.2, enemyHp: 24, enemyDmg: 5, heavy: 0,
  heroSpeed: 5.5, heroRate: 0.45, heroRange: 8, heroDmg: 12, pierce: 1,
  allyCount: 30, allyMode: 'follow', allyHp: 34, allyDmg: 6, reinforce: 6,
  hitStop: 0, shake: 0.12, knockback: 2, slowMo: { scale: 1, dur: 0, on: 'none' },
  camDist: 34, camFollow: 5, dropRate: 0.7, dropValue: 4,
};

export const PACINGS: Pacing[] = [
  { ...base, id: 1, name: '曠野', feel: '平靜開闊：敵人三三兩兩地來，鏡頭拉遠、慢慢跟，有空看風景',
    loop: 90, enemyCount: 170, arrival: 'bursts', bursts: 7, arriveFrom: 4, arriveTo: 72, enemySpeed: 1.8, enemyHp: 26,
    heroRate: 0.6, heroRange: 10, heroDmg: 13, allyCount: 56, allyMode: 'loose', reinforce: 5,
    hitStop: 0, shake: 0.04, knockback: 1.5, camDist: 44, camFollow: 1.6, dropRate: 0.8, dropValue: 5 },

  { ...base, id: 2, name: '回合節拍', feel: '有節拍的波次：五批敵人，每批之間固定留一口氣整隊',
    loop: 80, enemyCount: 250, arrival: 'bursts', bursts: 5, arriveFrom: 3, arriveTo: 62, enemySpeed: 2.6, enemyHp: 28,
    heroRate: 0.5, heroRange: 8, allyCount: 72, allyMode: 'line', reinforce: 2,
    hitStop: 20, shake: 0.08, knockback: 2.5, camDist: 40, camFollow: 3, dropRate: 0.6, dropValue: 5 },

  { ...base, id: 3, name: '短促重擊', feel: '快而有力：小隊高速衝臉，每一下都有停格、擊退與震動',
    loop: 65, enemyCount: 300, arrival: 'bursts', bursts: 12, arriveFrom: 2, arriveTo: 52, enemySpeed: 3.8, enemyHp: 24, enemyDmg: 4,
    heroSpeed: 7, heroRate: 0.2, heroRange: 6.5, heroDmg: 11, allyCount: 40, allyMode: 'follow', reinforce: 3,
    hitStop: 55, shake: 0.3, knockback: 7, slowMo: { scale: 0.3, dur: 0.5, on: 'everyKills', n: 40 },
    camDist: 27, camFollow: 9, dropRate: 0.75, dropValue: 3 },

  { ...base, id: 4, name: '亂鬥', feel: '又快又亂：敵人從三面湧進來，攻擊像機關槍，幾乎沒有喘息',
    loop: 60, enemyCount: 560, arrival: 'trickle', arriveFrom: 1, arriveTo: 50, flank: 0.45, enemySpeed: 4.4, enemyHp: 18, enemyDmg: 2.5,
    heroSpeed: 8, heroRate: 0.1, heroRange: 7, heroDmg: 10, pierce: 2, allyCount: 60, allyMode: 'follow', allyDmg: 6, reinforce: 2,
    hitStop: 0, shake: 0.22, knockback: 4, slowMo: { scale: 0.25, dur: 0.35, on: 'everyKills', n: 60 },
    camDist: 30, camFollow: 12, dropRate: 0.5, dropValue: 2 },

  { ...base, id: 5, name: '重擊', feel: '少而重：十幾個巨大的敵人，每一擊都停很久，像一筆一筆落下',
    loop: 80, enemyCount: 16, arrival: 'trickle', arriveFrom: 3, arriveTo: 55, enemySpeed: 1.5, enemyHp: 34, enemyDmg: 12, heavy: 1,
    heroSpeed: 5, heroRate: 1.1, heroRange: 9, heroDmg: 42, allyCount: 14, allyMode: 'guard', allyHp: 60, allyDmg: 9, reinforce: 9,
    hitStop: 170, shake: 0.45, knockback: 5, slowMo: { scale: 0.2, dur: 0.9, on: 'heavyKill' },
    camDist: 30, camFollow: 2.5, dropRate: 1, dropValue: 30 },

  { ...base, id: 6, name: '兩軍對撞', feel: '一次大會戰：兩條陣線各自列隊前進，在場中央撞在一起',
    loop: 70, enemyCount: 154, arrival: 'clash', arriveFrom: 3, arriveTo: 3, enemySpeed: 2.4, enemyHp: 120, enemyDmg: 6,
    heroSpeed: 4.5, heroRate: 0.4, heroRange: 8, heroDmg: 22, allyCount: 150, allyMode: 'line', allyHp: 120, allyDmg: 6, reinforce: 0,
    hitStop: 15, shake: 0.16, knockback: 3, slowMo: { scale: 0.3, dur: 1.4, on: 'clash' },
    camDist: 42, camFollow: 2.2, dropRate: 0.5, dropValue: 4 },

  { ...base, id: 7, name: '漸強', feel: '越來越密：開頭零星，最後三十秒是不斷加厚的人潮',
    loop: 85, enemyCount: 460, arrival: 'build', arriveFrom: 2, arriveTo: 72, enemySpeed: 2.6, enemyHp: 22, enemyDmg: 4,
    heroRate: 0.3, heroRange: 8.5, heroDmg: 12, pierce: 2, allyCount: 64, allyMode: 'follow', reinforce: 2,
    hitStop: 12, shake: 0.1, knockback: 3, slowMo: { scale: 0.4, dur: 0.6, on: 'level' },
    camDist: 36, camFollow: 4, dropRate: 0.55, dropValue: 3 },

  { ...base, id: 8, name: '割草', feel: '源源不絕：敵人又多又弱又慢，一路切過去，源質撿不完',
    loop: 75, enemyCount: 620, arrival: 'trickle', arriveFrom: 1, arriveTo: 64, flank: 0.15, enemySpeed: 1.7, enemyHp: 8, enemyDmg: 2,
    heroSpeed: 6, heroRate: 0.14, heroRange: 10, heroDmg: 9, pierce: 4, allyCount: 30, allyMode: 'guard', allyDmg: 4, reinforce: 5,
    hitStop: 0, shake: 0.02, knockback: 1, camDist: 38, camFollow: 6, dropRate: 0.95, dropValue: 1 },

  { ...base, id: 9, name: '壓迫', feel: '慢慢逼近：先是很長的安靜，然後一整面又厚又慢的敵陣壓過來',
    loop: 90, enemyCount: 340, arrival: 'build', arriveFrom: 12, arriveTo: 58, enemySpeed: 1.2, enemyHp: 40, enemyDmg: 7, heavy: 0.06,
    heroSpeed: 4.5, heroRate: 0.55, heroRange: 9, heroDmg: 15, pierce: 2, allyCount: 36, allyMode: 'guard', allyHp: 50, reinforce: 4,
    hitStop: 30, shake: 0.06, knockback: 0.8, slowMo: { scale: 0.35, dur: 1.0, on: 'heavyKill' },
    camDist: 48, camFollow: 1.2, dropRate: 0.4, dropValue: 8 },

  { ...base, id: 10, name: '彈跳', feel: '像玩具一樣彈來彈去：擊退很遠，敵人撞成一團再彈回來',
    loop: 70, enemyCount: 240, arrival: 'bursts', bursts: 6, arriveFrom: 2, arriveTo: 54, enemySpeed: 3, enemyHp: 30, enemyDmg: 4,
    heroRate: 0.32, heroRange: 7.5, heroDmg: 10, allyCount: 50, allyMode: 'follow', reinforce: 3,
    hitStop: 28, shake: 0.14, knockback: 16, slowMo: { scale: 0.5, dur: 0.4, on: 'level' },
    camDist: 33, camFollow: 7, dropRate: 1, dropValue: 3 },
];
