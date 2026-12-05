import fs from 'fs';import path from 'path';
const roots=process.argv.slice(2);const seen=new Map();
for(const r of roots)for(const l of fs.readFileSync(r+'/.riff-data/events.ndjson','utf8').split('\n')){if(!l)continue;let e;try{e=JSON.parse(l)}catch{continue}if(e.type!=='review_run')continue;const k=e.at+e.artifact;if(!seen.has(k))seen.set(k,e)}
const runs=[...seen.values()].sort((a,b)=>a.at.localeCompare(b.at));
const art=r=>{for(const root of roots){const p=path.join(root,r.artifact||'');if(fs.existsSync(p))try{return JSON.parse(fs.readFileSync(p,'utf8'))}catch{}}return null};
const fam=r=>/deepseek/.test(r.reviewer)?'deepseek':/sol/.test(r.reviewer)?'sol':'sonnet';
const t={};for(const r of runs){const per=r.at<'2026-12-01'?'nov27-30':'dec01-04';const k=per+' '+fam(r)+' '+(r.reviewType==='discovery'?'dossier':'phase');const a=art(r);(t[k]??={n:0,fail:0,high:0,med:0,low:0});t[k].n++;if(r.status!=='pass')t[k].fail++;for(const f of a?.findings||[]){if(['HIGH','CRITICAL'].includes(f.severity))t[k].high++;else if(f.severity==='MEDIUM')t[k].med++;else t[k].low++}}
for(const [k,v] of Object.entries(t).sort())console.log(k.padEnd(28),JSON.stringify(v));
// same candidate judged by two families
const bc={};for(const r of runs){if(!r.phase)continue;(bc[r.candidate+r.reviewType]??=[]).push(r)}
for(const v of Object.values(bc)){const f=new Set(v.map(fam));if(f.size>1)console.log('same tree:',v[0].phase,v[0].reviewType,v.map(r=>fam(r)+'='+r.status).join(', '))}
// sol fails after someone else's pass on the previous candidate of the phase
const g={};for(const r of runs){if(!r.phase)continue;(g[r.phase+'|'+r.reviewType]??=[]).push(r)}
let solTotal=0;for(const r of runs)if(fam(r)==='sol')solTotal++;console.log('sol runs in 8 days',solTotal);
