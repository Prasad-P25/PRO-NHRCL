/**
 * 014-add-removed-sections.ts
 * "Remove sub-section" feature. Lets an auditor exclude a WHOLE sub-section (A, B,
 * C…) from an audit in one click — every item in it is set to the existing `RM`
 * (Removed / excluded from reports) status — and Restore it later so each item
 * comes back to EXACTLY the status it had before removal (Option A).
 *
 * To make Restore survive a page reload we durably snapshot each item's prior
 * status here. `prior_statuses` is a JSONB map { "<audit_item_id>": "C"|"NC"|
 * "NA"|"NV"|null }, where null = the item was blank (unanswered) at removal time
 * and should return to blank on restore. A row existing = that sub-section is
 * currently removed for that audit (drives the Restore button + greyed header).
 *
 * Idempotent + non-destructive. Run (as postgres):
 *   DB_USER=postgres npx ts-node src/database/migrations/014-add-removed-sections.ts
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS audit_removed_sections (
        id SERIAL PRIMARY KEY,
        audit_id INTEGER NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
        section_id INTEGER NOT NULL REFERENCES audit_sections(id) ON DELETE CASCADE,
        prior_statuses JSONB NOT NULL DEFAULT '{}'::jsonb,
        removed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
        removed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(audit_id, section_id)
      )
    `);
    await db.query(
      `CREATE INDEX IF NOT EXISTS idx_removed_sections_audit ON audit_removed_sections(audit_id)`
    );

    logger.info('Migration 014 complete: audit_removed_sections created (Remove sub-section)');
    process.exit(0);
  } catch (error) {
    logger.error('Migration 014 failed:', error);
    process.exit(1);
  }
}

migrate();
