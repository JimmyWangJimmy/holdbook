#!/usr/bin/env bash
# Only exercise the dedicated network-less synthetic probe.
set -euo pipefail
cd "$(dirname "$0")"
id=$(docker compose ps -q probe)
test -n "$id"
test "$(docker inspect -f '{{.HostConfig.NetworkMode}} {{.Config.Image}} {{.HostConfig.RestartPolicy.Name}}' "$id")" = "none holdbook-probe:local unless-stopped"
status() { docker compose exec -T probe node status.mjs; }
before=$(status)
echo "$before"
start=$(date +%s%3N)
docker compose exec -T probe node -e '
 const fs=require("node:fs");
 const children=fs.readdirSync("/proc").filter(k=>/^[0-9]+$/.test(k)).filter(k=>{
   try{return fs.readFileSync("/proc/"+k+"/comm","utf8").trim()==="anvil"}catch{return false}
 });
 if(children.length!==1)throw Error("expected exactly one Anvil");
 process.kill(Number(children[0]),"SIGKILL")'
for i in $(seq 1 50);do
  if after=$(status 2>/dev/null) && python3 - "$before" "$after" <<'PY'
import json,sys
a,b=map(json.loads,sys.argv[1:])
sys.exit(0 if a['started']==b['started'] and b['boots']>a['boots'] and b['total']>a['total'] and b['last']>a['last'] else 1)
PY
  then
    echo "$after"
    echo "observed_ms=$(( $(date +%s%3N) - start ))"
    docker inspect -f 'restarts={{.RestartCount}}' "$id"
    exit 0
  fi
  sleep 1
done
echo 'no verified new round within polling budget' >&2
exit 1
