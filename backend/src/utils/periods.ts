/**
 * Audit periods (migration 021). A package can be audited every quarter / half-year / year;
 * each audit records which period it covers. The client's year may start in any month
 * (projects.fy_start_month: 4 = Apr–Mar Indian FY, 1 = Jan–Dec calendar year).
 *
 * A period is { frequency, index, year } where `year` is the calendar year in which that
 * financial year starts, and `index` is Q1..Q4 (1..4), H1/H2 (1..2) or 1 for Yearly.
 *
 * NOTE: frontend/src/lib/periods.ts is a copy of this file — keep them in sync.
 */
export type Frequency = 'Quarterly' | 'Half-yearly' | 'Yearly';
export const FREQUENCIES: Frequency[] = ['Quarterly', 'Half-yearly', 'Yearly'];

export interface Period {
  frequency: Frequency;
  index: number;
  year: number;
}

const MONTHS_PER: Record<Frequency, number> = { Quarterly: 3, 'Half-yearly': 6, Yearly: 12 };
export const periodsPerYear = (f: Frequency) => 12 / MONTHS_PER[f];

export const isFrequency = (v: unknown): v is Frequency => FREQUENCIES.includes(v as Frequency);

/** The period a date falls in. */
export const periodFor = (date: Date, frequency: Frequency, fyStartMonth: number): Period => {
  const m = date.getMonth() + 1; // 1..12
  const offset = (m - fyStartMonth + 12) % 12; // months since the year started
  const year = m >= fyStartMonth ? date.getFullYear() : date.getFullYear() - 1;
  return { frequency, index: Math.floor(offset / MONTHS_PER[frequency]) + 1, year };
};

/** Move a period n steps forward (n > 0) or back (n < 0). */
export const shiftPeriod = (p: Period, n: number): Period => {
  const per = periodsPerYear(p.frequency);
  const abs = p.year * per + (p.index - 1) + n;
  return { frequency: p.frequency, year: Math.floor(abs / per), index: (((abs % per) + per) % per) + 1 };
};

const fyText = (year: number, fyStartMonth: number) =>
  fyStartMonth === 1 ? String(year) : `FY ${year}-${String((year + 1) % 100).padStart(2, '0')}`;

/** "Q2 FY 2026-27" / "H1 2026" / "FY 2026-27" / "2026". */
export const periodLabel = (p: Period | null | undefined, fyStartMonth: number): string | null => {
  if (!p || !p.frequency || !p.index || !p.year) return null;
  const y = fyText(p.year, fyStartMonth);
  if (p.frequency === 'Quarterly') return `Q${p.index} ${y}`;
  if (p.frequency === 'Half-yearly') return `H${p.index} ${y}`;
  return fyStartMonth === 1 ? `Year ${y}` : y;
};

/** Short code for file names: "Q2-FY2026-27", "H1-2026", "FY2026-27". */
export const periodCode = (p: Period | null | undefined, fyStartMonth: number): string | null => {
  const l = periodLabel(p, fyStartMonth);
  return l ? l.replace(/\s+/g, '-').replace(/^Year-/, '').replace('FY-', 'FY') : null;
};

/** Validate a period sent by a client. Returns a clean Period or null (none sent); throws on bad input. */
export const parsePeriod = (input: any): Period | null => {
  if (input === null || input === undefined || input === '') return null;
  const frequency = input.frequency;
  const index = Number(input.index);
  const year = Number(input.year);
  if (!isFrequency(frequency)) throw new Error('Invalid period frequency');
  if (!Number.isInteger(index) || index < 1 || index > periodsPerYear(frequency)) throw new Error('Invalid period');
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new Error('Invalid period year');
  return { frequency, index, year };
};

/** Period choices for a picker: a few back, the current one, one ahead. */
export const periodOptions = (frequency: Frequency, fyStartMonth: number, date = new Date(), back = 4, ahead = 1): Period[] => {
  const cur = periodFor(date, frequency, fyStartMonth);
  const out: Period[] = [];
  for (let n = -back; n <= ahead; n++) out.push(shiftPeriod(cur, n));
  return out;
};
