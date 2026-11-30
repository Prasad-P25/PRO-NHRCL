import { db } from './connection';
import { logger } from '../utils/logger';

const schema = `
-- Drop tables if exist (in reverse order of dependencies)
DROP TABLE IF EXISTS generated_reports CASCADE;
DROP TABLE IF EXISTS scheduled_reports CASCADE;
DROP TABLE IF EXISTS notifications CASCADE;
DROP TABLE IF EXISTS audit_logs CASCADE;
DROP TABLE IF EXISTS maturity_responses CASCADE;
DROP TABLE IF EXISTS maturity_assessments CASCADE;
DROP TABLE IF EXISTS kpi_entries CASCADE;
DROP TABLE IF EXISTS kpi_indicators CASCADE;
DROP TABLE IF EXISTS capa CASCADE;
DROP TABLE IF EXISTS audit_response_history CASCADE;
DROP TABLE IF EXISTS audit_attachments CASCADE;
DROP TABLE IF EXISTS audit_comments CASCADE;
DROP TABLE IF EXISTS audit_evidences CASCADE;
DROP TABLE IF EXISTS audit_responses CASCADE;
DROP TABLE IF EXISTS audit_category_selection CASCADE;
DROP TABLE IF EXISTS audits CASCADE;
DROP TABLE IF EXISTS audit_items CASCADE;
DROP TABLE IF EXISTS audit_sections CASCADE;
DROP TABLE IF EXISTS audit_categories CASCADE;
DROP TABLE IF EXISTS users CASCADE;
DROP TABLE IF EXISTS packages CASCADE;
DROP TABLE IF EXISTS user_project_assignments CASCADE;
DROP TABLE IF EXISTS projects CASCADE;
DROP TABLE IF EXISTS roles CASCADE;

-- Roles
CREATE TABLE IF NOT EXISTS roles (
    id SERIAL PRIMARY KEY,
    name VARCHAR(50) NOT NULL UNIQUE,
    permissions JSONB DEFAULT '{}',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Projects
CREATE TABLE IF NOT EXISTS projects (
    id SERIAL PRIMARY KEY,
    code VARCHAR(20) NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    client_name VARCHAR(255),
    location VARCHAR(255),
    start_date DATE,
    end_date DATE,
    status VARCHAR(20) DEFAULT 'Active',
    fy_start_month SMALLINT NOT NULL DEFAULT 4 CHECK (fy_start_month BETWEEN 1 AND 12), -- migration 021
    settings JSONB DEFAULT '{}',
    created_by INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Project Sections (optional grouping level between project and package; migration 019)
CREATE TABLE IF NOT EXISTS project_sections (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    code VARCHAR(20) NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    display_order INTEGER DEFAULT 100,
    status VARCHAR(20) NOT NULL DEFAULT 'Active',
    contractor_name VARCHAR(255),
    checklist_types TEXT[],
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(project_id, code)
);

-- Packages (sites within a project; optionally grouped under a project_section).
-- Codes are unique per section (or per project when unsectioned) — indexes below (migration 020).
CREATE TABLE IF NOT EXISTS packages (
    id SERIAL PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    section_id INTEGER REFERENCES project_sections(id) ON DELETE SET NULL,
    code VARCHAR(10) NOT NULL,
    name VARCHAR(100) NOT NULL,
    location VARCHAR(255),
    description TEXT,
    contractor_name VARCHAR(255),
    checklist_types TEXT[],
    status VARCHAR(20) DEFAULT 'Active',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_packages_section_code ON packages(section_id, code) WHERE section_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_packages_project_code ON packages(project_id, code) WHERE section_id IS NULL;

-- How often each package is audited against each standard (migration 021)
CREATE TABLE IF NOT EXISTS package_audit_frequencies (
    package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
    checklist_type VARCHAR(20) NOT NULL,
    frequency VARCHAR(20) NOT NULL CHECK (frequency IN ('Quarterly', 'Half-yearly', 'Yearly')),
    PRIMARY KEY (package_id, checklist_type)
);

-- Users
CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    name VARCHAR(100) NOT NULL,
    role_id INTEGER REFERENCES roles(id),
    package_id INTEGER REFERENCES packages(id),
    phone VARCHAR(20),
    is_active BOOLEAN DEFAULT true,
    last_login TIMESTAMP,
    reset_token VARCHAR(255),
    reset_token_expires TIMESTAMP,
    password_changed_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- User-Project assignments (many-to-many)
CREATE TABLE IF NOT EXISTS user_project_assignments (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    is_default BOOLEAN DEFAULT false,
    assigned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, project_id)
);

-- User-Section assignments (migration 020): a user assigned to a section gets ALL its packages
CREATE TABLE IF NOT EXISTS user_section_assignments (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    section_id INTEGER NOT NULL REFERENCES project_sections(id) ON DELETE CASCADE,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, section_id)
);

-- Audit Categories
CREATE TABLE IF NOT EXISTS audit_categories (
    id SERIAL PRIMARY KEY,
    code VARCHAR(10) NOT NULL UNIQUE,
    name VARCHAR(100) NOT NULL,
    full_title VARCHAR(255),
    description TEXT,
    type VARCHAR(50),
    applicable_standards TEXT,
    display_order INTEGER,
    is_active BOOLEAN DEFAULT true
);

-- Audit Sections
CREATE TABLE IF NOT EXISTS audit_sections (
    id SERIAL PRIMARY KEY,
    category_id INTEGER REFERENCES audit_categories(id),
    code VARCHAR(5) NOT NULL,
    name VARCHAR(255) NOT NULL,
    display_order INTEGER,
    UNIQUE(category_id, code)
);

-- Audit Items
CREATE TABLE IF NOT EXISTS audit_items (
    id SERIAL PRIMARY KEY,
    section_id INTEGER REFERENCES audit_sections(id),
    sr_no INTEGER NOT NULL,
    audit_point TEXT NOT NULL,
    standard_reference TEXT,
    evidence_required TEXT,
    priority VARCHAR(5) DEFAULT 'P1' CHECK (priority IN ('P1', 'P2', 'P3')),
    is_active BOOLEAN DEFAULT true,
    -- Per-audit ad-hoc checkpoints added by auditors (see migration 007).
    -- Plain integer refs (no inline FK): audit_items is created before the
    -- audits/users tables here, and audits use soft-delete.
    is_custom BOOLEAN NOT NULL DEFAULT false,
    created_in_audit_id INTEGER,
    created_by INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_items_master_srno
    ON audit_items (section_id, sr_no) WHERE is_custom = false;
CREATE UNIQUE INDEX IF NOT EXISTS uq_audit_items_custom_srno
    ON audit_items (created_in_audit_id, section_id, sr_no) WHERE is_custom = true;

-- Audits
CREATE TABLE IF NOT EXISTS audits (
    id SERIAL PRIMARY KEY,
    audit_number VARCHAR(50) NOT NULL UNIQUE,
    package_id INTEGER REFERENCES packages(id),
    audit_type VARCHAR(50),
    auditor_id INTEGER REFERENCES users(id),
    reviewer_id INTEGER REFERENCES users(id),
    contractor_rep VARCHAR(100),
    scheduled_date DATE,
    audit_date DATE,
    -- Period this audit covers (migration 021); NULL = one-off audit
    period_frequency VARCHAR(20) CHECK (period_frequency IN ('Quarterly', 'Half-yearly', 'Yearly')),
    period_index SMALLINT,
    period_year SMALLINT,
    status VARCHAR(20) DEFAULT 'Draft'
        CHECK (status IN ('Draft', 'In Progress', 'Pending Review', 'Approved', 'Rejected')),
    total_items INTEGER DEFAULT 0,
    compliant_count INTEGER DEFAULT 0,
    non_compliant_count INTEGER DEFAULT 0,
    na_count INTEGER DEFAULT 0,
    compliance_percentage DECIMAL(5,2),
    locked_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP,
    approved_at TIMESTAMP,
    approved_by INTEGER REFERENCES users(id)
);

-- Audit Category Selection
CREATE TABLE IF NOT EXISTS audit_category_selection (
    id SERIAL PRIMARY KEY,
    audit_id INTEGER REFERENCES audits(id) ON DELETE CASCADE,
    category_id INTEGER REFERENCES audit_categories(id),
    UNIQUE(audit_id, category_id)
);

-- Audit Responses
CREATE TABLE IF NOT EXISTS audit_responses (
    id SERIAL PRIMARY KEY,
    audit_id INTEGER REFERENCES audits(id) ON DELETE CASCADE,
    audit_item_id INTEGER REFERENCES audit_items(id),
    status VARCHAR(5) CHECK (status IN ('C', 'NC', 'NA', 'NV', 'RM')),
    observation TEXT,
    risk_rating VARCHAR(20),
    capa_required BOOLEAN DEFAULT false,
    remarks TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_by INTEGER REFERENCES users(id),
    UNIQUE(audit_id, audit_item_id)
);

-- Audit Evidences
CREATE TABLE IF NOT EXISTS audit_evidences (
    id SERIAL PRIMARY KEY,
    response_id INTEGER REFERENCES audit_responses(id) ON DELETE CASCADE,
    file_name VARCHAR(255) NOT NULL,
    file_path VARCHAR(500) NOT NULL,
    file_type VARCHAR(255),
    file_size INTEGER,
    uploaded_by INTEGER REFERENCES users(id),
    uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Audit Comments
CREATE TABLE IF NOT EXISTS audit_comments (
    id SERIAL PRIMARY KEY,
    audit_id INTEGER NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    comment TEXT NOT NULL,
    comment_type VARCHAR(20) DEFAULT 'general',
    is_internal BOOLEAN DEFAULT false,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Audit Attachments (audit-level, separate from response evidences)
CREATE TABLE IF NOT EXISTS audit_attachments (
    id SERIAL PRIMARY KEY,
    audit_id INTEGER NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
    file_name VARCHAR(255) NOT NULL,
    file_path VARCHAR(500) NOT NULL,
    file_type VARCHAR(255),
    file_size INTEGER,
    description TEXT,
    uploaded_by INTEGER REFERENCES users(id),
    uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_audit_comments_audit_id ON audit_comments(audit_id);
CREATE INDEX IF NOT EXISTS idx_audit_attachments_audit_id ON audit_attachments(audit_id);

-- Audit Response History (change tracking)
-- Time spent per auditor per audit (migration 022): saves <30 min apart = one session
CREATE TABLE IF NOT EXISTS audit_work_sessions (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    audit_id INTEGER NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
    started_at TIMESTAMP NOT NULL,
    ended_at TIMESTAMP NOT NULL,
    saves INTEGER NOT NULL DEFAULT 1,
    ip_address VARCHAR(64),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS audit_response_history (
    id SERIAL PRIMARY KEY,
    response_id INTEGER REFERENCES audit_responses(id) ON DELETE CASCADE,
    audit_id INTEGER REFERENCES audits(id) ON DELETE CASCADE,
    audit_item_id INTEGER,
    action VARCHAR(20) NOT NULL,
    old_status VARCHAR(5),
    new_status VARCHAR(5),
    old_observation TEXT,
    new_observation TEXT,
    old_risk_rating VARCHAR(20),
    new_risk_rating VARCHAR(20),
    old_capa_required BOOLEAN,
    new_capa_required BOOLEAN,
    old_remarks TEXT,
    new_remarks TEXT,
    changed_by INTEGER REFERENCES users(id),
    changed_by_name VARCHAR(100),
    changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    ip_address VARCHAR(50)
);

CREATE INDEX IF NOT EXISTS idx_response_history_response ON audit_response_history(response_id);
CREATE INDEX IF NOT EXISTS idx_response_history_audit ON audit_response_history(audit_id);
CREATE INDEX IF NOT EXISTS idx_response_history_changed_at ON audit_response_history(changed_at DESC);

-- CAPA
CREATE TABLE IF NOT EXISTS capa (
    id SERIAL PRIMARY KEY,
    capa_number VARCHAR(50) NOT NULL UNIQUE,
    response_id INTEGER REFERENCES audit_responses(id) ON DELETE SET NULL,
    finding_description TEXT NOT NULL,
    root_cause TEXT,
    corrective_action TEXT,
    preventive_action TEXT,
    responsible_person VARCHAR(100),
    responsible_dept VARCHAR(100),
    target_date DATE,
    status VARCHAR(20) DEFAULT 'Open'
        CHECK (status IN ('Open', 'In Progress', 'Closed')),
    closed_date DATE,
    verified_by INTEGER REFERENCES users(id),
    verification_remarks TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- KPI Indicators
CREATE TABLE IF NOT EXISTS kpi_indicators (
    id SERIAL PRIMARY KEY,
    type VARCHAR(20),
    category VARCHAR(100),
    name VARCHAR(100) NOT NULL,
    definition TEXT,
    formula TEXT,
    unit VARCHAR(20),
    benchmark_value DECIMAL(10,2),
    display_order INTEGER,
    UNIQUE(type, category, name)
);

-- KPI Entries
CREATE TABLE IF NOT EXISTS kpi_entries (
    id SERIAL PRIMARY KEY,
    package_id INTEGER REFERENCES packages(id),
    indicator_id INTEGER REFERENCES kpi_indicators(id),
    period_month INTEGER NOT NULL CHECK (period_month BETWEEN 1 AND 12),
    period_year INTEGER NOT NULL CHECK (period_year BETWEEN 2000 AND 2100),
    target_value DECIMAL(10,2),
    actual_value DECIMAL(10,2),
    man_hours_worked BIGINT,
    incidents_count INTEGER,
    remarks TEXT,
    entered_by INTEGER REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(package_id, indicator_id, period_month, period_year)
);

-- Maturity Assessments
CREATE TABLE IF NOT EXISTS maturity_assessments (
    id SERIAL PRIMARY KEY,
    package_id INTEGER REFERENCES packages(id),
    assessment_date DATE,
    assessor_id INTEGER REFERENCES users(id),
    overall_score DECIMAL(3,1),
    status VARCHAR(20)
        CHECK (status IN ('Draft', 'In Progress', 'Completed', 'Submitted')),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Maturity Responses
CREATE TABLE IF NOT EXISTS maturity_responses (
    id SERIAL PRIMARY KEY,
    assessment_id INTEGER REFERENCES maturity_assessments(id) ON DELETE CASCADE,
    dimension VARCHAR(100),
    question TEXT,
    score INTEGER CHECK (score >= 1 AND score <= 5),
    evidence TEXT,
    gap_identified TEXT,
    recommendations TEXT
);

-- Audit Logs
CREATE TABLE IF NOT EXISTS audit_logs (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id),
    action VARCHAR(50),
    entity_type VARCHAR(50),
    entity_id INTEGER,
    old_values JSONB,
    new_values JSONB,
    ip_address VARCHAR(50),
    user_agent TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Notifications
CREATE TABLE IF NOT EXISTS notifications (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    type VARCHAR(50) NOT NULL,
    title VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    from_user_id INTEGER REFERENCES users(id),
    entity_type VARCHAR(50),
    entity_id INTEGER,
    action_url VARCHAR(500),
    priority VARCHAR(20) DEFAULT 'normal',
    is_read BOOLEAN DEFAULT false,
    read_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Scheduled Reports
CREATE TABLE IF NOT EXISTS scheduled_reports (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    report_type VARCHAR(50) NOT NULL,
    format VARCHAR(20) NOT NULL DEFAULT 'pdf',
    filters JSONB DEFAULT '{}',
    schedule_type VARCHAR(20) NOT NULL,
    schedule_day INTEGER,
    schedule_time TIME DEFAULT '08:00:00',
    recipients JSONB NOT NULL DEFAULT '[]',
    is_active BOOLEAN DEFAULT true,
    last_run_at TIMESTAMP,
    next_run_at TIMESTAMP,
    created_by INTEGER REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Generated Reports (history)
CREATE TABLE IF NOT EXISTS generated_reports (
    id SERIAL PRIMARY KEY,
    scheduled_report_id INTEGER REFERENCES scheduled_reports(id) ON DELETE SET NULL,
    name VARCHAR(100) NOT NULL,
    report_type VARCHAR(50) NOT NULL,
    format VARCHAR(20) NOT NULL,
    filters JSONB DEFAULT '{}',
    file_path VARCHAR(500),
    file_size INTEGER,
    status VARCHAR(20) DEFAULT 'pending',
    error_message TEXT,
    generated_by INTEGER REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP
);

-- Foreign keys that could not be declared inline due to table creation order
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.table_constraints
        WHERE constraint_name = 'projects_created_by_fkey'
    ) THEN
        ALTER TABLE projects
            ADD CONSTRAINT projects_created_by_fkey
            FOREIGN KEY (created_by) REFERENCES users(id);
    END IF;
END $$;

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_projects_status ON projects(status);
CREATE INDEX IF NOT EXISTS idx_packages_project_id ON packages(project_id);
CREATE INDEX IF NOT EXISTS idx_users_package_id ON users(package_id);
CREATE INDEX IF NOT EXISTS idx_user_project_user ON user_project_assignments(user_id);
CREATE INDEX IF NOT EXISTS idx_user_project_project ON user_project_assignments(project_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_project_one_default
    ON user_project_assignments(user_id) WHERE is_default;
CREATE INDEX IF NOT EXISTS idx_audits_package_id ON audits(package_id);
CREATE INDEX IF NOT EXISTS idx_audits_status ON audits(status);
CREATE INDEX IF NOT EXISTS idx_audits_auditor_id ON audits(auditor_id);
CREATE INDEX IF NOT EXISTS idx_audit_responses_audit_id ON audit_responses(audit_id);
CREATE INDEX IF NOT EXISTS idx_audit_responses_item_id ON audit_responses(audit_item_id);
CREATE INDEX IF NOT EXISTS idx_audit_responses_status ON audit_responses(status);
CREATE INDEX IF NOT EXISTS idx_audit_evidences_response_id ON audit_evidences(response_id);
CREATE INDEX IF NOT EXISTS idx_capa_status ON capa(status);
CREATE INDEX IF NOT EXISTS idx_capa_response_id ON capa(response_id);
CREATE INDEX IF NOT EXISTS idx_capa_target_date ON capa(target_date) WHERE status != 'Closed';
CREATE INDEX IF NOT EXISTS idx_kpi_entries_package ON kpi_entries(package_id, period_year, period_month);
CREATE INDEX IF NOT EXISTS idx_kpi_entries_period ON kpi_entries(period_year, period_month);
CREATE INDEX IF NOT EXISTS idx_kpi_entries_indicator ON kpi_entries(indicator_id);
CREATE INDEX IF NOT EXISTS idx_maturity_assessments_package ON maturity_assessments(package_id);
CREATE INDEX IF NOT EXISTS idx_maturity_responses_assessment ON maturity_responses(assessment_id);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role_id);
CREATE INDEX IF NOT EXISTS idx_users_reset_token ON users(reset_token) WHERE reset_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scheduled_reports_next_run ON scheduled_reports(next_run_at) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_generated_reports_schedule ON generated_reports(scheduled_report_id);
`;

async function migrate() {
  try {
    // Guard: this script DROPs every table. Never let it run against a
    // production database unless explicitly forced.
    if (process.env.NODE_ENV === 'production' && process.env.FORCE_MIGRATE !== 'true') {
      logger.error(
        'Refusing to run destructive migrate in production. Set FORCE_MIGRATE=true to override (this will DROP ALL TABLES and DELETE ALL DATA).'
      );
      process.exit(1);
    }

    logger.info('Starting database migration...');

    await db.query(schema);

    logger.info('Database migration completed successfully!');
    process.exit(0);
  } catch (error) {
    logger.error('Migration failed:', error);
    process.exit(1);
  }
}

migrate();
