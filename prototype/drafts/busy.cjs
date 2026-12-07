// 反攻實際發生了幾次：直接跑草稿的 SIM，數玩家收到的反攻通知、丟了幾塊，以及神明之間的反攻
const fs=require('fs');const src=fs.readFileSync(process.argv[2],'utf8');
const SIM=new Function(src.match(/\/\/SIM-START([\s\S]*?)\/\/SIM-END/)[1]+';return SIM;')();
const cfg={clockMin:20,clockMax:30,aiRate:1,myRate:2.2,early:true,pace:1};
const pct=(a,b)=>b?Math.round(a/b*100)+'%':'-';
for(const [label,min,pickLate,built] of [['每局 5 分鐘拆祭壇，有經營',5,true,true],['每局 5 分鐘拆祭壇，空城',5,true,false],['每局 2 分鐘拆祭壇，有經營',2,false,true],['每局 2 分鐘拆祭壇，空城',2,false,false]]){
 const N=300;let full=0,fullLost=0,caps=0,elig=0,none=0,cnt=0,lost=0,T=0,overlap=0,ai=0,aiLost=0,gaps=[],per=[],odds=0;
 for(let s=1;s<=N;s++){const S=SIM.newGame(cfg,s);let g=0;const wins=[];
  while(!S.over&&g++<100){const open=S.regions.filter(r=>!r.done);if(!open.length)break;
   const r=open.sort((a,b)=>pickLate?SIM.eta(b)-SIM.eta(a):SIM.eta(a)-SIM.eta(b))[0];
   SIM.contest(S,r.id,'altar',min,built);
   if(r.owner==='me'){caps++;elig+=r.elig;if(!r.elig)none++;wins.push({id:r.id,at:r.doneAt});}}
  const cs=S.me.counters||[];cnt+=cs.length;per.push(cs.length);for(const c of cs){odds+=c.odds;if(!c.held)lost++;}
  for(let i=1;i<cs.length;i++)gaps.push(cs[i].t-cs[i-1].t);
  for(let t=0;t<S.t;t+=10){if(wins.filter(w=>w.at<=t&&t<w.at+SIM.COUNTER.window).length>=2)overlap+=10;}
  T+=S.t;
  // 五分鐘在戰役結束前走完的地盤：被奪走的比例
  for(const w of wins)if(w.at+SIM.COUNTER.window<=S.t){full++;if(cs.some(c=>c.id===w.id&&!c.held&&c.t>=w.at&&c.t<w.at+SIM.COUNTER.window))fullLost++;}
  for(const l of S.log)if(l.kind==='aicounter'){ai++;if(l.text.endsWith('被奪走'))aiLost++;}}
 per.sort((a,b)=>a-b);gaps.sort((a,b)=>a-b);
 console.log('== '+label);
 console.log('整場分鐘',(T/N/60).toFixed(1),'拿下',(caps/N).toFixed(1),'塊；每塊有資格反攻',(elig/caps).toFixed(2),'位；沒有人有資格',pct(none,caps));
 console.log('反攻通知 每場平均',(cnt/N).toFixed(1),'中位',per[N>>1],'九成以下',per[Math.floor(N*.9)],'；兩次通知間隔中位',gaps.length?Math.round(gaps[gaps.length>>1])+' 秒':'-','；有反攻的地盤',pct(cnt,caps));
 console.log('被奪走：每塊新地盤',pct(lost,caps),'；被反攻時',pct(lost,cnt),'（平均守住機率',cnt?Math.round(odds/cnt*100)+'%':'-',')；每場丟',(lost/N).toFixed(1),'塊');
 console.log('五分鐘走完的地盤',(full/N).toFixed(1),'塊/場，其中被奪走',pct(fullLost,full));
 console.log('同時有兩塊以上在五分鐘內的時間占比',pct(overlap,T),'；神明之間的反攻 每場',(ai/N).toFixed(1),'次，奪走',pct(aiLost,ai));
}
