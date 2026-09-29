import { Response, NextFunction } from 'express';
import {
  Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType,
  AlignmentType, VerticalAlign, ShadingType, ImageRun, Header, Footer, PageNumber,
  convertInchesToTwip, convertMillimetersToTwip, PageOrientation, PageBreak, BorderStyle,
} from 'docx';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { db } from '../database/connection';
import { AppError } from '../middleware/errorHandler';
import { AuthRequest } from '../middleware/auth';
import { logger } from '../utils/logger';
import { periodLabel, periodCode } from '../utils/periods';

const MAX_ROUNDS = 2;
const PROTECTHER_LOGO = path.join(__dirname, '..', 'assets', 'logos', 'protecther-logo.png');

// Scale an image to fit within max dimensions, preserving aspect ratio (no upscale).
const scaleImg = (w: number, h: number, maxW: number, maxH: number) => {
  const s = Math.min(maxW / w, maxH / h, 1);
  return { width: Math.round(w * s), height: Math.round(h * s) };
};

/** Package must exist and belong to the caller's project (Super Admin: any). */
const assertPackageProjectAccess = async (packageId: string | number, req: AuthRequest) => {
  const r = await db.query(
    `SELECT p.id, p.project_id, p.code, p.name, ps.code AS section_code,
            COALESCE(NULLIF(TRIM(p.contractor_name), ''), NULLIF(TRIM(ps.contractor_name), '')) AS contractor
     FROM packages p LEFT JOIN project_sections ps ON p.section_id = ps.id WHERE p.id = $1`,
    [packageId]
  );
  if (r.rows.length === 0) throw new AppError('Package not found', 404);
  if (req.user!.roleName !== 'Super Admin' && r.rows[0].project_id !== req.projectId) {
    throw new AppError('Access denied to this package', 403);
  }
  // Package/section-scoped users only reach their own packages (contractors share a project).
  const scopeIds = req.user!.packageIds || [];
  if (!['Super Admin', 'PMC Head'].includes(req.user!.roleName) && scopeIds.length > 0 &&
      !scopeIds.includes(Number(packageId))) {
    throw new AppError('Access denied to this package', 403);
  }
  // Report label: sectioned packages (codes repeat per section) get "S1 / CODE — Name (Contractor)".
  const p = r.rows[0];
  p.label = (sep: string): string => p.section_code
    ? `${p.section_code} / ${p.code} ${sep} ${p.name}${p.contractor ? ` (${p.contractor})` : ''}`
    : `${p.code} ${sep} ${p.name}`;
  p.fileCode = p.section_code ? `${p.section_code}-${p.code}` : p.code;
  return p;
};

/**
 * Follow-ups are per AUDIT (migration 021): each repeat audit of a package (Q1, Q2 …) gets its
 * own 2 follow-up rounds and close-out report. Audit must exist and its package be accessible.
 */
const assertAuditFollowupAccess = async (auditId: string | number, req: AuthRequest) => {
  const a = await db.query(
    `SELECT a.id, a.audit_number, a.checklist_type, a.package_id,
            a.period_frequency, a.period_index, a.period_year, pr.fy_start_month
     FROM audits a JOIN packages p ON a.package_id = p.id
     LEFT JOIN projects pr ON p.project_id = pr.id
     WHERE a.id = $1`,
    [auditId]
  );
  if (a.rows.length === 0) throw new AppError('Audit not found', 404);
  const audit = a.rows[0];
  const pkg = await assertPackageProjectAccess(audit.package_id, req);
  const period = audit.period_frequency
    ? { frequency: audit.period_frequency, index: audit.period_index, year: audit.period_year }
    : null;
  return {
    ...audit,
    pkg,
    periodLabel: periodLabel(period, audit.fy_start_month ?? 4),
    periodCode: periodCode(period, audit.fy_start_month ?? 4),
  };
};

/** Round must exist and its package belong to the caller's project. */
const assertRoundAccess = async (roundId: string | number, req: AuthRequest) => {
  const r = await db.query(
    `SELECT fr.*, p.project_id, p.code AS package_code, p.name AS package_name,
            ps.code AS section_code, a.audit_number, a.checklist_type,
            a.period_frequency, a.period_index, a.period_year, pr.fy_start_month
     FROM followup_rounds fr JOIN packages p ON fr.package_id = p.id
     JOIN audits a ON fr.audit_id = a.id
     LEFT JOIN project_sections ps ON p.section_id = ps.id
     LEFT JOIN projects pr ON p.project_id = pr.id
     WHERE fr.id = $1`,
    [roundId]
  );
  if (r.rows.length === 0) throw new AppError('Follow-up round not found', 404);
  if (req.user!.roleName !== 'Super Admin' && r.rows[0].project_id !== req.projectId) {
    throw new AppError('Access denied to this follow-up round', 403);
  }
  const scopeIds = req.user!.packageIds || [];
  if (!['Super Admin', 'PMC Head'].includes(req.user!.roleName) && scopeIds.length > 0 &&
      !scopeIds.includes(r.rows[0].package_id)) {
    throw new AppError('Access denied to this follow-up round', 403);
  }
  return r.rows[0];
};

// SELECT for the open corrections of an AUDIT, joined to their outcome (if any)
// in a given round + before/after photos. Corrections already Closed are excluded.
const ROUND_CORRECTIONS_SELECT = `
  SELECT c.id AS capa_id, c.capa_number, c.finding_description, c.status AS capa_status,
         ai.audit_point, ai.sr_no, ai.standard_reference, s.name AS section_name,
         ar.observation AS original_observation, ar.risk_rating,
         cf.id AS followup_id, cf.outcome, cf.observation AS followup_observation, cf.verified_at,
         COALESCE((SELECT json_agg(json_build_object('id', e.id, 'filePath', e.file_path) ORDER BY e.id)
                   FROM capa_evidences e WHERE e.capa_id = c.id AND e.kind = 'client_fix'), '[]') AS client_fix_photos,
         COALESCE((SELECT json_agg(json_build_object('id', e.id, 'filePath', e.file_path) ORDER BY e.id)
                   FROM capa_evidences e WHERE e.capa_followup_id = cf.id), '[]') AS followup_photos
  FROM capa c
  JOIN audit_responses ar ON c.response_id = ar.id
  JOIN audit_items ai ON ar.audit_item_id = ai.id
  JOIN audit_sections s ON ai.section_id = s.id
  JOIN audits a ON ar.audit_id = a.id
  LEFT JOIN capa_followups cf ON cf.capa_id = c.id AND cf.followup_round_id = $2
  WHERE a.id = $1 AND c.status <> 'Closed'
  ORDER BY s.name, ai.sr_no
`;

const mapCorrection = (row: any) => ({
  capaId: row.capa_id,
  capaNumber: row.capa_number,
  findingDescription: row.finding_description,
  capaStatus: row.capa_status,
  auditPoint: row.audit_point,
  srNo: row.sr_no,
  standardReference: row.standard_reference,
  sectionName: row.section_name,
  originalObservation: row.original_observation,
  riskRating: row.risk_rating,
  followupId: row.followup_id,
  outcome: row.outcome,          // Closed | Partial | Still Open | null (not yet marked)
  followupObservation: row.followup_observation,
  verifiedAt: row.verified_at,
  clientFixPhotos: row.client_fix_photos || [],
  followupPhotos: row.followup_photos || [],
});

export class FollowupController {
  // GET /packages/:id/followup-audits — the package's audits that raised corrections, one
  // entry per audit/period, with follow-up progress. The Follow-ups page picks one of these.
  listFollowupAudits = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const packageId = req.params.id;
      await assertPackageProjectAccess(packageId, req);
      const r = await db.query(
        `SELECT a.id, a.audit_number, a.checklist_type, a.status, a.created_at,
                a.period_frequency, a.period_index, a.period_year, pr.fy_start_month,
                COUNT(c.id)::int AS total,
                COUNT(c.id) FILTER (WHERE c.status <> 'Closed')::int AS open,
                (SELECT COUNT(*)::int FROM followup_rounds fr WHERE fr.audit_id = a.id) AS rounds
         FROM audits a
         JOIN packages p ON a.package_id = p.id
         LEFT JOIN projects pr ON p.project_id = pr.id
         JOIN audit_responses ar ON ar.audit_id = a.id
         JOIN capa c ON c.response_id = ar.id
         WHERE a.package_id = $1
         GROUP BY a.id, pr.fy_start_month
         ORDER BY a.period_year DESC NULLS LAST, a.period_index DESC NULLS LAST, a.created_at DESC`,
        [packageId]
      );
      res.json({
        success: true,
        data: r.rows.map((a) => ({
          auditId: a.id,
          auditNumber: a.audit_number,
          checklistType: a.checklist_type,
          status: a.status,
          createdAt: a.created_at,
          periodLabel: periodLabel(
            a.period_frequency ? { frequency: a.period_frequency, index: a.period_index, year: a.period_year } : null,
            a.fy_start_month ?? 4
          ),
          totalCorrections: a.total,
          openCorrections: a.open,
          roundsDone: a.rounds,
        })),
      });
    } catch (error) {
      next(error);
    }
  };

  // GET /audits/:id/followups — rounds + progress for ONE audit (its period).
  listRounds = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const auditId = req.params.id;
      const audit = await assertAuditFollowupAccess(auditId, req);

      const rounds = await db.query(
        `SELECT fr.id, fr.round_no, fr.status, fr.conducted_date, fr.notes, fr.created_at,
                u.name AS conducted_by_name,
                COUNT(cf.id) FILTER (WHERE cf.outcome = 'Closed')    AS closed,
                COUNT(cf.id) FILTER (WHERE cf.outcome = 'Partial')   AS partial,
                COUNT(cf.id) FILTER (WHERE cf.outcome = 'Still Open') AS still_open
         FROM followup_rounds fr
         LEFT JOIN users u ON fr.conducted_by = u.id
         LEFT JOIN capa_followups cf ON cf.followup_round_id = fr.id
         WHERE fr.audit_id = $1
         GROUP BY fr.id, u.name
         ORDER BY fr.round_no`,
        [auditId]
      );

      // Count this audit's corrections still open (not Closed).
      const openCount = await db.query(
        `SELECT COUNT(*)::int AS n
         FROM capa c JOIN audit_responses ar ON c.response_id = ar.id
         WHERE ar.audit_id = $1 AND c.status <> 'Closed'`,
        [auditId]
      );
      const totalCorrections = await db.query(
        `SELECT COUNT(*)::int AS n
         FROM capa c JOIN audit_responses ar ON c.response_id = ar.id
         WHERE ar.audit_id = $1`,
        [auditId]
      );

      res.json({
        success: true,
        data: {
          auditId: audit.id,
          auditNumber: audit.audit_number,
          checklistType: audit.checklist_type,
          periodLabel: audit.periodLabel,
          rounds: rounds.rows.map((r) => ({
            id: r.id,
            roundNo: r.round_no,
            status: r.status,
            conductedDate: r.conducted_date,
            conductedByName: r.conducted_by_name,
            notes: r.notes,
            closed: parseInt(r.closed),
            partial: parseInt(r.partial),
            stillOpen: parseInt(r.still_open),
          })),
          openCorrections: openCount.rows[0].n,
          totalCorrections: totalCorrections.rows[0].n,
          maxRounds: MAX_ROUNDS,
          canStartNewRound:
            rounds.rows.length < MAX_ROUNDS &&
            !rounds.rows.some((r) => r.status === 'In Progress') &&
            openCount.rows[0].n > 0,
        },
      });
    } catch (error) {
      next(error);
    }
  };

  // POST /audits/:id/followups — start the next follow-up round for this audit.
  startRound = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const auditId = req.params.id;
      const { conductedDate, notes } = req.body as { conductedDate?: string; notes?: string };
      const audit = await assertAuditFollowupAccess(auditId, req);

      const existing = await db.query(
        `SELECT id, round_no, status FROM followup_rounds WHERE audit_id = $1 ORDER BY round_no`,
        [auditId]
      );

      // If a round is still In Progress, return it instead of creating another.
      const inProgress = existing.rows.find((r) => r.status === 'In Progress');
      if (inProgress) {
        return res.json({ success: true, data: { id: inProgress.id, roundNo: inProgress.round_no, resumed: true } });
      }
      if (existing.rows.length >= MAX_ROUNDS) {
        throw new AppError(`Maximum ${MAX_ROUNDS} follow-up rounds reached for this audit`, 409);
      }

      // Nothing left to verify?
      const open = await db.query(
        `SELECT COUNT(*)::int AS n FROM capa c JOIN audit_responses ar ON c.response_id = ar.id
         WHERE ar.audit_id = $1 AND c.status <> 'Closed'`,
        [auditId]
      );
      if (open.rows[0].n === 0) {
        throw new AppError('No open corrections to follow up on — everything is already closed', 400);
      }

      const nextRoundNo = existing.rows.length + 1;
      const inserted = await db.query(
        `INSERT INTO followup_rounds (package_id, audit_id, round_no, conducted_date, conducted_by, notes)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, round_no`,
        [audit.package_id, auditId, nextRoundNo, conductedDate || null, req.user!.id, notes || null]
      );
      res.status(201).json({ success: true, data: { id: inserted.rows[0].id, roundNo: inserted.rows[0].round_no } });
    } catch (error) {
      next(error);
    }
  };

  // GET /followups/:roundId — round detail + its open corrections.
  getRound = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { roundId } = req.params;
      const round = await assertRoundAccess(roundId, req);

      const corrections = await db.query(ROUND_CORRECTIONS_SELECT, [round.audit_id, roundId]);
      res.json({
        success: true,
        data: {
          id: round.id,
          roundNo: round.round_no,
          status: round.status,
          conductedDate: round.conducted_date,
          notes: round.notes,
          packageCode: round.section_code ? `${round.section_code} / ${round.package_code}` : round.package_code,
          packageName: round.package_name,
          auditId: round.audit_id,
          auditNumber: round.audit_number,
          checklistType: round.checklist_type,
          periodLabel: periodLabel(
            round.period_frequency ? { frequency: round.period_frequency, index: round.period_index, year: round.period_year } : null,
            round.fy_start_month ?? 4
          ),
          corrections: corrections.rows.map(mapCorrection),
        },
      });
    } catch (error) {
      next(error);
    }
  };

  // POST /followups/:roundId/corrections/:capaId — record/update the outcome.
  recordOutcome = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { roundId, capaId } = req.params;
      const { outcome, observation } = req.body as { outcome?: string; observation?: string };
      const round = await assertRoundAccess(roundId, req);
      if (round.status === 'Completed') throw new AppError('This round is completed and locked', 409);
      if (!outcome || !['Closed', 'Partial', 'Still Open'].includes(outcome)) {
        throw new AppError('outcome must be Closed, Partial, or Still Open', 400);
      }
      await this.assertCorrectionInAudit(capaId, round.audit_id);

      const result = await db.query(
        `INSERT INTO capa_followups (followup_round_id, capa_id, outcome, observation, verified_by, verified_at)
         VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
         ON CONFLICT (followup_round_id, capa_id) DO UPDATE SET
           outcome = EXCLUDED.outcome,
           observation = EXCLUDED.observation,
           verified_by = EXCLUDED.verified_by,
           verified_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
         RETURNING id`,
        [roundId, capaId, outcome, observation || null, req.user!.id]
      );
      res.json({ success: true, data: { followupId: result.rows[0].id } });
    } catch (error) {
      next(error);
    }
  };

  // POST /followups/:roundId/corrections/:capaId/photo — attach a verification photo.
  uploadFollowupPhoto = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { roundId, capaId } = req.params;
      if (!req.file) throw new AppError('No file uploaded', 400);
      const round = await assertRoundAccess(roundId, req);
      if (round.status === 'Completed') throw new AppError('This round is completed and locked', 409);
      await this.assertCorrectionInAudit(capaId, round.audit_id);

      // Ensure a capa_followups row exists to hang the photo on (default outcome).
      const cf = await db.query(
        `INSERT INTO capa_followups (followup_round_id, capa_id, outcome, verified_by, verified_at)
         VALUES ($1, $2, 'Still Open', $3, CURRENT_TIMESTAMP)
         ON CONFLICT (followup_round_id, capa_id) DO UPDATE SET updated_at = CURRENT_TIMESTAMP
         RETURNING id`,
        [roundId, capaId, req.user!.id]
      );
      const followupId = cf.rows[0].id;

      const ins = await db.query(
        `INSERT INTO capa_evidences (capa_id, file_name, file_path, file_type, file_size, uploaded_by, kind, capa_followup_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'followup_verify', $7)
         RETURNING id, file_path`,
        [capaId, req.file.originalname, req.file.path, req.file.mimetype, req.file.size, req.user!.id, followupId]
      );
      res.json({ success: true, data: { fileId: ins.rows[0].id, filePath: ins.rows[0].file_path, followupId } });
    } catch (error) {
      next(error);
    }
  };

  // POST /followups/:roundId/complete — lock the round; close 'Closed' corrections.
  completeRound = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { roundId } = req.params;
      const round = await assertRoundAccess(roundId, req);
      if (round.status === 'Completed') throw new AppError('This round is already completed', 409);

      const closed = await db.transaction(async (client) => {
        // Close every correction the auditor marked 'Closed' in this round.
        const res1 = await client.query(
          `UPDATE capa SET status = 'Closed', closed_date = CURRENT_DATE,
                 verified_by = cf.verified_by,
                 verification_remarks = COALESCE(NULLIF(capa.verification_remarks, ''), 'Closed at follow-up round ' || $2),
                 updated_at = CURRENT_TIMESTAMP
           FROM capa_followups cf
           WHERE cf.capa_id = capa.id AND cf.followup_round_id = $1 AND cf.outcome = 'Closed'
             AND capa.status <> 'Closed'`,
          [roundId, round.round_no]
        );
        await client.query(
          `UPDATE followup_rounds SET status = 'Completed',
             conducted_date = COALESCE(conducted_date, CURRENT_DATE), updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [roundId]
        );
        return res1.rowCount || 0;
      });

      logger.info(`Follow-up round ${roundId} completed: ${closed} correction(s) closed`);
      res.json({ success: true, data: { closedCount: closed } });
    } catch (error) {
      next(error);
    }
  };

  // GET /audits/:id/close-out-report — Phase 3 NC Close-Out Report (.docx).
  // Per AUDIT (one period, e.g. Q2): for every NC, the full trail (before → client fix →
  // verified), round outcomes, and closure. Can be generated anytime; still-open NCs flagged.
  exportCloseOutReport = async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const auditId = req.params.id;
      const audit = await assertAuditFollowupAccess(auditId, req);
      const pkg = audit.pkg;
      const packageId = audit.package_id;
      // "S1 / P1 — Name (Contractor) · Q2 FY 2026-27"
      const pkgText = (sep: string) => (audit.periodLabel ? `${pkg.label(sep)} · ${audit.periodLabel}` : pkg.label(sep));
      const fileCode = audit.periodCode ? `${pkg.fileCode}-${audit.periodCode}` : `${pkg.fileCode}-${audit.audit_number}`;

      const projRow = await db.query(
        `SELECT pr.name AS project_name FROM packages p LEFT JOIN projects pr ON p.project_id = pr.id WHERE p.id = $1`,
        [packageId]
      );
      const projectName = projRow.rows[0]?.project_name || 'Project';

      // Every correction for the package + its full evidence trail + round outcomes.
      const rows = (await db.query(
        `SELECT c.id AS capa_id, c.capa_number, c.status, c.closed_date,
                ai.audit_point, ai.sr_no, s.name AS section_name, ai.standard_reference,
                ar.observation, ar.risk_rating, ar.id AS response_id, a.checklist_type,
                vu.name AS verified_by_name,
                COALESCE((SELECT json_agg(json_build_object('filePath', e.file_path) ORDER BY e.id)
                          FROM audit_evidences e WHERE e.response_id = ar.id AND e.file_type LIKE 'image/%'), '[]') AS before_photos,
                COALESCE((SELECT json_agg(json_build_object('filePath', e.file_path) ORDER BY e.id)
                          FROM capa_evidences e WHERE e.capa_id = c.id AND e.kind = 'client_fix' AND e.file_type LIKE 'image/%'), '[]') AS fix_photos,
                COALESCE((SELECT json_agg(json_build_object('filePath', e.file_path) ORDER BY e.id)
                          FROM capa_evidences e WHERE e.capa_id = c.id AND e.kind = 'followup_verify' AND e.file_type LIKE 'image/%'), '[]') AS verify_photos,
                COALESCE((SELECT json_agg(json_build_object('roundNo', fr.round_no, 'outcome', cf.outcome) ORDER BY fr.round_no)
                          FROM capa_followups cf JOIN followup_rounds fr ON cf.followup_round_id = fr.id
                          WHERE cf.capa_id = c.id), '[]') AS round_outcomes
         FROM capa c
         JOIN audit_responses ar ON c.response_id = ar.id
         JOIN audit_items ai ON ar.audit_item_id = ai.id
         JOIN audit_sections s ON ai.section_id = s.id
         JOIN audits a ON ar.audit_id = a.id
         LEFT JOIN users vu ON c.verified_by = vu.id
         WHERE a.id = $1
         ORDER BY s.name, ai.sr_no`,
        [auditId]
      )).rows;

      const roundsConducted = (await db.query(
        `SELECT COUNT(*)::int AS n FROM followup_rounds WHERE audit_id = $1 AND status = 'Completed'`,
        [auditId]
      )).rows[0].n;

      const total = rows.length;
      const closed = rows.filter((r) => r.status === 'Closed').length;
      const stillOpen = total - closed;
      const closurePct = total > 0 ? Math.round((closed / total) * 1000) / 10 : 0;

      // Standard-aware wording: EHS-only close-outs stay exactly as before; if any
      // ISO/Quality NC is involved, switch to ISO terminology (Nonconformity,
      // Major/Minor severity, standard shown). Handles mixed-standard packages.
      const stds = Array.from(new Set(rows.map((r: any) => r.checklist_type || 'EHS')));
      const isoInvolved = stds.some((s) => s !== 'EHS');
      const typeNames = new Map<string, string>();
      if (isoInvolved) {
        (await db.query(`SELECT code, name FROM checklist_types`)).rows.forEach((t: any) => typeNames.set(t.code, t.name));
      }
      const standardLabel = stds.map((s) => typeNames.get(s) || s).join(', ');
      const findingWord = isoInvolved ? 'Nonconformity' : 'Non-Compliance';
      const isHigh = (r: any) => r.risk_rating === 'P1' || r.risk_rating === 'Critical' || r.risk_rating === 'High';
      const sevLabel = (r: any) => ((r.checklist_type || 'EHS') !== 'EHS' ? (isHigh(r) ? 'Major' : 'Minor') : (isHigh(r) ? 'P1' : 'P2'));

      // Pre-compress every image once (resize 1000px + JPEG q70, EXIF-rotated).
      const imgPaths = new Set<string>();
      for (const r of rows) {
        for (const arr of [r.before_photos, r.fix_photos, r.verify_photos]) {
          for (const ph of arr || []) if (ph.filePath) imgPaths.add(ph.filePath);
        }
      }
      const compressed = new Map<string, { data: Buffer; width: number; height: number }>();
      await Promise.all(Array.from(imgPaths).map(async (fp) => {
        try {
          const full = path.resolve(fp);
          if (!fs.existsSync(full)) return;
          const data = await sharp(full).rotate().resize({ width: 1000, withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
          const meta = await sharp(data).metadata();
          compressed.set(fp, { data, width: meta.width || 1000, height: meta.height || 750 });
        } catch { logger.warn(`close-out: could not compress ${fp}`); }
      }));

      const hCell = (text: string, size: number) => new TableCell({
        width: { size, type: WidthType.PERCENTAGE },
        shading: { fill: '1F4E79', type: ShadingType.CLEAR },
        verticalAlign: VerticalAlign.CENTER,
        children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text, bold: true, color: 'FFFFFF', size: 18 })] })],
      });
      const photoCell = (photos: any[], shading: string) => {
        const paras: Paragraph[] = [];
        for (const ph of photos || []) {
          const info = compressed.get(ph.filePath);
          if (info) {
            const sc = scaleImg(info.width, info.height, 130, 110);
            paras.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 60 }, children: [new ImageRun({ data: info.data, transformation: { width: sc.width, height: sc.height }, type: 'jpg' })] }));
          }
        }
        if (paras.length === 0) paras.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: '—', color: '999999' })] }));
        return new TableCell({ width: { size: 15, type: WidthType.PERCENTAGE }, shading: { fill: shading, type: ShadingType.CLEAR }, verticalAlign: VerticalAlign.CENTER, children: paras });
      };

      const tableRows: TableRow[] = [
        new TableRow({
          tableHeader: true,
          children: [
            hCell('S.No', 4), hCell(findingWord, 26), hCell(isoInvolved ? 'Severity' : 'Risk', 5),
            hCell('Before', 15), hCell("Client's Fix", 15), hCell('Verified', 15), hCell('Closure', 15),
          ],
        }),
      ];

      let sn = 1;
      for (const r of rows) {
        const isP1 = isHigh(r);
        const shade = sn % 2 === 0 ? 'F5F5F5' : 'FFFFFF';
        const outcomes = (r.round_outcomes || []).map((o: any) => `R${o.roundNo}: ${o.outcome}`).join('  ·  ');

        const ncChildren: Paragraph[] = [
          new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text: r.section_name, bold: true, size: 18 })] }),
          new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text: 'Checkpoint: ', bold: true, size: 18 }), new TextRun({ text: r.audit_point || '', size: 18 })] }),
        ];
        // On mixed/ISO reports, tag each row with its standard so the reader can tell
        // which management system the finding belongs to.
        if (isoInvolved) {
          ncChildren.unshift(new Paragraph({ spacing: { after: 40 }, children: [new TextRun({
            text: (typeNames.get(r.checklist_type || 'EHS') || r.checklist_type || 'EHS') + (r.standard_reference ? ` · ${r.standard_reference}` : ''),
            bold: true, size: 15, color: '0070C0',
          })] }));
        }
        if (r.observation) ncChildren.push(new Paragraph({ children: [new TextRun({ text: 'Observation: ', bold: true, size: 18 }), new TextRun({ text: r.observation, size: 18 })] }));

        const closureChildren: Paragraph[] = [];
        if (r.status === 'Closed') {
          closureChildren.push(new Paragraph({ children: [new TextRun({ text: 'CLOSED', bold: true, color: '2E7D32', size: 20 })] }));
          if (r.closed_date) closureChildren.push(new Paragraph({ children: [new TextRun({ text: new Date(r.closed_date).toLocaleDateString(), size: 16 })] }));
          if (r.verified_by_name) closureChildren.push(new Paragraph({ children: [new TextRun({ text: `by ${r.verified_by_name}`, size: 16, color: '666666' })] }));
        } else {
          closureChildren.push(new Paragraph({ children: [new TextRun({ text: 'STILL OPEN', bold: true, color: 'C62828', size: 20 })] }));
        }
        if (outcomes) closureChildren.push(new Paragraph({ spacing: { before: 40 }, children: [new TextRun({ text: outcomes, size: 14, color: '888888' })] }));

        tableRows.push(new TableRow({
          children: [
            new TableCell({ shading: { fill: shade, type: ShadingType.CLEAR }, verticalAlign: VerticalAlign.CENTER, children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: String(sn), bold: true, size: 20 })] })] }),
            new TableCell({ shading: { fill: shade, type: ShadingType.CLEAR }, verticalAlign: VerticalAlign.TOP, children: ncChildren }),
            new TableCell({ shading: { fill: shade, type: ShadingType.CLEAR }, verticalAlign: VerticalAlign.CENTER, children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: sevLabel(r), bold: true, color: isP1 ? 'FF0000' : 'FF8C00', size: 22 })] })] }),
            photoCell(r.before_photos, shade),
            photoCell(r.fix_photos, shade),
            photoCell(r.verify_photos, shade),
            new TableCell({ shading: { fill: shade, type: ShadingType.CLEAR }, verticalAlign: VerticalAlign.TOP, children: closureChildren }),
          ],
        }));
        sn++;
      }

      // ---- Cover page ----
      const now = new Date();
      const reportDate = now.toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' });
      const reportNo = `COR-${fileCode}-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`.replace(/[^A-Za-z0-9-]/g, '');
      const preparedBy = req.user!.name || 'Auditor';
      const overallStatus = stillOpen === 0 ? 'ALL CLOSED' : `${stillOpen} STILL OPEN`;

      const cover: any[] = [];
      if (fs.existsSync(PROTECTHER_LOGO)) {
        try {
          const logo = fs.readFileSync(PROTECTHER_LOGO);
          let lw = 1920, lh = 540;
          if (logo[0] === 0x89 && logo[1] === 0x50) { lw = logo.readUInt32BE(16); lh = logo.readUInt32BE(20); }
          const s = Math.min(340 / lw, 110 / lh);
          cover.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 700, after: 300 }, children: [new ImageRun({ data: logo, transformation: { width: Math.round(lw * s), height: Math.round(lh * s) }, type: 'png' })] }));
        } catch { /* ignore */ }
      }
      const detail = (label: string, value: string) => new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 60 }, children: [new TextRun({ text: `${label}  `, bold: true, size: 22 }), new TextRun({ text: value, size: 22 })] });
      cover.push(
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 300, after: 60 }, children: [new TextRun({ text: 'NON-CONFORMITY', bold: true, size: 44, color: '1F4E79' })] }),
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 400 }, children: [new TextRun({ text: 'CLOSE-OUT REPORT', bold: true, size: 44, color: '1F4E79' })] }),
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 40 }, children: [new TextRun({ text: projectName, size: 26 })] }),
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 400 }, children: [new TextRun({ text: `Package: ${pkgText('—')}`, size: 22, color: '666666' })] }),
        detail('Audit No.:', audit.audit_number),
        ...(isoInvolved ? [detail('Standard(s):', standardLabel)] : []),
        detail('Report No.:', reportNo),
        detail('Date:', reportDate),
        detail('Prepared by:', preparedBy),
        detail('Overall Status:', overallStatus),
        new Paragraph({
          alignment: AlignmentType.JUSTIFIED, spacing: { before: 500 },
          children: [new TextRun({
            text: stillOpen === 0
              ? `This report certifies that all ${total} non-conformity(ies) raised for ${pkgText('—')} have been closed out and verified through ${roundsConducted} follow-up round(s).`
              : `This report records that of the ${total} non-conformity(ies) raised for ${pkgText('—')}, ${closed} have been closed out and verified through ${roundsConducted} follow-up round(s); ${stillOpen} remain open.`,
            italics: true, size: 22,
          })],
        }),
      );

      // ---- Sign-off block (borderless 2-column table with signature lines) ----
      const nb = { style: BorderStyle.NONE, size: 0, color: 'auto' } as const;
      const cellNoBorders = { top: nb, bottom: nb, left: nb, right: nb };
      const sigCol = (role: string, name?: string) => new TableCell({
        width: { size: 50, type: WidthType.PERCENTAGE }, borders: cellNoBorders,
        children: [
          new Paragraph({ spacing: { before: 700 }, border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: '000000', space: 1 } }, children: [new TextRun({ text: ' ', size: 22 })] }),
          new Paragraph({ spacing: { before: 100 }, children: [new TextRun({ text: role, bold: true, size: 20 })] }),
          new Paragraph({ children: [new TextRun({ text: `Name: ${name || '____________________'}`, size: 20 })] }),
          new Paragraph({ children: [new TextRun({ text: 'Date: ____________________', size: 20 })] }),
        ],
      });
      const signOff: any[] = [
        new Paragraph({ children: [new PageBreak()] }),
        new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: 'Sign-Off', bold: true, size: 26 })] }),
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          borders: { top: nb, bottom: nb, left: nb, right: nb, insideHorizontal: nb, insideVertical: nb },
          rows: [new TableRow({ children: [sigCol('Prepared by (Auditor)', preparedBy), sigCol('Client Representative')] })],
        }),
      ];

      const docChildren: any[] = [
        ...cover,
        new Paragraph({ children: [new PageBreak()] }),
        new Paragraph({ spacing: { after: 60 }, children: [new TextRun({ text: 'Summary', bold: true, size: 26 })] }),
        new Paragraph({ spacing: { after: 40 }, children: [new TextRun({ text: 'Total NCs: ', bold: true, size: 22 }), new TextRun({ text: String(total), size: 22 }),
          new TextRun({ text: '    Closed: ', bold: true, size: 22, color: '2E7D32' }), new TextRun({ text: String(closed), size: 22 }),
          new TextRun({ text: '    Still Open: ', bold: true, size: 22, color: 'C62828' }), new TextRun({ text: String(stillOpen), size: 22 })] }),
        new Paragraph({ spacing: { after: 40 }, children: [new TextRun({ text: 'Closure: ', bold: true, size: 22 }), new TextRun({ text: `${closurePct}%`, size: 22 }),
          new TextRun({ text: '    Follow-up rounds conducted: ', bold: true, size: 22 }), new TextRun({ text: String(roundsConducted), size: 22 })] }),
        new Paragraph({ spacing: { after: 200 }, children: [new TextRun({ text: 'Overall status: ', bold: true, size: 22 }), new TextRun({ text: overallStatus, bold: true, size: 22, color: stillOpen === 0 ? '2E7D32' : 'C62828' })] }),
      ];
      if (total > 0) {
        docChildren.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: tableRows }));
      } else {
        docChildren.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 300 }, children: [new TextRun({ text: isoInvolved ? 'No nonconformities in this audit.' : 'No non-compliance items in this audit.', italics: true, size: 24 })] }));
      }
      docChildren.push(...signOff);

      const headerContent: Paragraph[] = [];
      if (fs.existsSync(PROTECTHER_LOGO)) {
        try {
          const logo = fs.readFileSync(PROTECTHER_LOGO);
          let lw = 1920, lh = 540;
          if (logo[0] === 0x89 && logo[1] === 0x50) { lw = logo.readUInt32BE(16); lh = logo.readUInt32BE(20); }
          const s = Math.min(200 / lw, 60 / lh);
          headerContent.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 100 }, children: [new ImageRun({ data: logo, transformation: { width: Math.round(lw * s), height: Math.round(lh * s) }, type: 'png' })] }));
        } catch { /* ignore */ }
      }
      headerContent.push(
        new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 50 }, children: [new TextRun({ text: isoInvolved ? (stds.length === 1 ? `${standardLabel} — NC CLOSE-OUT REPORT` : 'NC CLOSE-OUT REPORT') : 'EHS NC CLOSE-OUT REPORT', bold: true, size: 30, color: '1F4E79' })] }),
        new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: `${projectName} · Package: ${pkgText('-')}`, size: 20, color: '666666' })] }),
      );

      const doc = new Document({
        sections: [{
          properties: { page: { size: { orientation: PageOrientation.LANDSCAPE, width: convertMillimetersToTwip(210), height: convertMillimetersToTwip(297) }, margin: { top: convertInchesToTwip(1.1), bottom: convertInchesToTwip(0.75), left: convertInchesToTwip(0.5), right: convertInchesToTwip(0.5) } } },
          headers: { default: new Header({ children: headerContent }) },
          footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: 'PROTECTHER Safety Consultants | Page ', size: 18, color: '666666' }), new TextRun({ children: [PageNumber.CURRENT], size: 18 }), new TextRun({ text: ' of ', size: 18 }), new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 18 })] })] }) },
          children: docChildren,
        }],
      });

      const buffer = await Packer.toBuffer(doc);
      const fileName = `Close-Out-${fileCode}.docx`.replace(/[^A-Za-z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(buffer);
    } catch (error) {
      next(error);
    }
  };

  // A correction must belong to the round's audit (guards cross-audit / cross-package IDOR).
  private assertCorrectionInAudit = async (capaId: string | number, auditId: number) => {
    const r = await db.query(
      `SELECT 1 FROM capa c JOIN audit_responses ar ON c.response_id = ar.id
       WHERE c.id = $1 AND ar.audit_id = $2`,
      [capaId, auditId]
    );
    if (r.rows.length === 0) throw new AppError('Correction not found in this audit', 404);
  };
}
