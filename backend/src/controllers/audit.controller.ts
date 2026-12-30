import { Request, Response, NextFunction } from 'express';
import { validationResult } from 'express-validator';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../database/connection';
import { AppError } from '../middleware/errorHandler';
import { AuthRequest } from '../middleware/auth';
import { createNotification, getPackageManagers, getUsersByRole } from './notification.controller';
import { logger } from '../utils/logger';
import { assertChecklistTypeAllowed } from '../utils/checklistTypes';
import { parsePeriod, periodLabel, type Period } from '../utils/periods';
import {
  Document,
  Packer,
  Paragraph,
  Table,
  TableRow,
  TableCell,
  TextRun,
  ImageRun,
  WidthType,
  AlignmentType,
  HeadingLevel,
  BorderStyle,
  VerticalAlign,
  Header,
  Footer,
  PageNumber,
  NumberFormat,
  ShadingType,
  TableBorders,
  convertInchesToTwip,
  convertMillimetersToTwip,
  PageOrientation,
} from 'docx';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import ExcelJS from 'exceljs';

// Logo paths (place logos in backend/src/assets/logos/)
const ASSETS_PATH = path.join(__dirname, '..', 'assets', 'logos');
const PROTECTHER_LOGO = path.join(ASSETS_PATH, 'protecther-logo.png');

// ---------------------------------------------------------------------------
// Sequential number generation (shared with capa.controller.ts).
//
// Numbers are computed from the MAX existing sequence for the prefix instead
// of COUNT(*), so deletions never cause duplicates. Concurrent inserts are
// handled by retrying the whole operation (including number generation) when
// the unique constraint on the number column is violated (PostgreSQL error
// code 23505). When used with a transaction the retry must wrap the whole
// transaction (an aborted Postgres transaction cannot be resumed).
// ---------------------------------------------------------------------------

const UNIQUE_VIOLATION = '23505';
const MAX_NUMBER_ATTEMPTS = 3;

// Minimal interface satisfied by both the db wrapper and a pg PoolClient,
// so generators can run inside or outside a transaction.
export interface Queryable {
  query: (text: string, params?: any[]) => Promise<any>;
}

export const isUniqueViolation = (error: any): boolean =>
  !!error && error.code === UNIQUE_VIOLATION;

export const withUniqueRetry = async <T>(operation: () => Promise<T>): Promise<T> => {
  let lastError: any;
  for (let attempt = 1; attempt <= MAX_NUMBER_ATTEMPTS; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
      lastError = error;
    }
  }
  throw lastError;
};

/**
 * Next audit number: AUD-{PACKAGE_CODE}-{YEAR}-{NNN}, or AUD-{SECTION}-{PACKAGE}-{YEAR}-{NNN}
 * for a package inside a section (package codes repeat across sections — migration 020).
 * Sequence is per prefix per year, parsed from the numeric suffix
 * (the digits after the last hyphen) of existing audit numbers.
 */
/**
 * Package label for reports: "CODE - Name", prefixed with the section and suffixed with the
 * contractor when the package is in a section (package codes repeat across sections —
 * migration 020). Unsectioned packages print exactly as before.
 */
const pkgLabel = (a: any): string => {
  const base = `${a.package_code} - ${a.package_name}`;
  const period = auditPeriodLabel(a);
  const withPeriod = (s: string) => (period ? `${s} · ${period}` : s);
  if (!a.section_code) return withPeriod(base);
  return withPeriod(`${a.section_code} / ${base}${a.contractor_display ? ` (${a.contractor_display})` : ''}`);
};

/** "Q2 FY 2026-27" for an audit row (needs period_* + fy_start_month), or null for a one-off audit. */
export const auditPeriodLabel = (a: any): string | null =>
  a && a.period_frequency
    ? periodLabel({ frequency: a.period_frequency, index: a.period_index, year: a.period_year }, a.fy_start_month ?? 4)
    : null;

/**
 * Record time spent on an audit (audit_work_sessions, migration 022): a save within 30 min
 * of the user's last save on the same audit extends that session; otherwise a new one starts.
 * Best-effort: a failure is logged and never affects the save.
 */
export const touchWorkSession = async (userId: number, auditId: string | number, ip: string | null) => {
  try {
    const upd = await db.query(
      `UPDATE audit_work_sessions SET ended_at = CURRENT_TIMESTAMP, saves = saves + 1
       WHERE id = (SELECT id FROM audit_work_sessions
                   WHERE user_id = $1 AND audit_id = $2 AND ended_at > CURRENT_TIMESTAMP - interval '30 minutes'
                   ORDER BY ended_at DESC LIMIT 1)
       RETURNING id`,
      [userId, auditId]
    );
    if (upd.rows.length === 0) {
      await db.query(
        `INSERT INTO audit_work_sessions (user_id, audit_id, started_at, ended_at, saves, ip_address)
         VALUES ($1, $2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 1, $3)`,
        [userId, auditId, ip]
      );
    }
  } catch (e) {
    logger.warn(`touchWorkSession failed for audit ${auditId}: ${(e as Error).message}`);
  }
};

export const generateAuditNumber = async (client: Queryable, packageCode: string, sectionCode?: string | null): Promise<string> => {
  const year = new Date().getFullYear();
  const prefix = sectionCode ? `AUD-${sectionCode}-${packageCode}-${year}-` : `AUD-${packageCode}-${year}-`;
  const result = await client.query(
    `SELECT COALESCE(MAX(CAST(SUBSTRING(audit_number FROM '[0-9]+$') AS INTEGER)), 0) AS max_seq
     FROM audits
     WHERE audit_number LIKE $1`,
    [`${prefix}%`]
  );
  const next = parseInt(result.rows[0].max_seq, 10) + 1;
  return `${prefix}${String(next).padStart(3, '0')}`;
};

/**
 * Next CAPA number: CAPA-{YEAR}-{NNNN} (unified 4-digit format).
 * The numeric suffix is parsed after the last hyphen, so legacy 3-digit
 * numbers (CAPA-2025-007) and 4-digit numbers (CAPA-2025-0007) both count
 * toward the max. `offset` lets callers reserve several consecutive numbers
 * when batch-inserting within a single transaction.
 */
export const generateCapaNumber = async (client: Queryable, offset = 0): Promise<string> => {
  const year = new Date().getFullYear();
  const prefix = `CAPA-${year}-`;
  const result = await client.query(
    `SELECT COALESCE(MAX(CAST(SUBSTRING(capa_number FROM '[0-9]+$') AS INTEGER)), 0) AS max_seq
     FROM capa
     WHERE capa_number LIKE $1`,
    [`${prefix}%`]
  );
  const next = parseInt(result.rows[0].max_seq, 10) + 1 + offset;
  return `${prefix}${String(next).padStart(4, '0')}`;
};

// ---------------------------------------------------------------------------
// Project access guards (IDOR protection)
// ---------------------------------------------------------------------------

/**
 * Verify the audit exists and belongs to the caller's project.
 * Super Admin may access audits in any project.
 * Throws 404 if the audit does not exist, 403 if it belongs to another project.
 */
const assertAuditAccess = async (auditId: string | number, req: AuthRequest) => {
  const result = await db.query(
    `SELECT a.id, a.status, a.locked_at, a.package_id, p.project_id
     FROM audits a
     JOIN packages p ON a.package_id = p.id
     WHERE a.id = $1`,
    [auditId]
  );
  if (result.rows.length === 0) {
    throw new AppError('Audit not found', 404);
  }
  if (req.user!.roleName !== 'Super Admin' && result.rows[0].project_id !== req.projectId) {
    throw new AppError('Access denied to this audit', 403);
  }
  // A package-scoped user (auditor/client) may only touch audits for a package in
  // their assigned set. Full/multi-package auditors have an empty set and stay
  // project-scoped. See migration 011.
  const scopeIds = req.user!.packageIds || [];
  if (
    req.user!.roleName !== 'Super Admin' && req.user!.roleName !== 'PMC Head' &&
    scopeIds.length > 0 && !scopeIds.includes(result.rows[0].package_id)
  ) {
    throw new AppError('Access denied — this audit is for a different package', 403);
  }
  return result.rows[0];
};

/**
 * Verify the audit response exists and its audit belongs to the caller's project.
 * Throws 404 if the response does not exist, 403 if it belongs to another project.
 */
const assertResponseAccess = async (responseId: string | number, req: AuthRequest) => {
  const result = await db.query(
    `SELECT ar.id, a.id as audit_id, a.status, a.locked_at, a.package_id, p.project_id
     FROM audit_responses ar
     JOIN audits a ON ar.audit_id = a.id
     JOIN packages p ON a.package_id = p.id
     WHERE ar.id = $1`,
    [responseId]
  );
  if (result.rows.length === 0) {
    throw new AppError('Response not found', 404);
  }
  if (req.user!.roleName !== 'Super Admin' && result.rows[0].project_id !== req.projectId) {
    throw new AppError('Access denied to this audit', 403);
  }
  // Package-scoped users only touch their assigned packages' responses (see assertAuditAccess).
  const scopeIds = req.user!.packageIds || [];
  if (
    req.user!.roleName !== 'Super Admin' && req.user!.roleName !== 'PMC Head' &&
    scopeIds.length > 0 && !scopeIds.includes(result.rows[0].package_id)
  ) {
    throw new AppError('Access denied — this audit is for a different package', 403);
  }
  return result.rows[0];
};

// Map a stored mime type / file path to a docx ImageRun type
const getImageType = (fileType?: string, filePath?: string): 'png' | 'jpg' | 'gif' | 'bmp' => {
  const source = `${fileType || ''} ${filePath || ''}`.toLowerCase();
  if (source.includes('jpeg') || source.includes('jpg')) return 'jpg';
  if (source.includes('gif')) return 'gif';
  if (source.includes('bmp')) return 'bmp';
  return 'png';
};

export class AuditController {
  getAllAudits = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { packageId, status, auditorId } = req.query;
      const page = Math.max(1, parseInt(String(req.query.page ?? '1'), 10) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize ?? '20'), 10) || 20));
      const offset = (page - 1) * pageSize;
      const projectId = req.projectId;

      let query = `
        SELECT a.*, p.code as package_code, p.name as package_name,
               ps.code as section_code, ps.name as section_name,
               (SELECT fy_start_month FROM projects WHERE id = p.project_id) AS fy_start_month,
               COALESCE(NULLIF(TRIM(p.contractor_name), ''), NULLIF(TRIM(ps.contractor_name), '')) as contractor_display,
               u.name as auditor_name, u.email as auditor_email
        FROM audits a
        JOIN packages p ON a.package_id = p.id
        LEFT JOIN project_sections ps ON p.section_id = ps.id
        LEFT JOIN users u ON a.auditor_id = u.id
        WHERE 1=1
      `;
      const params: any[] = [];
      let paramIndex = 1;

      // Project filter
      if (projectId) {
        query += ` AND p.project_id = $${paramIndex++}`;
        params.push(projectId);
      }

      // Visibility for non-admin roles: their assigned package PLUS any audit
      // they personally conducted. Without the auditor_id branch, an auditor
      // who creates an audit for a package other than their assigned one (the
      // New Audit wizard allows this) could never see it in the list again.
      if (req.user!.roleName !== 'Super Admin' && req.user!.roleName !== 'PMC Head') {
        const scopeIds = req.user!.packageIds || [];
        if (scopeIds.length > 0) {
          query += ` AND (a.package_id = ANY($${paramIndex}) OR a.auditor_id = $${paramIndex + 1})`;
          params.push(scopeIds, req.user!.id);
          paramIndex += 2;
        } else {
          query += ` AND a.auditor_id = $${paramIndex++}`;
          params.push(req.user!.id);
        }
      }

      if (packageId) {
        query += ` AND a.package_id = $${paramIndex++}`;
        params.push(packageId);
      }

      if (status) {
        query += ` AND a.status = $${paramIndex++}`;
        params.push(status);
      }

      if (auditorId) {
        query += ` AND a.auditor_id = $${paramIndex++}`;
        params.push(auditorId);
      }

      if (req.query.type) {
        query += ` AND a.checklist_type = $${paramIndex++}`;
        params.push(String(req.query.type));
      }

      // Get total count - use parameterized query for security and reliability
      let countQuery = `
        SELECT COUNT(*) as count
        FROM audits a
        JOIN packages p ON a.package_id = p.id
        LEFT JOIN users u ON a.auditor_id = u.id
        WHERE 1=1
      `;
      const countParams: any[] = [];
      let countParamIndex = 1;

      if (projectId) {
        countQuery += ` AND p.project_id = $${countParamIndex++}`;
        countParams.push(projectId);
      }
      if (req.user!.roleName !== 'Super Admin' && req.user!.roleName !== 'PMC Head') {
        const scopeIds = req.user!.packageIds || [];
        if (scopeIds.length > 0) {
          countQuery += ` AND (a.package_id = ANY($${countParamIndex}) OR a.auditor_id = $${countParamIndex + 1})`;
          countParams.push(scopeIds, req.user!.id);
          countParamIndex += 2;
        } else {
          countQuery += ` AND a.auditor_id = $${countParamIndex++}`;
          countParams.push(req.user!.id);
        }
      }
      if (packageId) {
        countQuery += ` AND a.package_id = $${countParamIndex++}`;
        countParams.push(packageId);
      }
      if (status) {
        countQuery += ` AND a.status = $${countParamIndex++}`;
        countParams.push(status);
      }
      if (auditorId) {
        countQuery += ` AND a.auditor_id = $${countParamIndex++}`;
        countParams.push(auditorId);
      }
      if (req.query.type) {
        countQuery += ` AND a.checklist_type = $${countParamIndex++}`;
        countParams.push(String(req.query.type));
      }

      const countResult = await db.query(countQuery, countParams);
      const total = parseInt(countResult.rows[0]?.count || '0');

      // Add pagination
      query += ` ORDER BY a.created_at DESC LIMIT $${paramIndex++} OFFSET $${paramIndex++}`;
      params.push(pageSize, offset);

      const result = await db.query(query, params);

      res.json({
        success: true,
        data: result.rows.map((audit) => ({
          id: audit.id,
          auditNumber: audit.audit_number,
          packageId: audit.package_id,
          package: {
            id: audit.package_id,
            code: audit.package_code,
            name: audit.package_name,
            sectionCode: audit.section_code,
            sectionName: audit.section_name,
            contractorDisplay: audit.contractor_display,
          },
          auditType: audit.audit_type,
          checklistType: audit.checklist_type,
          period: audit.period_frequency
            ? { frequency: audit.period_frequency, index: audit.period_index, year: audit.period_year }
            : null,
          periodLabel: auditPeriodLabel(audit),
          auditorId: audit.auditor_id,
          auditor: audit.auditor_id
            ? {
                id: audit.auditor_id,
                name: audit.auditor_name,
                email: audit.auditor_email,
              }
            : null,
          contractorRep: audit.contractor_rep,
          scheduledDate: audit.scheduled_date,
          auditDate: audit.audit_date,
          status: audit.status,
          totalItems: audit.total_items,
          compliantCount: audit.compliant_count,
          nonCompliantCount: audit.non_compliant_count,
          naCount: audit.na_count,
          compliancePercentage: audit.compliance_percentage,
          createdAt: audit.created_at,
          completedAt: audit.completed_at,
          approvedAt: audit.approved_at,
        })),
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      });
    } catch (error) {
      next(error);
    }
  };

  createAudit = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, errors: errors.array() });
      }

      const { packageId, auditType, categoryIds, scheduledDate, contractorRep, checklistType,
              objective, auditCriteria, auditee, department, programmeId } = req.body;
      // Which checklist standard this audit runs against (EHS / ISO9001 / …). Defaults
      // to EHS so existing callers are unaffected.
      const clType = checklistType || 'EHS';
      // The period this audit covers, e.g. Q2 (migration 021). Optional — one-off audits have none.
      let period: Period | null;
      try {
        period = parsePeriod(req.body.period);
      } catch (e: any) {
        throw new AppError(e.message || 'Invalid period', 400);
      }

      if (!Array.isArray(categoryIds) || categoryIds.length === 0) {
        throw new AppError('At least one category must be selected', 400);
      }

      // Enforce audit-type scope so the type always matches the real coverage:
      //  - Focused = exactly one category (single-category deep-dive)
      //  - Partial = two or more categories (a subset)
      //  - Full    = all categories (selected automatically by the UI)
      if (auditType === 'Focused' && categoryIds.length !== 1) {
        throw new AppError('A Focused audit must cover exactly one category.', 400);
      }
      if (auditType === 'Partial' && categoryIds.length < 2) {
        throw new AppError('A Partial audit must cover at least two categories.', 400);
      }

      // Get package code and verify it belongs to the caller's project
      const packageResult = await db.query(
        `SELECT p.code, p.project_id, ps.code AS section_code
         FROM packages p LEFT JOIN project_sections ps ON p.section_id = ps.id
         WHERE p.id = $1`,
        [packageId]
      );
      if (packageResult.rows.length === 0) {
        throw new AppError('Package not found', 404);
      }
      if (req.user!.roleName !== 'Super Admin' && packageResult.rows[0].project_id !== req.projectId) {
        throw new AppError('Access denied to this package', 403);
      }
      // A package/section-scoped user may only audit packages in their set.
      const scopeIds = req.user!.packageIds || [];
      if (!['Super Admin', 'PMC Head'].includes(req.user!.roleName) && scopeIds.length > 0 &&
          !scopeIds.includes(Number(packageId))) {
        throw new AppError('Access denied to this package', 403);
      }
      // Contract rule: only the standards required for this package/section (migration 020).
      await assertChecklistTypeAllowed(db, packageId, clType);

      // Guard: ONE audit per package + standard + period (e.g. only one Q2 EHS audit for this
      // package). Super Admin may override for genuine exceptions (e.g. a re-audit).
      if (period && req.user!.roleName !== 'Super Admin') {
        const dup = await db.query(
          `SELECT a.id, a.audit_number, a.status, u.name AS auditor_name
           FROM audits a LEFT JOIN users u ON a.auditor_id = u.id
           WHERE a.package_id = $1 AND a.checklist_type = $2 AND a.period_frequency = $3
             AND a.period_index = $4 AND a.period_year = $5
           ORDER BY a.created_at DESC LIMIT 1`,
          [packageId, clType, period.frequency, period.index, period.year]
        );
        if (dup.rows.length > 0) {
          const ex = dup.rows[0];
          const fy = await db.query('SELECT fy_start_month FROM projects WHERE id = $1', [packageResult.rows[0].project_id]);
          const label = periodLabel(period, fy.rows[0]?.fy_start_month ?? 4);
          return res.status(409).json({
            success: false,
            message: `This package already has an audit for ${label} (${clType}, ${ex.audit_number}, ${ex.status}). Open that one instead.`,
            existingAudit: { id: ex.id, auditNumber: ex.audit_number, status: ex.status, auditorName: ex.auditor_name },
          });
        }
      }

      // Guard: at most ONE open (Draft/In Progress) audit per package PER STANDARD, so
      // an auditor can't start duplicate audits of the same standard for the same
      // package (split findings, dup NCs) — but a package CAN have an open EHS and an
      // open ISO 9001 audit at once. Super Admin may override for genuine exceptions.
      if (req.user!.roleName !== 'Super Admin') {
        const openAudit = await db.query(
          `SELECT a.id, a.audit_number, a.status, u.name AS auditor_name
           FROM audits a LEFT JOIN users u ON a.auditor_id = u.id
           WHERE a.package_id = $1 AND a.checklist_type = $2 AND a.status IN ('Draft', 'In Progress')
           ORDER BY a.created_at DESC LIMIT 1`,
          [packageId, clType]
        );
        if (openAudit.rows.length > 0) {
          const ex = openAudit.rows[0];
          return res.status(409).json({
            success: false,
            message:
              `An open audit (${ex.audit_number}) already exists for this package` +
              (ex.auditor_name ? `, started by ${ex.auditor_name}` : '') +
              `. Resume it instead of starting a new one.`,
            existingAudit: {
              id: ex.id,
              auditNumber: ex.audit_number,
              status: ex.status,
              auditorName: ex.auditor_name,
            },
          });
        }
      }

      // Count total items for selected categories
      const itemCountResult = await db.query(
        `SELECT COUNT(*) FROM audit_items ai
         JOIN audit_sections s ON ai.section_id = s.id
         WHERE s.category_id = ANY($1) AND ai.is_active = true`,
        [categoryIds]
      );
      const totalItems = parseInt(itemCountResult.rows[0].count);

      // Create audit + category links atomically, retrying on audit number races
      const audit = await withUniqueRetry(() =>
        db.transaction(async (client) => {
          const auditNumber = await generateAuditNumber(client, packageResult.rows[0].code, packageResult.rows[0].section_code);

          const result = await client.query(
            `INSERT INTO audits (audit_number, package_id, audit_type, checklist_type, auditor_id, scheduled_date, contractor_rep, total_items, objective, audit_criteria, auditee, department,
                                 period_frequency, period_index, period_year, status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'Draft')
             RETURNING *`,
            [auditNumber, packageId, auditType, clType, req.user!.id, scheduledDate || null, contractorRep || null, totalItems,
             objective || null, auditCriteria || null, auditee || null, department || null,
             period?.frequency ?? null, period?.index ?? null, period?.year ?? null]
          );

          const created = result.rows[0];

          // Link categories to audit
          for (const categoryId of categoryIds) {
            await client.query(
              'INSERT INTO audit_category_selection (audit_id, category_id) VALUES ($1, $2)',
              [created.id, categoryId]
            );
          }

          // If started from a scheduled programme entry, link the new audit to it.
          if (programmeId) {
            await client.query(
              'UPDATE audit_programmes SET audit_id = $1 WHERE id = $2 AND audit_id IS NULL',
              [created.id, programmeId]
            );
          }

          return created;
        })
      );

      res.status(201).json({
        success: true,
        data: {
          id: audit.id,
          auditNumber: audit.audit_number,
          package: {
            id: packageId,
            code: packageResult.rows[0].code,
          },
          checklistType: audit.checklist_type,
          status: audit.status,
          totalItems: audit.total_items,
          createdAt: audit.created_at,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  getAuditById = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      await assertAuditAccess(id, req);

      const result = await db.query(
        `SELECT a.*, p.code as package_code, p.name as package_name,
               ps.code as section_code, ps.name as section_name,
               (SELECT fy_start_month FROM projects WHERE id = p.project_id) AS fy_start_month,
               COALESCE(NULLIF(TRIM(p.contractor_name), ''), NULLIF(TRIM(ps.contractor_name), '')) as contractor_display,
                u.name as auditor_name, u.email as auditor_email,
                r.name as reviewer_name
         FROM audits a
         JOIN packages p ON a.package_id = p.id
         LEFT JOIN project_sections ps ON p.section_id = ps.id
         LEFT JOIN users u ON a.auditor_id = u.id
         LEFT JOIN users r ON a.reviewer_id = r.id
         WHERE a.id = $1`,
        [id]
      );

      if (result.rows.length === 0) {
        throw new AppError('Audit not found', 404);
      }

      const audit = result.rows[0];

      // Get selected categories
      const categoriesResult = await db.query(
        `SELECT ac.*, acs.id as selection_id
         FROM audit_categories ac
         JOIN audit_category_selection acs ON ac.id = acs.category_id
         WHERE acs.audit_id = $1
         ORDER BY ac.display_order`,
        [id]
      );

      // Get ad-hoc (custom) checkpoints the auditor added to this audit.
      const customItemsResult = await db.query(
        `SELECT ai.id, ai.section_id, ai.sr_no, ai.audit_point, ai.standard_reference,
                ai.evidence_required, ai.priority, s.category_id, u.name AS created_by_name
         FROM audit_items ai
         JOIN audit_sections s ON ai.section_id = s.id
         LEFT JOIN users u ON ai.created_by = u.id
         WHERE ai.is_custom = true AND ai.created_in_audit_id = $1
         ORDER BY ai.section_id, ai.sr_no`,
        [id]
      );

      // Sub-sections the auditor has removed from this audit (migration 014) —
      // drives the greyed header + Restore button on the audit page.
      const removedSectionsResult = await db.query(
        `SELECT section_id FROM audit_removed_sections WHERE audit_id = $1`,
        [id]
      );

      res.json({
        success: true,
        data: {
          id: audit.id,
          auditNumber: audit.audit_number,
          packageId: audit.package_id,
          package: {
            id: audit.package_id,
            code: audit.package_code,
            name: audit.package_name,
            sectionCode: audit.section_code,
            sectionName: audit.section_name,
            contractorDisplay: audit.contractor_display,
          },
          auditType: audit.audit_type,
          checklistType: audit.checklist_type,
          period: audit.period_frequency
            ? { frequency: audit.period_frequency, index: audit.period_index, year: audit.period_year }
            : null,
          periodLabel: auditPeriodLabel(audit),
          auditorId: audit.auditor_id,
          auditor: {
            id: audit.auditor_id,
            name: audit.auditor_name,
            email: audit.auditor_email,
          },
          reviewerId: audit.reviewer_id,
          reviewer: audit.reviewer_id ? { name: audit.reviewer_name } : null,
          contractorRep: audit.contractor_rep,
          objective: audit.objective,
          auditCriteria: audit.audit_criteria,
          auditee: audit.auditee,
          department: audit.department,
          scheduledDate: audit.scheduled_date,
          auditDate: audit.audit_date,
          status: audit.status,
          totalItems: audit.total_items,
          compliantCount: audit.compliant_count,
          nonCompliantCount: audit.non_compliant_count,
          naCount: audit.na_count,
          compliancePercentage: audit.compliance_percentage,
          categories: categoriesResult.rows.map((cat) => ({
            id: cat.id,
            code: cat.code,
            name: cat.name,
            type: cat.type,
          })),
          customItems: customItemsResult.rows.map((it) => ({
            id: it.id,
            sectionId: it.section_id,
            categoryId: it.category_id,
            srNo: it.sr_no,
            auditPoint: it.audit_point,
            standardReference: it.standard_reference,
            evidenceRequired: it.evidence_required,
            priority: it.priority,
            isCustom: true,
            createdByName: it.created_by_name,
          })),
          removedSections: removedSectionsResult.rows.map((r) => r.section_id),
          createdAt: audit.created_at,
          completedAt: audit.completed_at,
          approvedAt: audit.approved_at,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  // ---- Custom (ad-hoc) checkpoints added by an auditor during an audit ----

  addCustomItem = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { sectionId, auditPoint, standardReference, evidenceRequired, priority } = req.body;

      const audit = await assertAuditAccess(id, req);
      if (audit.locked_at || audit.status === 'Approved') {
        throw new AppError('Cannot modify a locked audit', 400);
      }
      if (!sectionId) throw new AppError('sectionId is required', 400);
      if (!auditPoint || !String(auditPoint).trim()) throw new AppError('Audit point text is required', 400);
      const pr = ['P1', 'P2', 'P3'].includes(priority) ? priority : 'P2';

      // The section must belong to a category selected for this audit
      const sec = await db.query(
        `SELECT s.id FROM audit_sections s
         JOIN audit_category_selection acs ON acs.category_id = s.category_id
         WHERE s.id = $1 AND acs.audit_id = $2`,
        [sectionId, id]
      );
      if (sec.rows.length === 0) throw new AppError('Section is not part of this audit', 400);

      // Next Sr No within this section (master items + this audit's custom items)
      const nextRes = await db.query(
        `SELECT COALESCE(MAX(sr_no), 0) + 1 AS n FROM audit_items
         WHERE section_id = $1 AND (is_custom = false OR created_in_audit_id = $2)`,
        [sectionId, id]
      );
      const srNo = nextRes.rows[0].n;

      const ins = await db.query(
        `INSERT INTO audit_items
           (section_id, sr_no, audit_point, standard_reference, evidence_required, priority,
            is_active, is_custom, created_in_audit_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, true, true, $7, $8)
         RETURNING id, section_id, sr_no, audit_point, standard_reference, evidence_required, priority`,
        [sectionId, srNo, String(auditPoint).trim(), standardReference || null, evidenceRequired || null, pr, id, req.user?.id || null]
      );
      const row = ins.rows[0];
      res.status(201).json({
        success: true,
        data: {
          id: row.id, sectionId: row.section_id, srNo: row.sr_no, auditPoint: row.audit_point,
          standardReference: row.standard_reference, evidenceRequired: row.evidence_required,
          priority: row.priority, isCustom: true,
        },
        message: 'Checkpoint added',
      });
    } catch (error) {
      next(error);
    }
  };

  updateCustomItem = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id, itemId } = req.params;
      const { auditPoint, standardReference, evidenceRequired, priority } = req.body;

      const audit = await assertAuditAccess(id, req);
      if (audit.locked_at || audit.status === 'Approved') {
        throw new AppError('Cannot modify a locked audit', 400);
      }
      const pr = priority && ['P1', 'P2', 'P3'].includes(priority) ? priority : null;

      const upd = await db.query(
        `UPDATE audit_items SET
           audit_point = COALESCE($1, audit_point),
           standard_reference = $2,
           evidence_required = $3,
           priority = COALESCE($4, priority)
         WHERE id = $5 AND is_custom = true AND created_in_audit_id = $6
         RETURNING id, section_id, sr_no, audit_point, standard_reference, evidence_required, priority`,
        [auditPoint ? String(auditPoint).trim() : null, standardReference || null, evidenceRequired || null, pr, itemId, id]
      );
      if (upd.rows.length === 0) throw new AppError('Custom checkpoint not found for this audit', 404);
      const row = upd.rows[0];
      res.json({
        success: true,
        data: {
          id: row.id, sectionId: row.section_id, srNo: row.sr_no, auditPoint: row.audit_point,
          standardReference: row.standard_reference, evidenceRequired: row.evidence_required,
          priority: row.priority, isCustom: true,
        },
        message: 'Checkpoint updated',
      });
    } catch (error) {
      next(error);
    }
  };

  deleteCustomItem = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id, itemId } = req.params;
      const audit = await assertAuditAccess(id, req);
      if (audit.locked_at || audit.status === 'Approved') {
        throw new AppError('Cannot modify a locked audit', 400);
      }
      await db.transaction(async (client) => {
        const chk = await client.query(
          `SELECT id FROM audit_items WHERE id = $1 AND is_custom = true AND created_in_audit_id = $2`,
          [itemId, id]
        );
        if (chk.rows.length === 0) throw new AppError('Custom checkpoint not found for this audit', 404);
        // Remove dependent response data, then the item itself.
        await client.query(`DELETE FROM audit_response_history WHERE response_id IN (SELECT id FROM audit_responses WHERE audit_item_id = $1)`, [itemId]);
        await client.query(`DELETE FROM audit_evidences WHERE response_id IN (SELECT id FROM audit_responses WHERE audit_item_id = $1)`, [itemId]);
        await client.query(`DELETE FROM capa WHERE response_id IN (SELECT id FROM audit_responses WHERE audit_item_id = $1)`, [itemId]);
        await client.query(`DELETE FROM audit_responses WHERE audit_item_id = $1`, [itemId]);
        await client.query(`DELETE FROM audit_items WHERE id = $1`, [itemId]);
      });
      res.json({ success: true, message: 'Checkpoint removed' });
    } catch (error) {
      next(error);
    }
  };

  updateAudit = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { scheduledDate, contractorRep, auditDate, objective, auditCriteria, auditee, department } = req.body;

      const audit = await assertAuditAccess(id, req);
      if (audit.locked_at || audit.status === 'Approved') {
        throw new AppError('This audit has been approved and is locked. No changes allowed.', 409);
      }

      await db.query(
        `UPDATE audits SET
         scheduled_date = COALESCE($1, scheduled_date),
         contractor_rep = COALESCE($2, contractor_rep),
         audit_date = COALESCE($3, audit_date),
         objective = COALESCE($5, objective),
         audit_criteria = COALESCE($6, audit_criteria),
         auditee = COALESCE($7, auditee),
         department = COALESCE($8, department)
         WHERE id = $4`,
        [scheduledDate, contractorRep, auditDate, id, objective, auditCriteria, auditee, department]
      );

      res.json({
        success: true,
        message: 'Audit updated successfully',
      });
    } catch (error) {
      next(error);
    }
  };

  deleteAudit = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      // Check audit exists, belongs to the caller's project, and is in Draft status
      const audit = await assertAuditAccess(id, req);
      if (audit.status !== 'Draft') {
        throw new AppError('Can only delete draft audits', 400);
      }

      await db.transaction(async (client) => {
        await client.query('DELETE FROM audit_category_selection WHERE audit_id = $1', [id]);
        await client.query('DELETE FROM audits WHERE id = $1', [id]);
      });

      res.json({
        success: true,
        message: 'Audit deleted successfully',
      });
    } catch (error) {
      next(error);
    }
  };

  submitAudit = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      await assertAuditAccess(id, req);

      // Get audit details before updating
      const auditResult = await db.query(
        `SELECT a.audit_number, a.package_id, p.code as package_code
         FROM audits a
         JOIN packages p ON a.package_id = p.id
         WHERE a.id = $1`,
        [id]
      );

      // Every checklist item must be attended (given a status) before the audit
      // can be submitted. This blocks an accidental one-tap submit of a half-done
      // audit. Items the auditor genuinely couldn't check should be marked NA/NV,
      // and anything not relevant can be Removed (RM) — an RM item counts as
      // attended, an unmarked item does not. The expected set = master items in
      // this audit's selected categories + the audit's own custom checkpoints.
      const unattended = await db.query(
        `WITH expected AS (
           SELECT ai.id
           FROM audit_items ai
           JOIN audit_sections s ON ai.section_id = s.id
           JOIN audit_category_selection acs
                ON acs.category_id = s.category_id AND acs.audit_id = $1
           JOIN audits a ON a.id = $1
           WHERE ai.is_active = true AND ai.is_custom = false
             AND ai.effective_from <= a.created_at::date
           UNION
           SELECT ai.id FROM audit_items ai
           WHERE ai.is_custom = true AND ai.created_in_audit_id = $1
         )
         SELECT COUNT(*)::int AS n
         FROM expected e
         LEFT JOIN audit_responses ar
                ON ar.audit_item_id = e.id AND ar.audit_id = $1
         WHERE ar.status IS NULL`,
        [id]
      );
      if (unattended.rows[0].n > 0) {
        throw new AppError(
          `Cannot submit yet — ${unattended.rows[0].n} checklist item(s) are still not marked. ` +
          `Mark every item first (use NA/NV if you couldn't check it, or Remove the ones that don't apply).`,
          400
        );
      }

      // Every NC item must have a written observation (a photo is optional).
      // The observation is what the client reads to understand the finding, so
      // it's mandatory; photos are supporting evidence and can be added or not.
      const ncWithoutObservation = await db.query(
        `SELECT ar.id, ai.sr_no, ai.audit_point, s.name as section_name
         FROM audit_responses ar
         JOIN audit_items ai ON ar.audit_item_id = ai.id
         JOIN audit_sections s ON ai.section_id = s.id
         WHERE ar.audit_id = $1 AND ar.status = 'NC'
           AND COALESCE(TRIM(ar.observation), '') = ''`,
        [id]
      );

      // Block submit for any NC item with no written observation.
      if (ncWithoutObservation.rows.length > 0) {
        const missingItems = ncWithoutObservation.rows.map((r: any) =>
          `${r.section_name} - Item ${r.sr_no}`
        );
        throw new AppError(
          `Cannot submit audit. Each NC item needs a written observation. Missing on: ${missingItems.join(', ')}`,
          400
        );
      }

      // Submit + CAPA auto-creation must be atomic: a CAPA failure must not
      // leave the audit submitted with no CAPAs. Retried on CAPA number races.
      const capasCreated = await withUniqueRetry(() =>
        db.transaction(async (client) => {
          const updateResult = await client.query(
            `UPDATE audits SET status = 'Pending Review', completed_at = CURRENT_TIMESTAMP
             WHERE id = $1 AND status IN ('Draft', 'In Progress', 'Rejected')`,
            [id]
          );
          if (updateResult.rowCount === 0) {
            // Existence already verified above, so this is a workflow conflict
            throw new AppError('Only draft/in-progress audits can be submitted', 409);
          }

          // Auto-create a CAPA (client fix-task) for EVERY Non-Compliance item.
          // (Previously only NC items explicitly ticked "CAPA Required" became
          // CAPAs — an easy-to-miss step — so every NC now becomes a fix-task.)
          const capaRequiredResponses = await client.query(
            `SELECT ar.id as response_id, ar.observation, ai.audit_point, a.audit_number
             FROM audit_responses ar
             JOIN audit_items ai ON ar.audit_item_id = ai.id
             JOIN audits a ON ar.audit_id = a.id
             WHERE ar.audit_id = $1 AND ar.status = 'NC'
             AND NOT EXISTS (SELECT 1 FROM capa c WHERE c.response_id = ar.id)`,
            [id]
          );

          if (capaRequiredResponses.rows.length === 0) {
            return 0;
          }

          // Batch create CAPAs with sequential numbers
          const capaValues: any[] = [];
          const capaParams: string[] = [];
          let paramIndex = 1;

          for (let i = 0; i < capaRequiredResponses.rows.length; i++) {
            const response = capaRequiredResponses.rows[i];
            const capaNumber = await generateCapaNumber(client, i);
            capaValues.push(capaNumber, response.response_id, response.observation || response.audit_point);
            capaParams.push(`($${paramIndex++}, $${paramIndex++}, $${paramIndex++}, 'Open')`);
          }

          // Single batch INSERT instead of multiple queries
          await client.query(
            `INSERT INTO capa (capa_number, response_id, finding_description, status)
             VALUES ${capaParams.join(', ')}`,
            capaValues
          );

          return capaRequiredResponses.rows.length;
        })
      );

      // Notify PMC Heads and Package Managers (parallel, non-blocking)
      if (auditResult.rows.length > 0) {
        const { audit_number, package_id, package_code } = auditResult.rows[0];

        // Get all recipients in parallel
        const [pmcHeads, managers] = await Promise.all([
          getUsersByRole('PMC Head'),
          getPackageManagers(package_id)
        ]);

        // Create all notifications in parallel (non-blocking)
        const pmcNotifications = pmcHeads.map(userId =>
          createNotification(
            userId,
            'audit_submitted',
            'Audit Submitted for Review',
            `Audit ${audit_number} (Package ${package_code}) has been submitted for review`,
            {
              fromUserId: req.user?.id,
              entityType: 'audit',
              entityId: parseInt(id),
              actionUrl: `/audits/${id}`,
            }
          ).catch(err => logger.error('Failed to create PMC notification:', err))
        );

        const managerNotifications = managers.map(managerId =>
          createNotification(
            managerId,
            'audit_submitted',
            'Audit Submitted for Review',
            `Audit ${audit_number} has been submitted and is pending your review`,
            {
              fromUserId: req.user?.id,
              entityType: 'audit',
              entityId: parseInt(id),
              actionUrl: `/audits/${id}`,
            }
          ).catch(err => logger.error('Failed to create manager notification:', err))
        );

        // Fire-and-forget all notifications to prevent timeout
        Promise.all([...pmcNotifications, ...managerNotifications]).catch(() => {});
      }

      res.json({
        success: true,
        message: capasCreated > 0
          ? `Audit submitted for review. ${capasCreated} CAPA(s) created automatically.`
          : 'Audit submitted for review',
        capasCreated,
      });
    } catch (error) {
      next(error);
    }
  };

  approveAudit = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { comments } = req.body;

      await assertAuditAccess(id, req);

      // Get audit details
      const auditResult = await db.query(
        `SELECT a.audit_number, a.auditor_id, p.code as package_code
         FROM audits a
         JOIN packages p ON a.package_id = p.id
         WHERE a.id = $1`,
        [id]
      );

      // Approve and lock the audit (only audits pending review)
      const updateResult = await db.query(
        `UPDATE audits SET
         status = 'Approved',
         approved_at = CURRENT_TIMESTAMP,
         approved_by = $1,
         locked_at = CURRENT_TIMESTAMP
         WHERE id = $2 AND status = 'Pending Review'`,
        [req.user!.id, id]
      );
      if (updateResult.rowCount === 0) {
        throw new AppError('Only audits pending review can be approved', 409);
      }

      logger.info(`Audit ${id} approved and locked by user ${req.user!.id}`);

      // Notify the auditor
      if (auditResult.rows.length > 0) {
        const { audit_number, auditor_id, package_code } = auditResult.rows[0];
        if (auditor_id && auditor_id !== req.user!.id) {
          await createNotification(
            auditor_id,
            'audit_approved',
            'Audit Approved',
            `Your audit ${audit_number} (Package ${package_code}) has been approved`,
            {
              fromUserId: req.user?.id,
              entityType: 'audit',
              entityId: parseInt(id),
              actionUrl: `/audits/${id}`,
            }
          );
        }
      }

      res.json({
        success: true,
        message: 'Audit approved',
      });
    } catch (error) {
      next(error);
    }
  };

  rejectAudit = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { reason } = req.body;

      await assertAuditAccess(id, req);

      // Get audit details
      const auditResult = await db.query(
        `SELECT a.audit_number, a.auditor_id, p.code as package_code
         FROM audits a
         JOIN packages p ON a.package_id = p.id
         WHERE a.id = $1`,
        [id]
      );

      const updateResult = await db.query(
        `UPDATE audits SET status = 'Rejected' WHERE id = $1 AND status = 'Pending Review'`,
        [id]
      );
      if (updateResult.rowCount === 0) {
        throw new AppError('Only audits pending review can be rejected', 409);
      }

      // Notify the auditor
      if (auditResult.rows.length > 0) {
        const { audit_number, auditor_id, package_code } = auditResult.rows[0];
        if (auditor_id && auditor_id !== req.user!.id) {
          await createNotification(
            auditor_id,
            'audit_rejected',
            'Audit Returned for Revision',
            `Your audit ${audit_number} (Package ${package_code}) requires revision${reason ? `: ${reason}` : ''}`,
            {
              fromUserId: req.user?.id,
              entityType: 'audit',
              entityId: parseInt(id),
              actionUrl: `/audits/${id}`,
              priority: 'high',
            }
          );
        }
      }

      res.json({
        success: true,
        message: 'Audit rejected',
      });
    } catch (error) {
      next(error);
    }
  };

  getAuditResponses = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      await assertAuditAccess(id, req);

      const result = await db.query(
        `SELECT ar.*, ai.sr_no, ai.audit_point, ai.standard_reference, ai.priority,
                s.code as section_code, s.name as section_name,
                c.code as category_code, c.name as category_name,
                COALESCE(
                  json_agg(
                    json_build_object(
                      'id', ae.id,
                      'fileName', ae.file_name,
                      'filePath', ae.file_path,
                      'fileType', ae.file_type,
                      'fileSize', ae.file_size
                    )
                  ) FILTER (WHERE ae.id IS NOT NULL), '[]'
                ) as evidence
         FROM audit_responses ar
         JOIN audit_items ai ON ar.audit_item_id = ai.id
         JOIN audit_sections s ON ai.section_id = s.id
         JOIN audit_categories c ON s.category_id = c.id
         LEFT JOIN audit_evidences ae ON ar.id = ae.response_id
         WHERE ar.audit_id = $1
         GROUP BY ar.id, ai.sr_no, ai.audit_point, ai.standard_reference, ai.priority,
                  s.code, s.name, s.display_order, c.code, c.name, c.display_order
         ORDER BY c.display_order, s.display_order, ai.sr_no`,
        [id]
      );

      res.json({
        success: true,
        data: result.rows.map((response) => ({
          id: response.id,
          auditId: response.audit_id,
          auditItemId: response.audit_item_id,
          auditItem: {
            id: response.audit_item_id,
            srNo: response.sr_no,
            auditPoint: response.audit_point,
            standardReference: response.standard_reference,
            priority: response.priority,
            section: {
              code: response.section_code,
              name: response.section_name,
            },
            category: {
              code: response.category_code,
              name: response.category_name,
            },
          },
          status: response.status,
          observation: response.observation,
          riskRating: response.risk_rating,
          capaRequired: response.capa_required,
          remarks: response.remarks,
          evidence: response.evidence || [],
          createdAt: response.created_at,
          updatedAt: response.updated_at,
        })),
      });
    } catch (error) {
      next(error);
    }
  };

  saveAuditResponses = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { responses } = req.body;

      if (!Array.isArray(responses)) {
        throw new AppError('responses must be an array', 400);
      }

      // Check audit exists, belongs to the caller's project, and is not locked (approved)
      const audit = await assertAuditAccess(id, req);
      if (audit.status === 'Approved' || audit.locked_at) {
        throw new AppError('This audit has been approved and is locked. No changes allowed.', 403);
      }

      const { saved: savedCount, skipped: skippedCount } = await db.transaction(async (client) => {
        let saved = 0;
        let skipped = 0;

        // Only accept responses for items that actually belong to this audit:
        // master checklist items (is_custom=false) or THIS audit's own custom
        // points. This makes the save resilient to a stale client that still
        // references a checkpoint that was deleted (e.g. a removed custom point)
        // or belongs to another audit — previously such a row hit a foreign-key
        // violation that rolled back and 500'd the ENTIRE batch, blocking all of
        // the auditor's edits until they refreshed.
        const itemIds = responses
          .map((r: any) => r.auditItemId)
          .filter((x: any) => Number.isInteger(x));
        const validRes = await client.query(
          `SELECT id FROM audit_items
           WHERE id = ANY($1::int[]) AND (is_custom = false OR created_in_audit_id = $2)`,
          [itemIds, id]
        );
        const validIds = new Set<number>(validRes.rows.map((r: any) => r.id));

        for (const response of responses) {
          // Silently skip stale/foreign items so one bad row can't fail the save
          if (!validIds.has(response.auditItemId)) {
            skipped++;
            continue;
          }
          // Get existing response for history tracking
          const existingResponse = await client.query(
            'SELECT * FROM audit_responses WHERE audit_id = $1 AND audit_item_id = $2',
            [id, response.auditItemId]
          );
          const oldData = existingResponse.rows[0] || null;
          const isUpdate = !!oldData;

          // Auto-save resends the whole batch every few seconds. If nothing about this
          // response actually changed, skip the write AND the history row — previously
          // every save logged a no-op history row (~117 rows per checkpoint on prod).
          if (isUpdate) {
            const same = (a: any, b: any) => (a ?? null) === (b ?? null);
            const unchanged =
              same(oldData.status, response.status) &&
              same(oldData.observation, response.observation || null) &&
              same(oldData.risk_rating, response.riskRating || null) &&
              Boolean(oldData.capa_required) === Boolean(response.capaRequired) &&
              same(oldData.remarks, response.remarks || null);
            if (unchanged) {
              saved++;
              continue;
            }
          }

          // Insert or update response
          const result = await client.query(
            `INSERT INTO audit_responses (audit_id, audit_item_id, status, observation, risk_rating, capa_required, remarks, updated_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (audit_id, audit_item_id) DO UPDATE SET
             status = EXCLUDED.status,
             observation = EXCLUDED.observation,
             risk_rating = EXCLUDED.risk_rating,
             capa_required = EXCLUDED.capa_required,
             remarks = EXCLUDED.remarks,
             updated_by = EXCLUDED.updated_by,
             updated_at = CURRENT_TIMESTAMP
             RETURNING id`,
            [
              id,
              response.auditItemId,
              response.status,
              response.observation || null,
              response.riskRating || null,
              response.capaRequired || false,
              response.remarks || null,
              req.user!.id,
            ]
          );

          // Log change to history
          await client.query(
            `INSERT INTO audit_response_history
             (response_id, audit_id, audit_item_id, action, old_status, new_status,
              old_observation, new_observation, old_risk_rating, new_risk_rating,
              old_capa_required, new_capa_required, old_remarks, new_remarks,
              changed_by, changed_by_name, ip_address)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
            [
              result.rows[0].id,
              id,
              response.auditItemId,
              isUpdate ? 'updated' : 'created',
              oldData?.status ?? null,
              response.status,
              oldData?.observation ?? null,
              response.observation || null,
              oldData?.risk_rating ?? null,
              response.riskRating || null,
              oldData?.capa_required ?? null,
              response.capaRequired || false,
              oldData?.remarks ?? null,
              response.remarks || null,
              req.user!.id,
              req.user!.name,
              req.ip || null,
            ]
          );

          saved++;
        }

        // Recompute counts from ALL stored responses, not just this batch,
        // so partial saves don't corrupt the compliance figures
        const countsResult = await client.query(
          `SELECT status, COUNT(*) as count FROM audit_responses WHERE audit_id = $1 GROUP BY status`,
          [id]
        );

        let compliantCount = 0;
        let nonCompliantCount = 0;
        let naCount = 0;
        for (const row of countsResult.rows) {
          if (row.status === 'C') compliantCount = parseInt(row.count);
          else if (row.status === 'NC') nonCompliantCount = parseInt(row.count);
          else if (row.status === 'NA') naCount = parseInt(row.count);
        }

        // Compliance % = compliant / (answered - NA) * 100, guarding divide-by-zero
        const answeredExcludingNa = compliantCount + nonCompliantCount;
        const compliancePercentage = answeredExcludingNa > 0
          ? Math.round((compliantCount / answeredExcludingNa) * 100 * 10) / 10
          : null;

        await client.query(
          `UPDATE audits SET
           status = CASE WHEN status = 'Draft' THEN 'In Progress' ELSE status END,
           compliant_count = $1,
           non_compliant_count = $2,
           na_count = $3,
           compliance_percentage = $4
           WHERE id = $5`,
          [compliantCount, nonCompliantCount, naCount, compliancePercentage, id]
        );

        return { saved, skipped };
      });

      if (skippedCount > 0) {
        logger.warn(`saveAuditResponses: skipped ${skippedCount} response(s) for items not in audit ${id} (stale/deleted checkpoints)`);
      }

      // Time tracking (migration 022): extend this user's open work session on the audit, or
      // start a new one after 30 min idle. Best-effort — never fails the save.
      await touchWorkSession(req.user!.id, id, req.ip || null);

      res.json({
        success: true,
        data: {
          savedCount,
          skippedCount,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Recompute an audit's compliance counts from ALL its stored responses.
   * Shared by the section remove/restore handlers (same math as saveAuditResponses).
   * RM/NA/NV never count toward compliance; % = C / (C + NC).
   */
  private recomputeAuditCounts = async (client: any, auditId: string | number) => {
    const countsResult = await client.query(
      `SELECT status, COUNT(*) as count FROM audit_responses WHERE audit_id = $1 GROUP BY status`,
      [auditId]
    );
    let compliantCount = 0;
    let nonCompliantCount = 0;
    let naCount = 0;
    for (const row of countsResult.rows) {
      if (row.status === 'C') compliantCount = parseInt(row.count);
      else if (row.status === 'NC') nonCompliantCount = parseInt(row.count);
      else if (row.status === 'NA') naCount = parseInt(row.count);
    }
    const answeredExcludingNa = compliantCount + nonCompliantCount;
    const compliancePercentage = answeredExcludingNa > 0
      ? Math.round((compliantCount / answeredExcludingNa) * 100 * 10) / 10
      : null;
    await client.query(
      `UPDATE audits SET compliant_count = $1, non_compliant_count = $2, na_count = $3,
       compliance_percentage = $4 WHERE id = $5`,
      [compliantCount, nonCompliantCount, naCount, compliancePercentage, auditId]
    );
  };

  /**
   * Remove a WHOLE sub-section from an audit: every item in it is set to `RM`
   * (excluded from reports/compliance). We first snapshot each item's current
   * status into audit_removed_sections.prior_statuses so Restore can put them
   * back exactly as they were (blank items → null → restored to blank).
   * Idempotent: re-removing an already-removed section is a no-op (never
   * overwrites the original snapshot with an all-RM one).
   */
  removeSection = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id, sectionId } = req.params;
      const audit = await assertAuditAccess(id, req);
      if (audit.status === 'Approved' || audit.locked_at) {
        throw new AppError('This audit has been approved and is locked. No changes allowed.', 403);
      }

      await db.transaction(async (client) => {
        // Already removed? no-op (preserve the original snapshot).
        const existingRemoval = await client.query(
          `SELECT 1 FROM audit_removed_sections WHERE audit_id = $1 AND section_id = $2`,
          [id, sectionId]
        );
        if (existingRemoval.rows.length > 0) return;

        // The exact item set this audit shows for the section: master items
        // effective on/before the audit's creation date + this audit's own custom
        // points, but only for a category selected in this audit.
        const itemsRes = await client.query(
          `SELECT ai.id, ar.status AS current_status
           FROM audit_items ai
           JOIN audit_sections s ON ai.section_id = s.id
           LEFT JOIN audit_responses ar ON ar.audit_id = $2 AND ar.audit_item_id = ai.id
           WHERE ai.section_id = $1
             AND ai.is_active = true
             AND (ai.is_custom = false OR ai.created_in_audit_id = $2)
             AND ai.effective_from <= (SELECT created_at::date FROM audits WHERE id = $2)
             AND s.category_id IN (SELECT category_id FROM audit_category_selection WHERE audit_id = $2)`,
          [sectionId, id]
        );
        if (itemsRes.rows.length === 0) {
          throw new AppError('This sub-section has no items in this audit.', 400);
        }

        const prior: Record<string, string | null> = {};
        for (const row of itemsRes.rows) {
          prior[row.id] = row.current_status ?? null;
        }

        // Set every item to RM (upsert, so blank items get an RM row too) + history.
        for (const row of itemsRes.rows) {
          const old = row.current_status ?? null;
          if (old === 'RM') continue; // already RM individually — leave it
          const upsert = await client.query(
            `INSERT INTO audit_responses (audit_id, audit_item_id, status, updated_by)
             VALUES ($1, $2, 'RM', $3)
             ON CONFLICT (audit_id, audit_item_id) DO UPDATE SET
               status = 'RM', updated_by = EXCLUDED.updated_by, updated_at = CURRENT_TIMESTAMP
             RETURNING id`,
            [id, row.id, req.user!.id]
          );
          await client.query(
            `INSERT INTO audit_response_history
             (response_id, audit_id, audit_item_id, action, old_status, new_status,
              changed_by, changed_by_name, ip_address)
             VALUES ($1, $2, $3, $4, $5, 'RM', $6, $7, $8)`,
            [upsert.rows[0].id, id, row.id, old ? 'updated' : 'created', old,
             req.user!.id, req.user!.name, req.ip || null]
          );
        }

        await client.query(
          `INSERT INTO audit_removed_sections (audit_id, section_id, prior_statuses, removed_by)
           VALUES ($1, $2, $3::jsonb, $4)`,
          [id, sectionId, JSON.stringify(prior), req.user!.id]
        );

        await this.recomputeAuditCounts(client, id);
      });

      res.json({ success: true, data: { sectionId: Number(sectionId), removed: true } });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Restore a previously-removed sub-section: each item goes back to EXACTLY the
   * status it had before removal (from the snapshot). Items that were blank
   * (null in the snapshot) have their RM row deleted → back to unanswered.
   */
  restoreSection = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id, sectionId } = req.params;
      const audit = await assertAuditAccess(id, req);
      if (audit.status === 'Approved' || audit.locked_at) {
        throw new AppError('This audit has been approved and is locked. No changes allowed.', 403);
      }

      await db.transaction(async (client) => {
        const removal = await client.query(
          `SELECT prior_statuses FROM audit_removed_sections WHERE audit_id = $1 AND section_id = $2`,
          [id, sectionId]
        );
        if (removal.rows.length === 0) {
          throw new AppError('This sub-section is not removed.', 400);
        }
        const prior: Record<string, string | null> = removal.rows[0].prior_statuses || {};

        for (const [itemIdStr, oldStatus] of Object.entries(prior)) {
          const itemId = Number(itemIdStr);
          if (oldStatus === null || oldStatus === undefined) {
            // Was blank → drop the RM row so it returns to unanswered.
            await client.query(
              `DELETE FROM audit_responses WHERE audit_id = $1 AND audit_item_id = $2 AND status = 'RM'`,
              [id, itemId]
            );
          } else {
            const upd = await client.query(
              `UPDATE audit_responses SET status = $3, updated_by = $4, updated_at = CURRENT_TIMESTAMP
               WHERE audit_id = $1 AND audit_item_id = $2 RETURNING id`,
              [id, itemId, oldStatus, req.user!.id]
            );
            if (upd.rows[0]) {
              await client.query(
                `INSERT INTO audit_response_history
                 (response_id, audit_id, audit_item_id, action, old_status, new_status,
                  changed_by, changed_by_name, ip_address)
                 VALUES ($1, $2, $3, 'updated', 'RM', $4, $5, $6, $7)`,
                [upd.rows[0].id, id, itemId, oldStatus, req.user!.id, req.user!.name, req.ip || null]
              );
            }
          }
        }

        await client.query(
          `DELETE FROM audit_removed_sections WHERE audit_id = $1 AND section_id = $2`,
          [id, sectionId]
        );

        await this.recomputeAuditCounts(client, id);
      });

      res.json({ success: true, data: { sectionId: Number(sectionId), restored: true } });
    } catch (error) {
      next(error);
    }
  };

  uploadEvidence = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { responseId } = req.params;

      if (!req.file) {
        throw new AppError('No file uploaded', 400);
      }

      // Verify the response exists, belongs to the caller's project (IDOR),
      // and the audit is not locked.
      const response = await assertResponseAccess(responseId, req);
      if (response.status === 'Approved' || response.locked_at) {
        throw new AppError('This audit has been approved and is locked. No changes allowed.', 403);
      }

      const result = await db.query(
        `INSERT INTO audit_evidences (response_id, file_name, file_path, file_type, file_size, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, file_path`,
        [
          responseId,
          req.file.originalname,
          req.file.path,
          req.file.mimetype,
          req.file.size,
          req.user!.id,
        ]
      );

      res.json({
        success: true,
        data: {
          fileId: result.rows[0].id,
          filePath: result.rows[0].file_path,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  deleteEvidence = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { responseId, evidenceId } = req.params;

      // Verify the response exists, belongs to the caller's project (IDOR),
      // and the audit is not locked.
      const response = await assertResponseAccess(responseId, req);
      if (response.status === 'Approved' || response.locked_at) {
        throw new AppError('This audit has been approved and is locked. No changes allowed.', 403);
      }

      // Fetch the file path so we can remove it from disk after the DB delete.
      const evidence = await db.query(
        'SELECT file_path FROM audit_evidences WHERE id = $1 AND response_id = $2',
        [evidenceId, responseId]
      );

      await db.query(
        'DELETE FROM audit_evidences WHERE id = $1 AND response_id = $2',
        [evidenceId, responseId]
      );

      // Best-effort removal of the file on disk (ignore if already gone).
      if (evidence.rows.length > 0 && evidence.rows[0].file_path) {
        fs.promises.unlink(evidence.rows[0].file_path).catch((err) => {
          if (err.code !== 'ENOENT') {
            logger.error('Failed to delete evidence file from disk:', err);
          }
        });
      }

      res.json({
        success: true,
        message: 'Evidence deleted',
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * ISO / Quality (ISO 9001 …) audit report — Word. Distinct from the EHS report:
   * ISO 19011 structure — audit-plan header, conformance summary (Conforming /
   * Nonconformity Major+Minor / OFI / N/A + Conformance %), findings by clause
   * (Clause · Audit Question · Objective Evidence · Status · Observation), a
   * Nonconformities section with photos + severity, an Opportunities-for-Improvement
   * list, an overall conclusion, and an auditor + auditee sign-off. `audit` is the
   * already-fetched row (with package_code/name + auditor_name).
   */
  private buildIsoWordReport = async (audit: any, id: string, res: Response) => {
    const ctRes = await db.query(`SELECT name FROM checklist_types WHERE code = $1`, [audit.checklist_type]);
    const standardName = ctRes.rows[0]?.name || audit.checklist_type;

    const respRes = await db.query(
      `SELECT ar.status, ar.observation, ar.remarks, ar.risk_rating,
              ai.sr_no, ai.audit_point, ai.standard_reference, ai.evidence_required, ai.is_custom,
              s.code AS section_code, s.name AS section_name,
              c.code AS category_code, c.name AS category_name, c.display_order AS cat_order,
              COALESCE(json_agg(json_build_object('filePath', ae.file_path, 'fileType', ae.file_type))
                       FILTER (WHERE ae.id IS NOT NULL), '[]') AS evidence
       FROM audit_responses ar
       JOIN audit_items ai ON ar.audit_item_id = ai.id
       JOIN audit_sections s ON ai.section_id = s.id
       JOIN audit_categories c ON s.category_id = c.id
       LEFT JOIN audit_evidences ae ON ar.id = ae.response_id
       WHERE ar.audit_id = $1
       GROUP BY ar.id, ar.status, ar.observation, ar.remarks, ar.risk_rating, ai.sr_no, ai.audit_point,
                ai.standard_reference, ai.evidence_required, ai.is_custom, s.code, s.name, s.display_order,
                c.code, c.name, c.display_order
       ORDER BY c.display_order, s.display_order, ai.sr_no`,
      [id]
    );
    const rows = respRes.rows.filter((r: any) => r.status !== 'RM');

    // ----- Counts -----
    let conforming = 0, nc = 0, ofi = 0, na = 0, nv = 0, major = 0, minor = 0;
    for (const r of rows) {
      if (r.status === 'C') conforming++;
      else if (r.status === 'NC') { nc++; (['P1', 'Critical', 'High'].includes(r.risk_rating) ? major++ : minor++); }
      else if (r.status === 'OFI') ofi++;
      else if (r.status === 'NA') na++;
      else if (r.status === 'NV') nv++;
    }
    const denom = conforming + nc;
    const conformancePct = denom > 0 ? Math.round((conforming / denom) * 1000) / 10 : null;
    const severity = (rr: string) => (['P1', 'Critical', 'High'].includes(rr) ? 'Major' : 'Minor');

    // ----- Pre-compress evidence images once -----
    const compressed = new Map<string, { data: Buffer; width: number; height: number }>();
    const paths = new Set<string>();
    for (const r of rows) for (const ev of (r.evidence || [])) {
      if (ev.filePath && ev.fileType?.startsWith('image/')) paths.add(ev.filePath);
    }
    await Promise.all(Array.from(paths).map(async (fp) => {
      try {
        const full = path.resolve(fp);
        if (!fs.existsSync(full)) return;
        const data = await sharp(full).rotate().resize({ width: 1000, withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
        const m = await sharp(data).metadata();
        compressed.set(fp, { data, width: m.width || 1000, height: m.height || 750 });
      } catch { logger.warn(`ISO report: could not compress ${fp}`); }
    }));
    const evImgs = (evidence: any[], maxW = 150, maxH = 120): Paragraph[] => {
      const out: Paragraph[] = [];
      for (const ev of (evidence || [])) {
        const img = ev.filePath && compressed.get(ev.filePath);
        if (!img) continue;
        const scale = Math.min(maxW / img.width, maxH / img.height, 1);
        out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 60 },
          children: [new ImageRun({ data: img.data, transformation: { width: Math.round(img.width * scale), height: Math.round(img.height * scale) }, type: 'jpg' })] }));
      }
      return out;
    };

    const isoMeta: Record<string, { label: string; color: string }> = {
      C: { label: 'Conforming', color: '008000' },
      NC: { label: 'Nonconformity', color: 'C00000' },
      OFI: { label: 'OFI', color: '0070C0' },
      NA: { label: 'N/A', color: '666666' },
      NV: { label: 'Not Verified', color: 'ED7D31' },
    };

    const kids: any[] = [];
    const H = (text: string) => new Paragraph({ text, heading: HeadingLevel.HEADING_2, spacing: { before: 300, after: 120 } });
    const hCell = (text: string, size: number) => new TableCell({ shading: { fill: '1F4E79' }, verticalAlign: VerticalAlign.CENTER, width: { size, type: WidthType.PERCENTAGE }, children: [new Paragraph({ children: [new TextRun({ text, bold: true, color: 'FFFFFF', size: 18 })] })] });
    const info = (label: string, value?: string) => new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text: label + ': ', bold: true }), new TextRun({ text: value && String(value).trim() ? String(value) : '—' })] });

    // ----- Title + audit-plan header -----
    kids.push(new Paragraph({ text: `${standardName} — Audit Report`, heading: HeadingLevel.HEADING_1, alignment: AlignmentType.CENTER, spacing: { after: 200 } }));
    kids.push(
      info('Audit Number', audit.audit_number),
      info('Standard / Criteria', audit.audit_criteria || standardName),
      info('Package / Site', pkgLabel(audit)),
      info('Auditee / Department', [audit.auditee, audit.department].filter(Boolean).join(' / ')),
      info('Objective', audit.objective),
      info('Lead Auditor', audit.auditor_name),
      info('Audit Date', audit.audit_date ? new Date(audit.audit_date).toLocaleDateString() : (audit.scheduled_date ? new Date(audit.scheduled_date).toLocaleDateString() : '')),
    );

    // ----- Summary -----
    kids.push(H('Summary of Findings'));
    const sCell = (text: string, color = '000000', bold = true) => new TableCell({ verticalAlign: VerticalAlign.CENTER, children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text, bold, color, size: 20 })] })] });
    const sLabel = (text: string) => new TableCell({ shading: { fill: 'F5F5F5' }, verticalAlign: VerticalAlign.CENTER, children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text, size: 16, color: '444444' })] })] });
    kids.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [
      new TableRow({ children: [sLabel('Conforming'), sLabel('Nonconformity (Major/Minor)'), sLabel('OFI'), sLabel('N/A'), sLabel('Not Verified'), sLabel('Conformance %')] }),
      new TableRow({ children: [
        sCell(String(conforming), '008000'),
        sCell(`${nc}  (${major}/${minor})`, 'C00000'),
        sCell(String(ofi), '0070C0'),
        sCell(String(na)),
        sCell(String(nv), 'ED7D31'),
        sCell(conformancePct != null ? `${conformancePct}%` : '—', '1F4E79'),
      ] }),
    ] }));

    // ----- Group by clause (category) -----
    const groups: { code: string; name: string; rows: any[] }[] = [];
    const gi = new Map<string, number>();
    for (const r of rows) {
      const key = `${r.category_code}|${r.category_name}`;
      if (!gi.has(key)) { gi.set(key, groups.length); groups.push({ code: r.category_code || '', name: r.category_name || '', rows: [] }); }
      groups[gi.get(key)!].rows.push(r);
    }

    // ----- Conformance by clause -----
    kids.push(H('Conformance by Clause'));
    const clauseRows = [new TableRow({ tableHeader: true, children: [hCell('Clause', 46), hCell('Items', 12), hCell('Conf.', 12), hCell('NC', 10), hCell('OFI', 10), hCell('Conf. %', 10)] })];
    for (const g of groups) {
      let gc = 0, gnc = 0, gofi = 0;
      for (const r of g.rows) { if (r.status === 'C') gc++; else if (r.status === 'NC') gnc++; else if (r.status === 'OFI') gofi++; }
      const gd = gc + gnc; const gpct = gd > 0 ? Math.round((gc / gd) * 1000) / 10 : null;
      const cell = (t: string, color = '000000') => new TableCell({ verticalAlign: VerticalAlign.CENTER, children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: t, size: 18, color })] })] });
      clauseRows.push(new TableRow({ children: [
        new TableCell({ verticalAlign: VerticalAlign.CENTER, children: [new Paragraph({ children: [new TextRun({ text: `${g.code}. ${g.name}`, size: 18 })] })] }),
        cell(String(gc + gnc)), cell(String(gc), '008000'), cell(String(gnc), 'C00000'), cell(String(gofi), '0070C0'), cell(gpct != null ? `${gpct}%` : '—'),
      ] }));
    }
    kids.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: clauseRows }));

    // ----- Detailed checklist by clause -----
    kids.push(H('Detailed Checklist by Clause'));
    for (const g of groups) {
      kids.push(new Paragraph({ spacing: { before: 240, after: 80 }, keepNext: true, children: [new TextRun({ text: `${g.code}. ${g.name}`, bold: true, size: 24, color: '1F4E79' })] }));
      const header = new TableRow({ tableHeader: true, children: [hCell('S.No', 5), hCell('Clause', 10), hCell('Audit Question', 34), hCell('Objective Evidence', 20), hCell('Status', 11), hCell('Observation / Remarks', 20)] });
      const trows = g.rows.map((r: any, idx: number) => {
        const meta = isoMeta[r.status] || { label: r.status || '-', color: '000000' };
        const shade = idx % 2 === 0 ? 'FFFFFF' : 'F5F5F5';
        const c = (children: Paragraph[]) => new TableCell({ shading: { fill: shade }, verticalAlign: VerticalAlign.TOP, children });
        const obs = [r.observation, r.remarks].filter(Boolean).join(' — ');
        return new TableRow({ children: [
          c([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: String(idx + 1), size: 16 })] })]),
          c([new Paragraph({ children: [new TextRun({ text: r.standard_reference || r.section_code || '', size: 16 })] })]),
          c([new Paragraph({ children: [new TextRun({ text: (r.audit_point || '') + (r.is_custom ? '  [Added]' : ''), size: 16 })] })]),
          c([new Paragraph({ children: [new TextRun({ text: r.evidence_required || '', size: 16, color: '666666' })] })]),
          c([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: meta.label, bold: true, color: meta.color, size: 16 })] })]),
          c([new Paragraph({ children: [new TextRun({ text: obs, size: 16 })] })]),
        ] });
      });
      kids.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [header, ...trows] }));
    }

    // ----- Nonconformities (with evidence + severity) -----
    kids.push(H('Nonconformities'));
    const ncRows = rows.filter((r: any) => r.status === 'NC');
    if (ncRows.length === 0) {
      kids.push(new Paragraph({ children: [new TextRun({ text: 'No nonconformities were raised.', italics: true })] }));
    } else {
      const header = new TableRow({ tableHeader: true, children: [hCell('S.No', 5), hCell('Clause & Requirement', 33), hCell('Nonconformity (Observation)', 30), hCell('Severity', 10), hCell('Evidence', 22)] });
      const ncTable = ncRows.map((r: any, idx: number) => new TableRow({ children: [
        new TableCell({ verticalAlign: VerticalAlign.TOP, children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: String(idx + 1), size: 18 })] })] }),
        new TableCell({ verticalAlign: VerticalAlign.TOP, children: [new Paragraph({ children: [new TextRun({ text: `${r.category_code}. ${r.category_name}`, bold: true, size: 18 })] }), new Paragraph({ children: [new TextRun({ text: (r.standard_reference ? `Ref: ${r.standard_reference}  ` : '') + (r.audit_point || ''), size: 18 })] })] }),
        new TableCell({ verticalAlign: VerticalAlign.TOP, children: [new Paragraph({ children: [new TextRun({ text: r.observation || '—', size: 18 })] })] }),
        new TableCell({ verticalAlign: VerticalAlign.CENTER, children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: severity(r.risk_rating), bold: true, color: severity(r.risk_rating) === 'Major' ? 'FF0000' : 'FFA500', size: 18 })] })] }),
        new TableCell({ verticalAlign: VerticalAlign.CENTER, children: (evImgs(r.evidence).length ? evImgs(r.evidence) : [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: '—', color: '999999' })] })]) }),
      ] }));
      kids.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [header, ...ncTable] }));
    }

    // ----- Opportunities for Improvement -----
    kids.push(H('Opportunities for Improvement'));
    const ofiRows = rows.filter((r: any) => r.status === 'OFI');
    if (ofiRows.length === 0) {
      kids.push(new Paragraph({ children: [new TextRun({ text: 'No opportunities for improvement were noted.', italics: true })] }));
    } else {
      ofiRows.forEach((r: any, idx: number) => {
        kids.push(new Paragraph({ spacing: { after: 60 }, children: [
          new TextRun({ text: `${idx + 1}. `, bold: true }),
          new TextRun({ text: `[${r.category_code}. ${r.category_name}${r.standard_reference ? ' / ' + r.standard_reference : ''}] `, bold: true, color: '0070C0' }),
          new TextRun({ text: r.audit_point || '' }),
          ...(r.observation ? [new TextRun({ text: ` — ${r.observation}`, italics: true })] : []),
        ] }));
      });
    }

    // ----- Conclusion -----
    kids.push(H('Conclusion'));
    const conclusion = nc === 0
      ? `Based on the evidence sampled, the management system was found to CONFORM to the requirements of ${audit.audit_criteria || standardName}. No nonconformities were raised${ofi > 0 ? `; ${ofi} opportunity(ies) for improvement were noted` : ''}. Overall conformance: ${conformancePct != null ? conformancePct + '%' : 'N/A'}.`
      : `The audit identified ${nc} nonconformity(ies) (${major} major, ${minor} minor) requiring corrective action${ofi > 0 ? `, and ${ofi} opportunity(ies) for improvement` : ''}. Overall conformance against ${audit.audit_criteria || standardName}: ${conformancePct != null ? conformancePct + '%' : 'N/A'}. Corrective actions should be implemented and verified for effectiveness before close-out.`;
    kids.push(new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: conclusion })] }));

    // ----- Sign-off -----
    kids.push(H('Sign-Off'));
    const signCell = (role: string, name?: string) => new TableCell({ width: { size: 50, type: WidthType.PERCENTAGE }, verticalAlign: VerticalAlign.TOP, children: [
      new Paragraph({ spacing: { before: 500 }, children: [new TextRun({ text: '__________________________' })] }),
      new Paragraph({ children: [new TextRun({ text: role, bold: true })] }),
      new Paragraph({ children: [new TextRun({ text: name || '', size: 20 })] }),
      new Paragraph({ spacing: { before: 120 }, children: [new TextRun({ text: 'Date: __________________', size: 20 })] }),
    ] });
    kids.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [new TableRow({ children: [signCell('Lead Auditor', audit.auditor_name), signCell('Auditee / Management Representative', audit.auditee)] })] }));

    const doc = new Document({ sections: [{ properties: {}, children: kids }] });
    const buffer = await Packer.toBuffer(doc);
    const fileName = `${audit.audit_number}-Quality-Report.docx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  };

  // Export audit to Word document with embedded photos
  exportToWord = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      await assertAuditAccess(id, req);

      // Get audit details
      const auditResult = await db.query(
        `SELECT a.*, p.code as package_code, p.name as package_name,
               ps.code as section_code, ps.name as section_name,
               (SELECT fy_start_month FROM projects WHERE id = p.project_id) AS fy_start_month,
               COALESCE(NULLIF(TRIM(p.contractor_name), ''), NULLIF(TRIM(ps.contractor_name), '')) as contractor_display,
                u.name as auditor_name
         FROM audits a
         JOIN packages p ON a.package_id = p.id
         LEFT JOIN project_sections ps ON p.section_id = ps.id
         LEFT JOIN users u ON a.auditor_id = u.id
         WHERE a.id = $1`,
        [id]
      );

      if (auditResult.rows.length === 0) {
        throw new AppError('Audit not found', 404);
      }

      const audit = auditResult.rows[0];

      // ISO / Quality audits get a dedicated report (ISO 19011 style: audit-plan
      // header, conformance summary, findings by clause, OFIs, conclusion, sign-off).
      if ((audit.checklist_type || 'EHS') !== 'EHS') {
        return await this.buildIsoWordReport(audit, id, res);
      }

      // Get NC responses with evidence
      const ncResponses = await db.query(
        `SELECT ar.*, ai.sr_no, ai.audit_point, ai.standard_reference, ai.priority,
                s.code as section_code, s.name as section_name,
                c.code as category_code, c.name as category_name,
                COALESCE(
                  json_agg(
                    json_build_object(
                      'id', ae.id,
                      'fileName', ae.file_name,
                      'filePath', ae.file_path,
                      'fileType', ae.file_type
                    )
                  ) FILTER (WHERE ae.id IS NOT NULL), '[]'
                ) as evidence
         FROM audit_responses ar
         JOIN audit_items ai ON ar.audit_item_id = ai.id
         JOIN audit_sections s ON ai.section_id = s.id
         JOIN audit_categories c ON s.category_id = c.id
         LEFT JOIN audit_evidences ae ON ar.id = ae.response_id
         WHERE ar.audit_id = $1 AND ar.status = 'NC'
         GROUP BY ar.id, ai.sr_no, ai.audit_point, ai.standard_reference, ai.priority,
                  s.code, s.name, s.display_order, c.code, c.name, c.display_order
         ORDER BY c.display_order, s.display_order, ai.sr_no`,
        [id]
      );

      // Build document sections
      const docChildren: any[] = [];

      // Title
      docChildren.push(
        new Paragraph({
          text: 'EHS AUDIT REPORT',
          heading: HeadingLevel.HEADING_1,
          alignment: AlignmentType.CENTER,
          spacing: { after: 200 },
        })
      );

      // Audit info
      docChildren.push(
        new Paragraph({
          children: [
            new TextRun({ text: 'Audit Number: ', bold: true }),
            new TextRun({ text: audit.audit_number }),
          ],
          spacing: { after: 100 },
        }),
        new Paragraph({
          children: [
            new TextRun({ text: 'Package: ', bold: true }),
            new TextRun({ text: pkgLabel(audit) }),
          ],
          spacing: { after: 100 },
        }),
        new Paragraph({
          children: [
            new TextRun({ text: 'Audit Date: ', bold: true }),
            new TextRun({ text: audit.audit_date ? new Date(audit.audit_date).toLocaleDateString() : 'N/A' }),
          ],
          spacing: { after: 100 },
        }),
        new Paragraph({
          children: [
            new TextRun({ text: 'Auditor: ', bold: true }),
            new TextRun({ text: audit.auditor_name || 'N/A' }),
          ],
          spacing: { after: 300 },
        })
      );

      // Full checklist results (ALL items, every status, WITH their evidence
      // photos) so the Word export is a complete audit report — compliant items
      // included, not just the non-conformances.
      const allResponses = await db.query(
        `SELECT ar.status, ar.observation, ai.sr_no, ai.audit_point, ai.is_custom,
                c.code as category_code, c.name as category_name,
                COALESCE(
                  json_agg(
                    json_build_object('filePath', ae.file_path, 'fileType', ae.file_type)
                  ) FILTER (WHERE ae.id IS NOT NULL), '[]'
                ) as evidence
         FROM audit_responses ar
         JOIN audit_items ai ON ar.audit_item_id = ai.id
         JOIN audit_sections s ON ai.section_id = s.id
         JOIN audit_categories c ON s.category_id = c.id
         LEFT JOIN audit_evidences ae ON ar.id = ae.response_id
         WHERE ar.audit_id = $1
         GROUP BY ar.id, ar.status, ar.observation, ai.sr_no, ai.audit_point, ai.is_custom,
                  c.code, c.name, c.display_order, s.display_order
         ORDER BY c.display_order, s.display_order, ai.sr_no`,
        [id]
      );

      const statusMeta: Record<string, { label: string; color: string }> = {
        C: { label: 'Compliant', color: '008000' },
        NC: { label: 'Non-Compliant', color: 'C00000' },
        NA: { label: 'N/A', color: '666666' },
        NV: { label: 'Not Verified', color: 'ED7D31' },
      };

      // Pre-compress every evidence image ONCE (resize to max 1000px + JPEG q70)
      // so the report stays small even with dozens of full-resolution photos.
      // .rotate() applies EXIF orientation so phone photos aren't sideways.
      const compressedImages = new Map<string, { data: Buffer; width: number; height: number }>();
      const evidencePaths = new Set<string>();
      for (const r of allResponses.rows) {
        for (const ev of (r.evidence || [])) {
          if (ev.filePath && ev.fileType && ev.fileType.startsWith('image/')) {
            evidencePaths.add(ev.filePath);
          }
        }
      }
      await Promise.all(
        Array.from(evidencePaths).map(async (fp) => {
          try {
            const fullPath = path.resolve(fp);
            if (!fs.existsSync(fullPath)) return;
            const data = await sharp(fullPath)
              .rotate()
              .resize({ width: 1000, withoutEnlargement: true })
              .jpeg({ quality: 70 })
              .toBuffer();
            const meta = await sharp(data).metadata();
            compressedImages.set(fp, { data, width: meta.width || 1000, height: meta.height || 750 });
          } catch (err) {
            logger.warn(`Could not compress evidence image: ${fp}`);
          }
        })
      );

      // Return a scaled docx Paragraph for a (pre-compressed) evidence image
      const buildEvidenceImage = (filePath?: string, fileType?: string) => {
        if (!filePath || !fileType || !fileType.startsWith('image/')) return null;
        const img = compressedImages.get(filePath);
        if (!img) return null;
        const maxW = 130, maxH = 110;
        const scale = Math.min(maxW / img.width, maxH / img.height, 1);
        return new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 60 },
          children: [
            new ImageRun({
              data: img.data,
              transformation: { width: Math.round(img.width * scale), height: Math.round(img.height * scale) },
              type: 'jpg',
            }),
          ],
        });
      };

      // Group responses by category (preserving the audit's display order)
      const categoryGroups: { code: string; name: string; rows: any[] }[] = [];
      const catIndex = new Map<string, number>();
      for (const r of allResponses.rows) {
        // Items the auditor marked "Removed" (RM) are excluded from this audit
        // entirely: they must not appear in the report nor count toward totals.
        if (r.status === 'RM') continue;
        const key = `${r.category_code}|${r.category_name}`;
        if (!catIndex.has(key)) {
          catIndex.set(key, categoryGroups.length);
          categoryGroups.push({ code: r.category_code || '', name: r.category_name || '', rows: [] });
        }
        categoryGroups[catIndex.get(key)!].rows.push(r);
      }

      const countStatuses = (rows: any[]) => {
        let c = 0, nc = 0, na = 0, nv = 0;
        for (const r of rows) {
          if (r.status === 'C') c++;
          else if (r.status === 'NC') nc++;
          else if (r.status === 'NA') na++;
          else if (r.status === 'NV') nv++;
        }
        const denom = c + nc;
        const pct = denom > 0 ? Math.round((c / denom) * 1000) / 10 : null;
        return { c, nc, na, nv, total: rows.length, pct };
      };

      const mkHeaderCell = (text: string, size: number) =>
        new TableCell({
          shading: { fill: '1F4E79' },
          verticalAlign: VerticalAlign.CENTER,
          width: { size, type: WidthType.PERCENTAGE },
          children: [new Paragraph({ children: [new TextRun({ text, bold: true, color: 'FFFFFF', size: 20 })] })],
        });

      if (allResponses.rows.length > 0) {
        // ---------- Category Summary table ----------
        docChildren.push(
          new Paragraph({
            text: 'Category Summary',
            heading: HeadingLevel.HEADING_2,
            spacing: { before: 200, after: 200 },
          })
        );

        const numCell = (text: string, shading: string, bold = false, color = '000000') =>
          new TableCell({
            shading: { fill: shading },
            verticalAlign: VerticalAlign.CENTER,
            children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text, bold, color, size: 18 })] })],
          });

        const summaryHeader = new TableRow({
          tableHeader: true,
          children: [
            mkHeaderCell('Category', 44),
            mkHeaderCell('Items', 11),
            mkHeaderCell('Compliant', 13),
            mkHeaderCell('NC', 10),
            mkHeaderCell('N/A', 10),
            mkHeaderCell('Compliance %', 12),
          ],
        });

        const summaryRows = categoryGroups.map((g, i) => {
          const s = countStatuses(g.rows);
          const shading = i % 2 === 0 ? 'FFFFFF' : 'F5F5F5';
          return new TableRow({
            children: [
              new TableCell({
                shading: { fill: shading },
                verticalAlign: VerticalAlign.CENTER,
                children: [new Paragraph({ children: [new TextRun({ text: `${g.code}. ${g.name}`, size: 18 })] })],
              }),
              numCell(String(s.c + s.nc), shading),
              numCell(String(s.c), shading, false, '008000'),
              numCell(String(s.nc), shading, false, 'C00000'),
              numCell(String(s.na), shading),
              numCell(s.pct != null ? `${s.pct}%` : '-', shading, true),
            ],
          });
        });

        const overall = countStatuses(allResponses.rows);
        summaryRows.push(
          new TableRow({
            children: [
              new TableCell({ shading: { fill: 'DDEBF7' }, verticalAlign: VerticalAlign.CENTER, children: [new Paragraph({ children: [new TextRun({ text: 'Overall', bold: true, size: 18 })] })] }),
              numCell(String(overall.c + overall.nc), 'DDEBF7', true),
              numCell(String(overall.c), 'DDEBF7', true, '008000'),
              numCell(String(overall.nc), 'DDEBF7', true, 'C00000'),
              numCell(String(overall.na), 'DDEBF7', true),
              numCell(overall.pct != null ? `${overall.pct}%` : '-', 'DDEBF7', true),
            ],
          })
        );

        docChildren.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [summaryHeader, ...summaryRows] }));

        // ---------- Detailed checklist, one section per category ----------
        docChildren.push(
          new Paragraph({
            text: 'Detailed Checklist by Category',
            heading: HeadingLevel.HEADING_2,
            spacing: { before: 400, after: 100 },
          })
        );

        for (const g of categoryGroups) {
          const s = countStatuses(g.rows);

          docChildren.push(
            new Paragraph({
              spacing: { before: 300, after: 100 },
              keepNext: true,
              children: [
                new TextRun({ text: `${g.code}. ${g.name}`, bold: true, size: 26, color: '1F4E79' }),
                new TextRun({ text: `   —   ${s.pct != null ? s.pct + '%' : 'N/A'} (${s.c} Compliant, ${s.nc} NC)`, size: 20, color: '666666' }),
              ],
            })
          );

          const header = new TableRow({
            tableHeader: true,
            children: [
              mkHeaderCell('S.No', 6),
              mkHeaderCell('Audit Point', 36),
              mkHeaderCell('Status', 12),
              mkHeaderCell('Observation', 18),
              mkHeaderCell('Evidence', 28),
            ],
          });

          const rows = g.rows.map((r: any, idx: number) => {
            const meta = statusMeta[r.status] || { label: r.status || '-', color: '000000' };
            const shading = idx % 2 === 0 ? 'FFFFFF' : 'F5F5F5';
            const cell = (children: Paragraph[]) =>
              new TableCell({ shading: { fill: shading }, verticalAlign: VerticalAlign.TOP, children });

            const evParas: Paragraph[] = [];
            for (const ev of (r.evidence || [])) {
              const p = buildEvidenceImage(ev.filePath, ev.fileType);
              if (p) evParas.push(p);
            }
            if (evParas.length === 0) {
              evParas.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: '-', color: '999999', size: 16 })] }));
            }

            return new TableRow({
              children: [
                cell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: String(idx + 1), size: 18 })] })]),
                cell([new Paragraph({ children: [new TextRun({ text: (r.audit_point || '') + (r.is_custom ? '  [Added]' : ''), size: 18 })] })]),
                cell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: meta.label, bold: true, color: meta.color, size: 18 })] })]),
                cell([new Paragraph({ children: [new TextRun({ text: r.observation || '', size: 18 })] })]),
                cell(evParas),
              ],
            });
          });

          docChildren.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [header, ...rows] }));
        }
      } else {
        docChildren.push(
          new Paragraph({
            text: 'No responses recorded for this audit yet.',
            alignment: AlignmentType.CENTER,
            spacing: { before: 100, after: 100 },
          })
        );
      }

      // NC Observations heading
      docChildren.push(
        new Paragraph({
          text: 'Non-Compliance Observations',
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 200, after: 200 },
        })
      );

      // Table header row
      const headerRow = new TableRow({
        tableHeader: true,
        children: [
          new TableCell({
            width: { size: 5, type: WidthType.PERCENTAGE },
            shading: { fill: 'CCCCCC' },
            verticalAlign: VerticalAlign.CENTER,
            children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'S.No', bold: true })] })],
          }),
          new TableCell({
            width: { size: 25, type: WidthType.PERCENTAGE },
            shading: { fill: 'CCCCCC' },
            verticalAlign: VerticalAlign.CENTER,
            children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'Evidence Photo', bold: true })] })],
          }),
          new TableCell({
            width: { size: 10, type: WidthType.PERCENTAGE },
            shading: { fill: 'CCCCCC' },
            verticalAlign: VerticalAlign.CENTER,
            children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'Risk Level', bold: true })] })],
          }),
          new TableCell({
            width: { size: 35, type: WidthType.PERCENTAGE },
            shading: { fill: 'CCCCCC' },
            verticalAlign: VerticalAlign.CENTER,
            children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'Reference & Recommendation', bold: true })] })],
          }),
          new TableCell({
            width: { size: 25, type: WidthType.PERCENTAGE },
            shading: { fill: 'CCCCCC' },
            verticalAlign: VerticalAlign.CENTER,
            children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'Remarks', bold: true })] })],
          }),
        ],
      });

      // Data rows
      const dataRows: TableRow[] = [];
      let serialNo = 1;

      for (const response of ncResponses.rows) {
        const evidence = response.evidence || [];
        const photoChildren: any[] = [];

        // Embed the pre-compressed photos with proper aspect ratio
        for (const photo of evidence) {
          if (photo.filePath && photo.fileType && photo.fileType.startsWith('image/')) {
            const img = compressedImages.get(photo.filePath);
            if (img) {
              const maxW = 150, maxH = 120;
              const scale = Math.min(maxW / img.width, maxH / img.height, 1);
              photoChildren.push(
                new Paragraph({
                  children: [
                    new ImageRun({
                      data: img.data,
                      transformation: { width: Math.round(img.width * scale), height: Math.round(img.height * scale) },
                      type: 'jpg',
                    }),
                  ],
                  alignment: AlignmentType.CENTER,
                  spacing: { after: 100 },
                })
              );
            }
          }
        }

        if (photoChildren.length === 0) {
          photoChildren.push(new Paragraph({ children: [new TextRun({ text: 'No photo', italics: true })] , alignment: AlignmentType.CENTER }));
        }

        // Determine risk level (P1 = High/Critical, P2 = Low/Medium)
        const riskLevel = ['P1', 'Critical', 'High'].includes(response.risk_rating) ? 'P1' : 'P2';

        // Reference and recommendation
        const reference = `${response.section_code || ''}: ${response.audit_point || ''}`;
        const standardRef = response.standard_reference ? `\nRef: ${response.standard_reference}` : '';

        dataRows.push(
          new TableRow({
            children: [
              // S.No
              new TableCell({
                verticalAlign: VerticalAlign.CENTER,
                children: [new Paragraph({ text: String(serialNo), alignment: AlignmentType.CENTER })],
              }),
              // Evidence Photo
              new TableCell({
                verticalAlign: VerticalAlign.CENTER,
                children: photoChildren,
              }),
              // Risk Level
              new TableCell({
                verticalAlign: VerticalAlign.CENTER,
                children: [
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                      new TextRun({
                        text: riskLevel,
                        bold: true,
                        color: riskLevel === 'P1' ? 'FF0000' : 'FFA500',
                      }),
                    ],
                  }),
                ],
              }),
              // Reference & Recommendation
              new TableCell({
                verticalAlign: VerticalAlign.TOP,
                children: [
                  new Paragraph({ children: [new TextRun({ text: reference })] }),
                  ...(standardRef ? [new Paragraph({ children: [new TextRun({ text: standardRef, italics: true, size: 20 })] })] : []),
                ],
              }),
              // Remarks
              new TableCell({
                verticalAlign: VerticalAlign.TOP,
                children: [
                  new Paragraph({ children: [new TextRun({ text: response.observation || '' })] }),
                  ...(response.remarks ? [new Paragraph({ spacing: { before: 100 }, children: [new TextRun({ text: response.remarks })] })] : []),
                ],
              }),
            ],
          })
        );
        serialNo++;
      }

      // Create table
      if (dataRows.length > 0) {
        const table = new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [headerRow, ...dataRows],
        });
        docChildren.push(table);
      } else {
        docChildren.push(
          new Paragraph({
            text: 'No non-compliance observations found.',
            alignment: AlignmentType.CENTER,
            spacing: { before: 200 },
          })
        );
      }

      // Summary section
      docChildren.push(
        new Paragraph({
          text: 'Summary',
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 400, after: 200 },
        }),
        new Paragraph({
          children: [
            // Total = only the items that count toward compliance (Compliant +
            // Non-Compliant). NA / Not-Verified / Removed / unanswered are excluded,
            // so the numbers below always add up to this total.
            new TextRun({ text: 'Total Items: ', bold: true }),
            new TextRun({ text: String((audit.compliant_count || 0) + (audit.non_compliant_count || 0)) }),
          ],
          spacing: { after: 100 },
        }),
        new Paragraph({
          children: [
            new TextRun({ text: 'Compliant: ', bold: true }),
            new TextRun({ text: String(audit.compliant_count || 0) }),
          ],
          spacing: { after: 100 },
        }),
        new Paragraph({
          children: [
            new TextRun({ text: 'Non-Compliant: ', bold: true }),
            new TextRun({ text: String(audit.non_compliant_count || 0) }),
          ],
          spacing: { after: 100 },
        }),
        new Paragraph({
          children: [
            new TextRun({ text: 'Compliance Percentage: ', bold: true }),
            new TextRun({ text: `${audit.compliance_percentage || 0}%` }),
          ],
        })
      );

      // Create document
      const doc = new Document({
        sections: [
          {
            properties: {},
            children: docChildren,
          },
        ],
      });

      // Generate buffer
      const buffer = await Packer.toBuffer(doc);

      // Send response
      const fileName = `${audit.audit_number}-Report.docx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(buffer);
    } catch (error) {
      next(error);
    }
  };

  /**
   * ISO / Quality findings report (Word, A3 landscape) — the ISO variant of
   * exportNCReport. Lists Nonconformities (clause · requirement · observation ·
   * evidence · Major/Minor severity · corrective action + blank follow-up columns),
   * a conformance summary, and a separate Opportunities for Improvement list.
   */
  private buildIsoNcReport = async (audit: any, id: string, res: Response) => {
    const ctRes = await db.query(`SELECT name FROM checklist_types WHERE code = $1`, [audit.checklist_type]);
    const standardName = ctRes.rows[0]?.name || audit.checklist_type;
    const auditDate = audit.audit_date ? new Date(audit.audit_date) : new Date();
    const monthYear = auditDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

    const findRes = await db.query(
      `SELECT ar.status, ar.observation, ar.remarks, ar.risk_rating, ai.audit_point, ai.standard_reference,
              s.code AS section_code, c.code AS category_code, c.name AS category_name,
              COALESCE(json_agg(json_build_object('filePath', ae.file_path, 'fileType', ae.file_type))
                       FILTER (WHERE ae.id IS NOT NULL), '[]') AS evidence
       FROM audit_responses ar
       JOIN audit_items ai ON ar.audit_item_id = ai.id
       JOIN audit_sections s ON ai.section_id = s.id
       JOIN audit_categories c ON s.category_id = c.id
       LEFT JOIN audit_evidences ae ON ar.id = ae.response_id
       WHERE ar.audit_id = $1 AND ar.status IN ('NC','OFI')
       GROUP BY ar.id, ar.status, ar.observation, ar.remarks, ar.risk_rating, ai.audit_point, ai.standard_reference,
                s.code, s.display_order, c.code, c.name, c.display_order, ai.sr_no
       ORDER BY c.display_order, s.display_order, ai.sr_no`,
      [id]
    );
    const ncRows = findRes.rows.filter((r: any) => r.status === 'NC');
    const ofiRows = findRes.rows.filter((r: any) => r.status === 'OFI');
    const severity = (rr: string) => (['P1', 'Critical', 'High'].includes(rr) ? 'Major' : 'Minor');

    // Compress evidence images once.
    const compressed = new Map<string, { data: Buffer; width: number; height: number }>();
    const paths = new Set<string>();
    for (const r of findRes.rows) for (const ev of (r.evidence || [])) if (ev.filePath && ev.fileType?.startsWith('image/')) paths.add(ev.filePath);
    await Promise.all(Array.from(paths).map(async (fp) => {
      try {
        const full = path.resolve(fp);
        if (!fs.existsSync(full)) return;
        const data = await sharp(full).rotate().resize({ width: 1000, withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
        const m = await sharp(data).metadata();
        compressed.set(fp, { data, width: m.width || 1000, height: m.height || 750 });
      } catch { logger.warn(`ISO NC report: could not compress ${fp}`); }
    }));
    const photoParas = (evidence: any[]): Paragraph[] => {
      const out: Paragraph[] = [];
      for (const ev of (evidence || [])) {
        const img = ev.filePath && compressed.get(ev.filePath);
        if (!img) continue;
        const s = Math.min(150 / img.width, 120 / img.height, 1);
        out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 60 },
          children: [new ImageRun({ data: img.data, transformation: { width: Math.round(img.width * s), height: Math.round(img.height * s) }, type: 'jpg' })] }));
      }
      return out.length ? out : [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: '-', color: '999999' })] })];
    };

    const hCell = (text: string, size: number, opts: { rowSpan?: number; columnSpan?: number } = {}) =>
      new TableCell({ width: { size, type: WidthType.PERCENTAGE }, shading: { fill: '1F4E79', type: ShadingType.CLEAR }, verticalAlign: VerticalAlign.CENTER, rowSpan: opts.rowSpan, columnSpan: opts.columnSpan,
        children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text, bold: true, color: 'FFFFFF', size: 18 })] })] });

    const tableRows: TableRow[] = [
      new TableRow({ tableHeader: true, children: [
        hCell('S. No', 4, { rowSpan: 2 }), hCell('Clause & Requirement', 22, { rowSpan: 2 }),
        hCell('Nonconformity (Observation)', 22, { rowSpan: 2 }), hCell('Evidence Photos', 14, { rowSpan: 2 }),
        hCell('Severity', 6, { rowSpan: 2 }), hCell('Corrective Action / Remarks', 16, { rowSpan: 2 }),
        hCell('Follow up 1', 8, { columnSpan: 2 }), hCell('Follow up 2', 8, { columnSpan: 2 }),
      ]}),
      new TableRow({ tableHeader: true, children: [hCell('Date', 4), hCell('Status', 4), hCell('Date', 4), hCell('Status', 4)] }),
    ];
    const followUp = (shade: string) => [4, 4, 4, 4].map((w) => new TableCell({ width: { size: w, type: WidthType.PERCENTAGE }, shading: { fill: shade, type: ShadingType.CLEAR }, verticalAlign: VerticalAlign.TOP, children: [new Paragraph({ children: [new TextRun({ text: '', size: 18 })] })] }));

    let sn = 1;
    for (const r of ncRows) {
      const shade = sn % 2 === 0 ? 'F5F5F5' : 'FFFFFF';
      const sev = severity(r.risk_rating);
      const cell = (children: Paragraph[], v: any = VerticalAlign.TOP) => new TableCell({ shading: { fill: shade, type: ShadingType.CLEAR }, verticalAlign: v, children });
      tableRows.push(new TableRow({ children: [
        cell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: String(sn), bold: true, size: 20 })] })], VerticalAlign.CENTER),
        cell([new Paragraph({ children: [new TextRun({ text: `${r.category_code}. ${r.category_name}`, bold: true, size: 18 })] }),
              new Paragraph({ children: [new TextRun({ text: (r.standard_reference ? `Ref: ${r.standard_reference}  ` : '') + (r.audit_point || ''), size: 18 })] })]),
        cell([new Paragraph({ children: [new TextRun({ text: r.observation || '—', size: 18 })] })]),
        cell(photoParas(r.evidence), VerticalAlign.CENTER),
        cell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: sev, bold: true, color: sev === 'Major' ? 'FF0000' : 'FFA500', size: 20 })] })], VerticalAlign.CENTER),
        cell(r.remarks ? [new Paragraph({ children: [new TextRun({ text: r.remarks, size: 18 })] })] : [new Paragraph({ children: [new TextRun({ text: '', size: 18 })] })]),
        ...followUp(shade),
      ]}));
      sn++;
    }

    const docChildren: any[] = [];
    docChildren.push(new Paragraph({ spacing: { before: 200, after: 300 }, children: [new TextRun({ text: 'Annexure - Audit Findings (Nonconformities)', bold: true, size: 32 })] }));
    if (ncRows.length > 0) {
      docChildren.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: tableRows }));
    } else {
      docChildren.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 400, after: 400 }, children: [new TextRun({ text: 'No nonconformities were raised for this audit.', italics: true, size: 24 })] }));
    }

    // Summary
    const major = ncRows.filter((r: any) => severity(r.risk_rating) === 'Major').length;
    docChildren.push(
      new Paragraph({ spacing: { before: 400, after: 200 }, children: [new TextRun({ text: 'Summary', bold: true, size: 28 })] }),
      new Paragraph({ spacing: { after: 100 }, children: [new TextRun({ text: 'Total Nonconformities: ', bold: true, size: 22 }), new TextRun({ text: String(ncRows.length), size: 22 })] }),
      new Paragraph({ spacing: { after: 100 }, children: [new TextRun({ text: 'Major: ', bold: true, color: 'FF0000', size: 22 }), new TextRun({ text: String(major), size: 22 }), new TextRun({ text: '    Minor: ', bold: true, color: 'FFA500', size: 22 }), new TextRun({ text: String(ncRows.length - major), size: 22 })] }),
      new Paragraph({ spacing: { after: 100 }, children: [new TextRun({ text: 'Opportunities for Improvement: ', bold: true, color: '0070C0', size: 22 }), new TextRun({ text: String(ofiRows.length), size: 22 })] }),
      new Paragraph({ children: [new TextRun({ text: 'Conformance: ', bold: true, size: 22 }), new TextRun({ text: `${audit.compliance_percentage != null ? audit.compliance_percentage : 0}%`, size: 22 })] }),
    );

    // OFI list
    docChildren.push(new Paragraph({ spacing: { before: 400, after: 150 }, children: [new TextRun({ text: 'Opportunities for Improvement', bold: true, size: 28 })] }));
    if (ofiRows.length === 0) {
      docChildren.push(new Paragraph({ children: [new TextRun({ text: 'None noted.', italics: true, size: 22 })] }));
    } else {
      ofiRows.forEach((r: any, i: number) => docChildren.push(new Paragraph({ spacing: { after: 80 }, children: [
        new TextRun({ text: `${i + 1}. `, bold: true, size: 20 }),
        new TextRun({ text: `[${r.category_code}. ${r.category_name}${r.standard_reference ? ' / ' + r.standard_reference : ''}] `, bold: true, color: '0070C0', size: 20 }),
        new TextRun({ text: r.audit_point || '', size: 20 }),
        ...(r.observation ? [new TextRun({ text: ` — ${r.observation}`, italics: true, size: 20 })] : []),
      ] })));
    }

    // Header (logo + standard title)
    const headerContent: Paragraph[] = [];
    if (fs.existsSync(PROTECTHER_LOGO)) {
      try {
        const logoData = fs.readFileSync(PROTECTHER_LOGO);
        let lw = 1920, lh = 540;
        if (logoData[0] === 0x89 && logoData[1] === 0x50) { lw = logoData.readUInt32BE(16); lh = logoData.readUInt32BE(20); }
        const sc = Math.min(200 / lw, 60 / lh);
        headerContent.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 100 }, children: [new ImageRun({ data: logoData, transformation: { width: Math.round(lw * sc), height: Math.round(lh * sc) }, type: 'png' })] }));
      } catch { logger.warn('ISO NC report: could not load logo'); }
    }
    headerContent.push(
      new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 100 }, children: [new TextRun({ text: `${standardName} — Audit Findings`, bold: true, size: 32, color: '1F4E79' })] }),
      new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 50 }, children: [new TextRun({ text: `${audit.project_name || 'Project'} | ${monthYear}`, size: 22, color: '666666' })] }),
      new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `Package: ${pkgLabel(audit)}${audit.auditee ? '  |  Auditee: ' + audit.auditee : ''}`, size: 20, color: '888888' })] }),
    );

    const doc = new Document({ sections: [{
      properties: { page: { size: { orientation: PageOrientation.LANDSCAPE, width: convertMillimetersToTwip(297), height: convertMillimetersToTwip(420) }, margin: { top: convertInchesToTwip(1), bottom: convertInchesToTwip(0.75), left: convertInchesToTwip(0.5), right: convertInchesToTwip(0.5) } } },
      headers: { default: new Header({ children: headerContent }) },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'PROTECTHER Safety Consultants | ', size: 18, color: '666666' }), new TextRun({ text: 'Page ', size: 18 }), new TextRun({ children: [PageNumber.CURRENT], size: 18 }), new TextRun({ text: ' of ', size: 18 }), new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 18 })] })] }) },
      children: docChildren,
    }] });

    const buffer = await Packer.toBuffer(doc);
    const fileName = `Audit-Findings-${audit.audit_number}-${monthYear.replace(' ', '-')}.docx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  };

  // Export NC Observations Report - Professional format with logos and page numbers
  exportNCReport = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      await assertAuditAccess(id, req);

      // Get audit details with project info (LEFT JOIN so an audit whose package
      // has no project still resolves instead of a misleading 404)
      const auditResult = await db.query(
        `SELECT a.*, p.code as package_code, p.name as package_name,
               ps.code as section_code, ps.name as section_name,
               (SELECT fy_start_month FROM projects WHERE id = p.project_id) AS fy_start_month,
               COALESCE(NULLIF(TRIM(p.contractor_name), ''), NULLIF(TRIM(ps.contractor_name), '')) as contractor_display,
                pr.name as project_name, pr.client_name,
                u.name as auditor_name
         FROM audits a
         JOIN packages p ON a.package_id = p.id
         LEFT JOIN project_sections ps ON p.section_id = ps.id
         LEFT JOIN projects pr ON p.project_id = pr.id
         LEFT JOIN users u ON a.auditor_id = u.id
         WHERE a.id = $1`,
        [id]
      );

      if (auditResult.rows.length === 0) {
        throw new AppError('Audit not found', 404);
      }

      const audit = auditResult.rows[0];

      // ISO / Quality audits get an ISO-styled findings report (Nonconformity
      // terminology, Major/Minor severity, clause refs, OFI list).
      if ((audit.checklist_type || 'EHS') !== 'EHS') {
        return await this.buildIsoNcReport(audit, id, res);
      }

      const auditDate = audit.audit_date ? new Date(audit.audit_date) : new Date();
      const monthYear = auditDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

      // Get NC responses with evidence
      const ncResponses = await db.query(
        `SELECT ar.*, ai.sr_no, ai.audit_point, ai.standard_reference, ai.evidence_required, ai.priority,
                s.code as section_code, s.name as section_name,
                c.code as category_code, c.name as category_name,
                COALESCE(
                  json_agg(
                    json_build_object(
                      'id', ae.id,
                      'fileName', ae.file_name,
                      'filePath', ae.file_path,
                      'fileType', ae.file_type
                    )
                  ) FILTER (WHERE ae.id IS NOT NULL), '[]'
                ) as evidence
         FROM audit_responses ar
         JOIN audit_items ai ON ar.audit_item_id = ai.id
         JOIN audit_sections s ON ai.section_id = s.id
         JOIN audit_categories c ON s.category_id = c.id
         LEFT JOIN audit_evidences ae ON ar.id = ae.response_id
         WHERE ar.audit_id = $1 AND ar.status = 'NC'
         GROUP BY ar.id, ai.sr_no, ai.audit_point, ai.standard_reference, ai.evidence_required, ai.priority,
                  s.code, s.name, s.display_order, c.code, c.name, c.display_order
         ORDER BY c.display_order, s.display_order, ai.sr_no`,
        [id]
      );

      // Pre-compress every NC evidence image ONCE (resize to max 1000px + JPEG
      // q70, EXIF-rotated) so the report stays small even with many photos.
      const compressedImages = new Map<string, { data: Buffer; width: number; height: number }>();
      const ncEvidencePaths = new Set<string>();
      for (const r of ncResponses.rows) {
        for (const ev of (r.evidence || [])) {
          if (ev.filePath && ev.fileType && ev.fileType.startsWith('image/')) {
            ncEvidencePaths.add(ev.filePath);
          }
        }
      }
      await Promise.all(
        Array.from(ncEvidencePaths).map(async (fp) => {
          try {
            const fullPath = path.resolve(fp);
            if (!fs.existsSync(fullPath)) return;
            const data = await sharp(fullPath)
              .rotate()
              .resize({ width: 1000, withoutEnlargement: true })
              .jpeg({ quality: 70 })
              .toBuffer();
            const meta = await sharp(data).metadata();
            compressedImages.set(fp, { data, width: meta.width || 1000, height: meta.height || 750 });
          } catch (err) {
            logger.warn(`Could not compress NC evidence image: ${fp}`);
          }
        })
      );

      // Scale image to fit within max dimensions while preserving aspect ratio
      const scaleImage = (origWidth: number, origHeight: number, maxWidth: number, maxHeight: number) => {
        const widthRatio = maxWidth / origWidth;
        const heightRatio = maxHeight / origHeight;
        const scale = Math.min(widthRatio, heightRatio, 1); // Don't upscale
        return {
          width: Math.round(origWidth * scale),
          height: Math.round(origHeight * scale),
        };
      };

      // Try to load PROTECTHER logo
      let logoImage: Buffer | null = null;
      if (fs.existsSync(PROTECTHER_LOGO)) {
        logoImage = fs.readFileSync(PROTECTHER_LOGO);
      }

      // Build table rows
      const tableRows: TableRow[] = [];

      // Header cell helper — dark-blue fill, centered white bold text.
      // rowSpan/colSpan let the "Follow up" columns sit above two sub-columns.
      const hCell = (
        text: string,
        size: number,
        opts: { rowSpan?: number; columnSpan?: number } = {}
      ) =>
        new TableCell({
          width: { size, type: WidthType.PERCENTAGE },
          shading: { fill: '1F4E79', type: ShadingType.CLEAR },
          verticalAlign: VerticalAlign.CENTER,
          rowSpan: opts.rowSpan,
          columnSpan: opts.columnSpan,
          children: [
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [new TextRun({ text, bold: true, color: 'FFFFFF', size: 18 })],
            }),
          ],
        });

      // Two-row header. Existing columns span both rows; the two Follow-up
      // columns span two sub-columns each (Date | Remark).
      tableRows.push(
        new TableRow({
          tableHeader: true,
          height: { value: 400, rule: 'atLeast' as const },
          children: [
            hCell('S. No', 3, { rowSpan: 2 }),
            hCell('Reference Clause No.', 15, { rowSpan: 2 }),
            hCell('Observations', 16, { rowSpan: 2 }),
            hCell('Evidence Photos', 12, { rowSpan: 2 }),
            hCell('Risk Level', 4, { rowSpan: 2 }),
            hCell('Recommendation', 16, { rowSpan: 2 }),
            hCell('Evidence Photos & Remarks', 12, { rowSpan: 2 }),
            hCell('Follow up 1', 8, { columnSpan: 2 }),
            hCell('Follow up 2', 8, { columnSpan: 2 }),
            hCell('Remark', 6, { rowSpan: 2 }),
          ],
        })
      );
      tableRows.push(
        new TableRow({
          tableHeader: true,
          height: { value: 300, rule: 'atLeast' as const },
          children: [
            hCell('Date', 4),
            hCell('Open / close', 4),
            hCell('Date', 4),
            hCell('Open / close', 4),
          ],
        })
      );

      // Blank Follow-up cells (FU1 Date | FU1 Remark | FU2 Date | FU2 Remark).
      // Left empty on purpose so the date and remark can be written by hand on
      // each follow-up visit. Widths match the sub-header above.
      const followUpCells = (rowShading: string) =>
        [4, 4, 4, 4].map(
          (w) =>
            new TableCell({
              width: { size: w, type: WidthType.PERCENTAGE },
              shading: { fill: rowShading, type: ShadingType.CLEAR },
              verticalAlign: VerticalAlign.TOP,
              children: [new Paragraph({ children: [new TextRun({ text: '', size: 18 })] })],
            })
        );

      // Data rows
      let serialNo = 1;
      for (const response of ncResponses.rows) {
        const evidence = response.evidence || [];
        const imagePhotos: any[] = [];

        // Load ALL evidence photos into the single EVIDENCE PHOTOS column so that
        // every photo for one NC sits in the same cell. (Previously photos were
        // split odd→left / even→right, scattering the 2nd photo into the
        // "Evidence Photos & Remarks" column and confusing readers.)
        const leftPhotos: any[] = [];

        for (const photo of evidence) {
          if (photo.filePath && photo.fileType && photo.fileType.startsWith('image/')) {
            const imageInfo = compressedImages.get(photo.filePath);
            if (imageInfo) {
              // Scale to fit max 140x120 while preserving aspect ratio
              const scaled = scaleImage(imageInfo.width, imageInfo.height, 140, 120);

              leftPhotos.push(
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  spacing: { after: 100 },
                  children: [
                    new ImageRun({
                      data: imageInfo.data,
                      transformation: { width: scaled.width, height: scaled.height },
                      type: 'jpg',
                    }),
                  ],
                })
              );
            }
          }
        }

        // If no photos, add placeholder
        if (leftPhotos.length === 0) {
          leftPhotos.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              children: [new TextRun({ text: 'No photo', italics: true, color: '666666' })],
            })
          );
        }

        // Determine risk level: High/Critical -> P1, Major/Minor -> P2
        // (unified with exportToWord's mapping)
        const riskRating = response.risk_rating || 'P2';
        const isP1 = ['P1', 'Critical', 'High'].includes(riskRating);
        const riskLevelText = isP1 ? 'P1' : 'P2';
        const riskColor = isP1 ? 'FF0000' : 'FF8C00'; // Red for P1, Orange for P2

        // REFERENCE CLAUSE NO. column: category (bold) + the standard clause.
        const refClauseChildren: Paragraph[] = [
          new Paragraph({
            spacing: { after: 60 },
            children: [new TextRun({ text: response.category_name || '', bold: true, size: 18 })],
          }),
        ];
        if (response.standard_reference) {
          refClauseChildren.push(
            new Paragraph({
              children: [
                new TextRun({ text: 'Reference: ', bold: true, size: 18 }),
                new TextRun({ text: response.standard_reference, italics: true, size: 18 }),
              ],
            })
          );
        }

        // OBSERVATIONS column: the auditor's finding.
        const observationChildren: Paragraph[] = [
          new Paragraph({
            children: [new TextRun({ text: response.observation || '—', size: 18 })],
          }),
        ];

        // RECOMMENDATION column: the checkpoint / requirement (what should be).
        const recommendationChildren: Paragraph[] = [
          new Paragraph({
            children: [new TextRun({ text: response.audit_point || '', size: 18 })],
          }),
        ];

        // Build remarks column content. Photos now all live in the EVIDENCE
        // PHOTOS column, so this column holds remarks only (otherwise left blank
        // for hand-written follow-up closure notes).
        const remarksChildren: Paragraph[] = [];

        // Add remarks text if present
        if (response.remarks) {
          remarksChildren.push(
            new Paragraph({
              spacing: { before: 100, after: 60 },
              children: [
                new TextRun({ text: 'Remarks: ', bold: true, size: 18 }),
                new TextRun({ text: response.remarks, size: 18 }),
              ],
            })
          );
        }

        // Alternate row background for better readability
        const rowShading = serialNo % 2 === 0 ? 'F5F5F5' : 'FFFFFF';

        // Create data row — columns: S.No | Reference Clause No. | Observations |
        // Evidence Photos | Risk Level | Recommendation | Evidence Photos & Remarks
        // | Follow up 1 (Date|Open/close) | Follow up 2 (Date|Open/close) | Remark
        const cell = (children: Paragraph[], valign: typeof VerticalAlign.TOP | typeof VerticalAlign.CENTER = VerticalAlign.TOP) =>
          new TableCell({
            shading: { fill: rowShading, type: ShadingType.CLEAR },
            verticalAlign: valign,
            children,
          });
        const dataRow = new TableRow({
          children: [
            // S. No
            cell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: String(serialNo), bold: true, size: 22 })] })], VerticalAlign.CENTER),
            // Reference Clause No.
            cell(refClauseChildren),
            // Observations
            cell(observationChildren),
            // Evidence Photos
            cell(leftPhotos, VerticalAlign.CENTER),
            // Risk Level
            cell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: riskLevelText, bold: true, color: riskColor, size: 24 })] })], VerticalAlign.CENTER),
            // Recommendation
            cell(recommendationChildren),
            // Evidence Photos & Remarks
            cell(remarksChildren.length > 0 ? remarksChildren : [
              new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: '-', color: '666666' })] }),
            ]),
            // Follow up 1 & 2 — Date | Open/close (blank, filled by hand on revisits)
            ...followUpCells(rowShading),
            // Trailing Remark column (blank)
            new TableCell({
              width: { size: 6, type: WidthType.PERCENTAGE },
              shading: { fill: rowShading, type: ShadingType.CLEAR },
              verticalAlign: VerticalAlign.TOP,
              children: [new Paragraph({ children: [new TextRun({ text: '', size: 18 })] })],
            }),
          ],
        });

        tableRows.push(dataRow);
        serialNo++;
      }

      // Create NC observations table
      const ncTable = new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: tableRows,
      });

      // Build document sections (children)
      const docChildren: any[] = [];

      // Section heading
      docChildren.push(
        new Paragraph({
          spacing: { before: 200, after: 300 },
          alignment: AlignmentType.LEFT,
          children: [
            new TextRun({ text: 'Annexure - Audit Findings', bold: true, size: 32 }),
          ],
        })
      );

      // Add table or "no observations" message
      if (ncResponses.rows.length > 0) {
        docChildren.push(ncTable);
      } else {
        docChildren.push(
          new Paragraph({
            alignment: AlignmentType.CENTER,
            spacing: { before: 400, after: 400 },
            children: [
              new TextRun({ text: 'No non-compliance observations found for this audit.', italics: true, size: 24 }),
            ],
          })
        );
      }

      // Summary statistics
      docChildren.push(
        new Paragraph({
          spacing: { before: 400, after: 200 },
          children: [new TextRun({ text: 'Summary', bold: true, size: 28 })],
        })
      );

      // Count P1 and P2 (same mapping as the Risk Level column; legacy Critical/High = P1)
      const p1Count = ncResponses.rows.filter(
        (r: any) => ['P1', 'Critical', 'High'].includes(r.risk_rating)
      ).length;
      const p2Count = ncResponses.rows.length - p1Count;

      docChildren.push(
        new Paragraph({
          spacing: { after: 100 },
          children: [
            new TextRun({ text: 'Total NC Observations: ', bold: true, size: 22 }),
            new TextRun({ text: String(ncResponses.rows.length), size: 22 }),
          ],
        }),
        new Paragraph({
          spacing: { after: 100 },
          children: [
            new TextRun({ text: 'P1 (High priority): ', bold: true, color: 'FF0000', size: 22 }),
            new TextRun({ text: String(p1Count), size: 22 }),
          ],
        }),
        new Paragraph({
          spacing: { after: 100 },
          children: [
            new TextRun({ text: 'P2 (Low priority): ', bold: true, color: 'FF8C00', size: 22 }),
            new TextRun({ text: String(p2Count), size: 22 }),
          ],
        })
      );

      // Build header content with logo
      const headerContent: Paragraph[] = [];

      // Add logo if exists
      if (fs.existsSync(PROTECTHER_LOGO)) {
        try {
          const logoData = fs.readFileSync(PROTECTHER_LOGO);
          // Get logo dimensions
          let logoWidth = 1920, logoHeight = 540; // Default for this logo
          if (logoData[0] === 0x89 && logoData[1] === 0x50) { // PNG
            logoWidth = logoData.readUInt32BE(16);
            logoHeight = logoData.readUInt32BE(20);
          }
          // Scale logo to fit header (max width 200px)
          const scale = Math.min(200 / logoWidth, 60 / logoHeight);
          const scaledWidth = Math.round(logoWidth * scale);
          const scaledHeight = Math.round(logoHeight * scale);

          headerContent.push(
            new Paragraph({
              alignment: AlignmentType.CENTER,
              spacing: { after: 100 },
              children: [
                new ImageRun({
                  data: logoData,
                  transformation: { width: scaledWidth, height: scaledHeight },
                  type: 'png',
                }),
              ],
            })
          );
        } catch (err) {
          logger.warn('Could not load logo for header');
        }
      }

      // Title row
      headerContent.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 100 },
          children: [
            new TextRun({
              text: 'EHS AUDIT REPORT',
              bold: true,
              size: 32,
              color: '1F4E79',
            }),
          ],
        })
      );

      // Project and date info
      headerContent.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { after: 50 },
          children: [
            new TextRun({
              text: `${audit.project_name || 'Project'} | ${monthYear}`,
              size: 22,
              color: '666666',
            }),
          ],
        })
      );

      // Package info
      headerContent.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          children: [
            new TextRun({
              text: `Package: ${pkgLabel(audit)}`,
              size: 20,
              color: '888888',
            }),
          ],
        })
      );

      // Create document with header and footer
      const doc = new Document({
        sections: [
          {
            properties: {
              page: {
                // Landscape A3 (420 x 297mm) — the extra width fits the 10-column
                // Audit Findings layout (Reference Clause / Observations / Photos /
                // Risk / Recommendation / Remarks / Follow-up 1&2 / Remark) without
                // cramping. Pass A3 portrait dims (297 x 420mm); the docx library
                // swaps width/height itself when orientation is LANDSCAPE. A3 is the
                // largest practical size — bigger (A2/A1) won't print on office/site printers.
                size: {
                  orientation: PageOrientation.LANDSCAPE,
                  width: convertMillimetersToTwip(297),
                  height: convertMillimetersToTwip(420),
                },
                margin: {
                  top: convertInchesToTwip(1),
                  bottom: convertInchesToTwip(0.75),
                  left: convertInchesToTwip(0.5),
                  right: convertInchesToTwip(0.5),
                },
              },
            },
            headers: {
              default: new Header({
                children: headerContent,
              }),
            },
            footers: {
              default: new Footer({
                children: [
                  new Paragraph({
                    alignment: AlignmentType.CENTER,
                    children: [
                      new TextRun({ text: 'PROTECTHER Safety Consultants | ', size: 18, color: '666666' }),
                      new TextRun({ text: 'Page ', size: 18 }),
                      new TextRun({
                        children: [PageNumber.CURRENT],
                        size: 18,
                      }),
                      new TextRun({ text: ' of ', size: 18 }),
                      new TextRun({
                        children: [PageNumber.TOTAL_PAGES],
                        size: 18,
                      }),
                    ],
                  }),
                ],
              }),
            },
            children: docChildren,
          },
        ],
      });

      // Generate buffer and send response
      const buffer = await Packer.toBuffer(doc);
      const fileName = `Audit-Findings-${audit.audit_number}-${monthYear.replace(' ', '-')}.docx`;

      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(buffer);
    } catch (error) {
      next(error);
    }
  };

  /**
   * Compliance Report (.docx) — the counterpart of the NC report: lists ONLY the items marked
   * Compliant (C), with the checkpoint, reference clause, any evidence photos and remarks.
   * Same header/logo and landscape layout as the NC report. ISO audits use "Conformity" wording.
   * GET /audits/:id/export-compliance-report
   */
  exportComplianceReport = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      await assertAuditAccess(id, req);

      const auditResult = await db.query(
        `SELECT a.*, p.code as package_code, p.name as package_name,
               ps.code as section_code, ps.name as section_name,
               (SELECT fy_start_month FROM projects WHERE id = p.project_id) AS fy_start_month,
               COALESCE(NULLIF(TRIM(p.contractor_name), ''), NULLIF(TRIM(ps.contractor_name), '')) as contractor_display,
               pr.name as project_name, ct.name as standard_name
         FROM audits a
         JOIN packages p ON a.package_id = p.id
         LEFT JOIN project_sections ps ON p.section_id = ps.id
         LEFT JOIN projects pr ON p.project_id = pr.id
         LEFT JOIN checklist_types ct ON ct.code = a.checklist_type
         WHERE a.id = $1`,
        [id]
      );
      if (auditResult.rows.length === 0) throw new AppError('Audit not found', 404);
      const audit = auditResult.rows[0];
      const isISO = (audit.checklist_type || 'EHS') !== 'EHS';
      const word = isISO ? 'Conforming' : 'Compliant';
      const reportTitle = isISO ? 'Conformity Report' : 'Compliance Report';

      const auditDate = audit.audit_date ? new Date(audit.audit_date) : new Date();
      const monthYear = auditDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

      // Compliant items only, in checklist order, with their evidence photos.
      const rows = (await db.query(
        `SELECT ar.id, ar.observation, ar.remarks, ai.sr_no, ai.audit_point, ai.standard_reference,
                s.code AS section_code, s.name AS section_name, c.name AS category_name,
                COALESCE(json_agg(json_build_object('filePath', ae.file_path, 'fileType', ae.file_type))
                         FILTER (WHERE ae.id IS NOT NULL), '[]') AS evidence
         FROM audit_responses ar
         JOIN audit_items ai ON ar.audit_item_id = ai.id
         JOIN audit_sections s ON ai.section_id = s.id
         JOIN audit_categories c ON s.category_id = c.id
         LEFT JOIN audit_evidences ae ON ar.id = ae.response_id
         WHERE ar.audit_id = $1 AND ar.status = 'C'
         GROUP BY ar.id, ai.sr_no, ai.audit_point, ai.standard_reference, s.code, s.name, s.display_order,
                  c.name, c.display_order
         ORDER BY c.display_order, s.display_order, ai.sr_no`,
        [id]
      )).rows;

      const counts = (await db.query(
        `SELECT COUNT(*) FILTER (WHERE status = 'C') AS c, COUNT(*) FILTER (WHERE status = 'NC') AS nc
         FROM audit_responses WHERE audit_id = $1`,
        [id]
      )).rows[0];
      const cCount = parseInt(counts.c, 10);
      const ncCount = parseInt(counts.nc, 10);
      const pct = cCount + ncCount > 0 ? Math.round((cCount / (cCount + ncCount)) * 1000) / 10 : null;

      // Compress every evidence image once (max 1000px, JPEG q70, EXIF-rotated), like the NC report.
      const compressed = new Map<string, { data: Buffer; width: number; height: number }>();
      const paths = new Set<string>();
      for (const r of rows) for (const ev of r.evidence || []) {
        if (ev.filePath && ev.fileType && String(ev.fileType).startsWith('image/')) paths.add(ev.filePath);
      }
      await Promise.all(Array.from(paths).map(async (fp) => {
        try {
          const full = path.resolve(fp);
          if (!fs.existsSync(full)) return;
          const data = await sharp(full).rotate().resize({ width: 1000, withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
          const meta = await sharp(data).metadata();
          compressed.set(fp, { data, width: meta.width || 1000, height: meta.height || 750 });
        } catch { logger.warn(`Compliance report: could not compress ${fp}`); }
      }));
      const fit = (w: number, h: number, mw: number, mh: number) => {
        const s = Math.min(mw / w, mh / h, 1);
        return { width: Math.round(w * s), height: Math.round(h * s) };
      };

      const GREEN = '2E7D32';
      const hCell = (text: string, size: number) => new TableCell({
        width: { size, type: WidthType.PERCENTAGE },
        shading: { fill: GREEN, type: ShadingType.CLEAR },
        verticalAlign: VerticalAlign.CENTER,
        children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text, bold: true, color: 'FFFFFF', size: 18 })] })],
      });
      const tableRows: TableRow[] = [
        new TableRow({
          tableHeader: true,
          height: { value: 400, rule: 'atLeast' as const },
          children: [
            hCell('S. No', 5), hCell('Reference Clause No.', 20), hCell('Checkpoint', 35),
            hCell('Evidence Photos', 20), hCell('Remarks', 20),
          ],
        }),
      ];

      let sn = 1;
      for (const r of rows) {
        const shade = sn % 2 === 0 ? 'F1F8F1' : 'FFFFFF';
        const cell = (children: Paragraph[], valign: typeof VerticalAlign.TOP | typeof VerticalAlign.CENTER = VerticalAlign.TOP) =>
          new TableCell({ shading: { fill: shade, type: ShadingType.CLEAR }, verticalAlign: valign, children });

        const ref: Paragraph[] = [new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text: r.category_name || '', bold: true, size: 18 })] })];
        if (r.standard_reference) {
          ref.push(new Paragraph({ children: [new TextRun({ text: 'Reference: ', bold: true, size: 18 }), new TextRun({ text: r.standard_reference, italics: true, size: 18 })] }));
        }

        const photos: Paragraph[] = [];
        for (const ev of r.evidence || []) {
          const img = compressed.get(ev.filePath);
          if (!img) continue;
          const s = fit(img.width, img.height, 140, 120);
          photos.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 100 }, children: [new ImageRun({ data: img.data, transformation: s, type: 'jpg' })] }));
        }
        if (photos.length === 0) photos.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: '—', color: '999999' })] }));

        const remarkText = [r.observation, r.remarks].filter((t: string | null) => t && String(t).trim()).join(' — ');
        tableRows.push(new TableRow({
          children: [
            cell([new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: String(sn), bold: true, size: 20 })] })], VerticalAlign.CENTER),
            cell(ref),
            cell([new Paragraph({ children: [new TextRun({ text: r.audit_point || '', size: 18 })] })]),
            cell(photos, VerticalAlign.CENTER),
            cell([new Paragraph({ children: [new TextRun({ text: remarkText || '—', size: 18, color: remarkText ? undefined : '999999' })] })]),
          ],
        }));
        sn++;
      }

      const docChildren: any[] = [
        new Paragraph({ spacing: { before: 200, after: 300 }, children: [new TextRun({ text: `Annexure - ${reportTitle}`, bold: true, size: 32 })] }),
      ];
      if (rows.length > 0) {
        docChildren.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: tableRows }));
      } else {
        docChildren.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 400, after: 400 },
          children: [new TextRun({ text: `No ${word.toLowerCase()} items recorded for this audit.`, italics: true, size: 24 })] }));
      }
      docChildren.push(
        new Paragraph({ spacing: { before: 400, after: 200 }, children: [new TextRun({ text: 'Summary', bold: true, size: 28 })] }),
        new Paragraph({ spacing: { after: 100 }, children: [new TextRun({ text: `${word} items: `, bold: true, color: GREEN, size: 22 }), new TextRun({ text: String(cCount), size: 22 })] }),
        new Paragraph({ spacing: { after: 100 }, children: [new TextRun({ text: isISO ? 'Nonconformities: ' : 'Non-compliant items: ', bold: true, size: 22 }), new TextRun({ text: String(ncCount), size: 22 })] }),
        new Paragraph({ spacing: { after: 100 }, children: [new TextRun({ text: isISO ? 'Conformance: ' : 'Compliance: ', bold: true, size: 22 }), new TextRun({ text: pct === null ? '—' : `${pct}%`, size: 22 })] }),
      );

      const headerContent: Paragraph[] = [];
      if (fs.existsSync(PROTECTHER_LOGO)) {
        try {
          const logo = fs.readFileSync(PROTECTHER_LOGO);
          let lw = 1920, lh = 540;
          if (logo[0] === 0x89 && logo[1] === 0x50) { lw = logo.readUInt32BE(16); lh = logo.readUInt32BE(20); }
          const s = Math.min(200 / lw, 60 / lh);
          headerContent.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 100 },
            children: [new ImageRun({ data: logo, transformation: { width: Math.round(lw * s), height: Math.round(lh * s) }, type: 'png' })] }));
        } catch { logger.warn('Could not load logo for header'); }
      }
      headerContent.push(
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 100 },
          children: [new TextRun({ text: isISO ? `${audit.standard_name || audit.checklist_type} — ${reportTitle.toUpperCase()}` : 'EHS AUDIT REPORT', bold: true, size: 32, color: GREEN })] }),
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 50 },
          children: [new TextRun({ text: `${audit.project_name || 'Project'} | ${monthYear}`, size: 22, color: '666666' })] }),
        new Paragraph({ alignment: AlignmentType.CENTER,
          children: [new TextRun({ text: `Package: ${pkgLabel(audit)} | Audit: ${audit.audit_number}`, size: 20, color: '888888' })] }),
      );

      const doc = new Document({
        sections: [{
          properties: {
            page: {
              // A4 landscape: five columns fit comfortably and it prints on any office printer.
              size: { orientation: PageOrientation.LANDSCAPE, width: convertMillimetersToTwip(210), height: convertMillimetersToTwip(297) },
              margin: { top: convertInchesToTwip(1), bottom: convertInchesToTwip(0.75), left: convertInchesToTwip(0.5), right: convertInchesToTwip(0.5) },
            },
          },
          headers: { default: new Header({ children: headerContent }) },
          footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [
            new TextRun({ text: 'PROTECTHER Safety Consultants | Page ', size: 18, color: '666666' }),
            new TextRun({ children: [PageNumber.CURRENT], size: 18 }), new TextRun({ text: ' of ', size: 18 }),
            new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 18 }),
          ] })] }) },
          children: docChildren,
        }],
      });

      const buffer = await Packer.toBuffer(doc);
      const fileName = `${reportTitle.replace(' ', '-')}-${audit.audit_number}-${monthYear.replace(' ', '-')}.docx`.replace(/[^A-Za-z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(buffer);
    } catch (error) {
      next(error);
    }
  };

  /**
   * ISO / Quality findings sheet (.xlsx) — the ISO variant of exportNCExcel. Lists
   * Nonconformities (Major/Minor) and OFIs with clause refs + embedded photos.
   */
  private buildIsoNcExcel = async (audit: any, id: string, res: Response) => {
    const findRes = await db.query(
      `SELECT ar.status, ar.observation, ar.risk_rating, ar.remarks, ai.audit_point, ai.standard_reference,
              c.code AS category_code, c.name AS category_name,
              COALESCE(json_agg(json_build_object('filePath', ae.file_path))
                       FILTER (WHERE ae.id IS NOT NULL AND ae.file_type LIKE 'image/%'), '[]') AS evidence
       FROM audit_responses ar
       JOIN audit_items ai ON ar.audit_item_id = ai.id
       JOIN audit_sections s ON ai.section_id = s.id
       JOIN audit_categories c ON s.category_id = c.id
       LEFT JOIN audit_evidences ae ON ar.id = ae.response_id
       WHERE ar.audit_id = $1 AND ar.status IN ('NC','OFI')
       GROUP BY ar.id, ar.status, ar.observation, ar.risk_rating, ar.remarks, ai.audit_point, ai.standard_reference,
                c.code, c.name, c.display_order, s.display_order, ai.sr_no
       ORDER BY (ar.status='NC') DESC, c.display_order, s.display_order, ai.sr_no`,
      [id]
    );
    const severity = (rr: string) => (['P1', 'Critical', 'High'].includes(rr) ? 'Major' : 'Minor');

    const compressed = new Map<string, { data: Buffer; width: number; height: number }>();
    const imgPaths = new Set<string>();
    for (const r of findRes.rows) for (const ev of (r.evidence || [])) if (ev.filePath) imgPaths.add(ev.filePath);
    await Promise.all(Array.from(imgPaths).map(async (fp) => {
      try {
        const full = path.resolve(fp);
        if (!fs.existsSync(full)) return;
        const data = await sharp(full).rotate().resize({ width: 500, withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
        const m = await sharp(data).metadata();
        compressed.set(fp, { data, width: m.width || 500, height: m.height || 375 });
      } catch { logger.warn(`ISO NC excel: could not compress ${fp}`); }
    }));

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Audit Findings', { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = [
      { header: 'S. No', key: 'sno', width: 6 },
      { header: 'Type', key: 'type', width: 14 },
      { header: 'Clause & Requirement', key: 'ref', width: 40 },
      { header: 'Observation', key: 'obs', width: 34 },
      { header: 'Evidence Photos', key: 'photo', width: 24 },
      { header: 'Corrective Action / Remarks', key: 'remarks', width: 28 },
      { header: 'Follow up 1 Date', key: 'fu1d', width: 14 },
      { header: 'Follow up 1 Status', key: 'fu1o', width: 16 },
      { header: 'Follow up 2 Date', key: 'fu2d', width: 14 },
      { header: 'Follow up 2 Status', key: 'fu2o', width: 16 },
    ];
    const header = ws.getRow(1);
    header.height = 30;
    header.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    });

    const PHOTO_COL = 4; // 0-based index of "Evidence Photos"
    let sno = 1;
    for (const r of findRes.rows) {
      const isNC = r.status === 'NC';
      const typeText = isNC ? severity(r.risk_rating) + ' NC' : 'OFI';
      const row = ws.addRow({
        sno,
        type: typeText,
        ref: `${r.category_code}. ${r.category_name}\nRef: ${r.standard_reference || ''}\n${r.audit_point || ''}`,
        obs: r.observation || '—',
        photo: '',
        remarks: r.remarks || '',
      });
      row.alignment = { vertical: 'top', wrapText: true };
      const typeCell = row.getCell(2);
      typeCell.font = { bold: true, color: { argb: isNC ? (severity(r.risk_rating) === 'Major' ? 'FFFF0000' : 'FFFF8C00') : 'FF0070C0' } };
      typeCell.alignment = { vertical: 'middle', horizontal: 'center' };

      const photos = (r.evidence || []).map((ev: any) => compressed.get(ev.filePath)).filter(Boolean) as { data: Buffer; width: number; height: number }[];
      let rowPx = 60;
      if (photos.length) {
        const scaled = photos.map((info) => { const s = Math.min(150 / info.width, 110 / info.height, 1); return { data: info.data, w: Math.round(info.width * s), h: Math.round(info.height * s) }; });
        rowPx = scaled.reduce((sum, s) => sum + s.h + 4, 6);
        let yPx = 3;
        for (const s of scaled) {
          const imgId = wb.addImage({ buffer: s.data as any, extension: 'jpeg' });
          ws.addImage(imgId, { tl: { col: PHOTO_COL + 0.08, row: (row.number - 1) + yPx / rowPx } as any, ext: { width: s.w, height: s.h } });
          yPx += s.h + 4;
        }
      } else {
        row.getCell(5).value = 'No photo';
        row.getCell(5).font = { italic: true, color: { argb: 'FF888888' } };
      }
      row.height = rowPx * 0.75;
      sno++;
    }

    const lastRow = ws.rowCount, lastCol = ws.columnCount;
    for (let rNum = 1; rNum <= lastRow; rNum++) {
      for (let cNum = 1; cNum <= lastCol; cNum++) {
        ws.getRow(rNum).getCell(cNum).border = {
          top: { style: 'thin', color: { argb: 'FFCCCCCC' } }, bottom: { style: 'thin', color: { argb: 'FFCCCCCC' } },
          left: { style: 'thin', color: { argb: 'FFCCCCCC' } }, right: { style: 'thin', color: { argb: 'FFCCCCCC' } },
        };
      }
    }

    const monthYear = (audit.audit_date ? new Date(audit.audit_date) : new Date()).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const fileName = `Audit-Findings-${audit.audit_number}-${monthYear.replace(' ', '-')}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    const buf = await wb.xlsx.writeBuffer();
    res.send(Buffer.from(buf));
  };

  // Export NC / Audit Findings as an .xlsx with EMBEDDED evidence photos —
  // same column layout as the Word report, but in Excel (uses ExcelJS + sharp).
  exportNCExcel = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      await assertAuditAccess(id, req);

      const auditResult = await db.query(
        `SELECT a.audit_number, a.audit_date, a.checklist_type, a.compliance_percentage,
                p.code AS package_code, p.name AS package_name, pr.name AS project_name
         FROM audits a JOIN packages p ON a.package_id = p.id
         LEFT JOIN projects pr ON p.project_id = pr.id WHERE a.id = $1`,
        [id]
      );
      if (auditResult.rows.length === 0) throw new AppError('Audit not found', 404);
      const audit = auditResult.rows[0];

      // ISO / Quality audits get an ISO-styled findings sheet (Nonconformity +
      // Severity + OFI rows) instead of the EHS layout.
      if ((audit.checklist_type || 'EHS') !== 'EHS') {
        return await this.buildIsoNcExcel(audit, id, res);
      }

      const ncResponses = await db.query(
        `SELECT ar.observation, ar.risk_rating, ar.remarks, ai.sr_no, ai.audit_point, ai.standard_reference,
                s.name AS section_name, c.name AS category_name,
                COALESCE(json_agg(json_build_object('filePath', ae.file_path))
                         FILTER (WHERE ae.id IS NOT NULL AND ae.file_type LIKE 'image/%'), '[]') AS evidence
         FROM audit_responses ar
         JOIN audit_items ai ON ar.audit_item_id = ai.id
         JOIN audit_sections s ON ai.section_id = s.id
         JOIN audit_categories c ON s.category_id = c.id
         LEFT JOIN audit_evidences ae ON ar.id = ae.response_id
         WHERE ar.audit_id = $1 AND ar.status = 'NC'
         GROUP BY ar.id, ar.observation, ar.risk_rating, ar.remarks, ai.sr_no, ai.audit_point, ai.standard_reference,
                  s.name, s.display_order, c.name, c.display_order
         ORDER BY c.display_order, s.display_order, ai.sr_no`,
        [id]
      );

      // Compress every evidence image once (max 500px, JPEG q70, EXIF-rotated).
      const compressed = new Map<string, { data: Buffer; width: number; height: number }>();
      const imgPaths = new Set<string>();
      for (const r of ncResponses.rows) for (const ev of (r.evidence || [])) if (ev.filePath) imgPaths.add(ev.filePath);
      await Promise.all(Array.from(imgPaths).map(async (fp) => {
        try {
          const full = path.resolve(fp);
          if (!fs.existsSync(full)) return;
          const data = await sharp(full).rotate().resize({ width: 500, withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
          const meta = await sharp(data).metadata();
          compressed.set(fp, { data, width: meta.width || 500, height: meta.height || 375 });
        } catch { logger.warn(`NC excel: could not compress ${fp}`); }
      }));

      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Audit Findings', { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = [
        { header: 'S. No', key: 'sno', width: 6 },
        { header: 'Reference Clause No.', key: 'ref', width: 30 },
        { header: 'Observations', key: 'obs', width: 34 },
        { header: 'Evidence Photos', key: 'photo', width: 24 },
        { header: 'Risk Level', key: 'risk', width: 9 },
        { header: 'Recommendation', key: 'rec', width: 34 },
        { header: 'Evidence Photos & Remarks', key: 'remarks', width: 26 },
        { header: 'Follow up 1 Date', key: 'fu1d', width: 14 },
        { header: 'Follow up 1 Open/close', key: 'fu1o', width: 16 },
        { header: 'Follow up 2 Date', key: 'fu2d', width: 14 },
        { header: 'Follow up 2 Open/close', key: 'fu2o', width: 16 },
        { header: 'Remark', key: 'remark', width: 16 },
      ];
      const header = ws.getRow(1);
      header.height = 30;
      header.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
        cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      });

      const PHOTO_COL = 3; // 0-based index of "Evidence Photos"
      let sno = 1;
      for (const r of ncResponses.rows) {
        const isP1 = ['P1', 'Critical', 'High'].includes(r.risk_rating);
        const row = ws.addRow({
          sno,
          ref: `${r.category_name}\nReference: ${r.standard_reference || ''}`,
          obs: r.observation || '—',
          photo: '',
          risk: isP1 ? 'P1' : 'P2',
          rec: r.audit_point || '',
          remarks: r.remarks ? `Remarks: ${r.remarks}` : '',
        });
        row.alignment = { vertical: 'top', wrapText: true };
        const riskCell = row.getCell(5);
        riskCell.font = { bold: true, color: { argb: isP1 ? 'FFFF0000' : 'FFFF8C00' } };
        riskCell.alignment = { vertical: 'middle', horizontal: 'center' };

        // Stack the NC's photos vertically inside the Evidence Photos cell.
        const photos = (r.evidence || []).map((ev: any) => compressed.get(ev.filePath)).filter(Boolean) as { data: Buffer; width: number; height: number }[];
        let rowPx = 60;
        if (photos.length) {
          const scaled = photos.map((info) => {
            const s = Math.min(150 / info.width, 110 / info.height, 1);
            return { data: info.data, w: Math.round(info.width * s), h: Math.round(info.height * s) };
          });
          rowPx = scaled.reduce((sum, s) => sum + s.h + 4, 6);
          let yPx = 3;
          for (const s of scaled) {
            const imgId = wb.addImage({ buffer: s.data as any, extension: 'jpeg' });
            ws.addImage(imgId, {
              tl: { col: PHOTO_COL + 0.08, row: (row.number - 1) + yPx / rowPx } as any,
              ext: { width: s.w, height: s.h },
            });
            yPx += s.h + 4;
          }
        } else {
          row.getCell(4).value = 'No photo';
          row.getCell(4).font = { italic: true, color: { argb: 'FF888888' } };
        }
        row.height = rowPx * 0.75; // px → points
        sno++;
      }

      // Thin borders on all used cells for a clean grid.
      const lastRow = ws.rowCount, lastCol = ws.columnCount;
      for (let rNum = 1; rNum <= lastRow; rNum++) {
        for (let cNum = 1; cNum <= lastCol; cNum++) {
          ws.getRow(rNum).getCell(cNum).border = {
            top: { style: 'thin', color: { argb: 'FFCCCCCC' } }, bottom: { style: 'thin', color: { argb: 'FFCCCCCC' } },
            left: { style: 'thin', color: { argb: 'FFCCCCCC' } }, right: { style: 'thin', color: { argb: 'FFCCCCCC' } },
          };
        }
      }

      const monthYear = (audit.audit_date ? new Date(audit.audit_date) : new Date()).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      const fileName = `Audit-Findings-${audit.audit_number}-${monthYear.replace(' ', '-')}.xlsx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      const buf = await wb.xlsx.writeBuffer();
      res.send(Buffer.from(buf));
    } catch (error) {
      next(error);
    }
  };

  // Get audit comments
  getAuditComments = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      await assertAuditAccess(id, req);

      const result = await db.query(
        `SELECT ac.*, u.name as user_name, u.email as user_email
         FROM audit_comments ac
         JOIN users u ON ac.user_id = u.id
         WHERE ac.audit_id = $1
         ORDER BY ac.created_at DESC`,
        [id]
      );

      res.json({
        success: true,
        data: result.rows.map((comment) => ({
          id: comment.id,
          auditId: comment.audit_id,
          userId: comment.user_id,
          user: {
            id: comment.user_id,
            name: comment.user_name,
            email: comment.user_email,
          },
          comment: comment.comment,
          commentType: comment.comment_type,
          isInternal: comment.is_internal,
          createdAt: comment.created_at,
          updatedAt: comment.updated_at,
        })),
      });
    } catch (error) {
      next(error);
    }
  };

  // Add audit comment
  addAuditComment = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { comment, commentType, isInternal } = req.body;

      if (!comment || comment.trim() === '') {
        throw new AppError('Comment is required', 400);
      }

      await assertAuditAccess(id, req);

      const result = await db.query(
        `INSERT INTO audit_comments (audit_id, user_id, comment, comment_type, is_internal)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [id, req.user!.id, comment.trim(), commentType || 'general', isInternal || false]
      );

      res.status(201).json({
        success: true,
        data: {
          id: result.rows[0].id,
          comment: result.rows[0].comment,
          commentType: result.rows[0].comment_type,
          isInternal: result.rows[0].is_internal,
          createdAt: result.rows[0].created_at,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  // Delete audit comment
  deleteAuditComment = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id, commentId } = req.params;

      await assertAuditAccess(id, req);

      // Only allow deletion by comment author or admin
      const commentResult = await db.query(
        'SELECT user_id FROM audit_comments WHERE id = $1 AND audit_id = $2',
        [commentId, id]
      );

      if (commentResult.rows.length === 0) {
        throw new AppError('Comment not found', 404);
      }

      if (commentResult.rows[0].user_id !== req.user!.id &&
          req.user!.roleName !== 'Super Admin') {
        throw new AppError('Not authorized to delete this comment', 403);
      }

      await db.query('DELETE FROM audit_comments WHERE id = $1', [commentId]);

      res.json({
        success: true,
        message: 'Comment deleted',
      });
    } catch (error) {
      next(error);
    }
  };

  // Get audit attachments
  getAuditAttachments = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      await assertAuditAccess(id, req);

      const result = await db.query(
        `SELECT aa.*, u.name as uploader_name
         FROM audit_attachments aa
         LEFT JOIN users u ON aa.uploaded_by = u.id
         WHERE aa.audit_id = $1
         ORDER BY aa.uploaded_at DESC`,
        [id]
      );

      res.json({
        success: true,
        data: result.rows.map((attachment) => ({
          id: attachment.id,
          auditId: attachment.audit_id,
          fileName: attachment.file_name,
          filePath: attachment.file_path,
          fileType: attachment.file_type,
          fileSize: attachment.file_size,
          description: attachment.description,
          uploadedBy: attachment.uploaded_by,
          uploaderName: attachment.uploader_name,
          uploadedAt: attachment.uploaded_at,
        })),
      });
    } catch (error) {
      next(error);
    }
  };

  // Upload audit attachment
  uploadAuditAttachment = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { description } = req.body;

      if (!req.file) {
        throw new AppError('No file uploaded', 400);
      }

      await assertAuditAccess(id, req);

      const result = await db.query(
        `INSERT INTO audit_attachments (audit_id, file_name, file_path, file_type, file_size, description, uploaded_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [
          id,
          req.file.originalname,
          req.file.path,
          req.file.mimetype,
          req.file.size,
          description || null,
          req.user!.id,
        ]
      );

      res.status(201).json({
        success: true,
        data: {
          id: result.rows[0].id,
          fileName: result.rows[0].file_name,
          filePath: result.rows[0].file_path,
          fileType: result.rows[0].file_type,
          fileSize: result.rows[0].file_size,
          uploadedAt: result.rows[0].uploaded_at,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  // Delete audit attachment
  deleteAuditAttachment = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id, attachmentId } = req.params;

      await assertAuditAccess(id, req);

      // Check if attachment exists
      const attachmentResult = await db.query(
        'SELECT * FROM audit_attachments WHERE id = $1 AND audit_id = $2',
        [attachmentId, id]
      );

      if (attachmentResult.rows.length === 0) {
        throw new AppError('Attachment not found', 404);
      }

      // Delete file from filesystem
      const filePath = attachmentResult.rows[0].file_path;
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }

      await db.query('DELETE FROM audit_attachments WHERE id = $1', [attachmentId]);

      res.json({
        success: true,
        message: 'Attachment deleted',
      });
    } catch (error) {
      next(error);
    }
  };

  // Get audit response change history
  getAuditHistory = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { responseId } = req.query;

      await assertAuditAccess(id, req);

      let query = `
        SELECT arh.*, ai.sr_no, ai.audit_point, s.name as section_name
        FROM audit_response_history arh
        LEFT JOIN audit_items ai ON arh.audit_item_id = ai.id
        LEFT JOIN audit_sections s ON ai.section_id = s.id
        WHERE arh.audit_id = $1
      `;
      const params: any[] = [id];

      if (responseId) {
        query += ` AND arh.response_id = $2`;
        params.push(responseId);
      }

      query += ` ORDER BY arh.changed_at DESC LIMIT 100`;

      const result = await db.query(query, params);

      res.json({
        success: true,
        data: result.rows.map((h: any) => ({
          id: h.id,
          responseId: h.response_id,
          auditItemId: h.audit_item_id,
          auditItem: h.audit_point ? {
            srNo: h.sr_no,
            auditPoint: h.audit_point,
            sectionName: h.section_name,
          } : null,
          action: h.action,
          changes: {
            status: { old: h.old_status, new: h.new_status },
            observation: { old: h.old_observation, new: h.new_observation },
            riskRating: { old: h.old_risk_rating, new: h.new_risk_rating },
            capaRequired: { old: h.old_capa_required, new: h.new_capa_required },
            remarks: { old: h.old_remarks, new: h.new_remarks },
          },
          changedBy: {
            id: h.changed_by,
            name: h.changed_by_name,
          },
          changedAt: h.changed_at,
          ipAddress: h.ip_address,
        })),
      });
    } catch (error) {
      next(error);
    }
  };
}
