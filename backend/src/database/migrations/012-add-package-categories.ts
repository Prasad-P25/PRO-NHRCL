/**
 * 012-add-package-categories.ts
 * "Per-package preset checklist (category-level)."
 *
 * Lets an admin curate, per package, WHICH of the ~28 audit categories apply — so
 * an auditor creating an audit for that package gets the right checklist as a
 * smart default (a 'Full' audit = the package's preset categories, not all 28),
 * instead of hand-picking every time. Discipline-specific packages (Elevators,
 * HVAC, Façade, …) each get only their relevant categories.
 *
 * Design: purely additive + opt-in. A package with NO rows here has "no template"
 * and behaves exactly as before (Full = all categories). Rows present = that
 * package's preset checklist. The auditor can still add/remove per audit (the
 * template is a default, not a hard lock — enforced in the UI).
 *
 * Idempotent + non-destructive. Run (as postgres):
 *   DB_USER=postgres npx ts-node src/database/migrations/012-add-package-categories.ts
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS package_categories (
        id SERIAL PRIMARY KEY,
        package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
        category_id INTEGER NOT NULL REFERENCES audit_categories(id) ON DELETE CASCADE,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (package_id, category_id)
      )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_pkgcat_package ON package_categories(package_id)`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_pkgcat_category ON package_categories(category_id)`);

    logger.info('Migration 012 complete: package_categories created (per-package preset checklist)');
    process.exit(0);
  } catch (error) {
    logger.error('Migration 012 failed:', error);
    process.exit(1);
  }
}

migrate();
