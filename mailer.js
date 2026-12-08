import crypto from "node:crypto";
import nodemailer from "nodemailer";

const SENDY_URL = process.env.SENDY_API_URL || "https://usesendy.com/api/v1/emails";
const TIMEOUT_MS = 15_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isAscii = (s) => /^[\x20-\x7E]*$/.test(s);

// ---------------- Sendy HTTP API ----------------
async function errorDetail(res) {
  try {
    const body = await res.json();
    const e = body?.errors?.[0];
    return e?.detail || e?.title || body?.error || body?.message || "";
  } catch {
    return "";
  }
}

async function sendViaSendy({ to, subject, text, html }) {
  const from = process.env.MAIL_FROM;
  if (!from) throw new Error("MAIL_FROM is not set. It must be an address on your verified Sendy domain.");

  // limits from the docs: ASCII-only sender and recipient, no line breaks in the subject, 60,000 bytes of body
  if (!isAscii(from) || !isAscii(to)) throw new Error("Sendy only accepts ASCII in the from and to addresses");
  const cleanSubject = String(subject).replace(/[\r\n]+/g, " ").trim().slice(0, 200);
  if (Buffer.byteLength(text || "") > 60_000 || Buffer.byteLength(html || "") > 60_000)
    throw new Error("Email body is over Sendy's 60,000 byte limit");

  const body = JSON.stringify({
    data: {
      type: "emails",
      attributes: {
        from,
        to,
        subject: cleanSubject,
        ...(text ? { text } : {}),
        ...(html ? { html } : {}),
      },
    },
  });

  // one key per email; a retry after a timeout reuses it, so the email can't be sent twice
  const idempotencyKey = crypto.randomUUID();

  for (let attempt = 1; attempt <= 2; attempt++) {
    let res;
    try {
      res = await fetch(SENDY_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.SENDY_API_KEY}`,
          "Idempotency-Key": idempotencyKey,
          Accept: "application/vnd.api+json",
          "Content-Type": "application/vnd.api+json",
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      if (attempt === 2) throw new Error(`Couldn't reach Sendy: ${err.message}`);
      await sleep(1000);
      continue;
    }

    if (res.status === 202 || res.ok) return; // queued; this does not confirm inbox delivery

    if (res.status >= 500 && attempt === 1) {
      await sleep(1000);
      continue;
    }

    const detail = await errorDetail(res);
    if (res.status === 401 || res.status === 403)
      throw new Error(`Sendy rejected the API key or sender (${res.status}). ${detail}`.trim());
    if (res.status === 409 && /recipient_delivery_delayed/i.test(detail))
      throw new Error("Sendy is still retrying an earlier email to this address. Try again later.");
    throw new Error(`Sendy error ${res.status}. ${detail}`.trim());
  }
}

// ---------------- SMTP (optional fallback) ----------------
let transport; // created on first use so .env is already loaded

function getTransport() {
  if (transport !== undefined) return transport;
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS } = process.env;
  transport = SMTP_HOST
    ? nodemailer.createTransport({
        host: SMTP_HOST,
        port: Number(SMTP_PORT) || 587,
        secure: Number(SMTP_PORT) === 465,
        requireTLS: Number(SMTP_PORT) !== 465, // refuse to send unencrypted
        auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
      })
    : null;
  return transport;
}

// ---------------- entry point ----------------
export async function sendMail({ to, subject, text, html }) {
  if (process.env.SENDY_API_KEY) return sendViaSendy({ to, subject, text, html });

  const t = getTransport();
  if (t) {
    await t.sendMail({
      from: process.env.MAIL_FROM || process.env.SMTP_USER,
      to,
      subject,
      text,
      html,
    });
    return;
  }

  // Never print links into production logs
  if (process.env.NODE_ENV === "production") throw new Error("No email provider is configured");
  console.log(
    `\n--- EMAIL (no provider configured, printing instead) ---\nTo: ${to}\nSubject: ${subject}\n\n${text}\n-----------------------------------------------------\n`
  );
}