# Settlement and recovery gates

Before changing settlement, pin the compiler and replay the same traces on both builds.
Start each actor with 100000 of each asset. Rest an ask for 1024 at 7. Eight buyers
concurrently submit 128 one-lot IOC orders each at 9. Require 1024 unique fills at
7, zero residual locks, no price improvement lost, seller balances 98976/107168,
each buyer 100128/99104. Include receipt latency and gas. A dropped transaction,
a wrong fill, a nonce gap or a failed check invalidates the entire measurement.

Persist an ask for 3 at 7. Kill only the private Anvil child after the checkpoint
has been durably renamed. Restore in a fresh process, verify three locked units,
reject the same client key, then cross all three at maker price. Time through
wallet verification. No durability guarantee for uncheckpointed transactions.

For a continuous synthetic probe, alternate buyer and seller each round. After
every even round both actors must be back at their initial inventory. A failed
verification must never replace the last good checkpoint.

For the watch service, terminate only its own Anvil process between rounds.
The supervisor must exit without waiting out the five-minute sleep. Docker must
restore the volume and complete another verified round with both total and
boot count increased. A stale previous heartbeat alone cannot pass this gate.

For the load ladder run 1, 4, 8 and 16 closed-loop workers with equal shares
of a 1024-lot ask. Only synthetic accounts are used. Repeat 16 workers at
4096 lots. Check each buyer independently against initial inventory plus the
number of orders and quote less seven times that number.

## Fork and transaction boundary

Deposit 100000. Rest 3 lots at 7, snapshot, then buy one at 9 on branch A.
Revert and buy two at 9 on branch B. Require the observation of branch A to
fail canonicality before admission. Reject B until two successor blocks exist.
Inject a failure after reserving 18 by requesting capture of 19. Expect the
cursor and all postings to roll back. Retry B twice concurrently. Require
exactly three postings, 99986 free, 0 held, 14 settled. Reject a conflicting
hash, a changed replay payload, a gap or an unexpected parent. Allow the
next empty canonical block to advance. Never rewrite a committed transfer.

A direct command cannot change an account anchored to a chain. A chain import
cannot adopt a pre-existing command account with receipts. Race both decisions
under the same account row lock.

On a disposable PostgreSQL database, pause INSERT into the block journal after
a valid HOLD and CAPTURE have executed. Wait for an observed blocked INSERT,
kill only the integration JVM, restart it and check for zero surviving postings
and no cursor. Submit the same block twice, verify exactly two postings and
the final 99986/0/14 balance. Never run against a shared database.
