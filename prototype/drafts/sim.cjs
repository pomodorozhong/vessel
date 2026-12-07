const fs=require('fs');const src=fs.readFileSync(process.argv[2],'utf8');
const m=src.match(/\/\/SIM-START([\s\S]*?)\/\/SIM-END/)[1];
const SIM=new Function(m+';return SIM;')();
// whole script parses?
new Function(src.match(/<script>([\s\S]*)<\/script>/)[1]);
function run(cfg,policy,seed){const S=SIM.newGame(cfg,seed);let guard=0;
 while(!S.over&&guard++<100){
  // 落敗之後擊敗者立刻反攻一塊地盤：self 的打法親自打防守戰（結果由打法指定），其餘自動擲骰
  if(S.afterDefeat){if(policy.self)SIM.settleDefeat(S,true,policy.hold(S),4);else SIM.settleDefeat(S,false);continue;}
  const open=S.regions.filter(r=>!r.done);if(!open.length)break;
  const r=policy.pick(S,open);SIM.contest(S,r.id,policy.out(S),policy.min,policy.built);}
 for(const k of ['ess','faith'])if(!isFinite(S.me[k]))throw new Error('NaN');
 if(!S.over)throw new Error('no end '+guard);
 return S;}
const P={
 '摧毀祭壇 5 分':{pick:(S,o)=>o.sort((a,b)=>SIM.eta(b)-SIM.eta(a))[0],out:()=>'altar',min:5,built:true,hold:()=>true},
 '摧毀祭壇 2 分':{pick:(S,o)=>o.sort((a,b)=>SIM.eta(a)-SIM.eta(b))[0],out:()=>'altar',min:2,built:false,hold:()=>true},
 '每局拖到歸零':{pick:(S,o)=>o[0],out:()=>'zeroWin',min:5,built:true,hold:()=>true},
 '一勝一敗，親自守':{pick:(S,o)=>o[0],out:(S)=>S.me.battles%2?'lost':'altar',min:5,built:true,self:true,hold:(S)=>S.me.defends%2===0},
 '一勝一敗，擲骰':{pick:(S,o)=>o[0],out:(S)=>S.me.battles%2?'lost':'altar',min:5,built:true,hold:()=>true},
 '每局 1 分撤離':{pick:(S,o)=>o.sort((a,b)=>SIM.eta(b)-SIM.eta(a))[0],out:()=>'leave',min:1,built:false,hold:()=>true},
 '每局 3 分撤離':{pick:(S,o)=>o.sort((a,b)=>SIM.eta(b)-SIM.eta(a))[0],out:()=>'leave',min:3,built:false,hold:()=>true},
 '拆不掉就撤離':{pick:(S,o)=>o.sort((a,b)=>SIM.eta(b)-SIM.eta(a))[0],out:(S)=>S.me.battles%2?'leave':'altar',min:4,built:true,hold:()=>true},
 '第一局就落敗':{pick:(S,o)=>o[0],out:()=>'lost',min:5,built:false,hold:()=>false}};
for(const [label,cfg] of [['倒計時 20-30 分，每局後消耗加快',{clockMin:20,clockMax:30,aiRate:1.0,myRate:2.2,early:true,pace:1}],['倒計時 20-30 分，不加快',{clockMin:20,clockMax:30,aiRate:1.0,myRate:2.2,early:true,pace:0}]]){
 console.log('== '+label);
 for(const [n,p] of Object.entries(P)){let b=0,d=0,t=0,l=0,c=0,out=0,sc=0,fl=0,pc=0;const N=300;
  for(let s=1;s<=N;s++){const S=run(cfg,p,s);b+=S.me.battles;d+=S.me.defends;t+=S.t;l+=S.me.lands.length;sc+=SIM.score(S.me);fl+=S.me.fromLands||0;pc+=S.pace;if(S.over==='out')out++;else if(SIM.standing(S).crowned)c++;}
  console.log(n.padEnd(12),'爭奪戰',(b/N).toFixed(1),'防守',(d/N).toFixed(1),'全球分鐘',(t/N/60).toFixed(1),'地盤',(l/N).toFixed(1),'加冕%',Math.round(c/N*100),'出局%',Math.round(out/N*100),'分數',Math.round(sc/N),'地盤信仰',Math.round(fl/N),'結束時消耗 ×'+(pc/N).toFixed(2));}}
