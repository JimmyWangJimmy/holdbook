package io.holdbook;

import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;

@Service
@ConditionalOnProperty(name="projector.enabled",matchIfMissing=true)
class Poller {
    final Projector worker;
    Poller(Projector worker) { this.worker=worker; }
    @Scheduled(fixedDelayString="${projector.delay:250}")
    public void tick() { worker.drain(); }
}

@Service
public class Projector {
    private final JdbcTemplate sql;
    Projector(JdbcTemplate sql) { this.sql=sql; }

    @Transactional(timeout=10)
    public int drain() {
        var batch=sql.queryForList("""
            SELECT o.event_id FROM outbox o JOIN transfers t USING(event_id)
            WHERE o.delivered_at IS NULL ORDER BY o.created_at,o.event_id
            LIMIT 100 FOR UPDATE OF o SKIP LOCKED""",UUID.class);
        // Group by account to lock projection rows in a consistent order across workers.
        if (batch.isEmpty()) return 0;
        String ids=String.join(",",java.util.Collections.nCopies(batch.size(),"?"));
        sql.update("""
            WITH fresh AS (
                INSERT INTO inbox SELECT event_id FROM transfers WHERE event_id IN (%s)
                ON CONFLICT DO NOTHING RETURNING event_id
            )
            INSERT INTO projection(account_id,reserved,settled)
            SELECT t.account_id,sum(t.reserved_delta),sum(t.settled_delta)
            FROM fresh JOIN transfers t USING(event_id)
            GROUP BY t.account_id ORDER BY t.account_id
            ON CONFLICT(account_id) DO UPDATE SET
              reserved=projection.reserved+excluded.reserved,
              settled=projection.settled+excluded.settled
            """.formatted(ids),batch.toArray());
        return sql.update("UPDATE outbox SET delivered_at=now() WHERE event_id IN ("+ids+")",batch.toArray());
    }
}
