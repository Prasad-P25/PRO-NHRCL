import { Response, NextFunction } from 'express';
import { db } from '../database/connection';
import { AuthRequest } from '../middleware/auth';

/**
 * Audit analytics (Phase 4) — read-only aggregations for a checklist standard,
 * project-scoped. Powers the Audit Analytics dashboard: NC/OFI by clause, repeat
 * nonconformities (same checkpoint failing across audits), and the conformance-%
 * trend over time. Works for any standard (defaults to ISO9001).
 */
export class AnalyticsController {
  getQualityAnalytics = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const type = req.query.type ? String(req.query.type) : 'ISO9001';
      const projectId = req.projectId ?? null;

      // Summary — audits + average conformance for this standard.
      const summaryRes = await db.query(
        `SELECT COUNT(*)::int AS audits,
                ROUND(AVG(a.compliance_percentage)::numeric, 1) AS avg_conformance
         FROM audits a JOIN packages p ON a.package_id = p.id
         WHERE a.checklist_type = $1 AND ($2::int IS NULL OR p.project_id = $2)`,
        [type, projectId]
      );

      // NC / OFI counts by clause (category).
      const byClauseRes = await db.query(
        `SELECT c.code, c.name,
                COUNT(*) FILTER (WHERE ar.status = 'NC')  AS nc,
                COUNT(*) FILTER (WHERE ar.status = 'OFI') AS ofi
         FROM audit_responses ar
         JOIN audit_items ai ON ar.audit_item_id = ai.id
         JOIN audit_sections s ON ai.section_id = s.id
         JOIN audit_categories c ON s.category_id = c.id
         JOIN audits a ON ar.audit_id = a.id
         JOIN packages p ON a.package_id = p.id
         WHERE a.checklist_type = $1 AND ($2::int IS NULL OR p.project_id = $2)
           AND ar.status IN ('NC', 'OFI')
         GROUP BY c.code, c.name, c.display_order
         ORDER BY c.display_order`,
        [type, projectId]
      );

      // Repeat nonconformities — same checkpoint marked NC in more than one audit.
      const repeatRes = await db.query(
        `SELECT ai.id AS audit_item_id, c.code AS clause_code, c.name AS clause_name,
                ai.audit_point, ai.standard_reference,
                COUNT(DISTINCT ar.audit_id) AS nc_count,
                COUNT(DISTINCT a.package_id) AS package_count
         FROM audit_responses ar
         JOIN audit_items ai ON ar.audit_item_id = ai.id
         JOIN audit_sections s ON ai.section_id = s.id
         JOIN audit_categories c ON s.category_id = c.id
         JOIN audits a ON ar.audit_id = a.id
         JOIN packages p ON a.package_id = p.id
         WHERE a.checklist_type = $1 AND ($2::int IS NULL OR p.project_id = $2)
           AND ar.status = 'NC' AND ai.is_custom = false
         GROUP BY ai.id, c.code, c.name, ai.audit_point, ai.standard_reference, c.display_order, ai.sr_no
         HAVING COUNT(DISTINCT ar.audit_id) > 1
         ORDER BY nc_count DESC, c.display_order
         LIMIT 50`,
        [type, projectId]
      );

      // Conformance % trend (per audit, chronological).
      const trendRes = await db.query(
        `SELECT a.audit_number, p.code AS package_code,
                to_char(a.created_at, 'YYYY-MM-DD') AS date,
                a.compliance_percentage AS conformance
         FROM audits a JOIN packages p ON a.package_id = p.id
         WHERE a.checklist_type = $1 AND ($2::int IS NULL OR p.project_id = $2)
           AND a.compliance_percentage IS NOT NULL
         ORDER BY a.created_at ASC
         LIMIT 100`,
        [type, projectId]
      );

      const byClause = byClauseRes.rows.map((r) => ({ code: r.code, name: r.name, nc: parseInt(r.nc, 10), ofi: parseInt(r.ofi, 10) }));
      const totalNC = byClause.reduce((s, r) => s + r.nc, 0);
      const totalOFI = byClause.reduce((s, r) => s + r.ofi, 0);

      res.json({
        success: true,
        data: {
          summary: {
            audits: summaryRes.rows[0]?.audits ?? 0,
            avgConformance: summaryRes.rows[0]?.avg_conformance != null ? Number(summaryRes.rows[0].avg_conformance) : null,
            totalNC,
            totalOFI,
          },
          byClause,
          repeatNCs: repeatRes.rows.map((r) => ({
            auditItemId: r.audit_item_id,
            clauseCode: r.clause_code,
            clauseName: r.clause_name,
            auditPoint: r.audit_point,
            standardReference: r.standard_reference,
            ncCount: parseInt(r.nc_count, 10),
            packageCount: parseInt(r.package_count, 10),
          })),
          conformanceTrend: trendRes.rows.map((r) => ({
            auditNumber: r.audit_number,
            packageCode: r.package_code,
            date: r.date,
            conformance: r.conformance != null ? Number(r.conformance) : null,
          })),
        },
      });
    } catch (error) {
      next(error);
    }
  };
}
