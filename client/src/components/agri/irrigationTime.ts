/** "YYYY-MM-DD" in the user's own time zone (toISOString() would use UTC and can show yesterday/tomorrow). */
export function localDateString(date: Date) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * When did the irrigation happen, given only the date picked in the form?
 * - Today: right now. (Using a fixed 06:00 made early-morning entries look like
 *   they were in the future, which the server rightly rejects.)
 * - An earlier day: 06:00 that day, a typical irrigation time.
 */
export function irrigationTimeFor(dateValue: string, now = new Date()) {
  if (dateValue === localDateString(now)) return now;
  return new Date(`${dateValue}T06:00:00`);
}
