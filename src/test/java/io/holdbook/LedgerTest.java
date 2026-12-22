package io.holdbook;

import static java.util.UUID.randomUUID;
import static org.junit.jupiter.api.Assertions.*;
import static io.holdbook.Ledger.Action.*;
import java.util.*;
import java.util.concurrent.*;
import java.net.URI;
import java.net.http.*;
import java.net.http.HttpRequest.BodyPublishers;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,
    properties={"projector.enabled=false","holdbook.token=integration-only-no-real-credential"})
class LedgerTest {
    @Autowired Ledger ledger;
    @Autowired Projector projector;
    @Autowired TransactionTemplate tx;
    @Autowired JdbcTemplate sql;
    @LocalServerPort int port;

    UUID account(long amount) { var id=randomUUID(); ledger.open(id,amount); return id; }
    String cmd(UUID a, UUID key, Ledger.Action op, UUID h, long cents) {
        return ledger.execute(a,key,new Ledger.Command(op,h,cents));
    }
    void check(UUID id,long free,long held,long settled,long n) {
        var row=ledger.snapshot(id);
        assertEquals(free,row.get("available"));
        assertEquals(held,row.get("reserved"));
        assertEquals(settled,row.get("settled"));
        assertEquals(n,row.get("events"));
        assertEquals(true,row.get("balanced"));
    }
    @Test void concurrentReplaysAndInsufficientFunds() throws Exception {
        var id=account(6000);
        var keys=new ArrayList<UUID>();
        for (int i=0;i<100;i++) keys.add(randomUUID());
        var jobs=new ArrayList<UUID>();
        for(int i=0;i<10;i++) jobs.addAll(keys);
        Collections.shuffle(jobs,new Random(42));
        Map<UUID,String> outcomes=new HashMap<>();
        try(var pool=Executors.newFixedThreadPool(32)) {
            var futures=jobs.stream().map(k->pool.submit(()->cmd(id,k,HOLD,k,100))).toList();
            for(int i=0;i<futures.size();i++) {
                var result=futures.get(i).get(60,TimeUnit.SECONDS);
                var prior=outcomes.putIfAbsent(jobs.get(i),result);
                if(prior!=null) assertEquals(prior,result);
            }
        }
        assertEquals(60,Collections.frequency(outcomes.values(),"OK"));
        assertEquals(40,Collections.frequency(outcomes.values(),"INSUFFICIENT"));
        assertEquals(100,sql.queryForObject("SELECT count(*) FROM receipts WHERE account_id=?",Long.class,id));
        check(id,0,6000,0,60);
        System.out.println("32 workers | 1000 submissions | 100 keys | 60 held | 40 refused | 900 replays");
    }
    @Test void competingCaptureAndRelease() throws Exception {
        var a=account(1000); var h=randomUUID();
        cmd(a,randomUUID(),HOLD,h,1000);
        try(var pool=Executors.newFixedThreadPool(2)) {
            var first=pool.submit(()->cmd(a,randomUUID(),CAPTURE,h,800));
            var second=pool.submit(()->cmd(a,randomUUID(),RELEASE,h,800));
            assertEquals(Set.of("OK","EXCEEDS_HOLD"),Set.of(first.get(),second.get()));
        }
        assertEquals(200L,ledger.snapshot(a).get("reserved"));
        assertEquals(true,ledger.snapshot(a).get("balanced"));
    }
    @Test void interruptedTransactionLeavesNothing() {
        var a=account(1000); var k=randomUUID();
        tx.executeWithoutResult(s->{cmd(a,k,HOLD,k,200); s.setRollbackOnly();});
        check(a,1000,0,0,0);
        assertEquals(0,sql.queryForObject("SELECT count(*) FROM receipts WHERE account_id=?",Long.class,a));
        assertEquals("OK",cmd(a,k,HOLD,k,200));
        check(a,800,200,0,1);
    }
    @Test void partialSettlementAndProjectionRedelivery() {
        var a=account(1000); var h=randomUUID();
        cmd(a,randomUUID(),HOLD,h,600);
        cmd(a,randomUUID(),CAPTURE,h,400);
        cmd(a,randomUUID(),RELEASE,h,200);
        assertEquals("EXCEEDS_HOLD",cmd(a,randomUUID(),RELEASE,h,1));
        check(a,600,0,400,3);
        while(projector.drain()>0) {}
        assertEquals(true,ledger.snapshot(a).get("projected"));
        sql.update("UPDATE outbox SET delivered_at=NULL WHERE event_id IN (SELECT event_id FROM transfers WHERE account_id=?)",a);
        assertEquals(3,projector.drain());
        assertEquals(true,ledger.snapshot(a).get("projected"));
        assertEquals(0L,ledger.snapshot(a).get("pending"));
    }
    @Test void keyAndReferenceBoundaries() {
        var a=account(50); var b=account(80); var k=randomUUID();
        assertEquals("OK",cmd(a,k,HOLD,k,25));
        assertEquals("OK",cmd(b,k,HOLD,k,50));
        assertEquals("DUPLICATE_HOLD",cmd(a,randomUUID(),HOLD,k,25));
        assertEquals("UNKNOWN_HOLD",cmd(a,randomUUID(),RELEASE,randomUUID(),5));
        assertEquals(409,assertThrows(ResponseStatusException.class,()->cmd(a,k,HOLD,k,26)).getStatusCode().value());
        assertThrows(ResponseStatusException.class,()->cmd(a,randomUUID(),HOLD,randomUUID(),-1));
        check(a,25,25,0,1); check(b,30,50,0,1);
    }
    @Test void stickyDecline() {
        var a=account(100); var k=randomUUID(); var h=randomUUID();
        cmd(a,h,HOLD,h,100);
        assertEquals("INSUFFICIENT",cmd(a,k,HOLD,k,100));
        cmd(a,randomUUID(),RELEASE,h,100);
        assertEquals("INSUFFICIENT",cmd(a,k,HOLD,k,100));
        check(a,100,0,0,2);
    }
    @Test void httpContractAndLostAcknowledgment() throws Exception {
        var a=account(500); var k=randomUUID();
        var url=URI.create("http://127.0.0.1:"+port+"/v1/accounts/"+a+"/commands");
        String body="{\"action\":\"HOLD\",\"hold\":\""+k+"\",\"cents\":200}";
        var builder=HttpRequest.newBuilder(url).header("Content-Type","application/json")
                .header("Idempotency-Key",k.toString()).POST(BodyPublishers.ofString(body));
        try(var client=HttpClient.newHttpClient()) {
            var handler=HttpResponse.BodyHandlers.ofString();
            assertEquals(401,client.send(builder.build(),handler).statusCode());
            var request=builder.header("Authorization","Bearer integration-only-no-real-credential").build();
            var first=client.send(request,handler);
            assertEquals(200,first.statusCode());
            var retry=client.send(request,handler);
            assertEquals(200,retry.statusCode());
            assertEquals(1L,ledger.snapshot(a).get("events"));
            assertEquals(400,client.send(builder.POST(BodyPublishers.ofString(body.replace(":200}",":20.5}"))).build(),handler).statusCode());
        }
        check(a,300,200,0,1);
    }
}
