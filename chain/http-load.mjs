// Use only against the disposable integration ledger.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
const url='http://127.0.0.1:18781/v1/accounts/'+randomUUID();
const headers={'Content-Type':'application/json',Authorization:'Bearer '+(process.env.LEDGER_TOKEN||'integration-only-no-real-credential')};
async function call(method,body,key){
  const res=await fetch(url+(key?'/commands':''),{method,headers:key?{...headers,'Idempotency-Key':key}:headers,
    body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
  assert.equal(res.status,200);
  return res.json();
}
const holds=Array.from({length:500},()=>randomUUID());
await call('PUT',{cents:50000});
const times=[];
const start=performance.now();
for(const phase of [0,1]){
  const requests=holds.map((hold,i)=>({key:randomUUID(),body:{hold,cents:100,
    action:phase===0?'HOLD':i%2?'CAPTURE':'RELEASE'}}));
  const queue=requests.flatMap(x=>[x,x]);
  await Promise.all(Array.from({length:16},async()=>{
    while(queue.length){
      const {body,key}=queue.pop();
      const t=performance.now();
      const result=await call('POST',body,key);
      times.push(performance.now()-t);
      assert.deepEqual(result,{outcome:'OK',request:key,hold:body.hold});
    }
  }));
}
const end=performance.now();
let row;
for(let i=0;i<200;i++){
  row=await call('GET');
  if(row.pending===0)break;
  await sleep(100);
}
assert.deepEqual([row.events,row.available,row.reserved,row.settled,row.balanced,row.projected,row.pending],
  [1000,25000,0,25000,true,true,0]);
times.sort((a,b)=>a-b);
const p=n=>+times[Math.ceil(n*times.length/100)-1].toFixed(2);
console.log(JSON.stringify({requests:times.length,events:row.events,pending:row.pending,elapsedMs:+(end-start).toFixed(2),
  rps:+(times.length*1000/(end-start)).toFixed(2),p50:p(50),p95:p(95),p99:p(99),drainCheckMs:+(performance.now()-end).toFixed(2)}));
