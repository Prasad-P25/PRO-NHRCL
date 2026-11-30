import { db } from '../database/connection';

/**
 * A user's package scope (see AuthRequest.packageIds): the many-to-many package
 * assignments (migration 011) + the legacy single users.package_id + every package
 * currently in an assigned section (migration 020, resolved live so packages added to
 * the section later are covered). Empty packageIds = full access to the project.
 *
 * Kept in its own module so tests can stub it with one jest.mock instead of queueing
 * these lookups in front of every mocked request.
 */
export const loadPackageScope = async (
  userId: number,
  legacyPackageId: number | null | undefined
): Promise<{ packageIds: number[]; sectionIds: number[] }> => {
  const pkgRows = await db.query(
    `SELECT package_id FROM user_package_assignments WHERE user_id = $1`,
    [userId]
  );
  const packageIds: number[] = pkgRows.rows.map((r) => r.package_id);
  if (legacyPackageId && !packageIds.includes(legacyPackageId)) {
    packageIds.push(legacyPackageId);
  }

  const secRows = await db.query(
    `SELECT usa.section_id, p.id AS package_id
     FROM user_section_assignments usa
     LEFT JOIN packages p ON p.section_id = usa.section_id
     WHERE usa.user_id = $1`,
    [userId]
  );
  const sectionIds: number[] = Array.from(new Set(secRows.rows.map((r) => r.section_id)));
  for (const r of secRows.rows) {
    if (r.package_id && !packageIds.includes(r.package_id)) packageIds.push(r.package_id);
  }
  // A section-scoped user whose sections are still empty must NOT fall through to the
  // "empty set = full access" rule — lock them to a non-existent package instead.
  if (sectionIds.length > 0 && packageIds.length === 0) {
    packageIds.push(-1);
  }
  return { packageIds, sectionIds };
};
