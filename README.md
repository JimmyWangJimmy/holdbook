# Holdbook

[![integration](https://github.com/JimmyWangJimmy/holdbook/actions/workflows/ci.yml/badge.svg)](https://github.com/JimmyWangJimmy/holdbook/actions/workflows/ci.yml)

**On-chain limit order book with a replayable Java cash ledger.** Solidity matches orders and settles two escrowed assets in one transaction. A Spring Boot service independently accounts for quote reservations. Replaying the same confirmed fills must leave the same ledger.

这是一个链上限价订单簿和资金对账的参考实现。仓库使用本地 EVM 和模拟资产。合约未经独立审计，请勿用于真实资金。

[阿里云压测与故障演练](evidence/README.md) · [验收场景](chain/ACCEPTANCE.md) · [运行及恢复](OPERATIONS.md)

The private-chain benchmark checked 18,432 taker fills. In the matched runs, gas per fill fell 4.50%. Median throughput did not improve. The Java shadow journal can admit an ordered block atomically, reject conflicting history and replay the same payload without another debit.

## One order, two accounting paths

A bid reserves 6 lots at 11. It takes 2 at 9, rests, buys another 1 at its bid of 11 and cancels 3. An escrow deposit of 100,000 ends at 99,971 free and 0 locked. The buyer receives 3 lots. The ledger sees five postings, even when the entire log is submitted twice.

| Operation | Available delta | Reserved delta | Settled delta |
|---|---:|---:|---:|
| Reserve at limit | -66 | +66 | 0 |
| Fill 2 × 9 | 0 | -18 | +18 |
| Refund better price | +4 | -4 | 0 |
| Fill 1 × 11 | 0 | -11 | +11 |
| Cancel remainder | +33 | -33 | 0 |

```mermaid
flowchart LR
  A[Trader] --> B[Solidity order book]
  B --> C[Atomic escrow settlement]
  B --> D[Accepted / Fill / Cancelled]
  D --> E[Ordered bid replay]
  E --> F[Java commands]
  F --> G[(PostgreSQL journal)]
  G --> H[Outbox / inbox]
  H --> I[Read projection]
  C --> J[Compare balances]
  I --> J
```

## Reproduce

Node 22 on Linux or macOS. The tests start their own loopback Anvil, compile Solidity 0.8.30 and deploy fixture tokens. They never use wallet configuration or a public RPC.

```sh
cd chain
npm ci --ignore-scripts
npm test
cd ..
```

The seventh test requires the ledger. For a local disposable database and HTTP service use Docker Compose. Pick new random local credentials.

```sh
export DB_PASSWORD="$(openssl rand -hex 24)"
export LEDGER_TOKEN="$(openssl rand -hex 24)"
docker compose up --build -d
curl --retry 12 --retry-connrefused --retry-delay 2 -fsS http://127.0.0.1:8080/actuator/health
```

For the **full suite** use JDK 21, Maven 3.9+, PostgreSQL 17 in a dedicated empty test database, Node 22. Set DB_URL (JDBC URL), DB_USER and DB_PASSWORD. Flyway creates tables, tests leave fixtures. Never use a shared or live database.

```sh
mvn -B -ntp verify
cd chain && npm ci --ignore-scripts
LEDGER_TOKEN=integration-only-no-real-credential SERVER_ADDRESS=127.0.0.1 SERVER_PORT=18781 \
  java -jar ../target/holdbook-0.1.0.jar &
pid=$!
trap 'kill "$pid"' EXIT
curl --retry 15 --retry-connrefused --retry-delay 2 -fsS http://127.0.0.1:18781/actuator/health
BRIDGE_TEST=1 npm test
```

## API

Send a bearer token to the local HTTP service. PUT creates a synthetic starting balance. Commands use integral minor units and account-scoped UUIDs. A business rejection is a durable decision. Reusing its key returns the same rejection even if cash later becomes available.

```sh
url=http://127.0.0.1:8080/v1/accounts/00000000-0000-4000-8000-000000000001
auth="Authorization: Bearer $LEDGER_TOKEN"
curl -fsS -H "$auth" -X PUT "$url" --json '{"cents":100000}'
curl -fsS -H "$auth" "$url/commands" \
  -H 'Idempotency-Key: 00000000-0000-4000-8000-000000000002' \
  --json '{"action":"HOLD","hold":"00000000-0000-4000-8000-000000000003","cents":66}'
curl -fsS -H "$auth" "$url"
docker compose down
```

Use CAPTURE or RELEASE with the same hold and a fresh request key. HTTP 409 means payload conflict, 422 records a rejected business intent. A timeout or 503 calls for retrying the identical request under the same key. GET compares journal deltas, remaining holds and account totals in one snapshot. A caught-up projection has pending=0 and projected=true.

## Design and operating bounds

* Price ticks 1–255 fit one bitmap per side. Price priority uses bit selection. Doubly linked FIFO queues give constant-time unlink. A match uses the resting price. GTC rests the residual, IOC releases it, POST rejects crossing. A self-cross cancels the incoming remainder. Over 32 maker fills reverts the whole placement. The deadline limits entry, not resting lifetime.
* Each account is a separate lock domain. A row lock precedes receipt lookup. Changes to the reservation, journal, balance and outbox share one transaction. Two projection workers may take disjoint batches with SKIP LOCKED. Inbox uniqueness fences duplicate delivery. Only additive journal deltas may arrive out of order.
* The example mirror consumes ordered finalized events for one bid and a pre-funded shadow account. Retry from the first log after interruption. The shadow does not authorize on-chain spending. A chain reorganization, market redeploy, token decimal conversion and unfinalized logs are outside this adapter. A full indexer needs canonical block checkpoints and reorg handling.
* Local development only. Use ordinary non-rebasing, non-taxed test ERC-20s. No securities, real deposits, profit assumptions, hosted keys or public deployment. The shared service credential and fixture account funding API are for an isolated network. Before live deployment require independent contract and infrastructure review, access controls, custody and compliance review, secret rotation, rate limits, backup restore tests and incident procedures.

[Acceptance contract](AGENTS.md) · [Operations and failure drills](OPERATIONS.md) · Apache-2.0
