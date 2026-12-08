import express from "express";
import { rateLimit } from "express-rate-limit";
import db from "./db.js";
import { isValidDate, localParts, missingDays } from "./gaps.js";
import { getReminderTz, sendReminderEmail } from "./reminders.js";
import { parseNotes } from "./ai.js";
import insightsRouter from "./insights.js";

const router = express.Router();

// per-user limits (this router runs after requireAuth)
const limit = (windowMs, max, message, extra = {}) =>
  rateLimit({
    windowMs,
    limit: max,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: message },
    keyGenerator: (req) => `u:${req.user.id}`,
    ...extra,
  });

const aiLimiter = limit(60 * 60 * 1000, 20, "You've pasted a lot of notes this hour. Try again later.");
// failed sends don't count, so you can retry while fixing your email setup
const testLimiter = limit(60 * 60 * 1000, 3, "Test emails are limited to 3 per hour.", {
  skipFailedRequests: true,
});

const todayFor = (value) => (isValidDate(value) ? value : localParts(getReminderTz()).date);

// ---------- career insights ----------
router.use("/insights", insightsRouter);

// ---------- weekdays with nothing logged ----------
// GET /api/gaps?today=2026-11-30&days=14
router.get("/gaps", (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 14, 1), 60);
  res.json({ days: missingDays(req.user.id, todayFor(req.query.today), days) });
});

// ---------- reminder settings ----------
router.get("/settings", (req, res) => {
  const u = db
    .prepare("SELECT reminder_enabled, reminder_hour, digest_enabled, email_verified FROM users WHERE id = ?")
    .get(req.user.id);
  res.json({
    reminder_enabled: !!u.reminder_enabled,
    reminder_hour: u.reminder_hour,
    digest_enabled: !!u.digest_enabled,
    email_verified: !!u.email_verified,
    timezone: getReminderTz(),
  });
});

router.put("/settings", (req, res) => {
  const hour = Number(req.body.reminder_hour);
  if (!Number.isInteger(hour) || hour < 6 || hour > 21)
    return res.status(400).json({ error: "Choose a reminder time between 06:00 and 21:00" });
  db.prepare("UPDATE users SET reminder_enabled = ?, reminder_hour = ?, digest_enabled = ? WHERE id = ?").run(
    req.body.reminder_enabled ? 1 : 0,
    hour,
    req.body.digest_enabled ? 1 : 0,
    req.user.id
  );
  res.json({ ok: true });
});

router.post("/settings/test-reminder", testLimiter, async (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  try {
    await sendReminderEmail(user, localParts(getReminderTz()).date, { test: true });
  } catch (err) {
    console.error("Test reminder failed:", err.message);
    return res.status(500).json({ error: `Couldn't send the email: ${err.message}` });
  }
  res.json({ ok: true });
});

// ---------- paste notes → draft tasks (nothing is saved here) ----------
router.post("/ai/parse-tasks", aiLimiter, async (req, res) => {
  const text = String(req.body.text || "").trim();
  if (text.length < 10) return res.status(400).json({ error: "Paste a few lines of notes first." });
  if (text.length > 8000) return res.status(400).json({ error: "Paste up to about 8,000 characters at a time." });

  const orgs = db.prepare("SELECT id, name FROM organizations WHERE user_id = ? ORDER BY name").all(req.user.id);
  if (!orgs.length) return res.status(400).json({ error: "Add an organization first." });
  const projects = db
    .prepare("SELECT id, org_id, name FROM projects WHERE org_id IN (SELECT id FROM organizations WHERE user_id = ?) ORDER BY name")
    .all(req.user.id);

  try {
    const tasks = await parseNotes({ text, today: todayFor(req.body.today), orgs, projects });
    res.json({ tasks });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message || "Something went wrong" });
  }
});

export default router;