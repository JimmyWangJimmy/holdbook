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
