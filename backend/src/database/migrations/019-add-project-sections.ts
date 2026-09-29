/**
 * 019-add-project-sections.ts
 * Adds a "Section" grouping level between Project and Package (Project → Section →
 * Package). Real projects (e.g. Nagpur Metro) are one project made of several sections,
 * each with multiple packages (one per contractor) — previously the client had to create
 * a separate "project" per section, fragmenting one project into many.
 *
 * Sections are an OPTIONAL grouping layer: packages KEEP `project_id`, and gain a nullable
 * `section_id`. So every existing project→package scoped query keeps working unchanged;
 * sections just organize packages within a project. Named `project_sections` to avoid
 * confusion with the existing `audit_sections` (A/B/C sub-sections inside a checklist).
 *
 * DDL — run as postgres via psql; then GRANT to the app role:
 *   GRANT SELECT,INSERT,UPDATE,DELETE ON project_sections TO protecther_app;
 *   GRANT USAGE,SELECT,UPDATE ON SEQUENCE project_sections_id_seq TO protecther_app;
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS project_sections (
        id SERIAL PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        code VARCHAR(20) NOT NULL,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        display_order INTEGER DEFAULT 100,
        status VARCHAR(20) NOT NULL DEFAULT 'Active',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(project_id, code)
      )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_project_sections_project ON project_sections(project_id)`);
    await db.query(`ALTER TABLE packages ADD COLUMN IF NOT EXISTS section_id INTEGER REFERENCES project_sections(id) ON DELETE SET NULL`);

    logger.info('Migration 019 complete: project_sections created + packages.section_id added');
    process.exit(0);
  } catch (error) {
    logger.error('Migration 019 failed:', error);
    process.exit(1);
  }
}

migrate();
