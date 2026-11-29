/**
 * Cloudflare Pages Function — POST /api/enquire
 * Self-contained: does not import from the Next.js app so it works independently of the static build.
 * Mirrors src/app/api/enquire/route.ts + src/lib/email.ts + src/lib/sheet.ts exactly.
 */

interface Env {
  RESEND_API_KEY?: string;
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
  LEADS_TO?: string;
  SITE_URL?: string;
  SHEET_WEBHOOK_URL?: string;
  SHEET_SECRET?: string;
}

interface Lead {
  name: string;
  email: string;
  phone: string;
  project?: string;
  interest?: string;
  message?: string;
  source?: string;
  updates?: boolean;
  receivedAt: string;
}

// ─── Anti-spam ────────────────────────────────────────────────────────────────

const MIN_FILL_MS = 3000;
const RATE = { max: 5, windowMs: 10 * 60 * 1000 };
const recent = new Map<string, number[]>();

function tooMany(ip: string): boolean {
  const now = Date.now();
  const hits = (recent.get(ip) ?? []).filter((t) => now - t < RATE.windowMs);
  hits.push(now);
  recent.set(ip, hits);
  if (recent.size > 5000) recent.clear();
  return hits.length > RATE.max;
}

function clip(v: unknown, max: number): string {
  return String(v ?? "").trim().slice(0, max);
}

// ─── Email templates ─────────────────────────────────────────────────────────

const C = { green: "#0A3B25", moss: "#2A6151", cream: "#FCF7F0", laurel: "#B2B7AA" };
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function layout(siteUrl: string, inner: string, preheader: string): string {
  return `<!doctype html><html><body style="margin:0;padding:0;background:${C.cream};">
<div style="display:none;max-height:0;overflow:hidden;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.cream};padding:32px 16px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;">
<tr><td style="padding:36px 36px 0;"><img src="${siteUrl}/images/email/rdk-logo.png" width="140" alt="RD.K Developments" style="display:block;border:0;"></td></tr>
<tr><td style="padding:28px 36px 36px;font-family:Montserrat,Arial,Helvetica,sans-serif;font-size:15px;line-height:1.7;color:${C.green};">${inner}</td></tr>
</table>
<p style="font-family:Arial,Helvetica,sans-serif;font-size:12px;color:${C.moss};margin:20px 0 0;">RD.K Developments · Building tomorrow's landmarks</p>
</td></tr></table></body></html>`;
}

const COPY = {
  autoReply: {
    subject: "Thank you for contacting RD.K Developments",
    paragraphs: [
      "Thank you for reaching out to RD.K Developments.",
      "We've received your inquiry. A member of our team will be in touch shortly to discuss your project in further detail.",
      "We look forward to connecting with you.",
    ],
    signOff: "RD.K Developments",
  },
  registerReply: {
    subject: "You're on the RD.K Developments list",
    paragraphs: [
      "Thank you for registering your interest with RD.K Developments.",
      "You're now on our list, so you'll be the first to hear about our new projects, launches and updates.",
      "Our newest development is Autovia: a landmark destination for car showrooms, service centres, retail and offices on Cairo's Ring Road.",
      "We look forward to sharing what's next with you.",
    ],
    signOff: "RD.K Developments",
  },
};

function replyContent(lead: Lead) {
  return lead.source?.startsWith("Register interest") ? COPY.registerReply : COPY.autoReply;
}

function buildAutoReply(lead: Lead, siteUrl: string): { html: string; text: string; subject: string } {
  const first = lead.name.trim().split(/\s+/)[0];
  const { paragraphs, signOff, subject } = replyContent(lead);
  const html = layout(
    siteUrl,
    `<p style="margin:0 0 16px;">Dear ${esc(first)},</p>` +
      paragraphs.map((p) => `<p style="margin:0 0 16px;">${esc(p)}</p>`).join("") +
      `<p style="margin:24px 0 0;">Kind regards,<br><strong>${esc(signOff)}</strong></p>`,
    paragraphs[0],
  );
  const text = [`Dear ${first},`, ...paragraphs, `Kind regards,\n${signOff}`].join("\n\n");
  return { html, text, subject };
}

function buildLeadAlert(lead: Lead, siteUrl: string): { html: string; text: string; subject: string } {
  const rows: [string, string | undefined][] = [
    ["Name", lead.name],
    ["Email", lead.email],
    ["Phone", lead.phone],
    ["Project", lead.project],
    ["Interested in", lead.interest],
    ["Message", lead.message],
    ["Wants news and offers", lead.updates === undefined ? undefined : lead.updates ? "Yes" : "No"],
    ["Form", lead.source],
    ["Received", new Date(lead.receivedAt).toLocaleString("en-GB", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short" }) + " (Cairo)"],
  ];
  const filled = rows.filter((r): r is [string, string] => Boolean(r[1]));
  const html = layout(
    siteUrl,
    `<p style="margin:0 0 20px;font-size:17px;"><strong>New lead: ${esc(lead.name)}</strong></p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;">` +
      filled
        .map(
          ([k, v]) =>
            `<tr><td style="padding:8px 12px 8px 0;border-top:1px solid ${C.laurel};color:${C.moss};white-space:nowrap;vertical-align:top;">${esc(k)}</td><td style="padding:8px 0;border-top:1px solid ${C.laurel};">${esc(v).replace(/\n/g, "<br>")}</td></tr>`,
        )
        .join("") +
      `</table><p style="margin:24px 0 0;font-size:13px;color:${C.moss};">Reply to this email to answer ${esc(lead.name.split(/\s+/)[0])} directly.</p>`,
    `${lead.name} · ${lead.phone}`,
  );
  const text = filled.map(([k, v]) => `${k}: ${v}`).join("\n");
  const subject = `New lead from the website: ${lead.name}${lead.source ? ` (${lead.source})` : ""}`;
  return { html, text, subject };
}

// ─── Send via Resend REST API ─────────────────────────────────────────────────

async function sendEmail(key: string, payload: { from: string; to: string | string[]; subject: string; html: string; text: string; replyTo?: string }): Promise<void> {
  const body: Record<string, unknown> = {
    from: payload.from,
    to: Array.isArray(payload.to) ? payload.to : [payload.to],
    subject: payload.subject,
    html: payload.html,
    text: payload.text,
  };
  if (payload.replyTo) body.reply_to = payload.replyTo;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.text().catch(() => res.status.toString());
    throw new Error(`Resend ${res.status}: ${err.slice(0, 200)}`);
  }
}

async function sendLeadEmails(lead: Lead, env: Env): Promise<void> {
  if (!env.RESEND_API_KEY) {
    console.warn("[email] RESEND_API_KEY not set; no emails sent");
    return;
  }
  const siteUrl = (env.SITE_URL || "https://rdk-website.pages.dev").replace(/\/$/, "");
  const from = env.EMAIL_FROM || "RD.K Developments <contact@rdkeg.com>";
  const replyTo = env.EMAIL_REPLY_TO || undefined;
  const team = (env.LEADS_TO || "").split(",").map((s) => s.trim()).filter(Boolean);

  const reply = buildAutoReply(lead, siteUrl);
  const jobs: Promise<void>[] = [
    sendEmail(env.RESEND_API_KEY, { from, to: lead.email, replyTo, ...reply }),
  ];
  if (team.length) {
    const alert = buildLeadAlert(lead, siteUrl);
    jobs.push(sendEmail(env.RESEND_API_KEY, { from, to: team, replyTo: lead.email, ...alert }));
  }

  const results = await Promise.allSettled(jobs);
  results.forEach((r, i) => {
    const which = i === 0 ? "auto-reply" : "lead alert";
    if (r.status === "rejected") console.error(`[email] ${which} failed`, r.reason);
    else console.log(`[email] ${which} sent`);
  });
}

async function saveLeadToSheet(lead: Lead, env: Env): Promise<void> {
  if (!env.SHEET_WEBHOOK_URL) {
    console.warn("[sheet] SHEET_WEBHOOK_URL not set; lead not saved");
    return;
  }
  try {
    const res = await fetch(env.SHEET_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ secret: env.SHEET_SECRET ?? "", lead }),
      redirect: "follow",
    });
    const text = await res.text();
    if (!res.ok || !text.includes('"ok":true')) console.error("[sheet] failed", res.status, text.slice(0, 200));
    else console.log("[sheet] lead saved");
  } catch (err) {
    console.error("[sheet] failed", err);
  }
}

// ─── Pages Function handler ───────────────────────────────────────────────────

export const onRequestPost: PagesFunction<Env> = async ({ request, env, waitUntil }) => {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Your enquiry didn't go through. Try again." }, { status: 400 });
  }

  const lead: Lead = {
    name: clip(body.name, 120),
    email: clip(body.email, 200),
    phone: clip(body.phone, 30),
    project: clip(body.project, 120) || undefined,
    interest: clip(body.interest, 120) || undefined,
    message: clip(body.message, 2000) || undefined,
    source: clip(body.source, 120) || undefined,
    updates: typeof body.updates === "boolean" ? body.updates : undefined,
    receivedAt: new Date().toISOString(),
  };

  if (!lead.name || !lead.email || !lead.phone) {
    return Response.json({ error: "Add your name, email and phone number to send your enquiry." }, { status: 400 });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email)) {
    return Response.json({ error: "That email address doesn't look right. Check it and try again." }, { status: 400 });
  }

  const elapsed = Number(body.elapsed);
  if (clip(body.website, 200) || !Number.isFinite(elapsed) || elapsed < MIN_FILL_MS) {
    console.warn("[enquiry] dropped as spam", { email: lead.email });
    return Response.json({ ok: true });
  }

  const ip =
    request.headers.get("cf-connecting-ip") ||
    (request.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() ||
    "unknown";
  if (tooMany(ip)) {
    return Response.json({ error: "You've sent a few enquiries already. Please wait a few minutes and try again." }, { status: 429 });
  }

  console.log("[enquiry]", { name: lead.name, email: lead.email, source: lead.source });
  waitUntil(Promise.all([sendLeadEmails(lead, env), saveLeadToSheet(lead, env)]));

  return Response.json({ ok: true });
};
