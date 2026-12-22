/**
 * PAVE Case Book — Staff Email Notifications
 *
 * Pure JS module (no top-level `cloudflare:email` import) so it runs both
 * inside Cloudflare Workers (passing `env.SEND_EMAIL` adapter) and Node tests.
 */

import { getAdminOrigin } from "../auth/clerk.js";

const DEFAULT_FROM_ADDRESS = "notifications@pavecasebook.org";
const DEFAULT_FROM_NAME = "PAVE Case Book";

function stripHeaderBreaks(val) {
  return String(val || "").replace(/[\r\n]+/g, " ").trim();
}

export function encodeMimeHeader(value) {
  const clean = stripHeaderBreaks(value);
  if (!clean) return "";
  // Encode non-ASCII headers using RFC 2047 UTF-8 Base64
  if (/[^\x20-\x7E]/.test(clean)) {
    const bytes = new TextEncoder().encode(clean);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return `=?UTF-8?B?${btoa(binary)}?=`;
  }
  return clean;
}

export function buildRawMimeEmail({
  from = DEFAULT_FROM_ADDRESS,
  fromName = DEFAULT_FROM_NAME,
  to,
  subject,
  bodyText,
  messageIdDomain = "pavecasebook.org",
}) {
  const cleanFrom = stripHeaderBreaks(from);
  const cleanTo = stripHeaderBreaks(to);
  const cleanFromName = stripHeaderBreaks(fromName);
  const fromHeader = cleanFromName
    ? `${encodeMimeHeader(cleanFromName).replace(/["\\]/g, "\\$&")} <${cleanFrom}>`
    : cleanFrom;

  const uniqueId = `${Date.now()}.${Math.random().toString(36).slice(2, 10)}@${messageIdDomain}`;
  const normalizedBody = String(bodyText || "").replace(/\r?\n/g, "\r\n");

  const headers = [
    `From: ${fromHeader}`,
    `To: ${cleanTo}`,
    `Subject: ${encodeMimeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${uniqueId}>`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: 8bit",
  ];

  return `${headers.join("\r\n")}\r\n\r\n${normalizedBody}\r\n`;
}

export async function getUserNotificationPrefs(db, clerkUserId, email = "") {
  const row = await db
    .prepare(
      `SELECT notify_new_submissions, updated_at
       FROM user_notification_prefs
       WHERE clerk_user_id = ?`
    )
    .bind(clerkUserId)
    .first();

  let lastDelivery = null;
  if (email) {
    const logRow = await db
      .prepare(
        `SELECT event_type, status, error_message, created_at
         FROM notification_log
         WHERE recipient_email = ? COLLATE NOCASE
         ORDER BY id DESC
         LIMIT 1`
      )
      .bind(email)
      .first();
    if (logRow) {
      lastDelivery = {
        eventType: logRow.event_type,
        status: logRow.status,
        errorMessage: logRow.error_message || null,
        createdAt: logRow.created_at,
      };
    }
  }

  return {
    notifyNewSubmissions: Boolean(row?.notify_new_submissions),
    updatedAt: row?.updated_at || null,
    lastDelivery,
  };
}

export async function setUserNotificationPrefs(db, clerkUserId, { notifyNewSubmissions }) {
  const flag = notifyNewSubmissions ? 1 : 0;
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO user_notification_prefs (clerk_user_id, notify_new_submissions, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(clerk_user_id) DO UPDATE SET
         notify_new_submissions = excluded.notify_new_submissions,
         updated_at = excluded.updated_at`
    )
    .bind(clerkUserId, flag, now)
    .run();
  return { notifyNewSubmissions: Boolean(flag), updatedAt: now };
}

export async function listNewSubmissionSubscribers(db) {
  const res = await db
    .prepare(
      `SELECT u.clerk_user_id, u.email, u.display_name
       FROM users u
       JOIN user_notification_prefs p ON p.clerk_user_id = u.clerk_user_id
       WHERE u.is_active = 1
         AND p.notify_new_submissions = 1
         AND u.email IS NOT NULL
         AND TRIM(u.email) != ''`
    )
    .all();
  return (res.results || []).map((r) => ({
    id: r.clerk_user_id,
    email: String(r.email).trim().toLowerCase(),
    displayName: r.display_name || r.email,
  }));
}

export async function logNotification(db, { eventType, caseId = null, recipientEmail, status, errorMessage = null }) {
  if (!db) return;
  try {
    await db
      .prepare(
        `INSERT INTO notification_log (event_type, case_id, recipient_email, status, error_message, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(
        String(eventType || "unknown"),
        caseId !== null && caseId !== undefined ? Number(caseId) : null,
        String(recipientEmail || "").trim().toLowerCase(),
        status,
        errorMessage ? String(errorMessage).slice(0, 1000) : null,
        new Date().toISOString()
      )
      .run();
  } catch (err) {
    console.warn("Failed to write notification_log:", err?.message || err);
  }
}

function getFromAddress(env) {
  return stripHeaderBreaks(env?.NOTIFICATION_FROM || DEFAULT_FROM_ADDRESS) || DEFAULT_FROM_ADDRESS;
}

function isNotificationsEnabled(env) {
  return String(env?.NOTIFICATIONS_ENABLED || "").toLowerCase() === "true";
}

export async function notifyNewSubmission({ db, env, sendRawEmail, caseSummary }) {
  if (!db || !sendRawEmail || !isNotificationsEnabled(env)) {
    return { sent: 0, failed: 0, skipped: true };
  }

  const subscribers = await listNewSubmissionSubscribers(db);
  if (subscribers.length === 0) {
    return { sent: 0, failed: 0, subscribers: 0 };
  }

  const from = getFromAddress(env);
  const adminOrigin = getAdminOrigin(env);
  const caseId = Number(caseSummary?.caseId);
  const title = stripHeaderBreaks(caseSummary?.projectTitle || `Case #${caseId}`);
  const isNomination = String(caseSummary?.submissionIntent || "").toLowerCase() === "nomination";
  const kindLabel = isNomination ? "Nomination" : "Case Submission";
  const workflowStatus = stripHeaderBreaks(caseSummary?.workflowStatus || (isNomination ? "Nomination" : "Submission"));
  const submitterName = stripHeaderBreaks(caseSummary?.submitterName || "") || "Not provided";
  const subjectMatter = String(caseSummary?.subjectMatter || "").trim();

  const subject = `[PAVE] New ${kindLabel}: ${title} (#${caseId})`;
  const lines = [
    `A new ${kindLabel.toLowerCase()} has been submitted to the PAVE Case Book.`,
    "",
    `Case ID: #${caseId}`,
    `Project Title: ${title}`,
    `Type: ${kindLabel}`,
    `Workflow Status: ${workflowStatus}`,
    `Submitted by: ${submitterName}`,
  ];
  if (subjectMatter) {
    lines.push(`Summary: ${subjectMatter.slice(0, 400)}`);
  }
  lines.push(
    "",
    `Open in Admin Editor: ${adminOrigin}/?id=${caseId}`,
    `Open Admin Workspace: ${adminOrigin}/kanban`,
    "",
    "---",
    "You are receiving this email because you opted in to new case submission alerts in the PAVE Admin Workspace."
  );
  const bodyText = lines.join("\n");

  const results = await Promise.allSettled(
    subscribers.map(async (sub) => {
      const rawMime = buildRawMimeEmail({ from, to: sub.email, subject, bodyText });
      await sendRawEmail(from, sub.email, rawMime);
      return sub.email;
    })
  );

  let sent = 0;
  let failed = 0;
  for (let i = 0; i < results.length; i++) {
    const sub = subscribers[i];
    const r = results[i];
    if (r.status === "fulfilled") {
      sent++;
      await logNotification(db, {
        eventType: "new_submission",
        caseId,
        recipientEmail: sub.email,
        status: "sent",
      });
    } else {
      failed++;
      await logNotification(db, {
        eventType: "new_submission",
        caseId,
        recipientEmail: sub.email,
        status: "failed",
        errorMessage: r.reason?.message || String(r.reason),
      });
    }
  }

  return { sent, failed, subscribers: subscribers.length };
}

export async function sendTestNotification({ db, env, sendRawEmail, user }) {
  if (!user?.email) {
    return { error: "No email address found for your account.", status: 400 };
  }
  if (!sendRawEmail) {
    return { error: "Email sending binding (SEND_EMAIL) is not configured on this environment.", status: 503 };
  }

  const from = getFromAddress(env);
  const adminOrigin = getAdminOrigin(env);
  const to = String(user.email).trim().toLowerCase();
  const subject = "[PAVE] Test email alert";
  const bodyText = [
    "This is a test notification from the PAVE Case Book Admin Workspace.",
    "",
    `Environment Admin URL: ${adminOrigin}/kanban`,
    `Sender: ${from}`,
    `Recipient: ${to}`,
    "",
    "If you received this message, Cloudflare Email Sending is working for your verified address.",
  ].join("\n");

  try {
    const rawMime = buildRawMimeEmail({ from, to, subject, bodyText });
    await sendRawEmail(from, to, rawMime);
    await logNotification(db, {
      eventType: "test",
      recipientEmail: to,
      status: "sent",
    });
    return { success: true, to, from };
  } catch (err) {
    const message = err?.message || String(err);
    await logNotification(db, {
      eventType: "test",
      recipientEmail: to,
      status: "failed",
      errorMessage: message,
    });
    return { error: message, status: 502 };
  }
}
