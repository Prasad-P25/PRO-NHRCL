import { Response, NextFunction } from 'express';
import { db } from '../database/connection';
import { AppError } from '../middleware/errorHandler';
import { AuthRequest } from '../middleware/auth';
import { assertChecklistTypeAllowed } from '../utils/checklistTypes';

/**
 * Audit Programme / annual schedule (Phase 3). Plan audits ahead of time, then start
 * the real audit from the plan. Stored `status` is Planned|Completed|Cancelled;
 * Overdue and In Progress are DERIVED here from planned_date + the linked audit.
 */
export class ProgrammeController {
  getAll = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const projectId = req.projectId ?? null;
      const result = await db.query(
        `SELECT ap.id, ap.package_id, ap.checklist_type, ap.status, ap.notes, ap.audit_id,
                to_char(ap.planned_date, 'YYYY-MM-DD') AS planned_date,
                (ap.planned_date < CURRENT_DATE) AS is_past,
                p.code AS package_code, p.name AS package_name, ps.code AS section_code,
                u.name AS lead_auditor_name, ap.lead_auditor_id,
                a.status AS audit_status, a.audit_number
         FROM audit_programmes ap
         JOIN packages p ON ap.package_id = p.id
         LEFT JOIN project_sections ps ON p.section_id = ps.id
         LEFT JOIN users u ON ap.lead_auditor_id = u.id
         LEFT JOIN audits a ON ap.audit_id = a.id
         WHERE ($1::int IS NULL OR ap.project_id = $1)
         ORDER BY ap.planned_date ASC, ap.id ASC`,
        [projectId]
      );

      const data = result.rows.map((r) => {
        // Derive the display status.
        let derived: string = r.status;
        if (r.status === 'Planned') {
          if (r.audit_id && r.audit_status === 'Approved') derived = 'Completed';
          else if (r.audit_id) derived = 'In Progress';
          else if (r.is_past) derived = 'Overdue';
          else derived = 'Planned';
        }
        return {
          id: r.id,
          packageId: r.package_id,
          packageCode: r.package_code,
          sectionCode: r.section_code,
          packageName: r.package_name,
          checklistType: r.checklist_type,
          plannedDate: r.planned_date,
          leadAuditorId: r.lead_auditor_id,
          leadAuditorName: r.lead_auditor_name,
          notes: r.notes,
          storedStatus: r.status,
          status: derived,
          auditId: r.audit_id,
          auditNumber: r.audit_number,
          auditStatus: r.audit_status,
        };
      });

      res.json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };

  create = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { packageId, checklistType, plannedDate, leadAuditorId, notes } = req.body;
      if (!packageId || !plannedDate) {
        throw new AppError('packageId and plannedDate are required', 400);
      }
      const pkg = await db.query('SELECT project_id FROM packages WHERE id = $1', [packageId]);
      if (pkg.rows.length === 0) throw new AppError('Package not found', 404);
      const projectId = pkg.rows[0].project_id;
      if (req.user!.roleName !== 'Super Admin' && projectId !== req.projectId) {
        throw new AppError('Access denied to this package', 403);
      }
      // Contract rule: only the standards required for this package/section (migration 020).
      await assertChecklistTypeAllowed(db, packageId, checklistType || 'EHS');

      const result = await db.query(
        `INSERT INTO audit_programmes (project_id, package_id, checklist_type, planned_date, lead_auditor_id, notes, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [projectId, packageId, checklistType || 'EHS', plannedDate, leadAuditorId || null, notes || null, req.user!.id]
      );
      res.status(201).json({ success: true, data: { id: result.rows[0].id } });
    } catch (error) {
      next(error);
    }
  };

  update = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { plannedDate, leadAuditorId, notes, status, checklistType } = req.body;
      const result = await db.query(
        `UPDATE audit_programmes SET
           planned_date    = COALESCE($2, planned_date),
           lead_auditor_id = COALESCE($3, lead_auditor_id),
           notes           = COALESCE($4, notes),
           status          = COALESCE($5, status),
           checklist_type  = COALESCE($6, checklist_type)
         WHERE id = $1 RETURNING id`,
        [id, plannedDate || null, leadAuditorId || null, notes ?? null, status || null, checklistType || null]
      );
      if (result.rows.length === 0) throw new AppError('Programme entry not found', 404);
      res.json({ success: true, message: 'Programme updated' });
    } catch (error) {
      next(error);
    }
  };

  remove = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      await db.query('DELETE FROM audit_programmes WHERE id = $1', [id]);
      res.json({ success: true, message: 'Programme entry deleted' });
    } catch (error) {
      next(error);
    }
  };
}
