/**
 * The one place mail leaves the app.
 *
 * `MAIL_TRANSPORT` picks how: `log` (the default, and what tests and dev
 * machines get) prints the message instead of sending it, so nothing reaches a
 * real inbox by accident; `resend` sends through Resend's HTTPS API.
 *
 * HTTPS rather than SMTP on purpose: Hetzner Cloud blocks outbound 25/465 on
 * new projects, so an SMTP setup can work locally and fail silently on the
 * server. Plain `fetch` rather than an SDK, because the call is one POST.
 */

export type MailMessage = { to: string; subject: string; text: string; html: string };

const RESEND_URL = "https://api.resend.com/emails";

export async function sendMail(message: MailMessage): Promise<void> {
  const transport = process.env.MAIL_TRANSPORT?.trim() || "log";

  if (transport === "log") {
    console.info(
      `[mail] to=${message.to} subject=${JSON.stringify(message.subject)}\n${message.text}`,
    );
    return;
  }
  if (transport === "resend") return sendViaResend(message);

  throw new Error(`Unknown MAIL_TRANSPORT "${transport}".`);
}

async function sendViaResend(message: MailMessage): Promise<void> {
  const key = process.env.RESEND_API_KEY?.trim();
  const from = process.env.MAIL_FROM?.trim();
  if (!key || !from) {
    throw new Error("RESEND_API_KEY and MAIL_FROM must be set to send mail.");
  }

  const response = await fetch(RESEND_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [message.to],
      subject: message.subject,
      text: message.text,
      html: message.html,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    throw new Error(`Mail provider answered ${response.status}: ${await response.text()}`);
  }
}
