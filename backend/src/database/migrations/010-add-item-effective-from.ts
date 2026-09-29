/**
 * 010-add-item-effective-from.ts
 * "New checkpoints in existing categories → new audits only."
 *
 * Adds audit_items.effective_from (DATE). An audit's checklist includes a master
 * item only if effective_from <= the audit's creation date, so a checkpoint added
 * later shows up in NEW audits only — it does NOT disrupt in-progress/older audits.
 *
 * Existing items are baselined to 2000-01-01 (they keep appearing everywhere);
 * items inserted after this migration default to CURRENT_DATE.
 *
 * Idempotent + non-destructive. Run (as postgres):
 *   DB_USER=postgres npx ts-node src/database/migrations/010-add-item-effective-from.ts
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    // Add with an OLD baseline default so every existing row gets 2000-01-01…
    await db.query(`ALTER TABLE audit_items ADD COLUMN IF NOT EXISTS effective_from DATE NOT NULL DEFAULT DATE '2000-01-01'`);
    // …then switch the default to today's date for all future inserts (new checkpoints).
    await db.query(`ALTER TABLE audit_items ALTER COLUMN effective_from SET DEFAULT CURRENT_DATE`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_audit_items_effective_from ON audit_items(effective_from)`);

    logger.info('Migration 010 complete: audit_items.effective_from (existing baselined, new defaults to today)');
    process.exit(0);
  } catch (error) {
    logger.error('Migration 010 failed:', error);
    process.exit(1);
  }
}

migrate();
