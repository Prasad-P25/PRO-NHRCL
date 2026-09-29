-- deploy-019-021.sql — Sections v2 + audit periods, as ONE transaction.
-- Mirrors migrations 019-add-project-sections.ts, 020-sections-v2.ts, 021-audit-periods.ts.
-- Run as postgres:  psql -U postgres -d <db> -v ON_ERROR_STOP=1 -f deploy-019-021.sql
-- Idempotent (IF NOT EXISTS / IF EXISTS), so a re-run is harmless.
BEGIN;

-- 019: sections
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
);
CREATE INDEX IF NOT EXISTS idx_project_sections_project ON project_sections(project_id);
ALTER TABLE packages ADD COLUMN IF NOT EXISTS section_id INTEGER REFERENCES project_sections(id) ON DELETE SET NULL;

-- 020: contractor + standards per section, per-section package codes, section assignments
ALTER TABLE project_sections
  ADD COLUMN IF NOT EXISTS contractor_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS checklist_types TEXT[];
ALTER TABLE packages ADD COLUMN IF NOT EXISTS checklist_types TEXT[];
ALTER TABLE packages DROP CONSTRAINT IF EXISTS packages_project_id_code_key;
ALTER TABLE packages DROP CONSTRAINT IF EXISTS packages_project_code_unique;
CREATE UNIQUE INDEX IF NOT EXISTS ux_packages_section_code ON packages(section_id, code) WHERE section_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_packages_project_code ON packages(project_id, code) WHERE section_id IS NULL;
CREATE TABLE IF NOT EXISTS user_section_assignments (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  section_id INTEGER NOT NULL REFERENCES project_sections(id) ON DELETE CASCADE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, section_id)
);
CREATE INDEX IF NOT EXISTS idx_user_section_assignments_section ON user_section_assignments(section_id);

-- 021: audit periods + per-audit follow-ups
ALTER TABLE projects ADD COLUMN IF NOT EXISTS fy_start_month SMALLINT NOT NULL DEFAULT 4
  CHECK (fy_start_month BETWEEN 1 AND 12);
CREATE TABLE IF NOT EXISTS package_audit_frequencies (
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  checklist_type VARCHAR(20) NOT NULL,
  frequency VARCHAR(20) NOT NULL CHECK (frequency IN ('Quarterly', 'Half-yearly', 'Yearly')),
  PRIMARY KEY (package_id, checklist_type)
);
ALTER TABLE audits
  ADD COLUMN IF NOT EXISTS period_frequency VARCHAR(20) CHECK (period_frequency IN ('Quarterly', 'Half-yearly', 'Yearly')),
  ADD COLUMN IF NOT EXISTS period_index SMALLINT,
  ADD COLUMN IF NOT EXISTS period_year SMALLINT;
CREATE INDEX IF NOT EXISTS idx_audits_period ON audits(package_id, checklist_type, period_frequency, period_year, period_index);
-- follow-up rounds per audit (production had 0 rounds when this shipped, so no backfill;
-- if rounds exist the NOT NULL below fails and the whole transaction rolls back)
ALTER TABLE followup_rounds ADD COLUMN IF NOT EXISTS audit_id INTEGER REFERENCES audits(id) ON DELETE CASCADE;
ALTER TABLE followup_rounds ALTER COLUMN audit_id SET NOT NULL;
ALTER TABLE followup_rounds DROP CONSTRAINT IF EXISTS followup_rounds_package_id_round_no_key;
CREATE UNIQUE INDEX IF NOT EXISTS ux_followup_rounds_audit_round ON followup_rounds(audit_id, round_no);

-- least-privilege app role
GRANT SELECT, INSERT, UPDATE, DELETE ON project_sections, user_section_assignments, package_audit_frequencies TO protecther_app;
GRANT USAGE, SELECT, UPDATE ON SEQUENCE project_sections_id_seq TO protecther_app;

COMMIT;
