/**
 * 009-add-followup-audits.ts
 * Follow-up Audits (Phase 2).
 *
 * After Phase 1 (client uploads fixes), the auditor runs up to TWO follow-up
 * rounds to verify the still-open NC points on site and close them. A follow-up
 * re-checks ONLY the open NCs (not the whole checklist).
 *
 * Adds:
 *  - followup_rounds:  one row per round per package (round_no 1..2 enforced),
 *  - capa_followups:   the auditor's outcome for each NC within a round
 *                      (Closed / Partial / Still Open) + observation,
 *  - capa_evidences.kind + capa_followup_id: separate the auditor's follow-up
 *    verification photos from the client's Phase-1 "fix" photos.
 *
 * Closing a correction (outcome='Closed') sets capa.status='Closed'. Partial /
 * Still Open leave it open so it carries into the next round.
 *
 * Idempotent (IF NOT EXISTS) and non-destructive — safe on prod.
 *
 * Run (as postgres):  DB_USER=postgres npx ts-node src/database/migrations/009-add-followup-audits.ts
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    // 1. Follow-up round header (package-scoped; max 2 rounds).
    await db.query(`
      CREATE TABLE IF NOT EXISTS followup_rounds (
        id SERIAL PRIMARY KEY,
        package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
        round_no INTEGER NOT NULL CHECK (round_no BETWEEN 1 AND 2),
        conducted_date DATE,
        conducted_by INTEGER REFERENCES users(id),
        status VARCHAR(20) NOT NULL DEFAULT 'In Progress'
          CHECK (status IN ('In Progress', 'Completed')),
        notes TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (package_id, round_no)
      )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_followup_rounds_package ON followup_rounds(package_id)`);

    // 2. Per-NC outcome within a round.
    await db.query(`
      CREATE TABLE IF NOT EXISTS capa_followups (
        id SERIAL PRIMARY KEY,
        followup_round_id INTEGER NOT NULL REFERENCES followup_rounds(id) ON DELETE CASCADE,
        capa_id INTEGER NOT NULL REFERENCES capa(id) ON DELETE CASCADE,
        outcome VARCHAR(20) NOT NULL
          CHECK (outcome IN ('Closed', 'Partial', 'Still Open')),
        observation TEXT,
        verified_by INTEGER REFERENCES users(id),
        verified_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (followup_round_id, capa_id)
      )
    `);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_capa_followups_round ON capa_followups(followup_round_id)`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_capa_followups_capa ON capa_followups(capa_id)`);

    // 3. Distinguish the auditor's follow-up verification photos from the
    //    client's Phase-1 fix photos (existing rows backfilled to 'client_fix').
    await db.query(`ALTER TABLE capa_evidences ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'client_fix'`);
    await db.query(`ALTER TABLE capa_evidences ADD COLUMN IF NOT EXISTS capa_followup_id INTEGER REFERENCES capa_followups(id) ON DELETE SET NULL`);
    await db.query(`CREATE INDEX IF NOT EXISTS idx_capa_evidences_followup ON capa_evidences(capa_followup_id)`);

    // 4. Grant the least-privilege app role DML on the new tables + sequences.
    await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON followup_rounds, capa_followups TO protecther_app`);
    await db.query(`GRANT USAGE, SELECT ON SEQUENCE followup_rounds_id_seq, capa_followups_id_seq TO protecther_app`);

    logger.info('Migration 009 complete: followup_rounds + capa_followups + capa_evidences.kind');
    process.exit(0);
  } catch (error) {
    logger.error('Migration 009 failed:', error);
    process.exit(1);
  }
}

migrate();
