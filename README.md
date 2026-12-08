# Taskbuddyapi

Backend API for **Taskbuddy**, a work tracker for logging tasks across several organizations and projects, recording leave, and measuring growth and outcomes over time.

Built with Node.js, Express and SQLite.

## Features

- **Accounts:** email and password sign-up, Sign in with Google, email verification, password reset, per-user data isolation.
- **Organizations, projects and tasks:** each task belongs to an organization and optionally a project. Tasks can carry skills, an outcome, and an impact number with a unit.
- **Leave:** date ranges for one organization or all of them.
- **Goals (optional):** targets for hours, tasks, skill hours or impact per week, month, quarter or year.
- **Missing-day detection:** finds weekdays with nothing logged, excluding leave, weekends and organizations you have left.
- **Reminders:** a weekday email when nothing is logged, plus a Friday weekly digest.
- **Paste notes:** turns rough notes into draft tasks. Uses Gemini (free tier) or Anthropic when a key is set. Otherwise the frontend falls back to a built-in rule-based parser.
- **Career insights:** compares the last 90 days with the 90 days before. The numbers and verdict are computed from your data, and AI only writes the explanation.

## Requirements

- Node.js 20 or 22 (LTS). Very new Node versions can lack prebuilt binaries for `better-sqlite3`.
- On Windows, if `better-sqlite3` fails to build, install the Visual Studio Build Tools with the "Desktop development with C++" workload and Python 3.

## Setup

```bash
git clone <repo-url>
cd Taskbuddyapi
npm install
cp .env.example .env     # Windows PowerShell: Copy-Item .env.example .env
```

Newer npm versions block install scripts until approved. If `better-sqlite3` reports a missing bindings file:

```bash
npm install-scripts approve better-sqlite3
npm rebuild better-sqlite3
```

Generate a secret for `JWT_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Run it:

```bash
npm run dev     # restarts on file changes
npm start       # plain start
```

You should see:

```
Taskbuddyapi running on port 3001
Reminders on (timezone Africa/Nairobi)
```

Check it at `http://localhost:3001/api/health`, which returns `{"ok":true}`.

`node --watch` does not reload `.env`. Restart the API after changing it.

## Environment variables

Copy `.env.example` to `.env`. Only the first block is required.

```ini
# Required
JWT_SECRET=a-long-random-string
CLIENT_ORIGIN=http://localhost:5173   # the frontend URL, also used in email links

# Server
PORT=3001
DB_PATH=taskbuddy.db
TRUST_PROXY=0                         # set to 1 behind a proxy/host so rate limits see real IPs
NODE_ENV=                             # set to production when deployed

# Sign in with Google (same Client ID as the frontend)
GOOGLE_CLIENT_ID=

# Email: pick ONE. Order of use: Sendy API, then SMTP, then print to the terminal.
SENDY_API_KEY=
MAIL_FROM="Taskbuddy <noreply@yourdomain.com>"
SMTP_HOST=
SMTP_PORT=465
SMTP_USER=
SMTP_PASS=

# Reminders
REMINDER_TZ=Africa/Nairobi
REMINDERS=on                          # set to off to disable the scheduler

# Optional AI (Paste notes and the Growth summary). Leave empty to stay free.
GEMINI_API_KEY=
GEMINI_MODEL=gemini-4-hydrogen
ANTHROPIC_API_KEY=
ANTHROPIC_MODEL=claude-haiku-5-5
AI_PROVIDER=                          # empty = auto: gemini, then anthropic, then none
```

### Email

- **Development:** leave every email setting empty. Emails (including verification and reset links) are printed in the API terminal.
- **cPanel or any SMTP server:** fill the `SMTP_*` lines and leave `SENDY_API_KEY` empty. Port 465 uses SSL. `MAIL_FROM` should be the same mailbox you log in with.
- **Sendy:** set `SENDY_API_KEY` and a `MAIL_FROM` on a domain you verified in Sendy. Addresses must be ASCII.
- **Before real users:** set SPF and DKIM records for your sending domain, otherwise verification emails often land in spam.

### AI

Without a key, Paste notes uses the frontend's built-in parser and the Growth summary uses a built-in text. Free-tier AI providers may use submitted content to improve their products, so check their terms before sending anything confidential. By default the Growth summary sends only totals and trends, never task titles.

## Project structure

```
index.js       Express app, CORS, and all data routes
db.js          SQLite schema and safe-to-rerun migrations
auth.js        Register, login, Google, verification, reset, rate limits, requireAuth
mailer.js      Sends email: Sendy API, SMTP, or console
gaps.js        Date helpers, leave maths, missing-day detection
reminders.js   Reminder and digest emails, and the scheduler
smart.js       Gaps, reminder settings, Paste notes, mounts insights
ai.js          Paste notes: Gemini or Anthropic, with output sanitizing
insights.js    Career trajectory maths and the written summary
```

## Data model

| Table | Purpose |
|---|---|
| `users` | Accounts, verification state, reminder preferences |
| `organizations` | Per user. An `end_date` on or before today means you have left |
| `projects` | Belong to an organization |
| `tasks` | Date, hours, status, outcome, impact value and unit, optional project |
| `task_skills` | Skills per task |
| `leave` | Per user, for one organization or all (`org_id` null) |
| `goals` | Optional targets |
| `auth_tokens` | Hashed verification and reset tokens |

Migrations run on every start and only add what is missing. Deleting a project keeps its tasks. Deleting an organization removes its projects, tasks and leave, so use **Mark as left** (set an end date) to keep history.

## API

All routes except `/api/auth/*` and `/api/health` require `Authorization: Bearer <token>`.

**Auth**

| Method | Path | |
|---|---|---|
| POST | `/api/auth/register` | Create an account and send a verification email |
| POST | `/api/auth/login` | |
| POST | `/api/auth/google` | Body: `{ credential }` (Google ID token) |
| GET | `/api/auth/me` | Current user |
| POST | `/api/auth/verify-email` | Body: `{ token }` |
| POST | `/api/auth/resend-verification` | |
| POST | `/api/auth/forgot-password` | Same response whether or not the email exists |
| POST | `/api/auth/reset-password` | Signs in and signs out other devices |

**Data**

| Method | Path | |
|---|---|---|
| GET, POST | `/api/orgs` | |
| PUT, DELETE | `/api/orgs/:id` | |
| GET, POST | `/api/projects` | `?orgId=` filters |
| PUT, DELETE | `/api/projects/:id` | |
| GET | `/api/tasks` | `?from=&to=&orgId=&projectId=` (`projectId=none` for no project) |
| POST | `/api/tasks`, `/api/tasks/batch` | Batch saves up to 50, all or nothing |
| PUT, DELETE | `/api/tasks/:id` | |
| GET | `/api/skills` | For autocomplete |
| GET, POST, DELETE | `/api/goals` | `GET ?today=YYYY-MM-DD` |
| GET, POST, DELETE | `/api/leave` | |
| GET | `/api/summary` | `?from=&to=` |

**Smart features**

| Method | Path | |
|---|---|---|
| GET | `/api/gaps` | Weekdays with nothing logged |
| GET, PUT | `/api/settings` | Reminder preferences |
| POST | `/api/settings/test-reminder` | Sends a test email |
| POST | `/api/ai/parse-tasks` | Notes to draft tasks. Saves nothing |
| GET | `/api/insights` | Trajectory verdict and signals, no AI |
| POST | `/api/insights/narrative` | Written summary |

## Security notes

- Passwords are hashed with bcrypt. Verification and reset tokens are stored only as hashes, expire, and work once.
- Sessions are signed 30-day tokens. A password reset revokes all other sessions.
- Rate limits: sign-in (failed attempts), register, Google, forgot password (per IP and per email), reset and verify, resend, test email, Paste notes and summaries. Counters live in memory and reset on restart.
- Every query is scoped to the signed-in user.
- Never commit `.env` or `*.db`. Both are in `.gitignore`.

## Deployment

- Use a host with a **persistent disk** for SQLite and point `DB_PATH` at it. Ephemeral disks wipe the database on deploy.
- Run **one instance**. The reminder scheduler runs inside the process, so two instances would each send emails, and rate-limit counters are not shared.
- Set `NODE_ENV=production`, `TRUST_PROXY=1`, `CLIENT_ORIGIN` (the real frontend URL), `JWT_SECRET`, `GOOGLE_CLIENT_ID` and an email provider.
- Reminders fire at each user's chosen hour in `REMINDER_TZ`. After a restart they catch up within 3 hours.
- To outgrow SQLite later, the queries live in `index.js`, `auth.js`, `gaps.js`, `reminders.js`, `smart.js` and `insights.js`, so a move to Postgres is contained there.

## Seed script (optional)

`seed-vettedai.js` imports a list of past tasks for one organization. Run it only before you create an account, or the seeded organization will have no owner. Stop the API first:

```bash
node seed-vettedai.js
```

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `ECONNREFUSED` in the frontend terminal | The API is not running. Read the API terminal for the crash |
| `Missing JWT_SECRET` | `.env` missing or the variable not set |
| `Cannot find module ...` | A file is missing or misnamed |
| `EADDRINUSE 3001` | An old API process is still running |
| Test email says it failed | The message includes the reason: wrong password, unverified Sendy domain, blocked port |
| Email accepted but not received | Check spam, then SPF and DKIM for your domain |