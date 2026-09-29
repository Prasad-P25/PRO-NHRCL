import { AppError } from '../middleware/errorHandler';

type Queryable = { query: (text: string, params?: any[]) => Promise<{ rows: any[] }> };

/**
 * Normalize a "standards required" input (migration 020) — section default or package
 * override. Returns null for "no restriction" (null / empty array), otherwise a de-duplicated
 * array of valid checklist_types codes. Unknown codes → 400.
 */
export const normalizeChecklistTypes = async (db: Queryable, input: unknown): Promise<string[] | null> => {
  if (input === null || input === undefined) return null;
  if (!Array.isArray(input)) throw new AppError('checklistTypes must be an array', 400);
  const codes = Array.from(new Set(input.map((c) => String(c).trim()).filter(Boolean)));
  if (codes.length === 0) return null;
  const valid = await db.query('SELECT code FROM checklist_types WHERE code = ANY($1::text[])', [codes]);
  const validSet = new Set(valid.rows.map((r) => r.code));
  const bad = codes.filter((c) => !validSet.has(c));
  if (bad.length) throw new AppError(`Unknown standard(s): ${bad.join(', ')}`, 400);
  return codes;
};

/**
 * The standards a package may be audited against: its own override, else its section's
 * default. null = no restriction (all standards allowed).
 */
export const getAllowedChecklistTypes = async (db: Queryable, packageId: number | string): Promise<string[] | null> => {
  const r = await db.query(
    `SELECT COALESCE(NULLIF(p.checklist_types, '{}'), NULLIF(ps.checklist_types, '{}')) AS allowed
     FROM packages p LEFT JOIN project_sections ps ON p.section_id = ps.id
     WHERE p.id = $1`,
    [packageId]
  );
  const allowed = r.rows[0]?.allowed;
  return Array.isArray(allowed) && allowed.length > 0 ? allowed : null;
};

/** Throw 400 if `checklistType` isn't allowed for the package (contract rule, applies to all roles). */
export const assertChecklistTypeAllowed = async (db: Queryable, packageId: number | string, checklistType: string) => {
  const allowed = await getAllowedChecklistTypes(db, packageId);
  if (allowed && !allowed.includes(checklistType)) {
    throw new AppError(
      `This package is set up for ${allowed.join(', ')} audits only — ${checklistType} is not required here`,
      400
    );
  }
};
