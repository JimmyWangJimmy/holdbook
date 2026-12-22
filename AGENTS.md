# Engineering contract

1. Before editing, identify an invariant below and add a failing example or new acceptance trace. State amounts, expected state and failure boundary.
2. Change one authority at a time. Solidity owns escrow and matching. Java owns a synthetic shadow journal. Never derive expected fills from contract output. Update both sides of any event-format change and preserve old replay fixtures.
3. Run Node differential tests, Maven verification against a disposable PostgreSQL database and the bridge test. A skipped bridge is not a full pass. Review the staged diff and migration compatibility.
4. Report observed counts, skips and unresolved risks. Do not commit generated artifacts, account data, environment files or private keys. Do not deploy to a public chain.

| Invariant | Oracle | Stop condition |
|---|---|---|
| Maker price and FIFO | Independent sorted array after each action | Any different fill or book top |
| Custody | Sum of all free and locked balances per asset | Any imbalance |
| No overspending | 32 workers, 100 keys, 10 deliveries per key | Any extra receipt or negative balance |
| Replay stability | Submit ordered bid logs twice | More than five postings or wrong final cash |
| Transaction boundary | Roll back the outer transaction and retry | Surviving receipt, hold or transfer |
