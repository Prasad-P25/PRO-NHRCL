import { Response, NextFunction } from 'express';
import { db } from '../database/connection';
import { AppError } from '../middleware/errorHandler';
import { AuthRequest } from '../middleware/auth';
import { normalizeChecklistTypes } from '../utils/checklistTypes';

/**
 * Project Sections (migrations 019 + 020) — Project → Section → Package. A section is a
 * part of the project (a stretch, tower, hall, platform …) owned by ONE contractor; the same package
 * codes repeat in every section. A section also carries the DEFAULT standards its contract
 * requires (checklist_types; packages can override). Users can be assigned a whole section
 * (user_section_assignments → resolved into req.user.packageIds in middleware/auth.ts).
 * Project-scoped via X-Project-Id (req.projectId), same as packages.
 */


const mapSection = (s: any) => ({
  id: s.id,
  projectId: s.project_id,
  code: s.code,
  name: s.name,
  description: s.description,
  displayOrder: s.display_order,
  status: s.status,
  contractorName: s.contractor_name,
  checklistTypes: s.checklist_types || [],
  packageCount: parseInt(s.package_count ?? '0', 10),
});

export class SectionController {
  // Sections for the current project, with a package count. Any project member.
  getAll = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const projectId = req.projectId;
      if (!projectId) {
        return res.json({ success: true, data: [] });
      }
      const result = await db.query(
        `SELECT s.*,
                (SELECT COUNT(*) FROM packages p WHERE p.section_id = s.id AND p.status <> 'Deleted') AS package_count
         FROM project_sections s
         WHERE s.project_id = $1
         ORDER BY s.display_order, s.code`,
        [projectId]
      );
      res.json({ success: true, data: result.rows.map(mapSection) });
    } catch (error) {
      next(error);
    }
  };

  // Non-Super-Admins may only manage sections of the project they're working in.
  private loadForWrite = async (id: string, req: AuthRequest) => {
    const r = await db.query('SELECT id, project_id FROM project_sections WHERE id = $1', [id]);
    if (r.rows.length === 0) throw new AppError('Section not found', 404);
    if (req.user!.roleName !== 'Super Admin' && r.rows[0].project_id !== req.projectId) {
      throw new AppError('Access denied to this section', 403);
    }
    return r.rows[0];
  };

  create = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { code, name, description, displayOrder, projectId, contractorName, checklistTypes } = req.body;
      const targetProjectId = projectId || req.projectId;
      if (!targetProjectId) throw new AppError('Project context is required', 400);
      if (!code || !String(code).trim()) throw new AppError('Section code is required', 400);
      if (!name || !String(name).trim()) throw new AppError('Section name is required', 400);
      if (req.user!.roleName !== 'Super Admin' && Number(targetProjectId) !== req.projectId) {
        throw new AppError('Access denied to this project', 403);
      }
      const types = await normalizeChecklistTypes(db, checklistTypes);
      const result = await db.query(
        `INSERT INTO project_sections (project_id, code, name, description, display_order,
                                       contractor_name, checklist_types)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [
          targetProjectId, String(code).trim(), String(name).trim(), description || null, displayOrder ?? 100,
          contractorName ? String(contractorName).trim() : null, types,
        ]
      );
      res.status(201).json({ success: true, data: { id: result.rows[0].id } });
    } catch (error: any) {
      if (error?.code === '23505') return next(new AppError('A section with this code already exists in this project', 409));
      next(error);
    }
  };

  // Partial update: only the fields present in the body are changed (so a field can be
  // cleared by sending null / '').
  update = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      await this.loadForWrite(id, req);
      const b = req.body || {};
      const sets: string[] = [];
      const params: any[] = [id];
      const set = (col: string, val: any) => { params.push(val); sets.push(`${col} = $${params.length}`); };

      if ('code' in b) {
        if (!b.code || !String(b.code).trim()) throw new AppError('Section code is required', 400);
        set('code', String(b.code).trim());
      }
      if ('name' in b) {
        if (!b.name || !String(b.name).trim()) throw new AppError('Section name is required', 400);
        set('name', String(b.name).trim());
      }
      if ('description' in b) set('description', b.description || null);
      if ('displayOrder' in b) set('display_order', b.displayOrder ?? 100);
      if ('status' in b && b.status) set('status', b.status);
      if ('contractorName' in b) set('contractor_name', b.contractorName ? String(b.contractorName).trim() : null);
      if ('checklistTypes' in b) set('checklist_types', await normalizeChecklistTypes(db, b.checklistTypes));

      if (sets.length > 0) {
        await db.query(`UPDATE project_sections SET ${sets.join(', ')} WHERE id = $1`, params);
      }
      res.json({ success: true, message: 'Section updated' });
    } catch (error: any) {
      if (error?.code === '23505') return next(new AppError('A section with this code already exists in this project', 409));
      next(error);
    }
  };

  // Delete a section. Refused while it still has packages: package codes repeat across
  // sections, so un-sectioning them could collide — move or delete the packages first.
  remove = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      await this.loadForWrite(id, req);
      const pk = await db.query(`SELECT COUNT(*) FROM packages WHERE section_id = $1 AND status <> 'Deleted'`, [id]);
      if (parseInt(pk.rows[0].count, 10) > 0) {
        throw new AppError('This section still has packages. Move or delete them first.', 409);
      }
      await db.query('DELETE FROM project_sections WHERE id = $1', [id]);
      res.json({ success: true, message: 'Section deleted' });
    } catch (error: any) {
      if (error?.code === '23505') {
        return next(new AppError('A deleted package in this section has the same code as another package — cannot delete', 409));
      }
      next(error);
    }
  };
}
