const fs=require("fs");const groups={};
for(const f of fs.readdirSync(".").filter(f=>f.endsWith(".out")&&f!=="raw.out")){
 const rows=fs.readFileSync(f,"utf8").trim().split("\n").map(l=>{try{return JSON.parse(l)}catch{return null}}).filter(r=>r&&r.run);
 if(!rows.length)continue;const loads=rows.map(r=>+r.load);const fail=rows.filter(r=>r.outcome!=="ok");
 const name=f.replace(/-?\d*\.out$/,"").replace(/\.out$/,"");
 const g=groups[name]??={runs:0,fail:0,loads:[],ms:[]};g.runs+=rows.length;g.fail+=fail.length;g.loads.push(...loads);g.ms.push(...rows.map(r=>r.ms));
}
for(const [k,g] of Object.entries(groups)){g.loads.sort((a,b)=>a-b);g.ms.sort((a,b)=>a-b);console.log(k.padEnd(28),g.runs,g.fail,"load",g.loads[0],g.loads[g.loads.length>>1],g.loads.at(-1),"ms p50",g.ms[g.ms.length>>1],"max",g.ms.at(-1))}
