/**
 * 011-add-user-package-assignments.ts
 * "Assign multiple (specific) packages to one auditor."
 *
 * Until now a user held a SINGLE users.package_id: one package, or NULL = all
 * packages in their project. This adds a proper many-to-many join table so an
 * auditor can be scoped to an arbitrary SUBSET of packages (e.g. 2 of 10).
 *
 * Access rule going forward (see middleware/auth.ts + the *Access helpers):
 *   - 0 rows here (and NULL package_id) → full access to all packages in project
 *   - 1+ rows → the user sees / can touch ONLY those packages
 *
 * The legacy users.package_id column is kept as the "primary" package (for
 * display + single-package Client endpoints); auth.ts unions it into the scope
 * set, so scoping is correct whether the data lives in the column, the table, or
 * both. This migration BACKFILLS every existing single-package user into the
 * table so nothing changes for them.
 *
 * Idempotent + non-destructive. Run (as postgres):
 *   DB_USER=postgres npx ts-node src/database/migrations/011-add-user-package-assignments.ts
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    await db.query(`
      CREATE TABLE IF NOT EXISTS user_package_assignments (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (user_id, package_id)
      )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_upa_user ON user_package_assignments(user_id)`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_upa_package ON user_package_assignments(package_id)`);

    // Backfill: every user who currently has a single package_id gets a row, so
    // their scope is unchanged (exactly one package) after this migration.
    const res = await db.query(`
      INSERT INTO user_package_assignments (user_id, package_id)
      SELECT id, package_id FROM users WHERE package_id IS NOT NULL
      ON CONFLICT (user_id, package_id) DO NOTHING
    `);

    logger.info(`Migration 011 complete: user_package_assignments created; backfilled ${res.rowCount} existing single-package user(s)`);
    process.exit(0);
  } catch (error) {
    logger.error('Migration 011 failed:', error);
    process.exit(1);
  }
}

migrate();
