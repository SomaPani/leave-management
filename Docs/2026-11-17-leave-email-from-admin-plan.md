# Leave Email From the Deciding Admin — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When an admin approves or rejects a leave request, the member's email comes **from that admin's own address** (e.g. `Soma <soma.pani@stacx24.com>`), and the admin gets a **copy** in their own inbox. Whichever admin is logged in and decides is the one the email comes from and is copied to.

**Architecture:** Builds on branch `feature/leave-decision-email` (Docs/2026-11-13-leave-decision-email-plan.md, Tasks 1–4 done). The mailer learns three optional fields — `from`, `cc`, `replyTo`. `sendLeaveDecisionEmail` already re-reads the request; it now also reads the deciding admin's email and passes it to the message builder, which sets `from` = the admin, `cc` = the admin, `replyTo` = the admin. No change to who can decide, to the Approvals screen or to the API.

**Tech Stack:** Next.js 16, Prisma 7, Vitest, Resend HTTPS API.

**Spec:** the user's request of 2026-11-17 — "if I login as admin and approve a team member's leave, the mail should go [saying] Soma has approved … whoever logs in as admin and approves or rejects, the mail should [come from / go to] the admin mail."

## How it works, in simple terms

1. **Soma (admin) logs in and approves Sahil's leave.**
2. **The app saves the decision** (unchanged).
3. **The app writes the email:**

   > **From:** Soma &lt;soma.pani@stacx24.com&gt;
   > **To:** sahil@stacx24.com
   > **Cc:** soma.pani@stacx24.com
   > **Subject:** Your Earned Leave (EL) request was approved
   >
   > Hi Sahil Thakur,
   > Your Earned Leave (EL) for Dec 14 – Dec 15 (2 days) was approved. Approved by Soma.
   > View it here: https://leave-management.stacx24.com/requests?r=…

4. **Sahil gets it from Soma.** If he clicks Reply, it goes to Soma.
5. **Soma gets the same email as a copy**, so she has a record of what she decided.
6. **If Himani is the admin who logs in and rejects**, the email comes from `himani.garg@stacx24.com` and the copy goes to Himani.

**Why this works without anyone's password:** the email is sent through Resend, and the `stacx24.com` domain is already verified there (DNS has `resend._domainkey.stacx24.com` and the `send.stacx24.com` return-path records). A verified domain may send as any `@stacx24.com` address. It does **not** log into Soma's Gmail, and the email will not appear in Soma's Gmail "Sent" folder — that is what the Cc copy is for.

**Safety rule — only our own domain:** an admin whose email is not on an allowed domain (for example a Gmail address) cannot be used as the sender — Resend would refuse it and the email would be lost. For them the email is sent from the default `Stacx24 Leave <leave@send.stacx24.com>` with the display name "Soma via Stacx24 Leave", **Reply-To** and **Cc** still set to the admin. The allowed domains are a setting: `MAIL_SENDER_DOMAINS=stacx24.com`.

## Global Constraints

- Everything in Docs/2026-11-13-leave-decision-email-plan.md "Global Constraints" still holds: the decision always wins; one email per decision; nothing on withdraw; `MAIL_TRANSPORT=log` by default; HTML escaped.
- The admin is taken from the **saved row** (`decidedBy`), never from the form or the session at send time.
- A display name is put inside a From header, so it is cleaned: characters `" < > \ \r \n` removed, whitespace collapsed, wrapped in double quotes. An empty name falls back to the email address alone.
- `MAIL_SENDER_DOMAINS` is a comma-separated, case-insensitive list. Unset or empty → no admin address is ever used as From (always the fallback). The comparison is on the exact domain after `@` (`stacx24.com` does not allow `evilstacx24.com` or `x.stacx24.com`).
- No Cc when the admin's address is the same as the member's (case-insensitive), and no Cc / Reply-To / admin From when `decidedBy` is null (admin deleted) — then the email goes out exactly as it does today.
- Tests: `npm test`; `npx tsc --noEmit`; `npm run lint` all clean.

## Review Focus

- An admin on a non-allowed domain (Gmail) → fallback From, Reply-To + Cc to the admin; never a From that Resend will reject. Tested in Task 2.
- A display name with quotes or angle brackets (`Soma "SP" <Pani>`) → cleaned, still one valid address. Tested in Task 2.
- Upper-case admin email / domain (`Soma.Pani@Stacx24.COM`) → still allowed. Tested in Task 2.
- Deleted deciding admin (`decidedBy` null) → today's email, no Cc. Tested in Task 2.
- Resend refuses the sender anyway (domain unverified later) → logged, decision stands. Already covered by the existing "resolves and logs when the mailer fails" test.

---

### Task 1: The mailer sends `from`, `cc` and `replyTo`

**Files:**
- Modify: `lib/mailer.ts`
- Modify: `tests/mailer.test.ts`
- Modify: `.env.example`

**Interfaces:**
- Produces: `type MailMessage = { to: string; subject: string; text: string; html: string; from?: string; cc?: string[]; replyTo?: string }`. `sendMail` unchanged in signature.

- [ ] **Step 1: Failing tests** in `tests/mailer.test.ts`
  - `uses the message's own from over MAIL_FROM`: message with `from: "Soma <soma.pani@stacx24.com>"`, `cc: ["soma.pani@stacx24.com"]`, `replyTo: "soma.pani@stacx24.com"` → the posted JSON body equals `{ from: "Soma <soma.pani@stacx24.com>", to: [...], cc: ["soma.pani@stacx24.com"], reply_to: "soma.pani@stacx24.com", subject, text, html }`.
  - `omits cc and reply_to when not given`: the existing body assertion keeps passing with no `cc` / `reply_to` keys (use `toEqual`, so extra keys fail).
  - `needs MAIL_FROM only when the message has no from`: `MAIL_TRANSPORT=resend`, key set, `MAIL_FROM` unset, message with `from` → posts; without `from` → throws `/MAIL_FROM/`.
  - `log transport prints from and cc`: the logged string contains `from=` and `cc=` when set.
- [ ] **Step 2: Run, watch them fail** — `npx vitest run tests/mailer.test.ts`
- [ ] **Step 3: Implement** — `from = message.from ?? MAIL_FROM`; add `cc` and `reply_to` (Resend's field name) to the body only when present.
- [ ] **Step 4: `.env.example`** — add, under the mail block:
  ```
  # Admins on these domains are the From address of the leave decision email;
  # anyone else is sent from MAIL_FROM with Reply-To set to them.
  MAIL_SENDER_DOMAINS=stacx24.com
  ```
- [ ] **Step 5: Run, then commit** — `git commit -m "Let a mail message carry its own sender, copy and reply-to"`

---

### Task 2: The decision email comes from, and is copied to, the deciding admin

**Files:**
- Modify: `lib/leave-notifications.ts`
- Modify: `tests/leave-notifications.test.ts`
- Modify: `tests/leave-notifications.integration.test.ts`

**Interfaces:**
- Consumes: `MailMessage` (Task 1).
- Produces:
  - `senderFor(admin: { name: string; email: string }, allowedDomains: string[], fallbackFrom: string): { from: string; replyTo: string }` — pure.
  - `leaveDecisionMessage(record, to, appUrl, decider?: { name: string; email: string; from: string } | null): MailMessage` — when `decider` is given, sets `from = decider.from`, `replyTo = decider.email`, `cc = [decider.email]` (unless equal to `to`).
  - `sendLeaveDecisionEmail(requestId)` — selects `decidedBy: { select: { id, name, email } }`, reads `MAIL_SENDER_DOMAINS` and `MAIL_FROM`, builds `decider` via `senderFor`.

- [ ] **Step 1: Failing unit tests** in `tests/leave-notifications.test.ts`
  - `senderFor` — allowed: `({name:"Soma", email:"soma.pani@stacx24.com"}, ["stacx24.com"], "Stacx24 Leave <leave@send.stacx24.com>")` → `{ from: '"Soma" <soma.pani@stacx24.com>', replyTo: "soma.pani@stacx24.com" }`.
  - `senderFor` — case: `Soma.Pani@Stacx24.COM` with `["stacx24.com"]` → From uses that address.
  - `senderFor` — not allowed: `soma@gmail.com` → `{ from: '"Soma via Stacx24 Leave" <leave@send.stacx24.com>', replyTo: "soma@gmail.com" }` (address taken from inside `<>` of the fallback, or the whole fallback if it has none).
  - `senderFor` — look-alike domains: `a@evilstacx24.com` and `a@x.stacx24.com` → fallback.
  - `senderFor` — empty list → fallback.
  - `senderFor` — name `Soma "SP" <Pani>\r\n` → `"Soma SP Pani"`; empty name → from is the bare address.
  - `leaveDecisionMessage` with a decider → `from`, `replyTo`, `cc: ["soma.pani@stacx24.com"]` set; text still says "Approved by Soma".
  - `leaveDecisionMessage` with decider email equal to `to` → no `cc`.
  - `leaveDecisionMessage` with `decider` null → no `from` / `cc` / `replyTo` (today's message).
- [ ] **Step 2: Run, watch them fail** — `npx vitest run tests/leave-notifications.test.ts`
- [ ] **Step 3: Implement** `senderFor` and the `decider` parameter.
- [ ] **Step 4: Integration test** (`tests/leave-notifications.integration.test.ts`): set `MAIL_SENDER_DOMAINS=example.test` and `MAIL_FROM` with `vi.stubEnv`; the approved request's `sendMail` call has `from` containing the admin's address, `cc` = `[admin email]`, `replyTo` = admin email. With `MAIL_SENDER_DOMAINS` unset, `from` is the fallback and `cc` is still the admin.
- [ ] **Step 5: Implement the read** in `sendLeaveDecisionEmail`; run both test files.
- [ ] **Step 6: Full suite, tsc, lint; commit** — `git commit -m "Send the leave decision email from the deciding admin, with a copy to them"`

---

### Task 3: Turn on real sending (outside the code)

- [ ] In Resend, confirm `stacx24.com` shows **Verified** (DNS already has its records). Create an API key with **Sending access** only.
- [ ] On the server, in `/opt/leave-management/.env` (root-only), add:
  ```
  MAIL_TRANSPORT=resend
  MAIL_FROM="Stacx24 Leave <leave@send.stacx24.com>"
  MAIL_SENDER_DOMAINS=stacx24.com
  RESEND_API_KEY=<key>
  ```
  Never commit the key.
- [ ] `curl -sI https://api.resend.com` from the server answers (outbound 443 open).

### Task 4: Deploy and verify

- [ ] Push the branch, open a PR, merge to `main`.
- [ ] On the server: back up the DB, then `cd /opt/leave-management && git pull && npm ci && npm run build && pm2 restart leave-management --update-env`. No migration.
- [ ] Test with a member whose work email is a real mailbox you can read:
  - Log in as **Soma**, approve → member's inbox shows **From: Soma**; Soma's inbox has the **Cc** copy.
  - Log in as **Himani**, reject with a reason → From **Himani**, reason shown; Himani has the copy.
  - Reply to the member's email → it goes to the admin.
- [ ] `pm2 logs leave-management` shows no `[mail] … failed` lines. Check the member's copy did not land in spam (DMARC is `p=none`, so it is delivered either way; Gmail "via" labels are expected not to appear because DKIM signs for `stacx24.com`).

## Out of scope

- Putting the email in the admin's Gmail "Sent" folder (would need Gmail API access per admin). The Cc copy replaces it.
- Emailing the admin when a member **applies** for leave (a separate feature; can follow the same pattern).
- Comp-off decisions (Task 7 of the earlier plan).
