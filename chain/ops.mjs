// Only drives its own loopback Anvil child. No wallet keys or RPC URL inputs.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {Contract,ContractFactory,JsonRpcProvider,toBeHex} from 'ethers';

const [mode,build='OrderBook']=process.argv.slice(2);
assert(['bench','drill','watch'].includes(mode));
assert(['OrderBook','Baseline'].includes(build));
const lanes=Number(process.argv[4]??8),size=Number(process.argv[5]??1024);
assert([1,4,8,16].includes(lanes) && [1024,4096].includes(size));
const share=size/lanes;
const artifact=n=>JSON.parse(fs.readFileSync('artifacts/'+n+'.json'));
const evm=artifact(build);
const arch=process.arch==='x64'?'amd64':process.arch;
const path='./node_modules/@foundry-rs/anvil-'+process.platform+'-'+arch+'/bin/anvil';
const dir=process.env.STATE_DIR||'/tmp';
const file=dir+'/'+mode+'.json';
let child,rpc,actors,book,deadline;
const expectedStops=new WeakSet();
function watchdog(ms){
  clearTimeout(deadline);
  deadline=setTimeout(()=>{console.error('probe deadline exceeded');process.exit(2);},ms);
  deadline.unref();
}
const ms=t=>+(performance.now()-t).toFixed(2);
const log=obj=>console.log(JSON.stringify({at:new Date().toISOString(),mode,build,...obj}));
async function stop(signal='SIGTERM'){
  rpc?.destroy();
  if(child && child.exitCode===null && !child.signalCode){
    expectedStops.add(child);
    const closed=once(child,'close');
    child.kill(signal);
    await closed;
  }
}
process.on('SIGTERM',()=>stop().finally(()=>process.exit(0)));
async function boot(saved){
  const server=net.createServer();
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  server.close();
  await once(server,'close');
  child=spawn(path,['--host','127.0.0.1','--port',String(port),'--silent','--accounts',String(Math.max(10,lanes+1)),
    '--prune-history','16','--transaction-block-keeper','64'],{stdio:'ignore'});
  if(mode==='watch'){
    const current=child;
    current.once('exit',()=>{
      if(!expectedStops.has(current)){
        console.error('Anvil exited unexpectedly, restart from last checkpoint');
        process.exit(2);
      }
    });
  }
  const url='http://127.0.0.1:'+port;
  for(let i=0;i<200;i++){
    assert.equal(child.exitCode,null);
    try{await fetch(url,{signal:AbortSignal.timeout(300)});break;}catch{await sleep(20);}
  }
  rpc=new JsonRpcProvider(url,31337,{cacheTimeout:-1,batchMaxCount:1,staticNetwork:true});
  rpc.pollingInterval=25;
  assert.equal(await rpc.send('eth_chainId',[]),'0x7a69');
  actors=(await rpc.send('eth_accounts',[])).slice(0,mode==='bench'?lanes+1:2);
  if(mode==='bench')assert.equal(actors.length,lanes+1);
  if(saved){
    assert.equal(saved.version,1);
    assert.equal(await rpc.send('anvil_loadState',[saved.dump]),true);
    book=new Contract(saved.address,evm.abi,rpc);
    assert.equal(Number(await book.sequence()),saved.sequence);
    return;
  }
  const signer=await rpc.getSigner(0);
  async function deploy(name,args){
    const a=artifact(name);
    const c=await new ContractFactory(a.abi,a.evm.bytecode.object,signer).deploy(...args);
    return c.waitForDeployment();
  }
  const base=await deploy('FixtureToken',[actors]),quote=await deploy('FixtureToken',[actors]);
  book=await deploy(build,[base.target,quote.target]);
  for(const who of actors) for(const token of [base,quote]){
    await tx(who,token,'approve',[book.target,100000]);
    await tx(who,book,'deposit',[token===base,100000]);
  }
}
async function tx(from,c,fn,args){
  const data=c.interface.encodeFunctionData(fn,args);
  const hash=await rpc.send('eth_sendTransaction',[{from,to:c.target,data,gas:'0x200000'}]);
  for(let i=0;i<500;i++){
    const r=await rpc.send('eth_getTransactionReceipt',[hash]);
    if(r){assert.equal(r.status,'0x1');return r;}
    await sleep(10);
  }
  throw Error('missing receipt');
}
const args=(id,bid,lots)=>[toBeHex(id,32),bid,bid?9:7,lots,bid?1:0,2n**63n];
const place=(i,id,bid,lots)=>tx(actors[i],book,'place',args(id,bid,lots));
async function wallet(i,b,q,held=0){
  assert.deepEqual([...await book.wallets(actors[i])].map(Number),[b,q,held,0]);
}
function verifyFill(receipt,maker,lots){
  const events=receipt.logs.map(l=>book.interface.parseLog(l));
  assert.deepEqual(events.map(e=>e.name),['Accepted','Fill']);
  const id=Number(events[0].args.id);
  assert.deepEqual([...events[1].args].map(Number),[maker,id,7,lots]);
  return id;
}
async function checkpoint(meta){
  const data={version:1,...meta,address:book.target,sequence:Number(await book.sequence()),
    dump:await rpc.send('anvil_dumpState',[])};
  const fd=fs.openSync(file+'.new','w',0o600);
  try{fs.writeFileSync(fd,JSON.stringify(data));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  fs.renameSync(file+'.new',file);
  const d=fs.openSync(dir,'r');
  try{fs.fsyncSync(d);}finally{fs.closeSync(d);}
}
const read=()=>JSON.parse(fs.readFileSync(file));
async function bench(){
  await boot();
  await place(0,1,false,size);
  const samples=[],ids=new Set();
  const start=performance.now();
  await Promise.all(actors.slice(1).map(async(_,lane)=>{
    for(let j=0;j<share;j++){
      const t=performance.now();
      const r=await place(lane+1,2+lane*share+j,true,1);
      samples.push({ms:ms(t),gas:Number(r.gasUsed)});
      ids.add(verifyFill(r,1,1));
    }
  }));
  const elapsed=ms(start);
  assert.equal(ids.size,size);
  await wallet(0,100000-size,100000+7*size);
  for(let i=1;i<=lanes;i++) await wallet(i,100000+share,100000-7*share);
  assert.equal(await book.best(false),0n);
  const sorted=samples.map(s=>s.ms).sort((a,b)=>a-b);
  const p=n=>sorted[Math.ceil(n*sorted.length/100)-1];
  const gas=samples.reduce((a,s)=>a+s.gas,0);
  fs.writeFileSync(dir+'/'+build+'-samples.json',JSON.stringify(samples));
  log({n:ids.size,lanes,elapsed,tps:+(size*1000/elapsed).toFixed(2),p50:p(50),p95:p(95),p99:p(99),gas,meanGas:gas/size});
}
async function drill(){
  await boot();
  await place(0,1,false,3);
  await wallet(0,99997,100000,3);
  await checkpoint({});
  const start=performance.now();
  await stop('SIGKILL');
  await boot(read());
  await wallet(0,99997,100000,3);
  assert.equal(await book.best(false),7n);
  assert.equal(await book.clientOrders(actors[0],toBeHex(1,32)),1n);
  await assert.rejects(book.place.staticCall(...args(1,false,3),{from:actors[0]}),
    e=>e.revert?.name==='Duplicate');
  verifyFill(await place(1,2,true,3),1,3);
  await wallet(0,99997,100021);
  await wallet(1,100003,99979);
  log({restoreAndFillMs:ms(start),duplicateRejected:true});
}
async function verifyRound(n){
  const delta=n%2;
  await wallet(0,100000-delta,100000+7*delta);
  await wallet(1,100000+delta,100000-7*delta);
  assert.equal(await book.sequence(),BigInt(2*n));
  assert.equal(await book.best(false),0n);
  assert.equal(await book.best(true),0n);
}
async function watch(){
  watchdog(90000);
  const state=fs.existsSync(file)?read():null;
  const meta=state?.meta??{started:Date.now(),total:0,round:0,boots:0,maxGapMs:0,gas:0};
  meta.boots++;
  await boot(state);
  await verifyRound(meta.round);
  while(true){
    if(meta.round===288){ // rotate the synthetic market to bound state growth
      await stop();await boot();meta.round=0;
    }
    const start=performance.now();
    const maker=meta.round*2+1,seller=meta.round%2;
    const ask=await place(seller,maker,false,1);
    const buy=await place(1-seller,maker+1,true,1);
    verifyFill(buy,maker,1);
    await verifyRound(++meta.round);
    const now=Date.now();
    meta.maxGapMs=Math.max(meta.maxGapMs,now-(meta.last??now));
    meta.last=now;meta.total++;
    meta.gas+=Number(ask.gasUsed)+Number(buy.gasUsed);
    await checkpoint({meta});
    log({...meta,cycleMs:ms(start)});
    watchdog(390000);
    await sleep(300000);
    watchdog(90000);
  }
}
try{await ({bench,drill,watch})[mode]();}finally{await stop();}
