import java.sql.*;
import java.nio.file.*;

// A test-only lock barrier in the private cluster created by jvm-drill.sh.
public class FaultGate {
    public static void main(String[] args) throws Exception {
        String url=System.getenv("DB_URL");
        if (!"jdbc:postgresql://127.0.0.1:55584/postgres".equals(url))
            throw new IllegalArgumentException("expected disposable cluster");
        Path dir=Path.of(System.getenv("STATE_DIR"));
        try (var conn=DriverManager.getConnection(url,"ledger",System.getenv("DB_PASSWORD"));
             var cmd=conn.createStatement()) {
            conn.setAutoCommit(false);
            cmd.execute("SET LOCAL statement_timeout='5s'");
            cmd.execute("LOCK TABLE block_journal IN SHARE MODE");
            Files.createFile(dir.resolve("locked"));
            for(int i=0;i<300;i++) {
                try(var rows=cmd.executeQuery("""
                    SELECT EXISTS(SELECT 1 FROM pg_stat_activity
                    WHERE wait_event_type='Lock' AND query LIKE 'INSERT INTO block_journal%'
                    AND pg_backend_pid()=ANY(pg_blocking_pids(pid)))""")) {
                    rows.next();
                    if(rows.getBoolean(1)) {
                        Files.createFile(dir.resolve("blocked"));
                        for(int j=0;j<200;j++) {
                            if(Files.exists(dir.resolve("release"))) {
                                conn.rollback();
                                return;
                            }
                            Thread.sleep(50);
                        }
                        break;
                    }
                }
                cmd.execute("SELECT pg_stat_clear_snapshot()");
                Thread.sleep(50);
            }
            throw new IllegalStateException("barrier timed out");
        }
    }
}
