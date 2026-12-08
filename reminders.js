import db from "./db.js";
import { sendMail } from "./mailer.js";
import { addDays, fmtDay, isWeekdayStr, leaveDaysSet, localParts, missingDays, weekdayOf } from "./gaps.js";

const origin = () => (process.env.CLIENT_ORIGIN || "http://localhost:5173").replace(/\/$/, "");
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const round2 = (n) => Math.round(n * 100) / 100;

let tz;
export function getReminderTz() {
  if (tz) return tz;
  const want = process.env.REMINDER_TZ || "Africa/Nairobi";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: want });
    tz = want;
  } catch {
    console.warn(`Invalid REMINDER_TZ "${want}", using Africa/Nairobi`);
    tz = "Africa/Nairobi";
  }
  return tz;
}

const addLink = (date) => `${origin()}/?add=1${date ? `&date=${date}` : ""}`;

function page({ name, paragraphs, items = [], cta, url }) {
  const lis = items
    .map((i) => `<li style="margin:0 0 6px">${i.url ? `<a href="${i.url}" style="color:#121212">${esc(i.label)}</a>` : esc(i.label)}${i.note ? ` <span style="color:#7a7466">${esc(i.note)}</span>` : ""}</li>`)
    .join("");
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f8f1e0;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#121212">
  <div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:20px;padding:32px">
    <p style="margin:0 0 24px;font-size:20px;font-weight:600">taskbuddy</p>
    <p style="margin:0 0 12px">Hi ${esc(name)},</p>
    ${paragraphs.map((p) => `<p style="margin:0 0 16px;line-height:1.5">${esc(p)}</p>`).join("")}
    ${lis ? `<ul style="margin:0 0 20px;padding-left:20px;line-height:1.5">${lis}</ul>` : ""}
    <p style="margin:0 0 24px"><a href="${url}" style="display:inline-block;background:#121212;color:#f8f1e0;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:500">${esc(cta)}</a></p>
    <p style="margin:0;font-size:12px;color:#7a7466;line-height:1.5">You can change or stop these emails any time in <a href="${origin()}/settings" style="color:#7a7466">Settings</a>.</p>
  </div></body></html>`;
}

const textItems = (items) => items.map((i) => `- ${i.label}${i.note ? ` ${i.note}` : ""}${i.url ? `: ${i.url}` : ""}`).join("\n");

export async function sendReminderEmail(user, today, { test = false } = {}) {
  const first = user.name.split(" ")[0];
  const gaps = missingDays(user.id, today, 7).slice(0, 5);
  const items = gaps.map((d) => ({ label: fmtDay(d), url: addLink(d) }));

  const paragraphs = [
    test
      ? "This is a test reminder. Real ones only arrive on weekdays when you haven't logged anything that day."
      : "You haven't logged anything today yet. It takes about ten seconds.",
  ];
  if (items.length) paragraphs.push("These earlier days also have nothing logged. Tap a day to add work to it:");

  const url = addLink();
  await sendMail({
    to: user.email,
    subject: test ? "Test reminder from Taskbuddy" : "Anything to log today?",
    text: `Hi ${first},\n\n${paragraphs.join("\n\n")}\n${items.length ? `\n${textItems(items)}\n` : ""}\nLog work: ${url}\n\nChange these emails in Settings: ${origin()}/settings`,
    html: page({ name: first, paragraphs, items, cta: "Log today's work", url }),
  });
}

export async function sendDigestEmail(user, today) {
  const first = user.name.split(" ")[0];
  const from = addDays(today, -4); // Friday back to Monday

  const tasks = db
    .prepare(
      `SELECT t.date, t.title, t.hours, t.outcome, o.name AS org_name
       FROM tasks t JOIN organizations o ON o.id = t.org_id
       WHERE o.user_id = ? AND t.date BETWEEN ? AND ?
       ORDER BY t.date`
    )
    .all(user.id, from, today);

  const hours = round2(tasks.reduce((s, t) => s + (t.hours || 0), 0));
  const daysLogged = new Set(tasks.map((t) => t.date)).size;

  const perOrg = {};
  tasks.forEach((t) => {
    perOrg[t.org_name] ??= { count: 0, hours: 0 };
    perOrg[t.org_name].count += 1;
    perOrg[t.org_name].hours += t.hours || 0;
  });

  const gaps = missingDays(user.id, addDays(today, 1), 7); // this week's weekdays, today included
  const wins = tasks.filter((t) => t.outcome).slice(0, 3);

  const items = [
    ...Object.entries(perOrg).map(([org, v]) => ({
      label: org,
      note: `${v.count} task${v.count !== 1 ? "s" : ""}${v.hours ? `, ${round2(v.hours)}h` : ""}`,
    })),
    ...wins.map((t) => ({ label: `Win: ${t.title}`, note: `(${t.outcome})` })),
    ...gaps.map((d) => ({ label: `Nothing logged ${fmtDay(d)}`, note: "(add it)", url: addLink(d) })),
  ];

  const paragraphs = [
    tasks.length
      ? `This week you logged ${tasks.length} task${tasks.length !== 1 ? "s" : ""}${hours ? ` and ${hours} hours` : ""} across ${daysLogged} day${daysLogged !== 1 ? "s" : ""}.`
      : "Nothing is logged for this week yet.",
  ];
  if (gaps.length) paragraphs.push("You can still fill in the empty days before the weekend.");

  const url = addLink();
  await sendMail({
    to: user.email,
    subject: tasks.length
      ? `Your week: ${tasks.length} task${tasks.length !== 1 ? "s" : ""}${hours ? `, ${hours}h` : ""}`
      : "Your week in Taskbuddy",
    text: `Hi ${first},\n\n${paragraphs.join("\n\n")}\n\n${textItems(items)}\n\nOpen Taskbuddy: ${url}\n\nChange these emails in Settings: ${origin()}/settings`,
    html: page({ name: first, paragraphs, items, cta: "Open Taskbuddy", url }),
  });
}

// ---------- scheduler ----------
async function runOnce(now = new Date()) {
  const { date: today, hour } = localParts(getReminderTz(), now);
  if (!isWeekdayStr(today)) return;
  const friday = weekdayOf(today) === 5;

  const users = db
    .prepare("SELECT * FROM users WHERE email_verified = 1 AND (reminder_enabled = 1 OR digest_enabled = 1)")
    .all();

  for (const u of users) {
    try {
      // fires at the chosen hour, or up to 3 hours late if the server was down
      if (hour < u.reminder_hour || hour >= u.reminder_hour + 3) continue;
      if (leaveDaysSet(u.id, today, today).has(today)) continue;

      const orgCount = db.prepare("SELECT COUNT(*) AS n FROM organizations WHERE user_id = ?").get(u.id).n;
      if (!orgCount) continue;

      if (friday && u.digest_enabled) {
        if (u.last_digest_date !== today) {
          await sendDigestEmail(u, today);
          db.prepare("UPDATE users SET last_digest_date = ?, last_reminder_date = ? WHERE id = ?").run(today, today, u.id);
        }
        continue;
      }

      if (u.reminder_enabled && u.last_reminder_date !== today) {
        const logged = db
          .prepare(
            `SELECT 1 FROM tasks t JOIN organizations o ON o.id = t.org_id
             WHERE o.user_id = ? AND t.date = ? LIMIT 1`
          )
          .get(u.id, today);
        if (!logged) await sendReminderEmail(u, today);
        db.prepare("UPDATE users SET last_reminder_date = ? WHERE id = ?").run(today, u.id);
      }
    } catch (err) {
      // not marked as sent, so the next run inside the window retries
      console.error(`Reminder for user ${u.id} failed:`, err.message);
    }
  }
}

export function startReminders() {
  if (String(process.env.REMINDERS).toLowerCase() === "off") {
    console.log("Reminders are off (REMINDERS=off)");
    return;
  }
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await runOnce();
    } catch (err) {
      console.error("Reminder run failed:", err.message);
    } finally {
      busy = false;
    }
  };
  setTimeout(tick, 20 * 1000);
  setInterval(tick, 10 * 60 * 1000);
  console.log(`Reminders on (timezone ${getReminderTz()})`);
}