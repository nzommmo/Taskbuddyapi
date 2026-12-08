import "dotenv/config"; // must stay first so env vars load before db.js runs
import express from "express";
import cors from "cors";
import db from "./db.js";
import authRouter, { requireAuth } from "./auth.js";
import smartRouter from "./smart.js";
import { startReminders } from "./reminders.js";

const app = express();

// Behind a proxy/host, tell Express how many proxies to trust so rate limits see the real client IP
const proxyHops = Number(process.env.TRUST_PROXY);
if (proxyHops > 0) app.set("trust proxy", proxyHops);

app.use(cors({ origin: process.env.CLIENT_ORIGIN || "http://localhost:5173" }));
app.use(express.json());

app.get("/", (req, res) => res.send("Taskbuddyapi is running"));
app.get("/api/health", (req, res) => res.json({ ok: true }));
app.use("/api/auth", authRouter);

// Everything below requires a signed-in user
app.use("/api", requireAuth);
app.use("/api", smartRouter); // gaps, settings, paste-notes

const ownsOrg = (orgId, userId) =>
  !!orgId && !!db.prepare("SELECT 1 FROM organizations WHERE id = ? AND user_id = ?").get(orgId, userId);

const OWNED_ORGS = "(SELECT id FROM organizations WHERE user_id = ?)";

// ---------- Organizations ----------
app.get("/api/orgs", (req, res) => {
  res.json(db.prepare("SELECT * FROM organizations WHERE user_id = ? ORDER BY name").all(req.user.id));
});

app.post("/api/orgs", (req, res) => {
  const { name, role, color, start_date, end_date } = req.body;
  if (!name) return res.status(400).json({ error: "name is required" });
  const info = db
    .prepare(
      `INSERT INTO organizations (user_id, name, role, color, start_date, end_date)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(req.user.id, name, role ?? null, color ?? "#6366f1", start_date || null, end_date || null);
  res.status(201).json({ id: info.lastInsertRowid });
});

app.put("/api/orgs/:id", (req, res) => {
  const { name, role, color, start_date, end_date } = req.body;
  if (!name) return res.status(400).json({ error: "name is required" });
  db.prepare(
    `UPDATE organizations SET name=?, role=?, color=?, start_date=?, end_date=?
     WHERE id=? AND user_id=?`
  ).run(name, role ?? null, color ?? "#6366f1", start_date || null, end_date || null, req.params.id, req.user.id);
  res.json({ ok: true });
});

app.delete("/api/orgs/:id", (req, res) => {
  // cascades: removes this org's projects, tasks and leave too
  db.prepare("DELETE FROM organizations WHERE id = ? AND user_id = ?").run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// ---------- Projects ----------
app.get("/api/projects", (req, res) => {
  const { orgId } = req.query;
  let sql = `SELECT * FROM projects WHERE org_id IN ${OWNED_ORGS}`;
  const params = [req.user.id];
  if (orgId) { sql += " AND org_id = ?"; params.push(orgId); }
  res.json(db.prepare(sql + " ORDER BY name").all(...params));
});

app.post("/api/projects", (req, res) => {
  const { org_id, name, status } = req.body;
  if (!org_id || !name) return res.status(400).json({ error: "org_id and name are required" });
  if (!ownsOrg(org_id, req.user.id)) return res.status(404).json({ error: "Organization not found" });
  const info = db
    .prepare("INSERT INTO projects (org_id, name, status) VALUES (?, ?, ?)")
    .run(org_id, name.trim(), status ?? "active");
  res.status(201).json({ id: info.lastInsertRowid });
});

app.put("/api/projects/:id", (req, res) => {
  const { name, status } = req.body;
  if (!name) return res.status(400).json({ error: "name is required" });
  db.prepare(`UPDATE projects SET name=?, status=? WHERE id=? AND org_id IN ${OWNED_ORGS}`).run(
    name.trim(), status ?? "active", req.params.id, req.user.id
  );
  res.json({ ok: true });
});

app.delete("/api/projects/:id", (req, res) => {
  db.prepare(`DELETE FROM projects WHERE id = ? AND org_id IN ${OWNED_ORGS}`).run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// ---------- Tasks ----------
const numOrNull = (v) =>
  v === "" || v == null || Number.isNaN(Number(v)) ? null : Number(v);

function cleanSkills(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const s = String(raw).trim().slice(0, 40);
    if (s && !seen.has(s.toLowerCase())) {
      seen.add(s.toLowerCase());
      out.push(s);
    }
  }
  return out.slice(0, 10);
}

function saveSkills(taskId, skills) {
  db.prepare("DELETE FROM task_skills WHERE task_id = ?").run(taskId);
  const ins = db.prepare("INSERT OR IGNORE INTO task_skills (task_id, skill) VALUES (?, ?)");
  cleanSkills(skills).forEach((s) => ins.run(taskId, s));
}

const withSkills = (rows) =>
  rows.map(({ skills_raw, ...t }) => ({ ...t, skills: skills_raw ? skills_raw.split("||") : [] }));

// GET /api/tasks?from=...&to=...&orgId=2&projectId=5   (projectId=none → tasks without a project)
app.get("/api/tasks", (req, res) => {
  const { from, to, orgId, projectId } = req.query;
  let sql = `SELECT t.*, o.name AS org_name, o.color AS org_color, p.name AS project_name,
                    (SELECT group_concat(skill, '||') FROM task_skills WHERE task_id = t.id) AS skills_raw
             FROM tasks t
             JOIN organizations o ON o.id = t.org_id
             LEFT JOIN projects p ON p.id = t.project_id
             WHERE o.user_id = ?`;
  const params = [req.user.id];
  if (from) { sql += " AND t.date >= ?"; params.push(from); }
  if (to) { sql += " AND t.date <= ?"; params.push(to); }
  if (orgId) { sql += " AND t.org_id = ?"; params.push(orgId); }
  if (projectId === "none") sql += " AND t.project_id IS NULL";
  else if (projectId) { sql += " AND t.project_id = ?"; params.push(projectId); }
  sql += " ORDER BY t.date DESC, t.id DESC";
  res.json(withSkills(db.prepare(sql).all(...params)));
});

// a task's project must belong to the same organization
function projectMismatch(org_id, project_id) {
  if (!project_id) return false;
  const p = db.prepare("SELECT org_id FROM projects WHERE id = ?").get(project_id);
  return !p || p.org_id !== Number(org_id);
}

const createTask = db.transaction((b) => {
  const info = db
    .prepare(
      `INSERT INTO tasks (org_id, project_id, date, title, description, hours, status, outcome, impact_value, impact_unit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      b.org_id, b.project_id || null, b.date, b.title, b.description ?? null, b.hours ?? 0,
      b.status ?? "done", b.outcome ?? null, numOrNull(b.impact_value), b.impact_unit?.trim() || null
    );
  saveSkills(info.lastInsertRowid, b.skills);
  return info.lastInsertRowid;
});

const updateTask = db.transaction((id, uid, b) => {
  const r = db
    .prepare(
      `UPDATE tasks SET org_id=?, project_id=?, date=?, title=?, description=?, hours=?, status=?,
              outcome=?, impact_value=?, impact_unit=?
       WHERE id=? AND org_id IN ${OWNED_ORGS}`
    )
    .run(
      b.org_id, b.project_id || null, b.date, b.title, b.description ?? null, b.hours ?? 0,
      b.status ?? "done", b.outcome ?? null, numOrNull(b.impact_value), b.impact_unit?.trim() || null,
      id, uid
    );
  if (r.changes && Array.isArray(b.skills)) saveSkills(id, b.skills);
});

app.post("/api/tasks", (req, res) => {
  const { org_id, project_id, date, title } = req.body;
  if (!org_id || !date || !title)
    return res.status(400).json({ error: "org_id, date and title are required" });
  if (!ownsOrg(org_id, req.user.id)) return res.status(404).json({ error: "Organization not found" });
  if (projectMismatch(org_id, project_id))
    return res.status(400).json({ error: "That project doesn't belong to this organization" });
  res.status(201).json({ id: createTask(req.body) });
});

// Save several tasks at once (used by "Paste notes"). All or nothing.
const createMany = db.transaction((list) => list.map((t) => createTask(t)));

app.post("/api/tasks/batch", (req, res) => {
  const list = req.body.tasks;
  if (!Array.isArray(list) || !list.length) return res.status(400).json({ error: "No tasks to save" });
  if (list.length > 50) return res.status(400).json({ error: "You can save up to 50 tasks at a time" });

  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    const n = i + 1;
    if (!t.title || !/^\d{4}-\d{2}-\d{2}$/.test(String(t.date || "")))
      return res.status(400).json({ error: `Task ${n} needs a title and a date` });
    if (!ownsOrg(t.org_id, req.user.id))
      return res.status(404).json({ error: `Task ${n}: organization not found` });
    if (projectMismatch(t.org_id, t.project_id))
      return res.status(400).json({ error: `Task ${n}: that project doesn't belong to this organization` });
  }

  const ids = createMany(list.map((t) => ({ ...t, hours: Number(t.hours) || 0 })));
  res.status(201).json({ ids, count: ids.length });
});

app.put("/api/tasks/:id", (req, res) => {
  const { org_id, project_id, date, title } = req.body;
  if (!org_id || !date || !title)
    return res.status(400).json({ error: "org_id, date and title are required" });
  if (!ownsOrg(org_id, req.user.id)) return res.status(404).json({ error: "Organization not found" });
  if (projectMismatch(org_id, project_id))
    return res.status(400).json({ error: "That project doesn't belong to this organization" });
  updateTask(req.params.id, req.user.id, req.body);
  res.json({ ok: true });
});

app.delete("/api/tasks/:id", (req, res) => {
  db.prepare(`DELETE FROM tasks WHERE id = ? AND org_id IN ${OWNED_ORGS}`).run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// ---------- Skills (for autocomplete) ----------
app.get("/api/skills", (req, res) => {
  res.json(
    db
      .prepare(
        `SELECT ts.skill AS skill, COUNT(*) AS n
         FROM task_skills ts
         JOIN tasks t ON t.id = ts.task_id
         JOIN organizations o ON o.id = t.org_id
         WHERE o.user_id = ?
         GROUP BY ts.skill ORDER BY n DESC, ts.skill`
      )
      .all(req.user.id)
  );
});

// ---------- Goals (optional) ----------
const pad2 = (n) => String(n).padStart(2, "0");
const isoDate = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

function periodRange(period, todayStr) {
  const [y, m, d] = todayStr.split("-").map(Number);
  if (period === "week") {
    const off = (new Date(y, m - 1, d).getDay() + 6) % 7; // week starts Monday
    return { from: isoDate(new Date(y, m - 1, d - off)), to: isoDate(new Date(y, m - 1, d - off + 6)) };
  }
  if (period === "month") return { from: isoDate(new Date(y, m - 1, 1)), to: isoDate(new Date(y, m, 0)) };
  if (period === "quarter") {
    const q = Math.floor((m - 1) / 3) * 3;
    return { from: isoDate(new Date(y, q, 1)), to: isoDate(new Date(y, q + 3, 0)) };
  }
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}

function goalProgress(g, uid, today) {
  const { from, to } = periodRange(g.period, today);
  const params = [];
  let select = "COALESCE(SUM(t.hours), 0)";
  let join = "";
  let where = "";

  if (g.metric === "tasks") select = "COUNT(*)";
  if (g.metric === "skill") {
    join = "JOIN task_skills ts ON ts.task_id = t.id AND ts.skill = ?";
    params.push(g.skill);
  }
  params.push(uid, from, to);
  if (g.metric === "impact") {
    select = "COALESCE(SUM(t.impact_value), 0)";
    where += " AND t.impact_unit = ? COLLATE NOCASE";
    params.push(g.impact_unit);
  }
  if (g.org_id) { where += " AND t.org_id = ?"; params.push(g.org_id); }

  const row = db
    .prepare(
      `SELECT ${select} AS v FROM tasks t
       JOIN organizations o ON o.id = t.org_id ${join}
       WHERE o.user_id = ? AND t.date BETWEEN ? AND ? ${where}`
    )
    .get(...params);
  return { ...g, from, to, current: row.v };
}

// GET /api/goals?today=2026-11-11   (the browser sends its own local date)
app.get("/api/goals", (req, res) => {
  const today = /^\d{4}-\d{2}-\d{2}$/.test(req.query.today) ? req.query.today : isoDate(new Date());
  const goals = db.prepare("SELECT * FROM goals WHERE user_id = ? ORDER BY id").all(req.user.id);
  res.json(goals.map((g) => goalProgress(g, req.user.id, today)));
});

app.post("/api/goals", (req, res) => {
  const { org_id, metric, skill, impact_unit, target, period } = req.body;
  if (!["hours", "tasks", "skill", "impact"].includes(metric))
    return res.status(400).json({ error: "Choose what to measure" });
  if (!["week", "month", "quarter", "year"].includes(period))
    return res.status(400).json({ error: "Choose a period" });
  if (!(Number(target) > 0)) return res.status(400).json({ error: "Target must be greater than 0" });
  if (metric === "skill" && !skill?.trim()) return res.status(400).json({ error: "Enter a skill" });
  if (metric === "impact" && !impact_unit?.trim()) return res.status(400).json({ error: "Enter a unit, e.g. registrations" });
  if (org_id && !ownsOrg(org_id, req.user.id)) return res.status(404).json({ error: "Organization not found" });

  const info = db
    .prepare(
      `INSERT INTO goals (user_id, org_id, metric, skill, impact_unit, target, period)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      req.user.id, org_id || null, metric,
      metric === "skill" ? skill.trim() : null,
      metric === "impact" ? impact_unit.trim() : null,
      Number(target), period
    );
  res.status(201).json({ id: info.lastInsertRowid });
});

app.delete("/api/goals/:id", (req, res) => {
  db.prepare("DELETE FROM goals WHERE id = ? AND user_id = ?").run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// ---------- Leave ----------
app.get("/api/leave", (req, res) => {
  const { from, to } = req.query;
  res.json(
    db
      .prepare(
        `SELECT * FROM leave
         WHERE user_id = ?
           AND (? IS NULL OR end_date >= ?) AND (? IS NULL OR start_date <= ?)
         ORDER BY start_date`
      )
      .all(req.user.id, from ?? null, from ?? null, to ?? null, to ?? null)
  );
});

app.post("/api/leave", (req, res) => {
  const { org_id, start_date, end_date, type, note } = req.body;
  if (!start_date || !end_date)
    return res.status(400).json({ error: "start_date and end_date are required" });
  if (org_id && !ownsOrg(org_id, req.user.id))
    return res.status(404).json({ error: "Organization not found" });
  const info = db
    .prepare("INSERT INTO leave (user_id, org_id, start_date, end_date, type, note) VALUES (?, ?, ?, ?, ?, ?)")
    .run(req.user.id, org_id ?? null, start_date, end_date, type ?? "annual", note ?? null);
  res.status(201).json({ id: info.lastInsertRowid });
});

app.delete("/api/leave/:id", (req, res) => {
  db.prepare("DELETE FROM leave WHERE id = ? AND user_id = ?").run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// ---------- Dashboard summary ----------
app.get("/api/summary", (req, res) => {
  const { from, to } = req.query;
  if (!from || !to) return res.status(400).json({ error: "from and to are required" });
  const uid = req.user.id;

  const perOrg = db
    .prepare(
      `SELECT o.id, o.name, o.color,
              COUNT(t.id) AS task_count,
              COALESCE(SUM(t.hours), 0) AS total_hours,
              COALESCE(SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END), 0) AS done_count
       FROM organizations o
       LEFT JOIN tasks t ON t.org_id = o.id AND t.date BETWEEN ? AND ?
       WHERE o.user_id = ?
       GROUP BY o.id ORDER BY total_hours DESC`
    )
    .all(from, to, uid);

  const perDay = db
    .prepare(
      `SELECT t.date, COUNT(*) AS task_count, SUM(t.hours) AS total_hours
       FROM tasks t JOIN organizations o ON o.id = t.org_id
       WHERE o.user_id = ? AND t.date BETWEEN ? AND ?
       GROUP BY t.date ORDER BY t.date`
    )
    .all(uid, from, to);

  const leave = db
    .prepare("SELECT * FROM leave WHERE user_id = ? AND end_date >= ? AND start_date <= ?")
    .all(uid, from, to);

  res.json({ perOrg, perDay, leave });
});

// ---------- Error handling ----------
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Something went wrong" });
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`Taskbuddyapi running on port ${PORT}`);
  startReminders();
});