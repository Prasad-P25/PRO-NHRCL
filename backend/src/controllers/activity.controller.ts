import { Response, NextFunction } from 'express';
import { db } from '../database/connection';
import { AuthRequest } from '../middleware/auth';

/**
 * Super-Admin Activity Log (Layer 1): a read-only, filterable timeline of who did
 * what, aggregated from data the app ALREADY records — no new writes:
 *   - checkpoint edits  → audit_response_history (actor, old→new status, time, IP)
 *   - audit lifecycle   → audits (created / submitted / approved|rejected)
 *
 * Filters (all optional): userId, projectId, packageId, action, from, to (ISO
 * dates). Paginated. Super Admin only (enforced at the route).
 */
export class ActivityController {
  /**
   * Per-auditor summary strip: at-a-glance "who's active and how much". For each
   * active Auditor — last active, checkpoint edits today / this week, and audits
   * currently in progress. Ordered most-recently-active first. Super Admin only.
   */
  getActivitySummary = async (_req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const result = await db.query(`
        SELECT
          u.id,
          u.name,
          GREATEST(MAX(e.changed_at),
                   (SELECT MAX(ws.ended_at) FROM audit_work_sessions ws WHERE ws.user_id = u.id)) AS last_active,
          -- distinct checkpoints touched (not total saves): a checkpoint-in-an-audit
          -- is one response_id, so COUNT(DISTINCT response_id) = unique checkpoints.
          COUNT(DISTINCT e.response_id) FILTER (WHERE e.changed_at::date = CURRENT_DATE)               AS edits_today,
          COUNT(DISTINCT e.response_id) FILTER (WHERE e.changed_at >= date_trunc('week', CURRENT_DATE)) AS edits_week,
          (SELECT COUNT(*) FROM audits a
             WHERE a.auditor_id = u.id AND a.status IN ('Draft', 'In Progress'))          AS audits_in_progress,
          -- Active time from work sessions (migration 022): first to last save of each session.
          (SELECT COALESCE(SUM(EXTRACT(EPOCH FROM ws.ended_at - ws.started_at)), 0) / 3600.0
             FROM audit_work_sessions ws
            WHERE ws.user_id = u.id AND ws.started_at >= date_trunc('week', CURRENT_DATE))  AS hours_week,
          (SELECT COALESCE(SUM(EXTRACT(EPOCH FROM ws.ended_at - ws.started_at)), 0) / 3600.0
             FROM audit_work_sessions ws
            WHERE ws.user_id = u.id AND ws.started_at >= date_trunc('month', CURRENT_DATE)) AS hours_month
        FROM users u
        JOIN roles r ON u.role_id = r.id
        LEFT JOIN audit_response_history e ON e.changed_by = u.id
        WHERE u.is_active = true AND r.name = 'Auditor'
        GROUP BY u.id, u.name
        ORDER BY last_active DESC NULLS LAST, u.name
      `);

      res.json({
        success: true,
        data: result.rows.map((r) => ({
          id: r.id,
          name: r.name,
          lastActive: r.last_active,
          editsToday: parseInt(r.edits_today, 10),
          editsWeek: parseInt(r.edits_week, 10),
          auditsInProgress: parseInt(r.audits_in_progress, 10),
          hoursWeek: Math.round(Number(r.hours_week) * 10) / 10,
          hoursMonth: Math.round(Number(r.hours_month) * 10) / 10,
        })),
      });
    } catch (error) {
      next(error);
    }
  };

  /**
   * Time spent per audit, from work sessions (migration 022): active hours (first to last
   * save of each session), sessions, working days and who worked on it. Optional filters:
   * projectId, userId. Super Admin only (route).
   */
  getTimeByAudit = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const projectId = req.query.projectId ? parseInt(String(req.query.projectId), 10) : null;
      const userId = req.query.userId ? parseInt(String(req.query.userId), 10) : null;
      const result = await db.query(
        `SELECT a.id, a.audit_number, a.status, a.checklist_type, p.code AS package_code,
                ps.code AS section_code, pr.name AS project_name,
                COUNT(*) AS sessions,
                SUM(EXTRACT(EPOCH FROM ws.ended_at - ws.started_at)) / 3600.0 AS hours,
                COUNT(DISTINCT ws.started_at::date) AS days,
                MIN(ws.started_at) AS first_at, MAX(ws.ended_at) AS last_at,
                string_agg(DISTINCT u.name, ', ') AS people
         FROM audit_work_sessions ws
         JOIN audits a ON a.id = ws.audit_id
         JOIN packages p ON p.id = a.package_id
         LEFT JOIN project_sections ps ON ps.id = p.section_id
         JOIN projects pr ON pr.id = p.project_id
         JOIN users u ON u.id = ws.user_id
         WHERE ($1::int IS NULL OR p.project_id = $1)
           AND ($2::int IS NULL OR ws.user_id = $2)
         GROUP BY a.id, p.code, ps.code, pr.name
         ORDER BY MAX(ws.ended_at) DESC
         LIMIT 200`,
        [projectId, userId]
      );
      res.json({
        success: true,
        data: result.rows.map((r) => ({
          auditId: r.id,
          auditNumber: r.audit_number,
          status: r.status,
          checklistType: r.checklist_type,
          packageCode: r.section_code ? `${r.section_code} / ${r.package_code}` : r.package_code,
          projectName: r.project_name,
          sessions: parseInt(r.sessions, 10),
          hours: Math.round(Number(r.hours) * 10) / 10,
          days: parseInt(r.days, 10),
          firstAt: r.first_at,
          lastAt: r.last_at,
          people: r.people,
        })),
      });
    } catch (error) {
      next(error);
    }
  };

  getActivity = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const page = Math.max(1, parseInt(String(req.query.page ?? '1'), 10) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize ?? '30'), 10) || 30));
      const offset = (page - 1) * pageSize;

      const userId = req.query.userId ? parseInt(String(req.query.userId), 10) : null;
      const projectId = req.query.projectId ? parseInt(String(req.query.projectId), 10) : null;
      const packageId = req.query.packageId ? parseInt(String(req.query.packageId), 10) : null;
      const action = req.query.action ? String(req.query.action) : null;
      const from = req.query.from ? String(req.query.from) : null;
      const to = req.query.to ? String(req.query.to) : null;

      // Common-shape UNION of every activity source.
      const activityCte = `
        WITH activity AS (
          -- 1) Checkpoint edits (the granular auditor activity)
          SELECT
            arh.changed_at                             AS ts,
            arh.changed_by                             AS actor_id,
            arh.changed_by_name                        AS actor_name,
            ('checkpoint ' || arh.action)              AS action,
            'response'                                 AS entity_type,
            a.id                                       AS audit_id,
            a.audit_number                             AS audit_number,
            p.id                                       AS package_id,
            p.code                                     AS package_code,
            p.project_id                               AS project_id,
            (
              COALESCE('#' || ai.sr_no || ' ', '') || COALESCE(LEFT(ai.audit_point, 90), '') ||
              CASE WHEN arh.old_status IS DISTINCT FROM arh.new_status
                   THEN '  [' || COALESCE(arh.old_status, '—') || ' → ' || COALESCE(arh.new_status, '—') || ']'
                   ELSE '' END
            )                                          AS detail,
            arh.ip_address                             AS ip_address
          FROM audit_response_history arh
          JOIN audits a   ON arh.audit_id = a.id
          JOIN packages p ON a.package_id = p.id
          LEFT JOIN audit_items ai ON arh.audit_item_id = ai.id

          UNION ALL
          -- 2) Audit created
          SELECT a.created_at, a.auditor_id, u.name, 'audit created', 'audit',
                 a.id, a.audit_number, p.id, p.code, p.project_id,
                 (a.audit_type || ' audit — ' || a.status), NULL
          FROM audits a JOIN packages p ON a.package_id = p.id
          LEFT JOIN users u ON a.auditor_id = u.id
          WHERE a.created_at IS NOT NULL

          UNION ALL
          -- 3) Audit submitted for review
          SELECT a.completed_at, a.auditor_id, u.name, 'audit submitted', 'audit',
                 a.id, a.audit_number, p.id, p.code, p.project_id,
                 ('Submitted for review — ' || a.compliance_percentage || '% compliant'), NULL
          FROM audits a JOIN packages p ON a.package_id = p.id
          LEFT JOIN users u ON a.auditor_id = u.id
          WHERE a.completed_at IS NOT NULL

          UNION ALL
          -- 4) Audit approved / rejected (reviewer action)
          SELECT a.approved_at, a.approved_by, u.name,
                 ('audit ' || lower(a.status)), 'audit',
                 a.id, a.audit_number, p.id, p.code, p.project_id,
                 (a.status || ' by reviewer'), NULL
          FROM audits a JOIN packages p ON a.package_id = p.id
          LEFT JOIN users u ON a.approved_by = u.id
          WHERE a.approved_at IS NOT NULL AND a.status IN ('Approved', 'Rejected')
        )
      `;

      const whereClause = `
        WHERE ($1::int IS NULL OR actor_id = $1)
          AND ($2::int IS NULL OR project_id = $2)
          AND ($3::int IS NULL OR package_id = $3)
          AND ($4::text IS NULL OR action = $4)
          AND ($5::timestamptz IS NULL OR ts >= $5::timestamptz)
          AND ($6::timestamptz IS NULL OR ts <= $6::timestamptz)
      `;
      const filterParams = [userId, projectId, packageId, action, from, to];

      const countResult = await db.query(
        `${activityCte} SELECT COUNT(*) AS count FROM activity ${whereClause}`,
        filterParams
      );
      const total = parseInt(countResult.rows[0].count, 10);

      const result = await db.query(
        `${activityCte}
         SELECT * FROM activity ${whereClause}
         ORDER BY ts DESC NULLS LAST
         LIMIT $7 OFFSET $8`,
        [...filterParams, pageSize, offset]
      );

      res.json({
        success: true,
        data: result.rows.map((r) => ({
          timestamp: r.ts,
          actorId: r.actor_id,
          actorName: r.actor_name || 'Unknown',
          action: r.action,
          entityType: r.entity_type,
          auditId: r.audit_id,
          auditNumber: r.audit_number,
          packageId: r.package_id,
          packageCode: r.package_code,
          projectId: r.project_id,
          detail: r.detail,
          ipAddress: r.ip_address,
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
}
