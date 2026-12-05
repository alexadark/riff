import fs from 'fs';import {execFileSync} from 'child_process';
const roots=process.argv.slice(2);const seen=new Map();
for(const r of roots)for(const l of fs.readFileSync(r+'/.riff-data/events.ndjson','utf8').split('\n')){if(!l)continue;let e;try{e=JSON.parse(l)}catch{continue}if(e.type!=='review_run'||!e.phase)continue;const k=e.at+e.artifact;if(!seen.has(k))seen.set(k,e)}
const runs=[...seen.values()].sort((a,b)=>a.at.localeCompare(b.at));
const g={};for(const r of runs){(g[r.phase+'|'+r.reviewType]??=[]).push(r)}
const cat={first:0,afterFail:0,afterPass:0,sameTree:0};const sizes=[];const mins={first:0,afterFail:0,afterPass:0,sameTree:0};
const start=r=>{const m=/(\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z)\.json$/.exec(r.artifact||'');return Date.parse(m[1].replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/,'T$1:$2:$3.$4Z'))};
const git=(a)=>{for(const root of roots){try{return execFileSync('git',['-C',root,...a],{encoding:'utf8',stdio:['ignore','pipe','ignore']})}catch{}}return null};
for(const v of Object.values(g)){v.forEach((r,i)=>{const d=(Date.parse(r.at)-start(r))/60000;let c;if(i===0)c='first';else{const p=v[i-1];c=p.candidate===r.candidate?'sameTree':p.status==='pass'?'afterPass':'afterFail';
 if(c!=='sameTree'){const out=git(['diff','--shortstat',p.candidate,r.candidate]);const names=git(['diff','--name-only',p.candidate,r.candidate]);if(out!=null){const ins=+(/(\d+) insertion/.exec(out)?.[1]??0),del=+(/(\d+) deletion/.exec(out)?.[1]??0);const files=(names||'').split('\n').filter(Boolean);const nonCode=files.filter(f=>/\.(md|ya?ml|json|txt)$|^docs\/|^\.riff|test|spec/i.test(f)).length;sizes.push({c,lines:ins+del,files:files.length,nonCode,status:r.status})}}}
 cat[c]++;mins[c]+=d})}
console.log('runs',runs.length,JSON.stringify(cat),'minutes',JSON.stringify(mins,(k,v)=>typeof v==='number'?Math.round(v):v));
const q=(a,p)=>{const s=[...a].sort((x,y)=>x-y);return s.length?s[Math.min(s.length-1,Math.floor(p*s.length))]:0};
for(const c of ['afterPass','afterFail']){const s=sizes.filter(x=>x.c===c);console.log(c,'diffs measured',s.length,'lines p50',q(s.map(x=>x.lines),.5),'p75',q(s.map(x=>x.lines),.75),'p90',q(s.map(x=>x.lines),.9),'| <=30 lines:',s.filter(x=>x.lines<=30).length,'| only docs/tests/config:',s.filter(x=>x.files&&x.nonCode===x.files).length,'| re-review failed:',s.filter(x=>x.status!=='pass').length)}
