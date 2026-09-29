/**
 * 015-add-checklist-standards.ts
 * Multi-standard audits: lets the app run more than one checklist "standard"
 * (EHS today; ISO 9001 now; ISO 45001 / 14001 later) side by side. A small
 * `checklist_types` registry is the extensibility point — adding a new standard
 * later is a data operation (insert a row + seed its checklist), not a code change.
 *
 * - `checklist_types`: code (EHS/ISO9001/…), display name, `family` ('EHS'|'ISO')
 *   which drives the status buttons + report style.
 * - `audit_categories.type` becomes the standard discriminator (existing EHS rows
 *   backfilled to 'EHS'; ISO categories get 'ISO9001', etc.). Its UNIQUE(code)
 *   becomes UNIQUE(code, type) so each standard can use its own natural clause codes.
 * - `audits.checklist_type` records which standard an audit used.
 * - `audit_responses.status` gains 'OFI' (Opportunity for Improvement) — the ISO
 *   finding class that isn't a failure.
 * - Per-package presets (`package_categories`) need NO change: a preset row points
 *   at a category, and a category already belongs to exactly one standard via `type`,
 *   so presets are inherently per-standard.
 *
 * DDL — run as postgres (node-pg app role has no DDL). On staging/prod apply via psql:
 *   psql -U postgres -d <db> -f 015-add-checklist-standards.sql   (or paste the SQL)
 * Then GRANT the new table to the app role:
 *   GRANT SELECT,INSERT,UPDATE,DELETE ON checklist_types TO protecther_app;
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    // 1) Registry of checklist standards
    await db.query(`
      CREATE TABLE IF NOT EXISTS checklist_types (
        code VARCHAR(20) PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        family VARCHAR(20) NOT NULL DEFAULT 'EHS',   -- 'EHS' | 'ISO' (drives buttons + report)
        display_order INTEGER DEFAULT 100,
        is_active BOOLEAN NOT NULL DEFAULT true
      )
    `);
    await db.query(`
      INSERT INTO checklist_types (code, name, family, display_order) VALUES
        ('EHS',     'EHS / Safety Audit',        'EHS', 10),
        ('ISO9001', 'ISO 9001:2015 (Quality)',   'ISO', 20)
      ON CONFLICT (code) DO NOTHING
    `);

    // 2) audits.checklist_type
    await db.query(`ALTER TABLE audits ADD COLUMN IF NOT EXISTS checklist_type VARCHAR(20) NOT NULL DEFAULT 'EHS'`);

    // 3) audit_categories.type = standard discriminator; backfill EHS + composite unique
    await db.query(`UPDATE audit_categories SET type = 'EHS' WHERE type IS NULL OR type = 'Compliance'`);
    await db.query(`ALTER TABLE audit_categories ALTER COLUMN type SET DEFAULT 'EHS'`);
    await db.query(`ALTER TABLE audit_categories ALTER COLUMN type SET NOT NULL`);
    await db.query(`ALTER TABLE audit_categories DROP CONSTRAINT IF EXISTS audit_categories_code_key`);
    await db.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_categories_code_type_key') THEN
          ALTER TABLE audit_categories ADD CONSTRAINT audit_categories_code_type_key UNIQUE (code, type);
        END IF;
      END $$;
    `);

    // 4) OFI status for Quality/ISO audits. NOTE: there are historically TWO check
    // constraints on audit_responses.status — the auto-named one AND an older
    // `chk_audit_responses_status`. Drop BOTH, then add a single OFI-enabled one.
    await db.query(`ALTER TABLE audit_responses DROP CONSTRAINT IF EXISTS audit_responses_status_check`);
    await db.query(`ALTER TABLE audit_responses DROP CONSTRAINT IF EXISTS chk_audit_responses_status`);
    await db.query(`ALTER TABLE audit_responses ADD CONSTRAINT audit_responses_status_check CHECK (status IN ('C','NC','NA','NV','RM','OFI'))`);

    logger.info('Migration 015 complete: checklist_types + audits.checklist_type + OFI status');
    process.exit(0);
  } catch (error) {
    logger.error('Migration 015 failed:', error);
    process.exit(1);
  }
}

migrate();
