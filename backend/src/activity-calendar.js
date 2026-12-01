import { day } from "./config.js";

const minute = 60_000;
const isoDay = value => new Date(value).toISOString().slice(0, 10);
const isoMinute = value => new Date(value * minute).toISOString().slice(0, 16);

function localDay(format, instant) {
  const fields = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function localBoundary(format, date, utcMinute) {
  // Search for the first local minute of the calendar date, even if DST skips midnight.
  let start = utcMinute - day / minute;
  let end = utcMinute + day / minute;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (localDay(format, middle * minute) < date) start = middle + 1;
    else end = middle;
  }
  return start;
}

export function activityCalendar(asOf, timeZone, count, monthly = false) {
  const format = timeZone && new Intl.DateTimeFormat("en", {
    timeZone, calendar: "iso8601", numberingSystem: "latn", year: "numeric", month: "2-digit", day: "2-digit",
  });
  const today = new Date(format ? localDay(format, asOf) : isoDay(asOf));
  const dateAt = offset => monthly
    ? isoDay(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, 1))
    : isoDay(today.getTime() + offset * day);
  const key = date => monthly ? date.slice(0, 7) : date;
  const start = key(dateAt(1 - count));
  const end = key(dateAt(0));
  const transfers = [];
  if (format && format.resolvedOptions().timeZone !== "UTC") {
    for (let offset = 1 - count; offset <= 1; offset++) {
      const date = dateAt(offset);
      const utc = Date.parse(date) / minute;
      const local = localBoundary(format, date, utc);
      if (utc === local) continue;
      const previous = key(dateAt(offset - 1));
      const current = key(date);
      transfers.push([isoMinute(Math.min(utc, local)), isoMinute(Math.max(utc, local)),
        utc > local ? current : previous, utc > local ? previous : current]);
    }
  }
  return { start, end, transfers };
}
