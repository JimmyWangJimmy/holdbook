package io.holdbook;

import java.util.*;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import static org.springframework.http.HttpStatus.*;

// Trusted internal import only. The source verifies chain identity and confirmation depth.
@RestController
@RequestMapping("/v1/accounts/{id}/blocks")
public class BlockJournal {
    private final Ledger ledger;
    private final JdbcTemplate db;
    private final ObjectMapper json;
    BlockJournal(Ledger ledger, JdbcTemplate db, ObjectMapper json) {
        this.ledger=ledger; this.db=db; this.json=json;
    }
    public record Posting(UUID key, Ledger.Command command) {}
    public record Block(Long height, String hash, String parent, List<Posting> postings) {}
    public record Tip(long height,String hash) {}

    @GetMapping
    public ResponseEntity<Tip> tip(@PathVariable UUID id) {
        var rows=db.query("SELECT height,block_hash FROM block_journal WHERE account_id=? ORDER BY height DESC LIMIT 1",
            (rs,i)->new Tip(rs.getLong(1),rs.getString(2)),id);
        return rows.isEmpty()?ResponseEntity.noContent().build():ResponseEntity.ok(rows.getFirst());
    }

    @PostMapping
    @Transactional(timeout=10)
    public Map<String,String> append(@PathVariable UUID id,@RequestBody Block b) throws JsonProcessingException {
        if (b.height()==null || b.height()<0 || b.hash()==null || b.parent()==null ||
            !b.hash().matches("0x[0-9a-f]{64}") || !b.parent().matches("0x[0-9a-f]{64}") ||
            b.hash().equals(b.parent()) || b.postings()==null || b.postings().size()>128)
            throw new ResponseStatusException(BAD_REQUEST);
        String payload=json.writeValueAsString(b.postings());
        if (db.queryForList("SELECT id FROM accounts WHERE id=? FOR UPDATE",UUID.class,id).isEmpty())
            throw new ResponseStatusException(NOT_FOUND);
        var prior=db.queryForList("""
            SELECT block_hash=? AND parent_hash=? AND postings=?::jsonb FROM block_journal
            WHERE account_id=? AND height=?""",Boolean.class,b.hash(),b.parent(),payload,id,b.height());
        if (!prior.isEmpty()) {
            if (!prior.getFirst()) throw new ResponseStatusException(CONFLICT);
            return Map.of("result","REPLAY");
        }
        Tip tip=tip(id).getBody();
        if (tip==null && db.queryForObject("SELECT EXISTS(SELECT 1 FROM receipts WHERE account_id=?)",
            Boolean.class,id)) throw new ResponseStatusException(CONFLICT);
        if (tip!=null && (b.height()!=tip.height()+1 || !b.parent().equals(tip.hash())))
            throw new ResponseStatusException(CONFLICT);
        if (db.queryForObject("SELECT EXISTS(SELECT 1 FROM block_journal WHERE account_id=? AND block_hash=?)",
            Boolean.class,id,b.hash())) throw new ResponseStatusException(CONFLICT);
        for (Posting p:b.postings()) {
            if (p==null || p.key()==null || p.command()==null) throw new ResponseStatusException(BAD_REQUEST);
            if (db.queryForObject("SELECT EXISTS(SELECT 1 FROM receipts WHERE account_id=? AND request_id=?)",
                Boolean.class,id,p.key())) throw new ResponseStatusException(CONFLICT);
            if (!"OK".equals(ledger.importPosting(id,p.key(),p.command())))
                throw new ResponseStatusException(UNPROCESSABLE_ENTITY);
        }
        db.update("INSERT INTO block_journal VALUES(?,?,?,?,?::jsonb)",id,b.height(),b.hash(),b.parent(),payload);
        return Map.of("result","APPLIED");
    }
}
