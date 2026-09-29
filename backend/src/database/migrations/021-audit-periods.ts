/**
 * 021-audit-periods.ts
 * Repeat audits by PERIOD on ONE package. A package is audited again every quarter /
 * half-year / year; previously the client had to create a new package per round
 * (e.g. C3-S1 + C3-S1-Q2) because follow-ups were keyed to the package.
 *   - projects.fy_start_month: the month the client's year starts (4 = Apr–Mar, 1 = Jan–Dec).
 *   - package_audit_frequencies: per package, per standard (EHS / ISO9001 …) frequency.
 *   - audits.period_frequency / period_index / period_year: the period an audit covers
 *     (NULL = one-off audit). Label is derived (see utils/periods.ts).
 *   - followup_rounds.audit_id: follow-up rounds (max 2) are now per AUDIT, not per package,
 *     so a new quarter never mixes with the previous one. Prod had 0 rounds → no backfill.
 *
 * DDL — run as postgres via psql; then GRANT to the app role:
 *   GRANT SELECT,INSERT,UPDATE,DELETE ON package_audit_frequencies TO protecther_app;
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    await db.query(`ALTER TABLE projects ADD COLUMN IF NOT EXISTS fy_start_month SMALLINT NOT NULL DEFAULT 4
                    CHECK (fy_start_month BETWEEN 1 AND 12)`);
    await db.query(`
      CREATE TABLE IF NOT EXISTS package_audit_frequencies (
        package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
        checklist_type VARCHAR(20) NOT NULL,
        frequency VARCHAR(20) NOT NULL CHECK (frequency IN ('Quarterly', 'Half-yearly', 'Yearly')),
        PRIMARY KEY (package_id, checklist_type)
      )
    `);
    await db.query(`
      ALTER TABLE audits
        ADD COLUMN IF NOT EXISTS period_frequency VARCHAR(20)
          CHECK (period_frequency IN ('Quarterly', 'Half-yearly', 'Yearly')),
        ADD COLUMN IF NOT EXISTS period_index SMALLINT,
        ADD COLUMN IF NOT EXISTS period_year SMALLINT
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_audits_period ON audits(package_id, checklist_type, period_frequency, period_year, period_index)`);

    // Follow-up rounds per audit (max 2 per audit).
    await db.query(`ALTER TABLE followup_rounds ADD COLUMN IF NOT EXISTS audit_id INTEGER REFERENCES audits(id) ON DELETE CASCADE`);
    await db.query(`ALTER TABLE followup_rounds ALTER COLUMN audit_id SET NOT NULL`);
    await db.query(`ALTER TABLE followup_rounds DROP CONSTRAINT IF EXISTS followup_rounds_package_id_round_no_key`);
    await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS ux_followup_rounds_audit_round ON followup_rounds(audit_id, round_no)`);

    logger.info('Migration 021 complete: audit periods + per-audit follow-ups');
    process.exit(0);
  } catch (error) {
    logger.error('Migration 021 failed:', error);
    process.exit(1);
  }
}

migrate();
