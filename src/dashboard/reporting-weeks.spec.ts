import { weeklyReportingPeriod } from './reporting-weeks';

describe('weeks owned by their Monday month', () => {
  it('includes Sunday 1 November in October and starts November on Monday 2', () => {
    expect(weeklyReportingPeriod('2026-10')).toEqual({
      start: '2026-10-05',
      end: '2026-11-02',
    });
    expect(weeklyReportingPeriod('2026-11')).toEqual({
      start: '2026-11-02',
      end: '2026-12-07',
    });
  });
  it('keeps Monday month starts and includes weeks across year boundaries', () => {
    expect(weeklyReportingPeriod('2026-06')).toEqual({
      start: '2026-06-01',
      end: '2026-07-06',
    });
    expect(weeklyReportingPeriod('2026-12')).toEqual({
      start: '2026-12-07',
      end: '2027-01-04',
    });
  });
  it('partitions consecutive months without gaps or duplicate days, including leap years', () => {
    for (const year of [2024, 2026, 2027]) {
      for (let month = 1; month <= 12; month++) {
        const key = new Date(Date.UTC(year, month - 1, 1))
          .toISOString()
          .slice(0, 7);
        const next = new Date(Date.UTC(year, month, 1))
          .toISOString()
          .slice(0, 7);
        const period = weeklyReportingPeriod(key);
        expect(period.end).toBe(weeklyReportingPeriod(next).start);
        expect(new Date(period.start).getUTCDay()).toBe(1);
        expect(period.start.slice(0, 7)).toBe(key);
        expect(
          (Date.parse(period.end) - Date.parse(period.start)) / 86400000,
        ).toBeGreaterThanOrEqual(28);
      }
    }
  });
});
