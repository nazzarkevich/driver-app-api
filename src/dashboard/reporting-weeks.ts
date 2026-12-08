export function weeklyReportingPeriod(month: string) {
  const [year, value] = month.split('-').map(Number);
  const firstMonday = (monthIndex: number) => {
    const date = new Date(Date.UTC(year, monthIndex, 1));
    date.setUTCDate(1 + ((8 - date.getUTCDay()) % 7));
    return date.toISOString().slice(0, 10);
  };
  return { start: firstMonday(value - 1), end: firstMonday(value) };
}
