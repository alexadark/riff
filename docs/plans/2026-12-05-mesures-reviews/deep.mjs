import fs from 'fs';import path from 'path';
const roots=process.argv.slice(2);
const seen=new Map();
for(const r of roots){for(const l of fs.readFileSync(r+'/.riff-data/events.ndjson','utf8').split('\n')){if(!l)continue;let e;try{e=JSON.parse(l)}catch{continue}if(e.type!=='review_run')continue;const k=e.at+e.artifact;if(!seen.has(k))seen.set(k,{...e,root:r})}}
const runs=[...seen.values()].sort((a,b)=>a.at.localeCompare(b.at));
const start=r=>{const m=/(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)\.json$/.exec(r.artifact||'');return m?Date.parse(m[1].replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/,'T$1:$2:$3.$4Z')):null};
console.log('unique runs',runs.length);
let tot=0;const byType={};
for(const r of runs){const d=(Date.parse(r.at)-start(r))/60000;tot+=d;(byType[r.reviewType]??={n:0,fail:0,min:0});byType[r.reviewType].n++;byType[r.reviewType].min+=d;if(r.status!=='pass')byType[r.reviewType].fail++}
console.log('total reviewer minutes',tot.toFixed(0),JSON.stringify(byType,(k,v)=>typeof v==='number'?Math.round(v):v));
// per day
const day={};for(const r of runs){const d=r.at.slice(0,10);(day[d]??={n:0,fail:0});day[d].n++;if(r.status!=='pass')day[d].fail++}
console.log('per day',JSON.stringify(day));
// load artifacts
const art=r=>{for(const root of roots){const p=path.join(root,r.artifact||'');if(fs.existsSync(p))try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{}}return null};
// groups with >=3 rounds
const g={};for(const r of runs){const k=(r.phase??'DOSSIER')+'|'+r.reviewType;(g[k]??=[]).push(r)}
let sev={};let missing=0;
for(const r of runs){const a=art(r);if(!a){missing++;continue}for(const f of a.findings||[])sev[r.reviewType+':'+f.severity]=(sev[r.reviewType+':'+f.severity]||0)+1}
console.log('artifacts missing',missing,'findings by type:sev',JSON.stringify(sev));
for(const [k,v] of Object.entries(g).filter(([k,v])=>v.length>=3&&!k.startsWith('DOSSIER')).slice(0,6)){
 console.log('\n###',k,'rounds',v.length);
 for(const r of v){const a=art(r);console.log('  ',r.at.slice(5,16),r.status,r.reviewer.replace('claude:claude-','').replace('codex:',''),'cand',String(r.candidate).slice(0,7),'fr='+r.failedRounds);if(a)for(const f of (a.findings||[]).filter(f=>['HIGH','CRITICAL'].includes(f.severity)))console.log('      ',f.severity,String(f.title).slice(0,150))}
}
// dossier: sample every 6th round's blocking titles + candidates count
const d=g['DOSSIER|discovery']||[];console.log('\n### DOSSIER discovery rounds',d.length,'distinct candidates',new Set(d.map(r=>r.candidate)).size);
// streaks: consecutive fails
let streak=0,streaks=[];for(const r of d){if(r.status!=='pass')streak++;else{streaks.push(streak);streak=0}}console.log('fails before each pass',JSON.stringify(streaks));
for(const r of d.slice(-14)){const a=art(r);console.log('  ',r.at.slice(5,16),r.status,r.reviewer.replace('claude:claude-','').replace('codex:',''),String(r.candidate).slice(0,7));if(a)for(const f of (a.findings||[]).filter(f=>['HIGH','CRITICAL'].includes(f.severity)).slice(0,4))console.log('      ',f.severity,String(f.title).slice(0,170))}
