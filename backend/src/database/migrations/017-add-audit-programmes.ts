/**
 * 017-add-audit-programmes.ts
 * Audit programme / annual schedule (Phase 3). Lets Super Admin / PMC Head PLAN
 * audits ahead of time (which package, which standard, target date, lead auditor),
 * then start the real audit from the plan. The schedule page derives Planned /
 * Overdue / In Progress / Completed from planned_date + the linked audit's status.
 *
 * `status` stored values: 'Planned' | 'Completed' | 'Cancelled' (Overdue and
 * In Progress are DERIVED, not stored). `audit_id` links to the real audit once
 * started (set by createAudit when given a programmeId).
 *
 * DDL — run as postgres via psql; then GRANT to the app role:
 *   GRANT SELECT,INSERT,UPDATE,DELETE ON audit_programmes TO protecther_app;
 *   GRANT USAGE,SELECT,UPDATE ON SEQUENCE audit_programmes_id_seq TO protecther_app;
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS audit_programmes (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
        checklist_type VARCHAR(20) NOT NULL DEFAULT 'EHS',
        planned_date DATE NOT NULL,
        lead_auditor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        notes VARCHAR(500),
        status VARCHAR(20) NOT NULL DEFAULT 'Planned',
        audit_id INTEGER REFERENCES audits(id) ON DELETE SET NULL,
        created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_audit_programmes_project ON audit_programmes(project_id)`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_audit_programmes_planned ON audit_programmes(planned_date)`);

    logger.info('Migration 017 complete: audit_programmes created');
    process.exit(0);
  } catch (error) {
    logger.error('Migration 017 failed:', error);
    process.exit(1);
  }
}

migrate();
