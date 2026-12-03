import { LeaveRequestStatus } from "@/generated/prisma/enums";
import { formatWhen } from "@/lib/leave";
import type { ReviewRequestRecord } from "@/lib/leave-review-service";
import { REQUEST_FIELDS, toRecord } from "@/lib/leave-service";
import { type MailMessage, sendMail } from "@/lib/mailer";
import { prisma } from "@/lib/prisma";

/**
 * The email a member gets when an admin approves or rejects their leave.
 *
 * Called by the two places that decide a request — the Approvals Server Action
 * and `PATCH /api/leave-requests/[id]` — through Next's `after()`, so it runs
 * only once the decision has committed, and the admin never waits on it.
 */

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function amount(record: ReviewRequestRecord): string {
  const noun = record.policy.unit === "USES" ? "use" : "day";
  return `${record.cost} ${noun}${record.cost === 1 ? "" : "s"}`;
}

/** Subject, plain text and HTML for one decided request. Pure. */
export function leaveDecisionMessage(
  record: ReviewRequestRecord,
  to: string,
  appUrl: string,
): MailMessage {
  const verb = record.status === LeaveRequestStatus.REJECTED ? "rejected" : "approved";
  const Verb = verb === "rejected" ? "Rejected" : "Approved";
  const when = formatWhen(record.startDate, record.endDate, record.startTime, record.endTime);
  const link = `${appUrl.replace(/\/+$/, "")}/requests?r=${encodeURIComponent(record.id)}`;
  const by = record.decidedBy ? ` ${Verb} by ${record.decidedBy.name}.` : "";
  const note = verb === "rejected" && record.decisionNote ? record.decisionNote : null;

  const summary = `Your ${record.policy.name} for ${when} (${amount(record)}) was ${verb}.`;

  const text = [
    `Hi ${record.applicant.name},`,
    "",
    summary + by,
    ...(note ? ["", `Reason: ${note}`] : []),
    "",
    `View it here: ${link}`,
  ].join("\n");

  const e = escapeHtml;
  const html = [
    `<p>Hi ${e(record.applicant.name)},</p>`,
    `<p>${e(summary)}${by ? ` <strong>${e(by.trim())}</strong>` : ""}</p>`,
    note ? `<p><strong>Reason:</strong> ${e(note)}</p>` : "",
    `<p><a href="${e(link)}">View it here</a>: ${e(link)}</p>`,
  ]
    .filter(Boolean)
    .join("\n");

  return { to, subject: `Your ${record.policy.name} request was ${verb}`, text, html };
}

/**
 * Read the request fresh, build its email and send it. Never throws.
 *
 * Re-reading rather than being handed the record means the email can only
 * ever describe a decision that committed. A request that is gone, pending or
 * withdrawn sends nothing. Any failure is logged with the request id and
 * swallowed: an email must never undo or block a decision.
 */
export async function sendLeaveDecisionEmail(requestId: string): Promise<void> {
  try {
    const row = await prisma.leaveRequest.findUnique({
      where: { id: requestId },
      select: {
        ...REQUEST_FIELDS,
        user: { select: { id: true, name: true, email: true } },
        decidedBy: { select: { id: true, name: true } },
      },
    });
    if (
      !row ||
      (row.status !== LeaveRequestStatus.APPROVED && row.status !== LeaveRequestStatus.REJECTED)
    ) {
      return;
    }

    const record: ReviewRequestRecord = {
      ...toRecord(row),
      applicant: { id: row.user.id, name: row.user.name },
      decidedBy: row.decidedBy,
    };
    const appUrl = process.env.AUTH_URL?.trim() || "http://localhost:3000";

    await sendMail(leaveDecisionMessage(record, row.user.email, appUrl));
  } catch (error) {
    console.error("[mail] leave decision email failed", { requestId, error });
  }
}
