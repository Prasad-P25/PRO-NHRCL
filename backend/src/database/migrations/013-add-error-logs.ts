/**
 * 013-add-error-logs.ts
 * Built-in error recorder. A central table that auto-captures unexpected errors —
 * backend 500s (via the global errorHandler) AND frontend crashes (ErrorBoundary /
 * window error handlers POST them) — so a Super Admin can review them in-app
 * ("Error Log") instead of SSHing to read log files. No external service; nothing
 * leaves the box.
 *
 * `source` = 'backend' | 'frontend'. `url` = request path (backend) or page URL
 * (frontend). Only genuine failures are recorded (backend: status >= 500; expected
 * 4xx auth/validation errors are NOT logged).
 *
 * Idempotent + non-destructive. Run (as postgres):
 *   DB_USER=postgres npx ts-node src/database/migrations/013-add-error-logs.ts
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS error_logs (
        id SERIAL PRIMARY KEY,
        source VARCHAR(20) NOT NULL,
        message TEXT,
        stack TEXT,
        status_code INTEGER,
        method VARCHAR(10),
        url TEXT,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        user_name VARCHAR(255),
        ip_address VARCHAR(50),
        user_agent TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_error_logs_created ON error_logs(created_at DESC)`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_error_logs_source ON error_logs(source)`);

    logger.info('Migration 013 complete: error_logs created (built-in error recorder)');
    process.exit(0);
  } catch (error) {
    logger.error('Migration 013 failed:', error);
    process.exit(1);
  }
}

migrate();
