# Leave Decision Email — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When an admin approves or rejects a leave request, the member who filed it gets an email at their work address saying so — with the leave type, the dates, who decided, and the reason when it was rejected.

**Architecture:** One new module, `lib/mailer.ts`, sends mail through a provider's HTTPS API with plain `fetch` (no SDK). A second, `lib/leave-notifications.ts`, builds the message from the decided request and hands it to the mailer. Both entry points that decide a request — the Approvals Server Action and `PATCH /api/leave-requests/[id]` — schedule that send with Next's `after()` once `decideLeaveRequest` has returned. The decision itself is unchanged: an email that fails to send is logged and never undoes or blocks an approval.

**Tech Stack:** Next.js 16 (App Router, Server Actions, `after` from `next/server`), Prisma 7 + Postgres, Vitest, TypeScript.

## How it works, in simple terms

1. **The member applies for leave.** Sahil applies for Earned Leave on 14–15 Dec. The request is saved as **Pending**.
2. **The admin opens Approvals and clicks Approve or Reject.** A rejection must include a reason, for example "Project deadline that week".
3. **The app saves the decision first.** The request becomes **Approved** or **Rejected** in the database, exactly as it does today.
4. **Only after it is saved, the app prepares an email.** It looks up the member's work email (for example `sahil@stacx24.com`) and writes the message:

   > **Subject:** Your Earned Leave (EL) request was approved
   >
   > Hi Sahil Thakur,
   > Your Earned Leave (EL) for Dec 14 – Dec 15 (2 days) was approved by Stacx24.
   > View it here: https://leave-management.stacx24.com/requests

   When it was rejected, the email also carries the reason: **Reason: Project deadline that week**.
5. **The app hands the email to the email service** (Resend or SendGrid), which delivers it to the member's inbox.
6. **The admin does not wait.** The Approvals screen updates at once; the email goes out in the background a moment later.

```
Member applies ──► Request saved as PENDING
                          │
Admin clicks Approve / Reject
                          │
                          ▼
              Decision saved in database
              (APPROVED or REJECTED)
                          │
                          ▼
        App finds the member's work email
                          │
                          ▼
        App writes the email (type, dates,
        who decided, reason if rejected)
                          │
                          ▼
        Email service (Resend / SendGrid)
                          │
                          ▼
                Member's inbox
```

**Safety rules**

- **No email if nothing changed.** If the admin forgets the rejection reason, or the request was already decided, the decision fails and no email is sent.
- **The decision always counts.** If the email service is down, the leave is still approved or rejected; the failure is written to the server log.
- **One decision, one email.** A request cannot be decided twice, so the member never gets duplicates.
- **No email when the member withdraws** — they did it themselves.

**Needed before building:** which email service the company uses (Resend or SendGrid — the domain has records for both), and an API key from it. The key goes only into the server's `.env`, never into the code.

## What the code does today

| Concern | Where | Notes |
| --- | --- | --- |
| Deciding a request | `lib/leave-review-service.ts` — `decideLeaveRequest(actor, id, input)` (:197) | Runs in a `prisma.$transaction`; refuses a rejection with no reason (400), another org (404), a non-admin (403) and an already-decided request (409). Returns a `ReviewRequestRecord`. |
| Approvals screen | `lib/leave-actions.ts` — `reviewLeaveRequestAction` (:61) | Calls `decideLeaveRequest`, then `revalidatePath` + `redirect` back to `/approvals`. |
| API | `app/api/leave-requests/[id]/route.ts` — `PATCH` | Same service call; `intent: "withdraw"` goes to `withdrawOwnLeaveRequest` instead. |
| What the record carries | `REVIEW_FIELDS` (`lib/leave-review-service.ts` :72) | Policy name + unit, dates, `startTime`/`endTime`, `cost`, `decisionNote`, `applicant {id, name}`, `decidedBy {id, name}`. **Not** the applicant's email. |
| Formatting | `formatWhen` (`lib/leave.ts` :178), `formatRange` (`lib/date.ts` :127) | Already render "Nov 6 – Nov 8" and "Oct 30 · 10:00 AM – 12:00 PM" for short leave. |
| Email | — | **Nothing exists.** No mail library in `package.json`, no mail settings in `.env.example`. |
| Comp-off decisions | `lib/comp-off-service.ts` — `decideCompOffClaim` (:354) | Same shape as leave; out of scope here, see Task 7. |

## Decisions to confirm before starting

1. **Email provider.** The `stacx24.com` zone in Route 53 already has records for two senders: `send.stacx24.com` (MX `feedback-smtp.us-east-1.amazonses.com` + SPF `include:amazonses.com`, the pattern Resend uses) and SendGrid branding CNAMEs (`em8281`, `url5234`). This plan is written for **Resend** because its API is one `POST`; switching to SendGrid changes only the body of `sendViaProvider` in Task 1. Confirm which account the team owns and can create an API key in.
2. **From address.** Proposed: `Stacx24 Leave <leave@send.stacx24.com>` — the subdomain that is already verified for sending. `MAIL_FROM` makes it a setting, not code.
3. **Send over HTTPS, not SMTP.** Hetzner Cloud blocks outbound ports 25 and 465 on new projects, so an SMTP setup could work locally and silently fail on the server. An HTTPS API on 443 avoids the question.
4. **Recipient.** The member's work email (`User.email`) only. Their "other email" is not copied.

## Global Constraints

- **The decision always wins.** Mail is sent after `decideLeaveRequest` has committed and returned. A mail failure is caught, logged with the request id, and swallowed. It never changes the HTTP status, the redirect, or the row.
- **One email per decision.** A decision is terminal (409 on a second attempt), so scheduling the send only after a successful return gives exactly one email. Nothing is sent on 400/403/404/409.
- **Withdrawals send nothing.** The member did it themselves.
- **No mail leaves a test run or a dev machine by accident.** `MAIL_TRANSPORT` defaults to `log`, which prints the message instead of sending it. Only `MAIL_TRANSPORT=resend` with `RESEND_API_KEY` set sends real mail.
- **Everything interpolated into HTML is escaped** — the decision note and the leave reason are free text typed by people.
- **The service stays framework-free.** `after()` only works inside a request, so it is called in the two callers, not inside `decideLeaveRequest`. The existing service tests keep calling it directly.
- Tests: `npm test` (vitest, `fileParallelism: false`). Unit tests are `tests/<n>.test.ts`; database tests are `tests/<n>.integration.test.ts` and mock `@/lib/auth` via `vi.hoisted`, as `tests/team-actions.test.ts` does.
- Lint and types must be clean: `npm run lint` and `npx tsc --noEmit`.

---

### Task 1: `lib/mailer.ts` — one function that sends a message

**Files:**
- Create: `lib/mailer.ts`
- Create: `tests/mailer.test.ts`
- Modify: `.env.example`

**Interfaces:**
- Produces: `type MailMessage = { to: string; subject: string; text: string; html: string }` and `sendMail(message: MailMessage): Promise<void>`.

- [ ] **Step 1: Write the failing tests** — `tests/mailer.test.ts`
  - With `MAIL_TRANSPORT` unset, `sendMail` calls `console.info` with the recipient and subject and never calls `fetch`.
  - With `MAIL_TRANSPORT=resend`, `RESEND_API_KEY=test` and `MAIL_FROM` set, it `POST`s once to `https://api.resend.com/emails` with `Authorization: Bearer test` and a JSON body of `{ from, to: [to], subject, text, html }` (stub `global.fetch` with `vi.fn`).
  - A non-2xx response throws an `Error` whose message includes the status.
  - `MAIL_TRANSPORT=resend` without `RESEND_API_KEY` or `MAIL_FROM` throws before calling `fetch`.

- [ ] **Step 2: Run them and watch them fail** — `npx vitest run tests/mailer.test.ts`

- [ ] **Step 3: Implement**

```ts
export type MailMessage = { to: string; subject: string; text: string; html: string };

export async function sendMail(message: MailMessage): Promise<void> {
  const transport = process.env.MAIL_TRANSPORT ?? "log";
  if (transport === "log") {
    console.info(`[mail] to=${message.to} subject=${JSON.stringify(message.subject)}\n${message.text}`);
    return;
  }
  if (transport === "resend") return sendViaProvider(message);
  throw new Error(`Unknown MAIL_TRANSPORT "${transport}".`);
}

async function sendViaProvider(message: MailMessage): Promise<void> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!key || !from) throw new Error("RESEND_API_KEY and MAIL_FROM must be set to send mail.");

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [message.to], subject: message.subject, text: message.text, html: message.html }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Mail provider answered ${response.status}: ${await response.text()}`);
  }
}
```

- [ ] **Step 4: Add the settings to `.env.example`**

```
# Leave-decision email. "log" prints the message instead of sending it (the
# default, and what tests use). "resend" sends through the Resend API.
MAIL_TRANSPORT=log
MAIL_FROM="Stacx24 Leave <leave@send.stacx24.com>"
RESEND_API_KEY=
```

- [ ] **Step 5: Run the tests, then commit** — `git commit -m "Add a mailer that logs by default and sends through Resend"`

---

### Task 2: `lib/leave-notifications.ts` — the message itself

**Files:**
- Create: `lib/leave-notifications.ts`
- Create: `tests/leave-notifications.test.ts`

**Interfaces:**
- Consumes: `ReviewRequestRecord` (from `lib/leave-review-service.ts`), `formatWhen` (`lib/leave.ts`), `sendMail` (Task 1).
- Produces: `leaveDecisionMessage(record, to, appUrl): MailMessage` (pure) and `sendLeaveDecisionEmail(requestId): Promise<void>` (reads, builds, sends, never throws).

- [ ] **Step 1: Write the failing unit tests for `leaveDecisionMessage`**
  - Approved: subject `Your Earned Leave (EL) request was approved`; text names the member ("Hi Sahil Thakur"), the dates as `formatWhen` renders them, the day count ("2 days"), and "Approved by Stacx24".
  - Rejected: subject `…was rejected`; text includes `Reason: <decisionNote>`.
  - Short leave (`unit: "USES"`, times set): shows "Oct 30 · 10:00 AM – 12:00 PM" and "1 use", not days.
  - Link: `${appUrl}/requests?r=<id>` appears in both text and HTML.
  - Escaping: a note of `<script>alert(1)</script>` appears escaped in `html` and verbatim in `text`.

- [ ] **Step 2: Run them and watch them fail** — `npx vitest run tests/leave-notifications.test.ts`

- [ ] **Step 3: Implement `leaveDecisionMessage`** as a pure function over the record — subject, a short plain-text body, and a minimal HTML version of the same lines with every interpolated value passed through a local `escapeHtml`.

- [ ] **Step 4: Implement `sendLeaveDecisionEmail(requestId)`**
  - Read the request fresh: `prisma.leaveRequest.findUnique({ where: { id }, select: { ...REVIEW_FIELDS, user: { select: { id, name, email } } } })`. Reading it again — rather than passing the record through — means the email can never describe a state that did not commit.
  - Return quietly if the row is gone or its status is `PENDING`/`WITHDRAWN`.
  - `appUrl` = `process.env.AUTH_URL` (already set on the server to `https://leave-management.stacx24.com`), falling back to `http://localhost:3000`.
  - Wrap the whole body in `try/catch`; on error `console.error("[mail] leave decision email failed", { requestId, error })` and return.

- [ ] **Step 5: Add an integration test** (`tests/leave-notifications.integration.test.ts`): create an org, a member with an email, an approved request; mock `@/lib/mailer`; call `sendLeaveDecisionEmail(id)`; assert `sendMail` got `to` = the member's email. Second case: `sendMail` rejects → the function still resolves.

- [ ] **Step 6: Run, then commit** — `git commit -m "Build and send the leave decision email"`

---

### Task 3: Send it from the Approvals screen

**Files:**
- Modify: `lib/leave-actions.ts` (`reviewLeaveRequestAction`, :61)
- Modify: `tests/leave-actions.test.ts`

- [ ] **Step 1: Write the failing tests** in `tests/leave-actions.test.ts`
  - Mock `next/server` so `after(fn)` runs `fn` immediately, and mock `@/lib/leave-notifications`.
  - Approving a pending request calls `sendLeaveDecisionEmail` once with its id.
  - Rejecting with a reason calls it once.
  - Rejecting **without** a reason (400), deciding another org's request (404) and deciding an already-decided one (409) call it **zero** times.

- [ ] **Step 2: Implement** — schedule only after the decision returns, inside the `try`:

```ts
const decided = await decideLeaveRequest(actor, requestId, leaveDecisionFrom(body));
after(() => sendLeaveDecisionEmail(decided.id));
```

`after` still runs when the action then calls `redirect` (Next docs, `after.md`: "executed even if the response didn't complete successfully… when `redirect` is called"), and the admin's redirect does not wait for the provider.

- [ ] **Step 3: Run, then commit** — `git commit -m "Email the member when a leave request is decided on Approvals"`

---

### Task 4: Send it from the API

**Files:**
- Modify: `app/api/leave-requests/[id]/route.ts`
- Modify: the API integration test that covers `PATCH /api/leave-requests/[id]` (`tests/leave.integration.test.ts` or `tests/api.integration.test.ts` — whichever holds the decide cases)

- [ ] **Step 1: Failing test** — a successful `PATCH` with `{ status: "APPROVED" }` triggers one send; `intent: "withdraw"` and every error response trigger none.
- [ ] **Step 2: Implement** — same two lines as Task 3 around the `decideLeaveRequest` branch only.
- [ ] **Step 3: Run, then commit** — `git commit -m "Email the member when a leave request is decided through the API"`

---

### Task 5: Set up sending for stacx24.com

Done once, outside the code.

- [ ] In the provider dashboard, confirm `send.stacx24.com` is a verified sending domain. If not, add it and create the DKIM/SPF records it asks for in **Route 53 → Hosted zones → stacx24.com**.
- [ ] Create an API key with send-only permission.
- [ ] On the server, add to `/opt/leave-management/.env` (root-only file): `MAIL_TRANSPORT=resend`, `MAIL_FROM=…`, `RESEND_API_KEY=…`. Never commit the key.
- [ ] Confirm the server can reach the API: `curl -sI https://api.resend.com` from the server returns a response (port 443 outbound is open).

---

### Task 6: Deploy and verify end to end

- [ ] `npm test`, `npm run lint`, `npx tsc --noEmit` all clean locally.
- [ ] Locally with `MAIL_TRANSPORT=log`: approve and reject a request on `/approvals`; the dev server log shows one `[mail]` block each, with the right recipient and text.
- [ ] Merge to `main`, then on the server: `git pull && npm ci && npm run build && pm2 restart leave-management --update-env`. No migration in this change.
- [ ] On the live site, with a test member whose work email is a mailbox you can read: apply → approve → email arrives; apply → reject with a reason → email arrives with the reason.
- [ ] `pm2 logs leave-management` shows no `[mail] … failed` lines.

---

### Task 7 (optional, later): Comp-off decisions

`decideCompOffClaim` (`lib/comp-off-service.ts` :354) is called from `reviewCompOffClaimAction` and its API route the same way. Repeat Tasks 2–4 with a `compOffDecisionMessage` ("Your comp-off claim for Sat, Nov 14 was approved"), reusing `sendMail` unchanged.

## Out of scope

- Retries and a sent-mail log. If a send fails it is logged once and not retried. If delivery has to be guaranteed, the next step is an outbox table (`LeaveNotification` with `sentAt`) drained by a job.
- Emailing the admin when a member applies.
- Letting members turn these emails off.
