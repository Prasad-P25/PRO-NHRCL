/**
 * 020-sections-v2.ts
 * Sections v2 — a Section is a part of a project (a stretch of a road/metro, a tower of a
 * high-rise, a hall of a data centre, a platform of an oil field …) owned by ONE contractor, and
 * the same package codes repeat in every section (Package 1, 2, 3 …). So:
 *   - project_sections gains contractor_name and checklist_types
 *     (the standards the section's contract requires; NULL/empty = all standards).
 *   - packages gain checklist_types (per-package OVERRIDE of the section default; NULL = follow).
 *   - package codes become unique PER SECTION (or per project when a package has no section),
 *     replacing UNIQUE(project_id, code).
 *   - user_section_assignments: assign a user to a whole section. middleware/auth.ts unions the
 *     section's packages into req.user.packageIds live, so packages added later are covered.
 *
 * DDL — run as postgres via psql; then GRANT to the app role:
 *   GRANT SELECT,INSERT,UPDATE,DELETE ON user_section_assignments TO protecther_app;
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    await db.query(`
      ALTER TABLE project_sections
        ADD COLUMN IF NOT EXISTS contractor_name VARCHAR(255),
        ADD COLUMN IF NOT EXISTS checklist_types TEXT[]
    `);
    await db.query(`ALTER TABLE packages ADD COLUMN IF NOT EXISTS checklist_types TEXT[]`);

    // Package code uniqueness: per section (sectioned) / per project (unsectioned).
    // The old constraint exists under either name depending on how the DB was built.
    await db.query(`ALTER TABLE packages DROP CONSTRAINT IF EXISTS packages_project_id_code_key`);
    await db.query(`ALTER TABLE packages DROP CONSTRAINT IF EXISTS packages_project_code_unique`);
    await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS ux_packages_section_code ON packages(section_id, code) WHERE section_id IS NOT NULL`);
    await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS ux_packages_project_code ON packages(project_id, code) WHERE section_id IS NULL`);

    await db.query(`
      CREATE TABLE IF NOT EXISTS user_section_assignments (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        section_id INTEGER NOT NULL REFERENCES project_sections(id) ON DELETE CASCADE,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, section_id)
      )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_user_section_assignments_section ON user_section_assignments(section_id)`);

    logger.info('Migration 020 complete: sections v2 (contractor/km/standards, per-section package codes, section assignments)');
    process.exit(0);
  } catch (error) {
    logger.error('Migration 020 failed:', error);
    process.exit(1);
  }
}

migrate();
