// Replay a finalized, ordered stream into the quote-reservation shadow ledger.
// Uses integer strings for amounts. Caller supplies only logs from the selected market.
import {createHash} from 'node:crypto';

function id(scope) {
  const h=createHash('sha256').update(scope).digest('hex');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20,32)].join('-');
}

export async function replayBid({market,account,order,events,send}) {
  const accepted=events.find(e=>e.name==='Accepted' && e.args.id===order);
  if (!accepted || !accepted.args.bid) throw Error('expected bid acceptance');
  const hold=id([market,account,order].join('/'));
  const limit=accepted.args.price;
  async function write(index,action,amount) {
    if (amount===0n) return;
    const key=id([hold,index,action].join('/'));
    await send(key,{action,hold,cents:amount.toString()});
  }
  let left=0n;
  for (const e of events) {
    // block/transaction/log coordinates are stable when replaying the same finalized logs.
    if(e===accepted) {
      left=e.args.lots;
      await write(e.loc,'HOLD',limit*left);
    } else if(e.name==='Fill' && (e.args.maker===order || e.args.taker===order)) {
      if(e.args.lots>left || e.args.price>limit) throw Error('inconsistent fill');
      left-=e.args.lots;
      await write(e.loc,'CAPTURE',e.args.price*e.args.lots);
      await write(e.loc,'RELEASE',(limit-e.args.price)*e.args.lots);
    } else if(e.name==='Cancelled' && e.args.id===order) {
      if(left!==e.args.lots) throw Error('inconsistent cancellation');
      await write(e.loc,'RELEASE',limit*left);
      left=0n;
    }
  }
  return left*limit;
}
