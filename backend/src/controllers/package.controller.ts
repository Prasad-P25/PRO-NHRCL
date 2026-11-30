import { Response, NextFunction } from 'express';
import { validationResult } from 'express-validator';
import { db } from '../database/connection';
import { AppError } from '../middleware/errorHandler';
import { AuthRequest } from '../middleware/auth';
import { normalizeChecklistTypes } from '../utils/checklistTypes';
import { isFrequency, periodLabel } from '../utils/periods';

// Packages + their section (migration 019/020). Contractor: the section owns it (one
// contractor per section); a package-level contractor_name is an optional override.
// Standards: package override, else the section default (NULL/empty = all standards).
const PKG_SELECT = `SELECT p.*, ps.code AS section_code, ps.name AS section_name,
                     ps.contractor_name AS section_contractor,
                     ps.checklist_types AS section_checklist_types,
                     ps.display_order AS section_order,
                     pr.fy_start_month,
                     (SELECT COALESCE(json_object_agg(f.checklist_type, f.frequency), '{}')
                        FROM package_audit_frequencies f WHERE f.package_id = p.id) AS frequencies
                   FROM packages p LEFT JOIN project_sections ps ON p.section_id = ps.id
                   LEFT JOIN projects pr ON p.project_id = pr.id`;
const PKG_ORDER = `ORDER BY section_order NULLS LAST, section_code NULLS LAST, code`;

const nonEmpty = (a: any): string[] | null => (Array.isArray(a) && a.length > 0 ? a : null);

/** Trim and collapse inner whitespace; '' for null/undefined. */
const cleanText = (v: unknown): string => String(v ?? '').trim().replace(/\s+/g, ' ');

export const mapPackage = (pkg: any) => {
  const own = nonEmpty(pkg.checklist_types);
  const fromSection = nonEmpty(pkg.section_checklist_types);
  return {
    id: pkg.id,
    projectId: pkg.project_id,
    sectionId: pkg.section_id,
    sectionCode: pkg.section_code,
    sectionName: pkg.section_name,
    sectionContractor: pkg.section_contractor,
    code: pkg.code,
    name: pkg.name,
    location: pkg.location,
    description: pkg.description,
    contractorName: pkg.contractor_name,
    // What to show: the package's own contractor if set, else the section's.
    contractorDisplay: (pkg.contractor_name || '').trim() || (pkg.section_contractor || '').trim() || null,
    checklistTypes: own,                          // package override (null = follows section)
    sectionChecklistTypes: fromSection,           // section default
    effectiveChecklistTypes: own || fromSection,  // null = all standards allowed
    // How often each standard is audited (migration 021), e.g. { EHS: 'Quarterly' }.
    frequencies: pkg.frequencies || {},
    fyStartMonth: pkg.fy_start_month ?? 4,
    status: pkg.status,
    createdAt: pkg.created_at,
  };
};

/**
 * Replace a package's audit frequencies (migration 021). Input: { EHS: 'Quarterly', ISO9001: null }.
 * A missing / null / '' value removes that standard's frequency (one-off audits).
 */
const saveFrequencies = async (packageId: number | string, input: unknown) => {
  if (input === undefined) return;
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('frequencies must be an object like { "EHS": "Quarterly" }', 400);
  }
  const entries = Object.entries(input as Record<string, unknown>).filter(([, v]) => v !== null && v !== undefined && v !== '');
  for (const [, v] of entries) {
    if (!isFrequency(v)) throw new AppError(`Invalid frequency: ${v}`, 400);
  }
  if (entries.length) {
    const codes = entries.map(([k]) => k);
    const valid = await db.query('SELECT code FROM checklist_types WHERE code = ANY($1::text[])', [codes]);
    const ok = new Set(valid.rows.map((r) => r.code));
    const bad = codes.filter((c) => !ok.has(c));
    if (bad.length) throw new AppError(`Unknown standard(s): ${bad.join(', ')}`, 400);
  }
  await db.transaction(async (client) => {
    await client.query('DELETE FROM package_audit_frequencies WHERE package_id = $1', [packageId]);
    for (const [code, freq] of entries) {
      await client.query(
        'INSERT INTO package_audit_frequencies (package_id, checklist_type, frequency) VALUES ($1, $2, $3)',
        [packageId, code, freq]
      );
    }
  });
};

export class PackageController {
  // A package's section must belong to the same project.
  private assertSectionInProject = async (sectionId: any, projectId: any) => {
    if (sectionId === null || sectionId === undefined || sectionId === '') return;
    const r = await db.query('SELECT project_id FROM project_sections WHERE id = $1', [sectionId]);
    if (r.rows.length === 0 || Number(r.rows[0].project_id) !== Number(projectId)) {
      throw new AppError('Section does not belong to this project', 400);
    }
  };
  /**
   * Verify the package exists and the caller may access its project (IDOR read
   * protection for the by-id endpoints). Super Admin: any project. Others: the
   * package's project must be one they're assigned to (user_project_assignments),
   * or the package must be their own (Client scoped to a single package_id).
   * Mirrors the access model already used by getAllPackages. Returns project_id.
   */
  private assertPackageAccess = async (packageId: string | number, req: AuthRequest): Promise<number> => {
    const pkg = await db.query('SELECT project_id FROM packages WHERE id = $1', [packageId]);
    if (pkg.rows.length === 0) {
      throw new AppError('Package not found', 404);
    }
    const projectId: number = pkg.rows[0].project_id;

    if (req.user!.roleName === 'Super Admin') return projectId;

    // A package-scoped user (auditor/client) may always see any package in their
    // assigned set (one, or several — see migration 011) — and ONLY those: contractors
    // now share one project (sections, migration 020), so a scoped user must not read
    // another contractor's package just because it's in the same project.
    const scopeIds = req.user!.packageIds || [];
    if (scopeIds.includes(Number(packageId))) return projectId;
    if (req.user!.roleName !== 'PMC Head' && scopeIds.length > 0) {
      throw new AppError('Access denied to this package', 403);
    }

    // Otherwise the caller must be assigned to the package's project
    const assigned = await db.query(
      'SELECT 1 FROM user_project_assignments WHERE user_id = $1 AND project_id = $2 LIMIT 1',
      [req.user!.id, projectId]
    );
    if (assigned.rows.length === 0) {
      throw new AppError('Access denied to this package', 403);
    }
    return projectId;
  };

  getAllPackages = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const projectId = req.projectId;

      let query: string;
      let params: any[];

      // Section info (code/name/contractor/km/standards) comes along via a LEFT JOIN.
      const SEL = PKG_SELECT;
      if (projectId) {
        // Filter by current project
        query = `${SEL} WHERE p.status = $1 AND p.project_id = $2`;
        params = ['Active', projectId];
      } else {
        // No project context - return empty or all based on role
        if (req.user?.roleName === 'Super Admin') {
          query = `${SEL} WHERE p.status = $1`;
          params = ['Active'];
        } else {
          // Return only packages from user's assigned projects
          query = `${SEL}
            JOIN user_project_assignments upa ON p.project_id = upa.project_id
            WHERE p.status = $1 AND upa.user_id = $2`;
          params = ['Active', req.user!.id];
        }
      }

      // A package-scoped user (auditor/client) only ever sees their assigned
      // package(s) — so New Audit, Follow-ups, dropdowns etc. offer just those.
      // Full/multi-package auditors have an empty set and see all (as above).
      const scopeIds = req.user?.packageIds || [];
      if (req.user?.roleName !== 'Super Admin' && req.user?.roleName !== 'PMC Head' && scopeIds.length > 0) {
        query = `SELECT * FROM (${query}) sub WHERE sub.id = ANY($${params.length + 1})`;
        params.push(scopeIds);
      } else {
        query = `SELECT * FROM (${query}) sub`;
      }
      query += ` ${PKG_ORDER}`;

      const result = await db.query(query, params);

      res.json({
        success: true,
        data: result.rows.map(mapPackage),
      });
    } catch (error) {
      next(error);
    }
  };

  getPackageById = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      await this.assertPackageAccess(id, req);

      const result = await db.query(
        `${PKG_SELECT} WHERE p.id = $1`,
        [id]
      );

      if (result.rows.length === 0) {
        throw new AppError('Package not found', 404);
      }

      res.json({
        success: true,
        data: mapPackage(result.rows[0]),
      });
    } catch (error) {
      next(error);
    }
  };

  getPackageAudits = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      await this.assertPackageAccess(id, req);

      const result = await db.query(
        `SELECT a.*, u.name as auditor_name, pr.fy_start_month
         FROM audits a
         LEFT JOIN users u ON a.auditor_id = u.id
         JOIN packages p ON a.package_id = p.id
         LEFT JOIN projects pr ON p.project_id = pr.id
         WHERE a.package_id = $1
         ORDER BY a.created_at DESC`,
        [id]
      );

      res.json({
        success: true,
        data: result.rows.map((audit) => ({
          id: audit.id,
          auditNumber: audit.audit_number,
          auditType: audit.audit_type,
          checklistType: audit.checklist_type,
          periodLabel: periodLabel(
            audit.period_frequency ? { frequency: audit.period_frequency, index: audit.period_index, year: audit.period_year } : null,
            audit.fy_start_month ?? 4
          ),
          auditorName: audit.auditor_name,
          status: audit.status,
          compliancePercentage: audit.compliance_percentage,
          createdAt: audit.created_at,
        })),
      });
    } catch (error) {
      next(error);
    }
  };

  getPackageKPIs = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { periodMonth, periodYear } = req.query;

      await this.assertPackageAccess(id, req);

      let query = `
        SELECT ke.*, ki.name as indicator_name, ki.type, ki.unit, ki.benchmark_value
        FROM kpi_entries ke
        JOIN kpi_indicators ki ON ke.indicator_id = ki.id
        WHERE ke.package_id = $1
      `;
      const params: any[] = [id];
      let paramIndex = 2;

      if (periodMonth) {
        query += ` AND ke.period_month = $${paramIndex++}`;
        params.push(periodMonth);
      }

      if (periodYear) {
        query += ` AND ke.period_year = $${paramIndex++}`;
        params.push(periodYear);
      }

      query += ' ORDER BY ke.period_year DESC, ke.period_month DESC, ki.display_order';

      const result = await db.query(query, params);

      res.json({
        success: true,
        data: result.rows.map((entry) => ({
          id: entry.id,
          indicatorId: entry.indicator_id,
          indicatorName: entry.indicator_name,
          type: entry.type,
          unit: entry.unit,
          benchmarkValue: entry.benchmark_value,
          periodMonth: entry.period_month,
          periodYear: entry.period_year,
          targetValue: entry.target_value,
          actualValue: entry.actual_value,
          manHoursWorked: entry.man_hours_worked,
        })),
      });
    } catch (error) {
      next(error);
    }
  };

  createPackage = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, errors: errors.array() });
      }

      const { location, description, contractorName, projectId, sectionId, checklistTypes } = req.body;
      // Trim + collapse spaces: a stray trailing space used to create a near-duplicate
      // package ("External Audit" vs "External Audit ").
      const code = cleanText(req.body.code);
      const name = cleanText(req.body.name);
      if (!code || !name) throw new AppError('Package code and name are required', 400);

      // Use projectId from body or from request context
      const targetProjectId = projectId || req.projectId;

      if (!targetProjectId) {
        return res.status(400).json({
          success: false,
          message: 'Project ID is required. Please select a project.',
        });
      }

      await this.assertSectionInProject(sectionId, targetProjectId);

      // Same code in the same section (or same project, unsectioned), ignoring case → refuse.
      const dup = await db.query(
        `SELECT 1 FROM packages
         WHERE project_id = $1 AND section_id IS NOT DISTINCT FROM $2 AND lower(btrim(code)) = lower($3)
           AND status <> 'Deleted' LIMIT 1`,
        [targetProjectId, sectionId || null, code]
      );
      if (dup.rows.length > 0) {
        throw new AppError(sectionId
          ? 'Package code already exists in this section'
          : 'Package code already exists in this project', 409);
      }
      const types = await normalizeChecklistTypes(db, checklistTypes);

      const result = await db.query(
        `INSERT INTO packages (project_id, section_id, code, name, location, description, contractor_name, checklist_types)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [targetProjectId, sectionId || null, code, name, location || null, description || null,
         contractorName ? String(contractorName).trim() : null, types]
      );

      const pkg = result.rows[0];
      await saveFrequencies(pkg.id, req.body.frequencies);

      res.status(201).json({
        success: true,
        data: {
          id: pkg.id,
          projectId: pkg.project_id,
          code: pkg.code,
          name: pkg.name,
          location: pkg.location,
          description: pkg.description,
          contractorName: pkg.contractor_name,
          status: pkg.status,
          createdAt: pkg.created_at,
        },
      });
    } catch (error: any) {
      if (error.code === '23505') {
        next(new AppError(req.body?.sectionId
          ? 'Package code already exists in this section'
          : 'Package code already exists in this project', 409));
      } else if (error.code === '22001') {
        // value too long for a column — friendly message instead of a raw 500
        next(new AppError('A field is too long. Package code max 50 characters, name max 100.', 400));
      } else {
        next(error);
      }
    }
  };

  /**
   * The package's preset checklist = the set of audit categories curated for it
   * (migration 012). Empty = no template (auditor gets all categories, old behavior).
   * Any user who can access the package may read it (New Audit needs it).
   */
  getPackageCategories = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      await this.assertPackageAccess(id, req);
      const result = await db.query(
        'SELECT category_id FROM package_categories WHERE package_id = $1 ORDER BY category_id',
        [id]
      );
      res.json({ success: true, data: { categoryIds: result.rows.map((r) => r.category_id) } });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Replace a package's preset checklist with the given category ids (Super Admin).
   * Empty array clears the template (package reverts to "all categories" behavior).
   */
  setPackageCategories = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const categoryIds: number[] = Array.isArray(req.body?.categoryIds)
        ? req.body.categoryIds.map(Number).filter((n: number) => !Number.isNaN(n))
        : [];

      // Package must exist (also gives a clean 404 instead of an FK error)
      const pkg = await db.query('SELECT id FROM packages WHERE id = $1', [id]);
      if (pkg.rows.length === 0) throw new AppError('Package not found', 404);

      await db.transaction(async (client) => {
        await client.query('DELETE FROM package_categories WHERE package_id = $1', [id]);
        for (const catId of Array.from(new Set(categoryIds))) {
          await client.query(
            `INSERT INTO package_categories (package_id, category_id)
             VALUES ($1, $2) ON CONFLICT (package_id, category_id) DO NOTHING`,
            [id, catId]
          );
        }
      });

      res.json({
        success: true,
        message: 'Package checklist updated',
        data: { categoryIds: Array.from(new Set(categoryIds)) },
      });
    } catch (error: any) {
      if (error.code === '23503') {
        // an invalid category_id was supplied
        next(new AppError('One or more categories are invalid', 400));
      } else {
        next(error);
      }
    }
  };

  updatePackage = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { location, description, status, sectionId } = req.body;
      const name = req.body.name !== undefined ? cleanText(req.body.name) || null : undefined;

      const existing = await db.query('SELECT project_id FROM packages WHERE id = $1', [id]);
      if (existing.rows.length === 0) throw new AppError('Package not found', 404);
      if (sectionId !== undefined) await this.assertSectionInProject(sectionId, existing.rows[0].project_id);

      // sectionId / contractorName / checklistTypes: absent = leave as-is; null/'' = clear
      // (package then follows its section's contractor / standards); value = set.
      const hasContractor = 'contractorName' in req.body;
      const contractor = req.body.contractorName ? String(req.body.contractorName).trim() : null;
      const hasTypes = 'checklistTypes' in req.body;
      const types = hasTypes ? await normalizeChecklistTypes(db, req.body.checklistTypes) : null;

      await db.query(
        `UPDATE packages SET
         name = COALESCE($1, name),
         location = COALESCE($2, location),
         description = COALESCE($3, description),
         status = COALESCE($4, status),
         section_id = CASE WHEN $6::boolean THEN $7::int ELSE section_id END,
         contractor_name = CASE WHEN $8::boolean THEN $9 ELSE contractor_name END,
         checklist_types = CASE WHEN $10::boolean THEN $11::text[] ELSE checklist_types END
         WHERE id = $5`,
        [name, location, description, status, id,
         sectionId !== undefined, sectionId || null,
         hasContractor, contractor,
         hasTypes, types]
      );
      await saveFrequencies(id, req.body.frequencies);

      res.json({
        success: true,
        message: 'Package updated successfully',
      });
    } catch (error: any) {
      if (error?.code === '23505') {
        return next(new AppError('A package with this code already exists in that section', 409));
      }
      next(error);
    }
  };
}
