/** The start of a day in the time zone of the browser, which is the one of every date of the app. */
export function startOfDay(day: string, daysLater: number): string {
  const date = new Date(`${day}T00:00`);
  date.setDate(date.getDate() + daysLater);
  return date.toISOString();
}
