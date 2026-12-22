import fs from 'node:fs';
import solc from 'solc';
const files=['OrderBook','FixtureToken'];
const sources=Object.fromEntries(files.map(n=>[n+'.sol',{content:fs.readFileSync('contracts/'+n+'.sol','utf8')}]));
const build=JSON.parse(solc.compile(JSON.stringify({
  language:'Solidity',sources,settings:{optimizer:{enabled:true,runs:200},viaIR:true,evmVersion:'cancun',
    outputSelection:{'*':{'*':['abi','evm.bytecode.object']}}}
}),{import:p=>({contents:fs.readFileSync('node_modules/'+p,'utf8')})}));
for(const err of build.errors??[]) {
  if(err.severity==='error') throw Error(err.formattedMessage);
  console.warn(err.formattedMessage);
}
fs.mkdirSync('artifacts',{recursive:true});
for(const name of files) fs.writeFileSync('artifacts/'+name+'.json',JSON.stringify(build.contracts[name+'.sol'][name]));
