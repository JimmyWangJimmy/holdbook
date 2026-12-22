import {toQuantity} from 'ethers';

// Trusted single-RPC confirmation policy for the private test chain.
// Callers supply the postings derived from this exact receipt, not a height alone.
export async function confirmedBlock(provider,receipt,postings,depth=2){
  if(!Number.isSafeInteger(depth)||depth<2)throw Error('invalid confirmation depth');
  const height=receipt.blockNumber;
  const tip=Number(await provider.send('eth_blockNumber',[]));
  if(tip-height<depth)throw Error('unconfirmed');
  const block=await provider.send('eth_getBlockByNumber',[toQuantity(height),false]);
  if(!block || receipt.status!==1 || receipt.blockHash!==block.hash ||
      !block.transactions.includes(receipt.hash))throw Error('noncanonical receipt');
  return {height,hash:block.hash,parent:block.parentHash,postings};
}
