// 重跑待挑清單裡還停在舊規模（十二位神明）的幾個數字：F22／F24、F27／F28、F32
// 用法：node prototype/drafts/extra.cjs prototype/drafts/world-map.html
const fs=require('fs');const src=fs.readFileSync(process.argv[2],'utf8');
const SIM=new Function(src.match(/\/\/SIM-START([\s\S]*?)\/\/SIM-END/)[1]+';return SIM;')();
const CFG={clockMin:20,clockMax:30,aiRate:1.0,myRate:2.2,early:true,pace:1};
const N=300;
const mean=(a)=>a.reduce((x,y)=>x+y,0)/a.length;
const median=(a)=>{const s=[...a].sort((x,y)=>x-y),h=s.length>>1;return s.length%2?s[h]:(s[h-1]+s[h])/2;};
const min=(sec)=>(sec/60).toFixed(1)+' 分';
const openOf=(S)=>S.regions.filter(r=>!r.done);
// 爭奪戰：和 sim.cjs 的「摧毀祭壇 5 分」一樣，挑最晚才會分出勝負的地區
const fight=(S,built)=>SIM.contest(S,openOf(S).sort((a,b)=>SIM.eta(b)-SIM.eta(a))[0].id,'altar',5,built);
function check(S){for(const k of ['ess','faith'])if(!isFinite(S.me[k]))throw new Error('NaN');}
function playContest(cfg,built,seed){const S=SIM.newGame(cfg,seed);let g=0;
 while(!S.over&&g++<100&&openOf(S).length)fight(S,built);
 check(S);if(!S.over)throw new Error('戰役沒有結束 seed='+seed);return S;}

// ---- F22／F24 ----
// 從戰況紀錄依時間重建每個地區的主人。第一塊＝手上沒有地盤的神明拿到地區；擴張＝手上已有地盤的神明在倒計時那條線拿下另一個地區
// （這種情況規則上一定是相鄰地區）。反攻奪來的另外記，不算在擴張裡
function rivalEvents(S){
 const id=(name)=>S.rivals.findIndex(v=>v.name===name),region=(text)=>S.regions.find(r=>text.includes(r.name));
 const owner=new Map(),held=(v)=>[...owner.values()].filter(x=>x===v).length,ev=[];
 for(const l of [...S.log].sort((a,b)=>a.t-b.t)){
  let m,who,counter=false;
  if(l.kind==='counter'||l.kind==='aicounter'){if(!l.text.endsWith('被奪走'))continue;who=id(l.text.match(/神明(.)反攻/)[1]);counter=true;}
  else if((m=l.text.match(/^對手(.)擴張到/))||(m=l.text.match(/倒計時歸零，對手(.)拿下$/)))who=id(m[1]);
  else continue;
  const r=region(l.text);if(who<0||!r)throw new Error('看不懂的紀錄：'+l.text);
  const had=held(who);if(had&&!counter&&!r.adj.some(a=>owner.get(a)===who))throw new Error('擴張到不相鄰的地區：'+l.text);
  owner.set(r.id,who);ev.push({t:l.t,who,first:!had,counter});
 }
 for(const r of S.regions)if(r.owner!==null&&r.owner!=='me'&&owner.get(r.id)!==r.owner)throw new Error('重建的主人和結果不符：'+r.name);
 return ev;}
{
 const firstLand=[],everyRivalFirst=[],firstExp=[],allExp=[],firstExpC=[],allExpC=[];let fights=0;
 for(let s=1;s<=N;s++){const S=playContest(CFG,true,s),ev=rivalEvents(S);fights+=S.me.battles;
  const f=ev.filter(e=>e.first);if(f.length)firstLand.push(f[0].t);
  for(const v of S.rivals){const x=f.find(e=>e.who===v.id);if(x)everyRivalFirst.push(x.t);}
  const exp=ev.filter(e=>!e.first&&!e.counter);if(exp.length)firstExp.push(exp[0].t);allExp.push(...exp.map(e=>e.t));
  const expC=ev.filter(e=>!e.first);if(expC.length)firstExpC.push(expC[0].t);allExpC.push(...expC.map(e=>e.t));
 }
 console.log(`== F22／F24　每局 5 分鐘摧毀祭壇、有庇護聚落，${N} 場，時間是全球時間`);
 console.log(`每場最早出現的對手第一塊地盤：300 場最小值 ${min(Math.min(...firstLand))}，中位數 ${min(median(firstLand))}（${firstLand.length} 場有對手拿到地盤）`);
 console.log(`每位對手各自的第一塊地盤：中位數 ${min(median(everyRivalFirst))}（樣本 ${everyRivalFirst.length} 位次／${N*3}）`);
 console.log(`每場對手第一次擴張（不含反攻）：中位數 ${min(median(firstExp))}，最小值 ${min(Math.min(...firstExp))}（${firstExp.length}/${N} 場發生過擴張）`);
 console.log(`所有擴張（不含反攻）：中位數 ${min(median(allExp))}（共 ${allExp.length} 次，每場平均 ${(allExp.length/N).toFixed(2)} 次）`);
 console.log(`若把反攻奪地也算擴張：第一次中位數 ${min(median(firstExpC))}，所有擴張中位數 ${min(median(allExpC))}（共 ${allExpC.length} 次，${firstExpC.length}/${N} 場）`);
 console.log(`玩家這種打法每場打 ${(fights/N).toFixed(1)} 局爭奪戰`);
}

// ---- F27／F28 ----
// 可進攻的地盤＝對手的、還在五分鐘內（SIM.raidLeft>0）；有好幾塊時挑剛拿下的（剩最久的）。進攻每次 4 分鐘、一定打贏
const target=(S)=>S.regions.filter(r=>SIM.raidLeft(S,r.id)>0).sort((a,b)=>SIM.raidLeft(S,b.id)-SIM.raidLeft(S,a.id))[0];
const strike=(S,r)=>{if(!SIM.raid(S,r.id,true,4))throw new Error('進攻沒有成立');};
const MODES=[
 ['只打爭奪戰（基準）',(S)=>fight(S,true)],
 // 沒有目標時不下場，全球時間一次走 10 秒，等到出現可進攻的地盤；所有地區都打完、也沒有目標就結束
 ['只進攻（沒有目標就乾等）',(S)=>{const r=target(S);if(r)strike(S,r);else if(openOf(S).length)SIM.advance(S,10,null);else return false;}],
 ['只進攻（沒有目標就打爭奪戰）',(S)=>{const r=target(S);if(r)strike(S,r);else fight(S,true);}],
 // 爭奪戰與進攻輪流；輪到進攻但沒有目標時改打爭奪戰，下一回合仍然想進攻
 ['爭奪戰與進攻輪流',(S,m)=>{const r=m.wantRaid?target(S):null;if(r){strike(S,r);m.wantRaid=false;}else{fight(S,true);m.wantRaid=true;}}]];
console.log(`\n== F27／F28　${N} 場；爭奪戰每局 5 分鐘摧毀祭壇、有庇護聚落；進攻每次 4 分鐘、一定打贏`);
for(const [label,step] of MODES){
 const sc=[];let crown=0,c=0,r=0,t=0,none=0;
 for(let s=1;s<=N;s++){const S=SIM.newGame(CFG,s),m={wantRaid:false};let g=0;
  while(!S.over&&g++<2000){if(step(S,m)===false)break;}
  check(S);if(g>=2000)throw new Error('跑不完 '+label+' seed='+s);
  if(!S.over&&openOf(S).length)throw new Error('戰役沒有結束 '+label+' seed='+s);
  sc.push(SIM.score(S.me));if(S.over!=='out'&&SIM.standing(S).crowned)crown++;
  c+=S.me.battles;r+=S.me.raids||0;t+=S.t;if(!S.me.raids)none++;}
 console.log(`${label}：平均分數 ${Math.round(mean(sc))}，加冕 ${Math.round(crown/N*100)}%（每場爭奪戰 ${(c/N).toFixed(1)} 局、進攻 ${(r/N).toFixed(1)} 次、全球時間 ${min(t/N)}、完全沒進攻到的場次 ${none}）`);
}

// ---- F32 ----
console.log(`\n== F32　${N} 場，每局 5 分鐘摧毀祭壇；整場由地盤帶來的信仰之力（S.me.fromLands）`);
for(const [label,troop,built] of [['標準（信徒戰鬥力 1、庇護聚落）',1,true],['信徒戰鬥力減半（0.5、庇護聚落）',.5,true],['純戰鬥（信徒戰鬥力 1、每一局都不庇護聚落）',1,false]]){
 const v=[];let lands=0;
 for(let s=1;s<=N;s++){const S=playContest({...CFG,troop},built,s);v.push(S.me.fromLands||0);lands+=S.me.lands.length;}
 console.log(`${label}：平均 ${Math.round(mean(v))} 點，中位數 ${Math.round(median(v))} 點（結束時平均地盤 ${(lands/N).toFixed(1)} 塊）`);
}
