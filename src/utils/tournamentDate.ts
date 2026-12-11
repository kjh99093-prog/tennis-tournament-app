/**
 * Calendar-date helpers for tournament dates.
 * The app uses Vancouver's local calendar day consistently, regardless of
 * the visitor device's timezone or the current UTC date.
 */
export const getVancouverToday = (): string => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Vancouver',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());

  const year = parts.find((part) => part.type === 'year')?.value ?? '';
  const month = parts.find((part) => part.type === 'month')?.value ?? '';
  const day = parts.find((part) => part.type === 'day')?.value ?? '';
  return `${year}-${month}-${day}`;
};

/** Returns the number of calendar days from startDate to endDate. */
export const daysBetweenISODateStrings = (startDate: string, endDate: string): number => {
  const startMatch = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(startDate);
  const endMatch = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(endDate);
  if (!startMatch || !endMatch) return Number.NaN;

  const startUtc = Date.UTC(Number(startMatch[1]), Number(startMatch[2]) - 1, Number(startMatch[3]));
  const endUtc = Date.UTC(Number(endMatch[1]), Number(endMatch[2]) - 1, Number(endMatch[3]));
  return Math.round((endUtc - startUtc) / 86400000);
};
