import fs from 'node:fs';
const file=process.env.STATE_DIR+'/watch.json';
const {meta}=JSON.parse(fs.readFileSync(file));
const ageSeconds=Math.round((Date.now()-meta.last)/1000);
console.log(JSON.stringify({...meta,ageSeconds}));
if(ageSeconds>660 || ageSeconds<0 || !(meta.total>0))process.exitCode=1;
