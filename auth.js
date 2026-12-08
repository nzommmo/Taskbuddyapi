import crypto from "node:crypto";
import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { OAuth2Client } from "google-auth-library";
import { rateLimit } from "express-rate-limit";
import db from "./db.js";
import { sendMail } from "./mailer.js";

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.error("Missing JWT_SECRET in .env");
  process.exit(1);
}

const google = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const router = express.Router();

const MIN = 60 * 1000;
const HOUR = 60 * MIN;

// ---------- rate limiting ----------
const limiter = (windowMs, limit, message, extra = {}) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: message },
    ...extra,
  });

const emailKey = (req) => String(req.body?.email || "").trim().toLowerCase() || "none";

const loginLimiter = limiter(15 * MIN, 10, "Too many sign-in attempts. Try again in 15 minutes.", {
  skipSuccessfulRequests: true, // only failed attempts count
});
const registerLimiter = limiter(HOUR, 10, "Too many sign-ups from this network. Try again later.");
const googleLimiter = limiter(15 * MIN, 30, "Too many attempts. Try again in a few minutes.");
const forgotLimiter = limiter(HOUR, 5, "Too many reset requests. Try again in an hour.");
const forgotEmailLimiter = limiter(HOUR, 3, "Too many reset requests for this email. Try again later.", {
  keyGenerator: emailKey,
});
const tokenLimiter = limiter(15 * MIN, 10, "Too many attempts. Try again in a few minutes.");
const resendLimiter = limiter(HOUR, 3, "You've requested several emails. Try again in an hour.", {
  keyGenerator: (req) => `user:${req.user.id}`,
});

// ---------- helpers ----------
const publicUser = (u) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  avatar: u.avatar,
  email_verified: !!u.email_verified,
});
const signToken = (u) =>
  jwt.sign({ sub: u.id, tv: u.token_version ?? 0 }, JWT_SECRET, { expiresIn: "30d" });
const session = (u) => ({ token: signToken(u), user: publicUser(u) });

// The very first account inherits any data created before auth existed
function claimOrphans(userId) {
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM users").get();
  if (n !== 1) return;
  db.prepare("UPDATE organizations SET user_id = ? WHERE user_id IS NULL").run(userId);
  db.prepare("UPDATE leave SET user_id = ? WHERE user_id IS NULL").run(userId);
}

function createUser({ email, name, password_hash = null, google_id = null, avatar = null, email_verified = 0 }) {
  const info = db
    .prepare(
      `INSERT INTO users (email, name, password_hash, google_id, avatar, email_verified)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(email, name, password_hash, google_id, avatar, email_verified);
  const id = Number(info.lastInsertRowid);
  claimOrphans(id);
  return db.prepare("SELECT * FROM users WHERE id = ?").get(id);
}

// ---------- one-time tokens (verify / reset) ----------
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

function issueToken(userId, type, ttlMs) {
  const now = new Date();
  db.prepare("DELETE FROM auth_tokens WHERE expires_at < ?").run(now.toISOString()); // tidy up
  db.prepare("DELETE FROM auth_tokens WHERE user_id = ? AND type = ?").run(userId, type); // older links stop working
  const raw = crypto.randomBytes(32).toString("hex");
  db.prepare("INSERT INTO auth_tokens (user_id, type, token_hash, expires_at) VALUES (?, ?, ?, ?)").run(
    userId,
    type,
    sha256(raw),
    new Date(now.getTime() + ttlMs).toISOString()
  );
  return raw;
}

// Returns the user id if the token is valid, and marks it used. Otherwise null.
function consumeToken(raw, type) {
  if (!raw || typeof raw !== "string") return null;
  const row = db
    .prepare("SELECT * FROM auth_tokens WHERE token_hash = ? AND type = ?")
    .get(sha256(raw), type);
  if (!row || row.used_at || row.expires_at < new Date().toISOString()) return null;
  const r = db
    .prepare("UPDATE auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL")
    .run(new Date().toISOString(), row.id);
  return r.changes ? row.user_id : null;
}

// ---------- emails ----------
const origin = () => (process.env.CLIENT_ORIGIN || "http://localhost:5173").replace(/\/$/, "");
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function emailHtml({ name, intro, cta, url, outro }) {
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f8f1e0;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#121212">
  <div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:20px;padding:32px">
    <p style="margin:0 0 24px;font-size:20px;font-weight:600">taskbuddy</p>
    <p style="margin:0 0 12px">Hi ${esc(name)},</p>
    <p style="margin:0 0 24px;line-height:1.5">${esc(intro)}</p>
    <p style="margin:0 0 24px"><a href="${url}" style="display:inline-block;background:#121212;color:#f8f1e0;text-decoration:none;padding:12px 24px;border-radius:999px;font-weight:500">${esc(cta)}</a></p>
    <p style="margin:0 0 8px;font-size:13px;color:#7a7466;line-height:1.5">${esc(outro)}</p>
    <p style="margin:0;font-size:12px;color:#7a7466;word-break:break-all">If the button doesn't work, paste this link into your browser:<br>${url}</p>
  </div></body></html>`;
}

async function sendVerifyEmail(user) {
  const url = `${origin()}/verify-email?token=${issueToken(user.id, "verify", 24 * HOUR)}`;
  const intro = "Confirm your email address to finish setting up Taskbuddy.";
  const outro = "This link expires in 24 hours. If you didn't create an account, you can ignore this email.";
  await sendMail({
    to: user.email,
    subject: "Verify your Taskbuddy email",
    text: `Hi ${user.name},\n\n${intro}\n${url}\n\n${outro}`,
    html: emailHtml({ name: user.name, intro, cta: "Verify email", url, outro }),
  });
}

async function sendResetEmail(user) {
  const url = `${origin()}/reset-password?token=${issueToken(user.id, "reset", HOUR)}`;
  const intro = "We got a request to reset your Taskbuddy password. Use the button below to choose a new one.";
  const outro = "This link expires in 1 hour and works once. If you didn't ask for this, you can ignore this email and your password stays the same.";
  await sendMail({
    to: user.email,
    subject: "Reset your Taskbuddy password",
    text: `Hi ${user.name},\n\n${intro}\n${url}\n\n${outro}`,
    html: emailHtml({ name: user.name, intro, cta: "Reset password", url, outro }),
  });
}

// ---------- middleware ----------
export function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Not signed in" });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = db
      .prepare("SELECT id, email, name, avatar, email_verified, token_version FROM users WHERE id = ?")
      .get(payload.sub);
    // tokens issued before password resets existed have no "tv": treat as version 0
    if (!user || (payload.tv ?? 0) !== user.token_version) throw new Error("revoked");
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: "Session expired. Please sign in again." });
  }
}

// ---------- routes ----------
router.post("/register", registerLimiter, async (req, res) => {
  const name = String(req.body.name || "").trim();
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");

  if (!name) return res.status(400).json({ error: "Name is required" });
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Enter a valid email address" });
  if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
  if (password.length > 72) return res.status(400).json({ error: "Password must be 72 characters or fewer" });

  if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(email))
    return res.status(409).json({ error: "An account with this email already exists. Try signing in." });

  const password_hash = await bcrypt.hash(password, 12);
  const user = createUser({ email, name, password_hash });

  // don't make sign-up wait on (or fail because of) the mail server
  sendVerifyEmail(user).catch((err) => console.error("Verification email failed:", err.message));

  res.status(201).json(session(user));
});

router.post("/login", loginLimiter, async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");

  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
  if (!user) return res.status(401).json({ error: "Invalid email or password" });
  if (!user.password_hash)
    return res.status(401).json({
      error: "This account uses Google sign-in. Use the Google button, or reset your password to add one.",
    });
  if (!(await bcrypt.compare(password, user.password_hash)))
    return res.status(401).json({ error: "Invalid email or password" });

  res.json(session(user));
});

router.post("/google", googleLimiter, async (req, res) => {
  const { credential } = req.body;
  if (!credential || !process.env.GOOGLE_CLIENT_ID)
    return res.status(400).json({ error: "Google sign-in is not configured" });

  let p;
  try {
    const ticket = await google.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    p = ticket.getPayload();
  } catch {
    return res.status(401).json({ error: "Google sign-in failed" });
  }
  if (!p?.email || !p.email_verified)
    return res.status(401).json({ error: "Your Google email isn't verified" });

  const email = p.email.toLowerCase();
  let user =
    db.prepare("SELECT * FROM users WHERE google_id = ?").get(p.sub) ||
    db.prepare("SELECT * FROM users WHERE email = ?").get(email);

  if (user) {
    if (!user.google_id) {
      // Google has confirmed this mailbox, so the account is verified too
      db.prepare(
        "UPDATE users SET google_id = ?, avatar = COALESCE(avatar, ?), email_verified = 1 WHERE id = ?"
      ).run(p.sub, p.picture ?? null, user.id);
      user = db.prepare("SELECT * FROM users WHERE id = ?").get(user.id);
    }
  } else {
    user = createUser({
      email,
      name: p.name || email.split("@")[0],
      google_id: p.sub,
      avatar: p.picture ?? null,
      email_verified: 1,
    });
  }
  res.json(session(user));
});

router.get("/me", requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

// ----- email verification -----
router.post("/verify-email", tokenLimiter, (req, res) => {
  const userId = consumeToken(req.body.token, "verify");
  if (!userId) return res.status(400).json({ error: "This verification link is invalid or has expired." });
  db.prepare("UPDATE users SET email_verified = 1 WHERE id = ?").run(userId);
  res.json({ ok: true });
});

router.post("/resend-verification", requireAuth, resendLimiter, async (req, res) => {
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (user.email_verified) return res.json({ ok: true, already: true });
  try {
    await sendVerifyEmail(user);
  } catch (err) {
    console.error("Verification email failed:", err.message);
    return res.status(500).json({ error: "We couldn't send the email. Please try again later." });
  }
  res.json({ ok: true });
});

// ----- password reset -----
router.post("/forgot-password", forgotLimiter, forgotEmailLimiter, (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: "Enter a valid email address" });

  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
  if (user) sendResetEmail(user).catch((err) => console.error("Reset email failed:", err.message));

  // identical answer whether or not the account exists
  res.json({ ok: true, message: "If an account exists for that email, we've sent a reset link." });
});

router.post("/reset-password", tokenLimiter, async (req, res) => {
  const password = String(req.body.password || "");
  if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
  if (password.length > 72) return res.status(400).json({ error: "Password must be 72 characters or fewer" });

  const userId = consumeToken(req.body.token, "reset");
  if (!userId) return res.status(400).json({ error: "This reset link is invalid or has expired." });

  const password_hash = await bcrypt.hash(password, 12);
  // bumping token_version signs out every other device; a successful reset also proves the mailbox
  db.prepare(
    "UPDATE users SET password_hash = ?, token_version = token_version + 1, email_verified = 1 WHERE id = ?"
  ).run(password_hash, userId);
  db.prepare("DELETE FROM auth_tokens WHERE user_id = ? AND type = 'reset'").run(userId);

  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  res.json(session(user));
});

export default router;