import { Request, Response, NextFunction } from 'express';
import { validationResult } from 'express-validator';
import bcrypt from 'bcryptjs';
import { db } from '../database/connection';
import { AppError } from '../middleware/errorHandler';
import { AuthRequest } from '../middleware/auth';
import type { PoolClient } from 'pg';

/**
 * The app is project-scoped: on login a user loads the projects they're assigned
 * to. A user who has a package but no project assignment can't see anything. So
 * whenever a user is given a package, make sure they're also assigned to that
 * package's project (as their default if they don't have one yet).
 */
const ensureProjectAssignmentForPackage = async (
  client: PoolClient,
  userId: number,
  packageId: number
) => {
  const pkg = await client.query('SELECT project_id FROM packages WHERE id = $1', [packageId]);
  if (pkg.rows.length === 0) return;
  const projectId = pkg.rows[0].project_id;

  const hasDefault = await client.query(
    'SELECT 1 FROM user_project_assignments WHERE user_id = $1 AND is_default = true',
    [userId]
  );
  const isDefault = hasDefault.rows.length === 0;

  await client.query(
    `INSERT INTO user_project_assignments (user_id, project_id, is_default)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, project_id) DO NOTHING`,
    [userId, projectId, isDefault]
  );
};

/**
 * Set the exact set of packages a user is scoped to (migration 011). Replaces any
 * existing assignments. An empty list clears scoping → the user becomes a full/
 * multi-package auditor (sees all packages in their project). For each package we
 * also ensure the user is assigned to that package's project so they can log in
 * and see it. The FIRST package is written back to users.package_id as the
 * "primary" (kept for display + single-package Client endpoints).
 */
const syncPackageAssignments = async (
  client: PoolClient,
  userId: number,
  packageIds: number[]
) => {
  const clean = Array.from(new Set((packageIds || []).map(Number).filter((n) => !Number.isNaN(n))));

  await client.query('DELETE FROM user_package_assignments WHERE user_id = $1', [userId]);
  for (const pkgId of clean) {
    await client.query(
      `INSERT INTO user_package_assignments (user_id, package_id)
       VALUES ($1, $2) ON CONFLICT (user_id, package_id) DO NOTHING`,
      [userId, pkgId]
    );
    await ensureProjectAssignmentForPackage(client, userId, pkgId);
  }

  // Keep the legacy single column in sync as the primary package.
  await client.query('UPDATE users SET package_id = $1 WHERE id = $2', [clean[0] ?? null, userId]);
  return clean;
};

/**
 * Set the exact set of SECTIONS a user is assigned to (migration 020). A section
 * assignment grants every package in that section — including packages added later —
 * because middleware/auth.ts resolves the section's packages into packageIds live.
 * Also ensures the user is assigned to each section's project so they can see it.
 */
const syncSectionAssignments = async (
  client: PoolClient,
  userId: number,
  sectionIds: number[]
) => {
  const clean = Array.from(new Set((sectionIds || []).map(Number).filter((n) => !Number.isNaN(n))));

  await client.query('DELETE FROM user_section_assignments WHERE user_id = $1', [userId]);
  for (const sectionId of clean) {
    const sec = await client.query('SELECT project_id FROM project_sections WHERE id = $1', [sectionId]);
    if (sec.rows.length === 0) continue;
    await client.query(
      `INSERT INTO user_section_assignments (user_id, section_id)
       VALUES ($1, $2) ON CONFLICT (user_id, section_id) DO NOTHING`,
      [userId, sectionId]
    );
    const hasDefault = await client.query(
      'SELECT 1 FROM user_project_assignments WHERE user_id = $1 AND is_default = true',
      [userId]
    );
    await client.query(
      `INSERT INTO user_project_assignments (user_id, project_id, is_default)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, project_id) DO NOTHING`,
      [userId, sec.rows[0].project_id, hasDefault.rows.length === 0]
    );
  }
  return clean;
};

const resolveSectionIds = (body: any): number[] =>
  Array.isArray(body.sectionIds)
    ? body.sectionIds.map(Number).filter((n: number) => !Number.isNaN(n))
    : [];

// Subquery used by the user list/detail: the user's assigned sections.
const SECTIONS_JSON = `(SELECT COALESCE(json_agg(json_build_object('id', ps.id, 'code', ps.code, 'name', ps.name, 'contractorName', ps.contractor_name) ORDER BY ps.display_order, ps.code), '[]')
             FROM user_section_assignments usa JOIN project_sections ps ON usa.section_id = ps.id
            WHERE usa.user_id = u.id) AS sections_json`;

/**
 * Normalize the package input from a request body. Accepts the new `packageIds`
 * array and the legacy single `packageId`, so old callers keep working.
 */
const resolvePackageIds = (body: any): number[] => {
  if (Array.isArray(body.packageIds)) {
    return body.packageIds.map(Number).filter((n: number) => !Number.isNaN(n));
  }
  if (body.packageId !== undefined && body.packageId !== null && body.packageId !== '') {
    return [Number(body.packageId)];
  }
  return [];
};

export class UserController {
  getProfile = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const result = await db.query(
        `SELECT u.*, r.name as role_name, r.permissions, p.code as package_code, p.name as package_name
         FROM users u
         JOIN roles r ON u.role_id = r.id
         LEFT JOIN packages p ON u.package_id = p.id
         WHERE u.id = $1`,
        [req.user!.id]
      );

      if (result.rows.length === 0) {
        throw new AppError('User not found', 404);
      }

      const user = result.rows[0];

      res.json({
        success: true,
        data: {
          id: user.id,
          email: user.email,
          name: user.name,
          phone: user.phone,
          role: {
            id: user.role_id,
            name: user.role_name,
            permissions: user.permissions,
          },
          packageId: user.package_id,
          package: user.package_id
            ? {
                id: user.package_id,
                code: user.package_code,
                name: user.package_name,
              }
            : null,
          isActive: user.is_active,
          lastLogin: user.last_login,
          createdAt: user.created_at,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  updateProfile = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { name, phone } = req.body;

      await db.query(
        'UPDATE users SET name = COALESCE($1, name), phone = COALESCE($2, phone), updated_at = CURRENT_TIMESTAMP WHERE id = $3',
        [name, phone, req.user!.id]
      );

      res.json({
        success: true,
        message: 'Profile updated successfully',
      });
    } catch (error) {
      next(error);
    }
  };

  getAllUsers = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { page = 1, pageSize = 20, roleId, packageId, search } = req.query;
      const offset = (Number(page) - 1) * Number(pageSize);

      const baseFrom = `
        FROM users u
        JOIN roles r ON u.role_id = r.id
        LEFT JOIN packages p ON u.package_id = p.id
        WHERE 1=1
      `;
      let whereClause = '';
      const params: any[] = [];
      let paramIndex = 1;

      if (roleId) {
        whereClause += ` AND u.role_id = $${paramIndex++}`;
        params.push(roleId);
      }

      if (packageId) {
        whereClause += ` AND u.package_id = $${paramIndex++}`;
        params.push(packageId);
      }

      if (search) {
        whereClause += ` AND (u.name ILIKE $${paramIndex++} OR u.email ILIKE $${paramIndex++})`;
        params.push(`%${search}%`, `%${search}%`);
      }

      // Get total count
      const countResult = await db.query(
        `SELECT COUNT(*) ${baseFrom} ${whereClause}`,
        params
      );

      let query = `
        SELECT u.*, r.name as role_name, p.code as package_code, p.name as package_name,
          (SELECT COALESCE(json_agg(json_build_object('id', pk.id, 'code', pk.code, 'name', pk.name) ORDER BY pk.code), '[]')
             FROM user_package_assignments upa JOIN packages pk ON upa.package_id = pk.id
            WHERE upa.user_id = u.id) AS packages_json,
          ${SECTIONS_JSON}
        ${baseFrom} ${whereClause}
      `;

      // Add pagination
      query += ` ORDER BY u.created_at DESC LIMIT $${paramIndex++} OFFSET $${paramIndex++}`;
      params.push(Number(pageSize), offset);

      const result = await db.query(query, params);

      res.json({
        success: true,
        data: result.rows.map((user) => ({
          id: user.id,
          email: user.email,
          name: user.name,
          phone: user.phone,
          role: {
            id: user.role_id,
            name: user.role_name,
          },
          packageId: user.package_id,
          package: user.package_id
            ? {
                id: user.package_id,
                code: user.package_code,
                name: user.package_name,
              }
            : null,
          packages: user.packages_json || [],
          packageIds: (user.packages_json || []).map((p: any) => p.id),
          sections: user.sections_json || [],
          sectionIds: (user.sections_json || []).map((s: any) => s.id),
          isActive: user.is_active,
          lastLogin: user.last_login,
          createdAt: user.created_at,
        })),
        total: parseInt(countResult.rows[0].count),
        page: Number(page),
        pageSize: Number(pageSize),
        totalPages: Math.ceil(parseInt(countResult.rows[0].count) / Number(pageSize)),
      });
    } catch (error) {
      next(error);
    }
  };

  createUser = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ success: false, errors: errors.array() });
      }

      const { email, password, name, roleId, phone } = req.body;
      const packageIds = resolvePackageIds(req.body);

      // Check if email exists
      const existingUser = await db.query('SELECT id FROM users WHERE email = $1', [email]);
      if (existingUser.rows.length > 0) {
        throw new AppError('Email already exists', 400);
      }

      const passwordHash = await bcrypt.hash(password, 12);

      const newUser = await db.transaction(async (client) => {
        const result = await client.query(
          `INSERT INTO users (email, password_hash, name, role_id, package_id, phone)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, email, name, role_id, package_id, is_active, created_at`,
          [email, passwordHash, name, roleId, packageIds[0] ?? null, phone || null]
        );
        const user = result.rows[0];
        // Record the full package-scope set (+ auto-assign each package's project
        // so the user can actually log in and see them).
        await syncPackageAssignments(client, user.id, packageIds);
        await syncSectionAssignments(client, user.id, resolveSectionIds(req.body));
        return user;
      });

      res.status(201).json({
        success: true,
        data: newUser,
      });
    } catch (error) {
      next(error);
    }
  };

  getUserById = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      const result = await db.query(
        `SELECT u.*, r.name as role_name, p.code as package_code, p.name as package_name,
          (SELECT COALESCE(json_agg(json_build_object('id', pk.id, 'code', pk.code, 'name', pk.name) ORDER BY pk.code), '[]')
             FROM user_package_assignments upa JOIN packages pk ON upa.package_id = pk.id
            WHERE upa.user_id = u.id) AS packages_json,
          ${SECTIONS_JSON}
         FROM users u
         JOIN roles r ON u.role_id = r.id
         LEFT JOIN packages p ON u.package_id = p.id
         WHERE u.id = $1`,
        [id]
      );

      if (result.rows.length === 0) {
        throw new AppError('User not found', 404);
      }

      const user = result.rows[0];

      res.json({
        success: true,
        data: {
          id: user.id,
          email: user.email,
          name: user.name,
          phone: user.phone,
          role: {
            id: user.role_id,
            name: user.role_name,
          },
          packageId: user.package_id,
          package: user.package_id
            ? {
                id: user.package_id,
                code: user.package_code,
                name: user.package_name,
              }
            : null,
          packages: user.packages_json || [],
          packageIds: (user.packages_json || []).map((p: any) => p.id),
          sections: user.sections_json || [],
          sectionIds: (user.sections_json || []).map((s: any) => s.id),
          isActive: user.is_active,
          lastLogin: user.last_login,
          createdAt: user.created_at,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  updateUser = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const { name, roleId, phone, isActive } = req.body;
      // Only touch package scoping when the caller actually sent package info —
      // e.g. a plain activate/deactivate toggle must NOT wipe the assignments.
      const hasPackageField = 'packageIds' in req.body || 'packageId' in req.body;

      await db.transaction(async (client) => {
        await client.query(
          `UPDATE users SET
           name = COALESCE($1, name),
           role_id = COALESCE($2, role_id),
           phone = COALESCE($3, phone),
           is_active = COALESCE($4, is_active),
           updated_at = CURRENT_TIMESTAMP
           WHERE id = $5`,
          [name, roleId, phone, isActive, id]
        );
        // Replace the full package-scope set (+ sync project access + primary column)
        if (hasPackageField) {
          await syncPackageAssignments(client, parseInt(id, 10), resolvePackageIds(req.body));
        }
        if ('sectionIds' in req.body) {
          await syncSectionAssignments(client, parseInt(id, 10), resolveSectionIds(req.body));
        }
      });

      res.json({
        success: true,
        message: 'User updated successfully',
      });
    } catch (error) {
      next(error);
    }
  };

  deleteUser = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;

      // Soft delete - just deactivate
      await db.query(
        'UPDATE users SET is_active = false, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
        [id]
      );

      res.json({
        success: true,
        message: 'User deactivated successfully',
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Permanently delete a user — but ONLY if they have no audit-trail footprint.
   * A user who has conducted/approved audits, saved responses, verified CAPAs,
   * entered KPIs, etc. can never be erased (legal audit trail + FK integrity);
   * the caller is told to deactivate instead. Safe for unused/test accounts.
   */
  deleteUserPermanent = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const userId = parseInt(id, 10);

      if (Number.isNaN(userId)) {
        throw new AppError('Invalid user id', 400);
      }
      if (req.user && req.user.id === userId) {
        throw new AppError('You cannot delete your own account', 400);
      }

      // Make sure the user exists
      const exists = await db.query('SELECT id, name FROM users WHERE id = $1', [userId]);
      if (exists.rows.length === 0) {
        throw new AppError('User not found', 404);
      }

      // Count every reference that represents real activity/history
      const refs = await db.query(
        `SELECT
           (SELECT count(*) FROM audits WHERE auditor_id=$1 OR reviewer_id=$1 OR approved_by=$1)
         + (SELECT count(*) FROM audit_responses WHERE updated_by=$1)
         + (SELECT count(*) FROM capa WHERE verified_by=$1)
         + (SELECT count(*) FROM audit_comments WHERE user_id=$1)
         + (SELECT count(*) FROM audit_attachments WHERE uploaded_by=$1)
         + (SELECT count(*) FROM audit_evidences WHERE uploaded_by=$1)
         + (SELECT count(*) FROM kpi_entries WHERE entered_by=$1)
         + (SELECT count(*) FROM maturity_assessments WHERE assessor_id=$1)
         + (SELECT count(*) FROM audit_response_history WHERE changed_by=$1)
         + (SELECT count(*) FROM audit_logs WHERE user_id=$1)
         + (SELECT count(*) FROM scheduled_reports WHERE created_by=$1)
         + (SELECT count(*) FROM generated_reports WHERE generated_by=$1)
         + (SELECT count(*) FROM projects WHERE created_by=$1) AS total`,
        [userId]
      );

      if (parseInt(refs.rows[0].total, 10) > 0) {
        throw new AppError(
          'This user has audit/activity history and cannot be permanently deleted. Deactivate them instead.',
          409
        );
      }

      // Clean delete: null out notifications this user SENT to others, then
      // delete the user (their own notifications + project assignments cascade).
      await db.transaction(async (client) => {
        await client.query('UPDATE notifications SET from_user_id = NULL WHERE from_user_id = $1', [userId]);
        await client.query('DELETE FROM users WHERE id = $1', [userId]);
      });

      res.json({
        success: true,
        message: 'User permanently deleted',
      });
    } catch (error) {
      next(error);
    }
  };
}
