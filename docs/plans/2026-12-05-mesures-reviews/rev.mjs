import fs from 'fs';
const files=process.argv.slice(2);
const q=(a,p)=>{if(!a.length)return 0;const s=[...a].sort((x,y)=>x-y);return s[Math.min(s.length-1,Math.floor(p*s.length))]};
const fmt=s=>s>=60?(s/60).toFixed(1)+'m':Math.round(s)+'s';
for(const f of files){
 const L=fs.readFileSync(f,'utf8').split('\n').filter(Boolean).map(l=>{try{return JSON.parse(l)}catch{return null}}).filter(Boolean);
 const runs=L.filter(e=>e.type==='review_run');
 if(!runs.length){console.log('\n==',f.split('/').slice(-3,-2)[0],'no review_run');continue}
 console.log('\n==',f.split('/').slice(-3,-2)[0],'review_run',runs.length,'from',runs[0].at.slice(0,10),'to',runs.at(-1).at.slice(0,10));
 const by={};
 for(const r of runs){
  const m=/(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)\.json$/.exec(r.artifact||'');
  // artifact ts = runAt? compute both ways
  let d=null;if(m){const t=Date.parse(m[1].replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/,'T$1:$2:$3.$4Z'));d=(Date.parse(r.at)-t)/1000}
  const k=(r.reviewer||'none')+' | '+r.reviewType;
  (by[k]??={n:0,fail:0,d:[],skip:{}});by[k].n++;if(r.status!=='pass')by[k].fail++;if(d!=null)by[k].d.push(d);
  for(const s of r.skipped||[]){const kk=s.id+':'+String(s.reason).slice(0,40);by[k].skip[kk]=(by[k].skip[kk]||0)+1}
 }
 for(const [k,v] of Object.entries(by).sort((a,b)=>b[1].n-a[1].n))console.log(' ',k,'n='+v.n,'fail='+v.fail,'dur p50='+fmt(q(v.d,.5)),'p90='+fmt(q(v.d,.9)),'max='+fmt(Math.max(0,...v.d)),Object.keys(v.skip).length?JSON.stringify(v.skip):'');
 // rounds per phase+type
 const pt={};for(const r of runs){const k=r.phase+'|'+r.reviewType;(pt[k]??=[]).push(r)}
 const dist={};let phases=new Set();for(const [k,v] of Object.entries(pt)){dist[v.length]=(dist[v.length]||0)+1;phases.add(k.split('|')[0])}
 console.log('  rounds per phase+type:',JSON.stringify(dist),'phases',phases.size);
 // wall time from first review_run to phase_completed per phase
 const w=[];const tot=[];
 for(const p of phases){const rr=runs.filter(r=>String(r.phase)===p);if(!rr.length||p==="undefined")continue;const first=Date.parse(rr[0].at);const act=L.filter(e=>e.type==='phase_active'&&e.phase===p).pop();const done=L.find(e=>e.type==='phase_completed'&&e.phase===p&&Date.parse(e.at)>=first);if(done){w.push((Date.parse(done.at)-first)/60000);if(act)tot.push((Date.parse(done.at)-Date.parse(act.at))/60000)}}
 console.log('  first-review→completed (min): p50',q(w,.5).toFixed(0),'p90',q(w,.9).toFixed(0),'max',Math.max(0,...w).toFixed(0),'| active→completed p50',q(tot,.5).toFixed(0),'p90',q(tot,.9).toFixed(0),' n',w.length);
 const c=t=>L.filter(e=>e.type===t).length;
 console.log('  parked',c('phase_parked'),'blocked',c('phase_blocked'),'awaiting',c('phase_awaiting_human'),'accepted',c('phase_accepted'),'targeted_retry',c('targeted_retry'),'residual_risk',c('residual_risk'),'completed',c('phase_completed'));
}
