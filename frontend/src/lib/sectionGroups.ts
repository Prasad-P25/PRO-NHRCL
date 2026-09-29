import type { Package } from '@/types';
import { sectionLabel } from '@/services/section.service';

export interface PackageGroup {
  key: string;
  label: string;
  sectionId: number | null;
  items: Package[];
}

/**
 * Group packages by their section for use in dropdowns. Returns `hasSections=false`
 * when no package has a section (so callers render a flat list without group labels),
 * otherwise groups in the order the API returns them (section order), labelled
 * "S1 · Name — Contractor", with an "Other" bucket last for unsectioned packages.
 */
export function groupPackagesBySection(packages: Package[]): { hasSections: boolean; groups: PackageGroup[] } {
  const hasSections = packages.some((p) => p.sectionId != null);
  if (!hasSections) {
    return { hasSections: false, groups: [{ key: 'all', label: '', sectionId: null, items: packages }] };
  }
  const map = new Map<string, PackageGroup>();
  for (const p of packages) {
    const key = p.sectionId != null ? `s${p.sectionId}` : 'none';
    if (!map.has(key)) {
      const label = p.sectionId != null
        ? sectionLabel({ code: p.sectionCode, name: p.sectionName, contractorName: p.sectionContractor })
        : 'Other';
      map.set(key, { key, label, sectionId: p.sectionId ?? null, items: [] });
    }
    map.get(key)!.items.push(p);
  }
  const groups = Array.from(map.values());
  const other = groups.filter((g) => g.key === 'none');
  return { hasSections: true, groups: [...groups.filter((g) => g.key !== 'none'), ...other] };
}

/** Package text for a picker's selected value — includes the section because codes repeat. */
export const packageOptionLabel = (p: Package, sep = '-'): string =>
  p.sectionCode ? `${p.sectionCode} / ${p.code} ${sep} ${p.name}` : `${p.code} ${sep} ${p.name}`;
