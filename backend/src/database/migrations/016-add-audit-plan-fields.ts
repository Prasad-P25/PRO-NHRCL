/**
 * 016-add-audit-plan-fields.ts
 * ISO 19011 audit-plan fields on `audits` (Phase 2). Every management-system audit
 * should record its objective, criteria, and who/what was audited — these print in
 * the report header and drive the conclusion. All nullable so existing EHS audits
 * and callers are unaffected.
 *   - objective       : the audit's purpose
 *   - audit_criteria  : what it's audited against (e.g. "ISO 9001:2015") — auto-filled
 *                       from the checklist standard for ISO audits, editable
 *   - auditee         : the org / team / management representative audited
 *   - department      : the department / area / process in scope
 *
 * Pure additive ALTERs on an existing table (app role already has DML on audits) —
 * apply as postgres via psql:
 *   psql -U postgres -d <db> -c "ALTER TABLE audits ADD COLUMN IF NOT EXISTS objective TEXT; ..."
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    await db.query(`ALTER TABLE audits ADD COLUMN IF NOT EXISTS objective TEXT`);
    await db.query(`ALTER TABLE audits ADD COLUMN IF NOT EXISTS audit_criteria VARCHAR(255)`);
    await db.query(`ALTER TABLE audits ADD COLUMN IF NOT EXISTS auditee VARCHAR(255)`);
    await db.query(`ALTER TABLE audits ADD COLUMN IF NOT EXISTS department VARCHAR(255)`);

    logger.info('Migration 016 complete: audit-plan fields on audits');
    process.exit(0);
  } catch (error) {
    logger.error('Migration 016 failed:', error);
    process.exit(1);
  }
}

migrate();
