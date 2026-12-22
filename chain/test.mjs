import './compile.mjs';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {before,after,beforeEach,test} from 'node:test';
import assert from 'node:assert/strict';
import {JsonRpcProvider,ContractFactory,toBeHex} from 'ethers';
import {replayBid} from './mirror.mjs';

let node,provider,signers,book,base,quote,checkpoint,seq=0;
const key=()=>toBeHex(++seq,32);
const until=2n**63n;
const wait=async pending=>(await pending).wait();
const put=(who,bid,p,q,mode=0,k=key())=>wait(book.connect(signers[who]).place(k,bid,p,q,mode,until));
const cancel=(who,n)=>wait(book.connect(signers[who]).cancel(n));
const wallet=async i=>[...await book.wallets(signers[i].address)].map(Number);

function parse(receipt) {
  return receipt.logs.map(log=>{
    const {name,args}=book.interface.parseLog(log);
    return {name,args,loc:receipt.hash+'/'+log.index};
  });
}
const fills=r=>parse(r).filter(x=>x.name==='Fill').map(x=>[...x.args].map(Number));

async function deploy(name,args) {
  const a=JSON.parse(fs.readFileSync('artifacts/'+name+'.json'));
  const contract=await new ContractFactory(a.abi,a.evm.bytecode.object,signers[0]).deploy(...args);
  await contract.waitForDeployment();
  return contract;
}
before(async()=>{
  const s=net.createServer();
  await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
  const port=s.address().port;
  await new Promise(resolve=>s.close(resolve));
  const arch=process.arch==='x64'?'amd64':process.arch;
  node=spawn('./node_modules/@foundry-rs/anvil-'+process.platform+'-'+arch+'/bin/anvil',
    ['--host','127.0.0.1','--port',String(port),'--silent'],{stdio:'ignore'});
  const url='http://127.0.0.1:'+port;
  for(let i=0;i<100;i++) {
    try {await fetch(url);break;} catch {await sleep(100);}
  }
  assert.equal(node.exitCode,null);
  provider=new JsonRpcProvider(url,31337,{cacheTimeout:-1,batchMaxCount:1,staticNetwork:true});
  provider.pollingInterval=25;
  signers=await Promise.all([0,1,2,3].map(i=>provider.getSigner(i)));
  const accounts=signers.map(x=>x.address);
  base=await deploy('FixtureToken',[accounts]);
  quote=await deploy('FixtureToken',[accounts]);
  book=await deploy('OrderBook',[base.target,quote.target]);
  for (const user of signers) {
    for(const token of [base,quote]) {
      await wait(token.connect(user).approve(book.target,100000));
      await wait(book.connect(user).deposit(token===base,100000));
    }
  }
});
after(()=>{ provider?.destroy(); node?.kill(); });
beforeEach(async()=>{
  if(checkpoint) assert.equal(await provider.send('evm_revert',[checkpoint]),true);
  checkpoint=await provider.send('evm_snapshot',[]);
});

test('best price, FIFO, partial execution and price improvement',async()=>{
  await put(0,false,11,3);await put(1,false,10,2);await put(2,false,10,4);
  const trade=await put(3,true,13,5);
  assert.deepEqual(fills(trade),[[2,4,10,2],[3,4,10,3]]);
  assert.deepEqual(await wallet(3),[100005,99950,0,0]);
  assert.equal((await book.orders(3)).left,1n);
  assert.equal(await book.best(false),10n);
  await cancel(2,3);
  assert.equal(await book.best(false),11n);
});
test('middle cancellation, maker bid, edge ticks',async()=>{
  for(let i=0;i<3;i++) await put(i,true,255,2);
  await cancel(1,2);
  assert.deepEqual(fills(await put(3,false,1,4)),[[1,4,255,2],[3,4,255,2]]);
  assert.equal(await book.best(true),0n);
  assert.deepEqual(await wallet(1),[100000,100000,0,0]);
});
test('post-only rejection, IOC residual, self-trade prevention',async()=>{
  await put(0,false,10,3);
  await assert.rejects(put(1,true,10,2,2));
  assert.deepEqual(fills(await put(0,true,11,3)),[]);
  await put(1,true,12,5,1);
  assert.deepEqual(await wallet(1),[100003,99970,0,0]);
  assert.equal(await book.best(true),0n);
});
test('client order uniqueness, ownership, deadlines, limits and custody',async()=>{
  const k=key();
  await put(0,true,1,10,0,k);
  await assert.rejects(put(0,true,1,10,0,k));
  await assert.rejects(cancel(1,1));
  await assert.rejects(put(1,true,0,5));
  await assert.rejects(put(1,true,255,10000));
  await assert.rejects(book.place(key(),true,1,1,0,1));
  await assert.rejects(book.withdraw(false,100000));
  await cancel(0,1);
  await wait(book.withdraw(false,100000));
  assert.equal(await quote.balanceOf(book.target),300000n);
});
test('33rd fill rolls the command back atomically',async()=>{
  for(let i=0;i<33;i++) await put(0,false,2,1);
  await assert.rejects(put(1,true,2,33));
  assert.equal((await book.levels(false,2)).volume,33n);
  assert.equal(await book.sequence(),33n);
  assert.equal(fills(await put(1,true,2,32)).length,32);
});
test('seeded differential replay vs independent sorted array, 240 transitions',async()=>{
  let seed=147,seq=0;
  const rand=n=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return (seed>>>8)%n};
  const queue=[];
  const balances=signers.map(()=>[100000,100000,0,0]);
  const unlock=(o)=>{const w=balances[o.i];const v=o.q*(o.b?o.p:1);w[+o.b]+=v;w[2+(+o.b)]-=v};
  for(let step=0;step<240;step++) {
    if(queue.length && rand(5)===0) {
      const [old]=queue.splice(rand(queue.length),1); unlock(old);await cancel(old.i,old.id);
    } else {
      let i=rand(4),b=!!rand(2),p=1+rand(25),q=1+rand(10),ioc=rand(3)===0;
      const receipt=await put(i,b,p,q,+ioc);
      const id=++seq, expected=[];
      for(;;) {
        const first=queue.filter(o=>o.b!==b && (b?p>=o.p:p<=o.p))
          .sort((x,y)=>(b?x.p-y.p:y.p-x.p)||x.id-y.id)[0];
        if(!first || !q) break;
        if(first.i===i) { ioc=true;break; }
        const qty=Math.min(q,first.q),cost=qty*first.p;
        expected.push([first.id,id,first.p,qty]);
        const buyer=balances[b?i:first.i],seller=balances[b?first.i:i];
        buyer[0]+=qty;buyer[b?1:3]-=cost;seller[1]+=cost;seller[b?2:0]-=qty;
        q-=qty; first.q-=qty;
        if(!first.q) queue.splice(queue.indexOf(first),1);
      }
      if(q && !ioc) {
        queue.push({i,b,p,q,id});
        const v=q*(b?p:1);balances[i][+b]-=v;balances[i][2+(+b)]+=v;
      }
      assert.deepEqual(fills(receipt),expected,'fills at step '+step);
    }
    for(let i=0;i<4;i++) assert.deepEqual(await wallet(i),balances[i],'wallet at step '+step);
    for(const bid of [true,false]) {
      const prices=queue.filter(o=>o.b===bid).map(o=>o.p);
      assert.equal(Number(await book.best(bid)),prices.length?(bid?Math.max:Math.min)(...prices):0);
    }
  }
  for (const [i,t] of [base,quote].entries()) {
    assert.equal(Number(await t.balanceOf(book.target)),balances.reduce((s,w)=>s+w[i]+w[i+2],0));
  }
});
test('replay EVM bid twice through Spring + PostgreSQL',{skip:!process.env.BRIDGE_TEST},async()=>{
  const account=randomUUID(),url='http://127.0.0.1:18781/v1/accounts/'+account;
  const call=async (method,body,key)=>{
    const res=await fetch(url+(key?'/commands':''),{method,headers:{'Content-Type':'application/json',
      Authorization:'Bearer integration-only-no-real-credential',...(key?{'Idempotency-Key':key}:{})},body:JSON.stringify(body)});
    assert.equal(res.status,200);return res.json();
  };
  await call('PUT',{cents:100000});
  const events=[...parse(await put(0,false,9,2)),...parse(await put(1,true,11,6)),
    ...parse(await put(2,false,10,1)),...parse(await cancel(1,2))];
  for(let pass=0;pass<2;pass++) {
    await replayBid({market:book.target,account,order:2n,events,send:(key,c)=>call('POST',c,key)});
    const db=await call('GET'),w=await wallet(1);
    assert.equal(db.balanced,true); assert.equal(db.events,5);
    const conflict=await fetch(url+'/blocks',{method:'POST',headers:{
      'Content-Type':'application/json',Authorization:'Bearer integration-only-no-real-credential'},
      body:JSON.stringify({height:1,hash:toBeHex(1,32),parent:toBeHex(0,32),postings:[]})});
    assert.equal(conflict.status,409);
    assert.deepEqual([db.available,db.reserved,db.settled],[w[1],w[3],29]);
  }
});

test('orphaned fill, atomic failed import, concurrent retry and chain continuity',{skip:!process.env.BRIDGE_TEST},async()=>{
  const {confirmedBlock}=await import('./admission.mjs');
  const account=randomUUID(),url='http://127.0.0.1:18781/v1/accounts/'+account;
  const req=(path,method='GET',body)=>fetch(url+path,{method,headers:{
    'Content-Type':'application/json',Authorization:'Bearer integration-only-no-real-credential'
  },body:JSON.stringify(body)});
  assert.equal((await req('','PUT',{cents:100000})).status,200);
  await put(0,false,7,3);
  const split=await provider.send('evm_snapshot',[]);
  const orphan=await put(1,true,9,1);
  assert.equal(await provider.send('evm_revert',[split]),true);
  const canonical=await put(1,true,9,2);
  assert.equal(orphan.blockNumber,canonical.blockNumber);
  assert.notEqual(orphan.blockHash,canonical.blockHash);
  const postings=[];
  await replayBid({market:book.target,account,order:2n,events:parse(canonical),
    send:async(key,command)=>postings.push({key,command})});
  await assert.rejects(confirmedBlock(provider,canonical,postings),/unconfirmed/);
  await provider.send('anvil_mine',['0x2']);
  await assert.rejects(confirmedBlock(provider,orphan,[]),/noncanonical/);
  const block=await confirmedBlock(provider,canonical,postings);
  const submit=b=>req('/blocks','POST',b);
  const invalid=structuredClone(block);
  invalid.postings[1].command.cents='19';
  assert.equal((await submit(invalid)).status,422);
  assert.equal((await (await req('')).json()).events,0);
  assert.equal((await req('/blocks')).status,204);
  const results=await Promise.all([submit(block),submit(block)]);
  for(const res of results)assert.equal(res.status,200);
  assert.deepEqual((await Promise.all(results.map(async r=>(await r.json()).result))).sort(),['APPLIED','REPLAY']);
  for(const change of [{hash:orphan.blockHash},{postings:[]},{height:block.height+2},{height:block.height+1,parent:orphan.blockHash}]){
    assert.equal((await submit({...block,...change})).status,409);
  }
  const next=await provider.getBlock(block.height+1);
  assert.equal((await submit({height:next.number,hash:next.hash,parent:next.parentHash,postings:[]})).status,200);
  assert.equal((await (await req('/blocks')).json()).hash,next.hash);
  const mixed=await fetch(url+'/commands',{method:'POST',headers:{
    'Content-Type':'application/json',Authorization:'Bearer integration-only-no-real-credential',
    'Idempotency-Key':randomUUID()},body:JSON.stringify({action:'HOLD',hold:randomUUID(),cents:1})});
  assert.equal(mixed.status,409);
  const row=await (await req('')).json();
  assert.deepEqual([row.events,row.available,row.reserved,row.settled,row.balanced],[3,99986,0,14,true]);
  assert.deepEqual(await wallet(1),[100002,99986,0,0]);
});
