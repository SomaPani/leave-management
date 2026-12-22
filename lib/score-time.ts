/**
 * Where a scoring day starts and ends, in epoch seconds, for a named timezone.
 * Slack asks for a window in epoch seconds; the team's day is a calendar date
 * in `ATTENDANCE_TIMEZONE`, so the two have to be joined here.
 */

function offsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

/** Epoch seconds of `date` (YYYY-MM-DD) at `hour`:00 local time in `timeZone`. */
export function localEpochSeconds(date: string, hour: number, timeZone: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d, hour, 0, 0);
  // Two passes settle the offset across a daylight-saving change.
  let utc = wall - offsetMs(wall, timeZone);
  utc = wall - offsetMs(utc, timeZone);
  return Math.floor(utc / 1000);
}

/** The whole local day: midnight to the next midnight. */
export function dayWindow(date: string, timeZone: string): { oldest: number; latest: number } {
  const [y, m, d] = date.split("-").map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
  return { oldest: localEpochSeconds(date, 0, timeZone), latest: localEpochSeconds(next, 0, timeZone) };
}
