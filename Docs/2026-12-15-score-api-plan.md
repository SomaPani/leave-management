# Score API (Slack + Jira) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Date:** 2026-12-15
**Status:** Draft plan — open questions in §9 must be answered before Task 4 (the Slack reader) and Task 5 (the Jira client).

**Goal:** An API that computes each member's daily score **inside this app**, from two sources:

- **Slack** — the check-in post (from channel `C0B9FD2KB5L`, matched to the member by Slack id) and the Jira task id(s) the member names.
- **Jira** — the task must exist and be assigned to that member. The description, commit, comment and status then give the rest of the points.

The result is stored in the existing `ScoreDay` table and shown on the existing `/score` and `/scores` screens.

**Decision recorded:** Standup-Automation is **not** used. This supersedes rule 5 and the transport choice (§3.1) of
[`2026-09-09-score-real-data-design.md`](./2026-09-09-score-real-data-design.md) (which had Standup push finished scores to us). Everything else in that doc stays: `ScoreDay`, "Not Scored is never zero", weighted averages, the member read taking no user id, the admin read being organization-scoped.

**Architecture:** One pure module turns *facts* (what Slack and Jira said) into a `ScoreDay` row — no IO, fully unit-testable. Two thin clients (`lib/slack.ts` extended, `lib/jira.ts` new) fetch the facts. One service stitches them together per member per day and upserts. A cron-protected route triggers it; a session-guarded read feeds the two screens.

**Tech stack:** Next.js 16 route handlers, Prisma 7 + Postgres, `fetch` for Slack/Jira (no new dependencies), Vitest.

> `AGENTS.md`: this Next.js has breaking changes. Before writing the route handler or any page change, read the relevant guide in `node_modules/next/dist/docs/`.

---

## 1. What exists today

| Piece | State |
|-------|-------|
| `ScoreDay` model + migration `20260909104908_score_day` | Exists. Per-check nullable points, `status` SCORED / NOT_SCORED, `reason`, `pickedTasks`, `flags`, `@@unique([userId, date])`. |
| `lib/score-rules.ts` | Rubric weights for display only (Process 40, Delivery 60, Coordination +10). |
| `/score` (member), `/scores` (admin) | Show an **empty state** plus the formula (last commit). No data source. |
| `lib/slack.ts` | Posts attendance messages; `users.lookupByEmail`. **Cannot read channel history.** |
| Jira | **Nothing.** No client, no config. |
| `lib/rbac.ts` | **No score predicates.** |
| `lib/score-service.ts` | Does **not** exist (referenced in the schema comment, never written). |

## 2. Rules

1. **Not Scored is not zero.** A Slack or Jira failure, a missing roll-call, approved leave, a weekend or a holiday → `NOT_SCORED` with a `reason`. Only a genuine absence scores a real `0`. Never collapse the two.
2. **Deterministic.** Same facts in → same score out. The pure module has no clock, no network, no randomness.
3. **Explainable.** Every row records `pickedTasks`, `flags` and a `reason`, so any number can be traced to a Slack post or a Jira field.
4. **Identity.** Slack user id ↔ member via `users.lookupByEmail(User.email)` (already used by `slackMention`). `organizationId` is always copied from the stored `User`, never from a request.
5. **A task counts only if Jira confirms it.** The key must resolve in Jira *and* be assigned to the member. A key Jira cannot find is ignored, not an error.
6. **Total may exceed 100** (coordination bonus). No check constraint, no 100 ceiling.
7. **Corrections by re-run.** The route re-scores a trailing window (default 3 days) so late Jira updates correct the stored row. No manual edit, no override.
8. **Failures are contained.** One member's Jira failure marks only that member's day `NOT_SCORED` (`reason: "jira: 503"`); the run continues.

## 3. The rubric as code (per member per day)

Weights come from `lib/score-rules.ts` and are the single source — the pure module imports them rather than redeclaring numbers.

| Check | Pts | Scope | Source | Passes when |
|-------|-----|-------|--------|-------------|
| Check-in | 10 | day | Slack | Member has a post in `C0B9FD2KB5L` on the date, before cutoff |
| Task id | 5 | day | Slack | The member's message(s) contain ≥1 valid, Jira-confirmed key |
| Description | 10 | task | Jira | Description text ≥ `SCORE_MIN_DESCRIPTION_CHARS` (default 30) |
| Commit | 5 | task | Jira | Dev-panel link **or** a comment naming a commit (URL with `/commit/<sha>`, or a 7–40 char hex token) |
| Comment | 10 | task | Jira | Task assigned to the member **and** a comment by them, created that day, ≥ 20 chars, not a duplicate of their previous comment on it |
| Delivery | 60 | task | Jira | Done = 100% · In Review = 50% (100% if a commit id is present) · In Progress = 25% · else 0 |
| Coordination | +10 | day | Slack | **Open question §9.4** — not built in v1 unless answered |

Per-task checks are **averaged across the day's confirmed picked tasks** (so five tasks don't give 5× the points). A member who checked in but named no confirmed task gets check-in only, with flag `no_tasks`.

Band labels (`band`) reuse whatever `/score` already defines; if none, add them to `score-rules.ts` in Task 1.

## 4. File map

| File | Responsibility |
|------|----------------|
| `lib/score-rules.ts` (modify) | Add per-check point constants, thresholds, `bandFor(total)` |
| `lib/score-calc.ts` (new, pure) | `scoreDay(facts): ScoreResult` — the whole rubric |
| `lib/task-keys.ts` (new, pure) | `extractTaskKeys(text, prefixes)` — tolerant parser (`HIR-72`, `HIR - 72`, Jira URLs) |
| `lib/jira.ts` (new) | Thin Jira REST client: `fetchIssue(key)` → description, status, assignee, comments, dev info. Swallows nothing silently: returns a typed `{ ok:false, reason }` |
| `lib/slack.ts` (modify) | Add `readChannelDay(channel, date)` (`conversations.history`) and `slackIdForEmail` (exported from the existing lookup) |
| `lib/score-service.ts` (new) | `runScores(date, opts)`, `listOwnScoreDays(actor, y, m)`, `listOrgScoreDays(actor, y, m)` |
| `lib/rbac.ts` (modify) | `canListScores(actor)` (ADMIN/SUPERADMIN), `canRunScores` not needed (cron token) |
| `app/api/scores/run/route.ts` (new) | `POST`, bearer `SCORE_CRON_TOKEN`, scores a date + trailing window |
| `app/api/scores/route.ts` (new) | `GET`, session; admin → org-wide, member → self (no id param) |
| `app/(member)/score/page.tsx`, `app/(leave)/scores/page.tsx` (modify) | Replace empty state with real data, month via `?y=&m=` |
| `.env.example` (modify) | New config (§7) |
| `Docs/score-api.md` (new) | Cron setup, like `Docs/slack-attendance.md` |
| `tests/score-calc.test.ts`, `tests/task-keys.test.ts`, `tests/jira.test.ts`, `tests/score.integration.test.ts` (new) | See each task |

No schema migration is expected. Add one only if Task 4 shows we need to store Slack message ids as evidence (see §9.6).

---

## 5. Tasks

### Task 1 — Rules constants
- [ ] In `lib/score-rules.ts`, export per-check point constants (`CHECKIN_PTS=10`, `PICKED_PTS=5`, …), `MIN_DESCRIPTION_CHARS`, `MIN_COMMENT_CHARS`, delivery fractions (`DONE=1`, `IN_REVIEW=0.5`, `IN_PROGRESS=0.25`) and `bandFor(total)`.
- [ ] Derive the existing `SCORE_SECTIONS` display from these constants so the formula on screen cannot drift from the maths.
- [ ] Extend `tests/score-rules.test.ts`: base points still sum to 100; sections match constants.

### Task 2 — Task-key parser (pure, TDD)
- [ ] Write `tests/task-keys.test.ts` first: `HIR-72`, `HIR - 72`, `hir-72`, `BHA- 79`, Jira browse URLs, multiple keys, duplicates collapsed, unknown prefix dropped, non-keys like `ST-11` dropped when the prefix list excludes them.
- [ ] Implement `extractTaskKeys(text, allowedPrefixes)`. The prefix filter is load-bearing: stand-ups are prose, and anything shaped `ABC-123` would otherwise be sent to Jira.

### Task 3 — Pure scorer (TDD, the core)
- [ ] Define `ScoreFacts`: `{ attendance: "Present"|"Half Day"|"Absent"|"Leave"|"Weekend"|"Holiday"|"Unknown"; checkedIn: boolean; tasks: TaskFacts[]; slackError?: string }` where `TaskFacts = { key, description: string|null, status, assigneeIsMember, commentsToday: string[], previousComment: string|null, hasCommit: boolean }`, and a `jiraError?: string`.
- [ ] Tests (write first, one per rule): absent → real 0; leave/weekend/holiday → NOT_SCORED; slack or jira error → NOT_SCORED with reason; no check-in but tasks → process checks scored, check-in 0; short description fails; sub-task inherits parent description (**§9.5**); duplicate comment fails; comment on someone else's task fails; In Review with/without commit; per-task averaging across 1 and 3 tasks; Half Day flagged; total can exceed 100; same inputs twice → identical output.
- [ ] Implement `scoreDay(facts)` returning the `ScoreDay` column values + `pickedTasks` + `flags` + `reason`.

### Task 4 — Slack reader  *(blocked on §9.1–9.3)*
- [ ] Extend `lib/slack.ts` with `readChannelDay(channelId, date, tz)` using `conversations.history` (`oldest`/`latest` for the local day, paginated). Needs bot scopes `channels:history` / `groups:history` and the bot invited to the channel.
- [ ] Return `{ ok:true, messages:[{ userId, text, ts, files? }] }` or `{ ok:false, reason }`.
- [ ] Export `slackIdForEmail(email)`, reusing the existing cache.
- [ ] Unit-test with a mocked `fetch`: pagination, rate-limit (`429`, `Retry-After`), `not_in_channel`, `missing_scope` all map to `{ ok:false }`.

### Task 5 — Jira client  *(blocked on §9.7)*
- [ ] `lib/jira.ts`: `fetchIssue(key)` via `GET /rest/api/3/issue/{key}?fields=summary,description,status,assignee,parent,comment` with Basic auth (`JIRA_EMAIL:JIRA_API_TOKEN`). Convert the ADF description to plain text. Optionally call the dev-status endpoint for the commit panel.
- [ ] Map failures to typed reasons: 404 → `not_found` (task ignored), 401/403 → `auth`, 5xx/timeout → `unavailable` (whole day `NOT_SCORED`, `jira: 503`).
- [ ] 10 s timeout, bounded concurrency (e.g. 5), per-run cache so a key named by two people is fetched once.
- [ ] `tests/jira.test.ts` with mocked `fetch`: ADF → text, sub-task parent lookup, each error mapping.

### Task 6 — Service + RBAC
- [ ] `canListScores(actor)` in `lib/rbac.ts` with a test in `tests/rbac.test.ts` (ADMIN same org, SUPERADMIN read-only, MEMBER denied the org-wide read).
- [ ] `lib/score-service.ts`:
  - `runScores({ date, windowDays })` — for each ACTIVE member of each org: skip weekends/holidays/approved leave using the existing day-status logic (`lib/day-status.ts`), build `ScoreFacts` from Slack + Jira, call `scoreDay`, upsert on `[userId, date]`, set `computedAt` from the run, copy `organizationId` from the stored user.
  - `listOwnScoreDays(actor, year, month)` — **no id parameter**.
  - `listOrgScoreDays(actor, year, month)` — scoped by `visibleOrgId`.
- [ ] `tests/score.integration.test.ts` (database, Slack/Jira mocked): cross-org isolation, re-run updates in place (no duplicate row), one member's Jira failure doesn't stop others, member cannot read a colleague, NOT_SCORED rows have null points.

### Task 7 — Routes
- [ ] `POST /api/scores/run`: same bearer-token pattern as `app/api/attendance/not-marked-reminder/route.ts` (`SCORE_CRON_TOKEN`, `timingSafeEqual`). Optional JSON body `{ date?, windowDays? }`; 503 if Slack or Jira isn't configured. Returns per-member outcome counts (scored / not-scored / error).
- [ ] `GET /api/scores?y=&m=`: session-guarded, errors via `lib/api.ts`.
- [ ] Add `/scores` and `/score` to nothing new in `proxy.ts` (already listed); confirm both pages still call their own guard.

### Task 8 — Screens
- [ ] `/score` and `/scores`: replace the empty state with the monthly view (`?y=&m=` like `/calendar`): weighted average, band, per-day rows, and the evidence (picked tasks, flags, reason). Show `—` for a null average, never `0`.
- [ ] Keep the empty state for a month with no rows. Reuse `Card`, `Meter`, `MonoLabel`; make the meter accessible (`role="progressbar"`).

### Task 9 — Config and docs
- [ ] `.env.example` entries (§7). `Docs/score-api.md`: Slack scopes needed, how to create the Jira API token, the cron line, how to run for one past date.
- [ ] Update `README.md`'s stale "no longer runs" section only for the score routes this adds.

### Task 10 — Verify
- [ ] `npm test` (unit + integration), `npm run lint`, `npm run build`.
- [ ] Dry run against real Slack/Jira for one day with a **log-only mode** (`?dryRun=1` returns the computed rows without writing) and compare a few members by hand before turning the cron on.

---

## 6. Risks

| Risk | Mitigation |
|------|------------|
| A Slack/Jira outage silently looks like a bad score | Rule 1/8: `NOT_SCORED` + `reason`, never 0 |
| Prose like `ST-11` sent to Jira as a task | Prefix allow-list in the parser |
| Trivial satisfaction (`"fix"` description, `"working on it"` comments) | Length floors, duplicate-comment check |
| Anyone comments on a colleague's ticket for points | Assignee gate |
| Jira rate limits on a big org | Per-run cache + bounded concurrency |
| Bot not in the channel / missing scopes | Clear `{ ok:false, reason }`, surfaced in the run result |
| Two rubric copies drifting | Weights live only in `lib/score-rules.ts` |
| Slack ids unresolvable for some members | Reported in the run result; their day is `NOT_SCORED` (`reason: "no slack account"`) |

## 7. New configuration

```
# Score API (Docs/score-api.md)
SCORE_CRON_TOKEN=            # bearer for POST /api/scores/run
SCORE_CHECKIN_CHANNEL=C0B9FD2KB5L
SCORE_PROJECT_PREFIXES=      # e.g. HIR,BHA,SP ; Jira project keys allowed in stand-ups
SCORE_CUTOFF_HOUR=18
SCORE_WINDOW_DAYS=3
SCORE_MIN_DESCRIPTION_CHARS=30
SCORE_MIN_COMMENT_CHARS=20
JIRA_BASE_URL=               # https://<site>.atlassian.net
JIRA_EMAIL=
JIRA_API_TOKEN=
```

## 8. Out of scope (v1)

- Manual score edits or an appeals flow.
- Scoring anyone without a Slack account or `User` row.
- Realtime/webhook scoring (cron only).
- Quarter/year views (month only, like `/calendar`).
- The coordination bonus, unless §9.4 is answered.

## 9. Open questions (need your answers)

1. **Message shape.** What does a post in `C0B9FD2KB5L` look like — is the check-in and the task id in the **same message**, or separate posts/channels? (Image #2 did not reach me; a pasted example is enough.)
2. **Task id format.** Typed (`HIR-72`) or a Jira link? Which project prefixes exist?
3. **Member match.** By Slack id looked up from `User.email` (assumed), or do you want a stored `slackUserId` on `User`?
4. **Coordination bonus (+10).** Needed in v1? If so, which paired channel and who is paired?
5. **Sub-tasks.** Should a sub-task without a description inherit its parent's?
6. **Evidence.** Is `pickedTasks` + `flags` enough, or must each score link to the Slack message permalink (needs a column + migration)?
7. **Jira access.** Which Jira site, and can you create an API token for a read-only service user? Is any GitHub integration connected (dev-panel), or should commits be detected from comments only?
8. **Schedule.** When should the cron run (e.g. 18:30 weekdays) and what timezone is the "day" in?
