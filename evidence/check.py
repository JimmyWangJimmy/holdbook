"""Check the transcribed per-run summaries. No production or source access."""
import csv
from pathlib import Path
from statistics import median

def load(name,count,rate):
    with (Path(__file__).parent/name).open() as source:
        rows=list(csv.DictReader(source))
    for r in rows:
        assert abs(1000*int(r[count])/float(r['elapsed_ms'])-float(r[rate]))<0.01
        assert 0 < float(r['p50_ms']) <= float(r['p95_ms']) <= float(r['p99_ms'])
    return rows

evm=load('evm.csv','fills','fills_s')
http=load('http.csv','requests','rps')
assert len(evm)==15 and sum(int(r['fills']) for r in evm)==18432
gas=[]
for build in ['baseline','net']:
    runs=[r for r in evm if r['profile']=='ab' and r['version']==build]
    assert len(runs)==5 and all(r['fills']=='1024' and r['lanes']=='8' for r in runs)
    gas.append(sum(int(r['total_gas']) for r in runs)/5120)
    print(build,gas[-1],median(float(r['fills_s']) for r in runs))
print('gas reduction %',100*(1-gas[1]/gas[0]))
assert len(http)==3 and all((r['requests'],r['events'],r['pending'])==('2000','1000','0') for r in http)
