/**
 * 018-widen-file-type.ts
 * Bug fix: uploading an Office document (Word/Excel/PowerPoint) as evidence or an
 * attachment 500'd with "value too long for type character varying(50)" — the
 * `file_type` columns stored the MIME type in VARCHAR(50), but Office MIME types are
 * 65-73 chars (e.g. application/vnd.openxmlformats-officedocument.wordprocessingml.
 * document = 68). Widen to VARCHAR(255) on all three upload tables. Non-destructive.
 *
 * Applied to prod 2026-09-17 via psql. Base schema (migrate.ts + migration 008) also
 * updated to 255 so fresh databases don't reintroduce the bug. Run as postgres:
 *   psql -U postgres -d <db> -c "ALTER TABLE audit_evidences ALTER COLUMN file_type TYPE VARCHAR(255); ..."
 */
import { db } from '../connection';
import { logger } from '../../utils/logger';

async function migrate() {
  try {
    await db.query(`ALTER TABLE audit_evidences   ALTER COLUMN file_type TYPE VARCHAR(255)`);
    await db.query(`ALTER TABLE capa_evidences    ALTER COLUMN file_type TYPE VARCHAR(255)`);
    await db.query(`ALTER TABLE audit_attachments ALTER COLUMN file_type TYPE VARCHAR(255)`);
    logger.info('Migration 018 complete: file_type widened to VARCHAR(255) on evidence/attachment tables');
    process.exit(0);
  } catch (error) {
    logger.error('Migration 018 failed:', error);
    process.exit(1);
  }
}

migrate();
