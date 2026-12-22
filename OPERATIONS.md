# Release checks and recovery

Run tests in a fresh database. Declare the version under test, JVM, PostgreSQL and compiler versions. Keep logs free of bearer tokens. CI runs a container against ephemeral PostgreSQL and only a local EVM.

| Symptom | First check | Recovery drill |
|---|---|---|
| Write response lost | Same account, request UUID and payload | Retry exactly, compare event count before and after |
| Projector stopped | Watch pending over consecutive snapshots | Restore worker, wait for zero pending, check projected |
| Projection drift | Compare transfer deltas with inbox and projection | Stop consumers, rebuild a separate projection from transfers, reconcile before switching |
| Ledger imbalance | Check balanced in the same snapshot | Stop writes, preserve receipts, restore a copy of the last backup and compare journal ranges |
| Unexpected canonical chain | Check network, contract address and block identity | Halt mirror ingestion and rebuild shadow state from independently finalized history |

**Rehearsed in tests**: duplicate command, key conflict, concurrent reservation, rollback, oversettlement race, projection redelivery, bridge replay and differential matching. The HTTP retry test deliberately repeats a completed command. It does not cut a network socket.

**Limits**: no measured throughput SLA, automated failover, long-duration soak, audited financial controls or backup restore certification. Migrations are additive in this release. Never undo a posted fill by editing rows. Stop a faulty release and preserve the database before testing a compatible application rollback in isolation.

## Isolated probe (v2)

Run from chain/ with Docker Compose v2 or newer. Check for an existing project
and volume first. Use docker compose up -d --build, docker compose logs --tail 4
and docker compose exec -T probe node status.mjs. Stop with docker compose stop.
Keep the state volume. Never point the harness at a shared RPC. The probe has
no external network, synthetic assets only, and starts one private EVM. A healthy
sample requires both fills and balances to reconcile. Each checkpoint is fsynced
before rename. After a crash only completed checkpoints are authoritative.
The next boot verifies the round and starts another pair. Every 288 rounds
a new synthetic market bounds memory growth. Counters survive rotation.
A gap above 660 seconds fails the health check. Docker restarts exited processes,
not unhealthy ones. Investigate gaps, preserve state, then restart the probe.
A local volume does not cover host loss. Do not use down -v on a persistent host.

The optimized contract needs Cancun/EIP-1153. The guard clears on return.
ABI and emitted events are unchanged. Storage layout is not upgrade-compatible.
Deploy fresh synthetic contracts only. Never load a v1 dump into the new binary.

On a disposable Linux test host, run bash rehearse.sh in chain/ after the
probe is healthy. This forcibly terminates the sole Anvil child in that
isolated container. The parent exits on child death. A watchdog also bounds
startup and each active probe to 90 seconds. The script requires a new boot,
a newer checkpoint and a higher verified trade count with the original start
timestamp. Timing includes Docker exec and the polling interval.

## Shadow stream admission

Flyway V2 adds an empty block_journal with no changes to prior postings. Run
the migration before enabling block imports. Do not roll back to an older
writer against imported accounts. That writer cannot enforce stream isolation.
Use separate dedicated accounts per chain, market and owner. The first block
is a trusted anchor. The importer must submit every height, even empty blocks.
GET /v1/accounts/{id}/blocks returns the tip (204 if empty). POST to the same
path with height, hash, parent and up to 128 ordered {key,command} entries.
The journal row, receipt, holds, balance, transfers and outbox commit together.
A replay must match the original payload. On 409 stop ingestion and compare
the last common ancestor with the trusted source. A 422 aborts the full block.
Do not split an oversized block. No automatic reverse postings.

The private-chain adapter checks one receipt against its canonical block after
two successors. That is a test heuristic. The ledger trusts its authenticated
importer and does not independently authenticate headers, decode every log
or prove finality. A fork after admission needs operator reconciliation.

For a real process failure run bash chain/jvm-drill.sh as a non-root user
on an isolated Linux host after mvn verify. Requires JDK 21, Node 22,
OpenSSL, curl and initdb/pg_ctl on PATH. Ports 55584 and 18781 must be free.
The fixture creates its own private database and synthetic credential,
extracts the existing JDBC driver, starts a JVM and pauses its journal INSERT
with a transaction-scoped test lock. Only after PostgreSQL reports this exact
blocker does it kill the test JVM. Check for an empty cursor and zero postings
before retrying. The script stops the database and JVM. Use an ephemeral TMPDIR.
