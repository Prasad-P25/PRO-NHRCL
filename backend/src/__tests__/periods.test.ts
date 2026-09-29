import { periodFor, periodLabel, periodCode, shiftPeriod, parsePeriod, periodOptions } from '../utils/periods';

const d = (s: string) => new Date(`${s}T12:00:00`);

describe('audit periods', () => {
  it('Indian FY (April start): quarters and year', () => {
    expect(periodFor(d('2026-04-01'), 'Quarterly', 4)).toEqual({ frequency: 'Quarterly', index: 1, year: 2026 });
    expect(periodFor(d('2026-09-30'), 'Quarterly', 4)).toEqual({ frequency: 'Quarterly', index: 2, year: 2026 });
    expect(periodFor(d('2027-02-15'), 'Quarterly', 4)).toEqual({ frequency: 'Quarterly', index: 4, year: 2026 });
    expect(periodFor(d('2026-03-31'), 'Quarterly', 4)).toEqual({ frequency: 'Quarterly', index: 4, year: 2025 });
    expect(periodFor(d('2026-10-01'), 'Half-yearly', 4)).toEqual({ frequency: 'Half-yearly', index: 2, year: 2026 });
    expect(periodFor(d('2027-01-10'), 'Yearly', 4)).toEqual({ frequency: 'Yearly', index: 1, year: 2026 });
  });

  it('calendar year (January start)', () => {
    expect(periodFor(d('2026-01-01'), 'Quarterly', 1)).toEqual({ frequency: 'Quarterly', index: 1, year: 2026 });
    expect(periodFor(d('2026-12-31'), 'Quarterly', 1)).toEqual({ frequency: 'Quarterly', index: 4, year: 2026 });
    expect(periodFor(d('2026-07-01'), 'Half-yearly', 1)).toEqual({ frequency: 'Half-yearly', index: 2, year: 2026 });
  });

  it('labels', () => {
    expect(periodLabel({ frequency: 'Quarterly', index: 2, year: 2026 }, 4)).toBe('Q2 FY 2026-27');
    expect(periodLabel({ frequency: 'Half-yearly', index: 1, year: 2026 }, 4)).toBe('H1 FY 2026-27');
    expect(periodLabel({ frequency: 'Yearly', index: 1, year: 2026 }, 4)).toBe('FY 2026-27');
    expect(periodLabel({ frequency: 'Quarterly', index: 3, year: 2026 }, 1)).toBe('Q3 2026');
    expect(periodLabel({ frequency: 'Yearly', index: 1, year: 2026 }, 1)).toBe('Year 2026');
    expect(periodLabel({ frequency: 'Quarterly', index: 4, year: 2099 }, 4)).toBe('Q4 FY 2099-00');
    expect(periodLabel(null, 4)).toBeNull();
    expect(periodCode({ frequency: 'Quarterly', index: 2, year: 2026 }, 4)).toBe('Q2-FY2026-27');
    expect(periodCode({ frequency: 'Yearly', index: 1, year: 2026 }, 1)).toBe('2026');
  });

  it('shifts across year boundaries', () => {
    expect(shiftPeriod({ frequency: 'Quarterly', index: 1, year: 2026 }, -1)).toEqual({ frequency: 'Quarterly', index: 4, year: 2025 });
    expect(shiftPeriod({ frequency: 'Quarterly', index: 4, year: 2026 }, 1)).toEqual({ frequency: 'Quarterly', index: 1, year: 2027 });
    expect(shiftPeriod({ frequency: 'Half-yearly', index: 2, year: 2026 }, 3)).toEqual({ frequency: 'Half-yearly', index: 1, year: 2028 });
  });

  it('validates input', () => {
    expect(parsePeriod(null)).toBeNull();
    expect(parsePeriod({ frequency: 'Quarterly', index: 2, year: 2026 })).toEqual({ frequency: 'Quarterly', index: 2, year: 2026 });
    expect(() => parsePeriod({ frequency: 'Quarterly', index: 5, year: 2026 })).toThrow();
    expect(() => parsePeriod({ frequency: 'Half-yearly', index: 3, year: 2026 })).toThrow();
    expect(() => parsePeriod({ frequency: 'Monthly', index: 1, year: 2026 })).toThrow();
  });

  it('options include the current period', () => {
    const opts = periodOptions('Quarterly', 4, d('2026-09-29'));
    expect(opts).toHaveLength(6);
    expect(opts[4]).toEqual({ frequency: 'Quarterly', index: 2, year: 2026 });
  });
});
