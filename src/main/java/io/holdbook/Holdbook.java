package io.holdbook;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Map;
import java.util.UUID;
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.dao.TransientDataAccessException;
import org.springframework.http.ResponseEntity;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.stereotype.Component;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.filter.OncePerRequestFilter;

@SpringBootApplication
@EnableScheduling
public class Holdbook {
    public static void main(String[] args) { SpringApplication.run(Holdbook.class, args); }
}

@Component
class Access extends OncePerRequestFilter {
    private final byte[] expected;
    Access(@Value("${holdbook.token}") String token) {
        if (token.isBlank() || token.length()<24) throw new IllegalArgumentException("Set LEDGER_TOKEN (24+ characters)");
        expected = ("Bearer "+token).getBytes(StandardCharsets.UTF_8);
    }
    protected void doFilterInternal(HttpServletRequest req,HttpServletResponse res,FilterChain chain)
            throws ServletException, IOException {
        String auth = req.getHeader("Authorization");
        if (!req.getRequestURI().equals("/actuator/health") &&
                (auth==null || !MessageDigest.isEqual(expected,auth.getBytes(StandardCharsets.UTF_8)))) {
            res.setStatus(401); return;
        }
        chain.doFilter(req,res);
    }
}

@RestController
@RequestMapping("/v1/accounts/{id}")
class Accounts {
    private final Ledger ledger;
    Accounts(Ledger ledger) { this.ledger=ledger; }
    record Opening(long cents) {}
    @PutMapping
    Map<String, Object> open(@PathVariable UUID id,@RequestBody Opening opening) {
        ledger.open(id,opening.cents());
        return Map.of("id",id,"opening",opening.cents());
    }
    @PostMapping("/commands")
    ResponseEntity<?> submit(@PathVariable UUID id,@RequestHeader("Idempotency-Key") UUID key,
                             @RequestBody Ledger.Command cmd) {
        String result=ledger.execute(id,key,cmd);
        return ResponseEntity.status(result.equals("OK")?200:422)
                .body(Map.of("request",key,"outcome",result,"hold",cmd.hold()));
    }
    @GetMapping
    Map<String,Object> status(@PathVariable UUID id) { return ledger.snapshot(id); }
    @ExceptionHandler(TransientDataAccessException.class)
    ResponseEntity<?> busy() {
        return ResponseEntity.status(503).header("Retry-After","1").body(Map.of("error","retry_same_key"));
    }
}
