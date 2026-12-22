// Only used by the disposable Java + PostgreSQL fault injection fixture.
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const file=process.env.STATE_DIR+'/fault.json';
const prepare=process.argv[2]==='prepare';
const hold=randomUUID();
const posting=action=>({key:randomUUID(),command:{hold,action,cents:14}});
const {account,block}=prepare?{account:randomUUID(),block:{height:1,hash:'0x'+'1'.repeat(64),
  parent:'0x'+'0'.repeat(64),postings:[posting('HOLD'),posting('CAPTURE')]}}:JSON.parse(fs.readFileSync(file));
const url='http://127.0.0.1:18781/v1/accounts/'+account;
const request=(path,method='GET',body)=>fetch(url+path,{method,headers:{
  Authorization:'Bearer '+process.env.LEDGER_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(body)});
async function check(expected){
  const x=await (await request('')).json();
  assert.deepEqual([x.events,x.available,x.reserved,x.settled,x.balanced],expected);
}
if(prepare){
  fs.writeFileSync(file,JSON.stringify({account,block}),{flag:'wx',mode:0o600});
  assert.equal((await request('','PUT',{cents:100000})).status,200);
  await request('/blocks','POST',block);
  throw Error('fault was not injected');
}else{
  assert.equal((await request('/blocks')).status,204);
  await check([0,100000,0,0,true]);
  for(const result of ['APPLIED','REPLAY']){
    const r=await request('/blocks','POST',block);
    assert.equal((await r.json()).result,result);
  }
  await check([2,99986,0,14,true]);
  console.log('before_retry_events=0 cursor=empty after_replays_events=2 settled=14 balanced=true');
}
