-- 022-audit-work-sessions.sql — time spent per auditor per audit.
-- A "work session" = consecutive saves by one user on one audit with gaps under 30 minutes.
-- Backfilled from audit_response_history (whose auto-save rows were mostly no-change
-- heartbeats — 1.32M of 1.33M rows on prod), then kept current by saveAuditResponses.
-- Run as postgres:  psql -U postgres -d <db> -v ON_ERROR_STOP=1 -f 022-audit-work-sessions.sql
-- Idempotent: the backfill only runs while the table is empty.
BEGIN;

CREATE TABLE IF NOT EXISTS audit_work_sessions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  audit_id INTEGER NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
  started_at TIMESTAMP NOT NULL,
  ended_at TIMESTAMP NOT NULL,
  saves INTEGER NOT NULL DEFAULT 1,
  ip_address VARCHAR(64),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_work_sessions_user_audit ON audit_work_sessions(user_id, audit_id, ended_at DESC);
CREATE INDEX IF NOT EXISTS idx_work_sessions_started ON audit_work_sessions(started_at);

-- Backfill from the full history (heartbeats included), only when empty.
INSERT INTO audit_work_sessions (user_id, audit_id, started_at, ended_at, saves, ip_address)
SELECT changed_by, audit_id, min(changed_at), max(changed_at), count(*), min(ip_address)
FROM (
  SELECT changed_by, audit_id, changed_at, ip_address,
         sum(CASE WHEN prev IS NULL OR changed_at - prev > interval '30 minutes' THEN 1 ELSE 0 END)
           OVER (PARTITION BY changed_by, audit_id ORDER BY changed_at) AS sess
  FROM (
    SELECT changed_by, audit_id, changed_at, ip_address,
           lag(changed_at) OVER (PARTITION BY changed_by, audit_id ORDER BY changed_at) AS prev
    FROM audit_response_history
    WHERE changed_by IS NOT NULL
  ) t
) s
WHERE NOT EXISTS (SELECT 1 FROM audit_work_sessions)
GROUP BY changed_by, audit_id, sess;

GRANT SELECT, INSERT, UPDATE, DELETE ON audit_work_sessions TO protecther_app;
GRANT USAGE, SELECT, UPDATE ON SEQUENCE audit_work_sessions_id_seq TO protecther_app;

COMMIT;
