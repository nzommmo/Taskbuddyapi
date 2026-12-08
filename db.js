import Database from "better-sqlite3";

const db = new Database(process.env.DB_PATH || "taskbuddy.db");
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

function addColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS organizations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    role TEXT,
    color TEXT DEFAULT '#6366f1',
    start_date TEXT,
    end_date TEXT
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    hours REAL DEFAULT 0,
    status TEXT DEFAULT 'done',
    outcome TEXT
  );

  CREATE TABLE IF NOT EXISTS leave (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    org_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    type TEXT DEFAULT 'annual',
    note TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_tasks_date ON tasks(date);
  CREATE INDEX IF NOT EXISTS idx_tasks_org ON tasks(org_id);

  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    org_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    status TEXT DEFAULT 'active'
  );
  CREATE INDEX IF NOT EXISTS idx_projects_org ON projects(org_id);

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT,
    google_id TEXT UNIQUE,
    avatar TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

// ---- migrations (safe to run on every start) ----
addColumn("tasks", "project_id", "INTEGER REFERENCES projects(id) ON DELETE SET NULL");
addColumn("tasks", "impact_value", "REAL");
addColumn("tasks", "impact_unit", "TEXT");
addColumn("organizations", "user_id", "INTEGER REFERENCES users(id) ON DELETE CASCADE");
addColumn("leave", "user_id", "INTEGER REFERENCES users(id) ON DELETE CASCADE");

// users: email verification + session revocation
const userCols = db.prepare("PRAGMA table_info(users)").all();
if (!userCols.some((c) => c.name === "email_verified")) {
  db.exec("ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0");
  // accounts that existed before verification was introduced are treated as verified
  db.exec("UPDATE users SET email_verified = 1");
}
addColumn("users", "token_version", "INTEGER NOT NULL DEFAULT 0");

// users: reminder preferences (on by default, changeable in Settings)
addColumn("users", "reminder_enabled", "INTEGER NOT NULL DEFAULT 1");
addColumn("users", "reminder_hour", "INTEGER NOT NULL DEFAULT 17");
addColumn("users", "digest_enabled", "INTEGER NOT NULL DEFAULT 1");
addColumn("users", "last_reminder_date", "TEXT");
addColumn("users", "last_digest_date", "TEXT");

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
  CREATE INDEX IF NOT EXISTS idx_orgs_user ON organizations(user_id);
  CREATE INDEX IF NOT EXISTS idx_leave_user ON leave(user_id);

  CREATE TABLE IF NOT EXISTS task_skills (
    task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    skill TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (task_id, skill)
  );
  CREATE INDEX IF NOT EXISTS idx_task_skills_skill ON task_skills(skill);

  CREATE TABLE IF NOT EXISTS goals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    org_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
    metric TEXT NOT NULL,
    skill TEXT,
    impact_unit TEXT,
    target REAL NOT NULL,
    period TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_goals_user ON goals(user_id);

  CREATE TABLE IF NOT EXISTS auth_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,              -- verify | reset
    token_hash TEXT NOT NULL UNIQUE, -- sha256 of the emailed token; the raw token is never stored
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_auth_tokens_user ON auth_tokens(user_id, type);
`);

export default db;