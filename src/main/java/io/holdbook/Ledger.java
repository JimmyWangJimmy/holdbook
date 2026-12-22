package io.holdbook;

import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;
import static org.springframework.http.HttpStatus.*;

@Service
public class Ledger {
    public enum Action { HOLD, CAPTURE, RELEASE }
    public record Command(Action action, UUID hold, long cents) {}
    private final JdbcTemplate sql;
    Ledger(JdbcTemplate sql) { this.sql=sql; }

    private static void require(boolean condition,HttpStatus http) {
        if (!condition) throw new ResponseStatusException(http);
    }

    @Transactional
    public void open(UUID id,long amount) {
        require(amount>0 && amount<=1_000_000_000_000L,BAD_REQUEST);
        sql.update("INSERT INTO accounts(id,opening,available) VALUES(?,?,?) ON CONFLICT DO NOTHING",id,amount,amount);
        require(sql.queryForObject("SELECT opening FROM accounts WHERE id=?",Long.class,id)==amount,CONFLICT);
    }

    @Transactional(timeout=10)
    public String execute(UUID id,UUID key,Command c) {
        return apply(id,key,c,false);
    }

    @Transactional(propagation=org.springframework.transaction.annotation.Propagation.MANDATORY)
    public String importPosting(UUID id,UUID key,Command c) {
        return apply(id,key,c,true);
    }

    private String apply(UUID id,UUID key,Command c,boolean imported) {
        require(c.hold()!=null && c.action()!=null && c.cents()>0 && c.cents()<=1_000_000_000_000L,BAD_REQUEST);
        // All paths take exactly one account lock before reading receipts or holds.
        var balances=sql.queryForList("SELECT available FROM accounts WHERE id=? FOR UPDATE",Long.class,id);
        require(!balances.isEmpty(),NOT_FOUND);
        if (!imported) require(!sql.queryForObject(
            "SELECT EXISTS(SELECT 1 FROM block_journal WHERE account_id=?)",Boolean.class,id),CONFLICT);
        var prior=sql.queryForList("SELECT * FROM receipts WHERE account_id=? AND request_id=?",id,key);
        if (!prior.isEmpty()) {
            var r=prior.getFirst();
            require(c.action().name().equals(r.get("action")) && c.hold().equals(r.get("hold_id"))
                    && Objects.equals(c.cents(),r.get("amount")),CONFLICT);
            return (String) r.get("outcome");
        }

        var remaining=sql.queryForList("SELECT remaining FROM holds WHERE account_id=? AND id=?",Long.class,id,c.hold());
        String outcome;
        if (c.action()==Action.HOLD) {
            outcome=!remaining.isEmpty()?"DUPLICATE_HOLD":c.cents()>balances.getFirst()?"INSUFFICIENT":"OK";
        } else {
            outcome=remaining.isEmpty()?"UNKNOWN_HOLD":c.cents()>remaining.getFirst()?"EXCEEDS_HOLD":"OK";
        }
        sql.update("INSERT INTO receipts(account_id,request_id,action,hold_id,amount,outcome) VALUES(?,?,?,?,?,?)",
                id,key,c.action().name(),c.hold(),c.cents(),outcome);
        if (!outcome.equals("OK")) return outcome;

        long reserved=c.action()==Action.HOLD?c.cents():-c.cents();
        long settled=c.action()==Action.CAPTURE?c.cents():0;
        long available=-reserved-settled;
        if (c.action()==Action.HOLD) {
            sql.update("INSERT INTO holds VALUES(?,?,?,?)",id,c.hold(),c.cents(),c.cents());
        } else {
            sql.update("UPDATE holds SET remaining=remaining-? WHERE account_id=? AND id=?",c.cents(),id,c.hold());
        }
        sql.update("UPDATE accounts SET available=available+?, reserved=reserved+?, settled=settled+? WHERE id=?",
                available,reserved,settled,id);
        UUID event=UUID.randomUUID();
        sql.update("INSERT INTO transfers VALUES(?,?,?,?,?,?,?)",event,id,key,c.hold(),available,reserved,settled);
        sql.update("INSERT INTO outbox(event_id) VALUES(?)",event);
        return outcome;
    }

    public Map<String,Object> snapshot(UUID id) {
        // Single statement gives all checks the same snapshot under READ COMMITTED.
        var rows=sql.queryForList("""
            SELECT a.*,
              (a.available=a.opening+t.av AND a.reserved=t.rs AND a.settled=t.st
               AND a.reserved=(SELECT coalesce(sum(remaining),0) FROM holds WHERE account_id=a.id))
                AS balanced,
              (a.reserved=coalesce(p.reserved,0) AND a.settled=coalesce(p.settled,0)) AS projected,
              t.events, t.pending
            FROM accounts a LEFT JOIN projection p ON a.id=p.account_id
            CROSS JOIN LATERAL (
              SELECT coalesce(sum(available_delta),0) av, coalesce(sum(reserved_delta),0) rs,
                     coalesce(sum(settled_delta),0) st, count(*) events,
                     count(*) FILTER (WHERE o.delivered_at IS NULL) pending
              FROM transfers t LEFT JOIN outbox o USING(event_id) WHERE t.account_id=a.id
            ) t WHERE a.id=?""",id);
        require(!rows.isEmpty(),NOT_FOUND);
        return rows.getFirst();
    }
}
