import db from "./db.js";

const DAY = 86400000;

// All date maths uses UTC midnight so daylight-saving changes can't shift a day.
const toUTC = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};
const fromUTC = (ms) => new Date(ms).toISOString().slice(0, 10);

export const addDays = (s, n) => fromUTC(toUTC(s) + n * DAY);
export const weekdayOf = (s) => new Date(toUTC(s)).getUTCDay(); // 0 = Sunday
export const isWeekdayStr = (s) => {
  const d = weekdayOf(s);
  return d !== 0 && d !== 6;
};
export const isValidDate = (s) =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && fromUTC(toUTC(s)) === s;

export const fmtDay = (s) =>
  new Date(toUTC(s)).toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

// "today" and the current hour as seen in a given timezone
export function localParts(tz, date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t).value;
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

// Organizations the user is still part of on a given date.
// An organization with an end date on or before that date counts as left.
export function activeOrgCount(userId, onDate) {
  return db
    .prepare(
      `SELECT COUNT(*) AS n FROM organizations
       WHERE user_id = ? AND (end_date IS NULL OR end_date = '' OR end_date > ?)`
    )
    .get(userId, onDate).n;
}

// Days (within from..to) the user is on leave. A day counts when leave covers all
// organizations, or when org-specific leave covers every organization they still have.
export function leaveDaysSet(userId, from, to, asOf = from) {
  const orgCount = activeOrgCount(userId, asOf);
  const rows = db
    .prepare("SELECT org_id, start_date, end_date FROM leave WHERE user_id = ? AND end_date >= ? AND start_date <= ?")
    .all(userId, from, to);
  const set = new Set();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const cover = rows.filter((r) => r.start_date <= d && r.end_date >= d);
    if (!cover.length) continue;
    if (cover.some((r) => r.org_id == null)) {
      set.add(d);
      continue;
    }
    if (orgCount > 0 && new Set(cover.map((r) => r.org_id)).size >= orgCount) set.add(d);
  }
  return set;
}

// Weekdays before `today` (most recent first) with no tasks and no leave.
// The window never reaches back before the account or the first logged task.
// Nothing is flagged when the user has no current organization.
export function missingDays(userId, today, lookback = 14) {
  if (!activeOrgCount(userId, today)) return [];

  const user = db.prepare("SELECT created_at FROM users WHERE id = ?").get(userId);
  const firstTask = db
    .prepare("SELECT MIN(t.date) AS d FROM tasks t JOIN organizations o ON o.id = t.org_id WHERE o.user_id = ?")
    .get(userId).d;
  const created = user?.created_at ? user.created_at.slice(0, 10) : today;

  let start = [created, firstTask].filter(Boolean).sort()[0];
  const windowStart = addDays(today, -lookback);
  if (start < windowStart) start = windowStart;
  const end = addDays(today, -1);
  if (start > end) return [];

  const logged = new Set(
    db
      .prepare(
        `SELECT DISTINCT t.date AS d FROM tasks t JOIN organizations o ON o.id = t.org_id
         WHERE o.user_id = ? AND t.date BETWEEN ? AND ?`
      )
      .all(userId, start, end)
      .map((r) => r.d)
  );
  const off = leaveDaysSet(userId, start, end, today);

  const out = [];
  for (let d = start; d <= end; d = addDays(d, 1)) {
    if (isWeekdayStr(d) && !logged.has(d) && !off.has(d)) out.push(d);
  }
  return out.reverse();
}