# Score API — End-to-End Flow

Companion to [`2026-12-15-score-api-plan.md`](./2026-12-15-score-api-plan.md). The plan says *what to build*; this says *how it behaves at runtime*. Where the plan has an open question (§9 there), the flow below states the assumption it uses.

---

## 1. The big picture

```
 Slack (C0B9FD2KB5L)          Jira                    Leave-management app
 ───────────────────        ──────────             ───────────────────────────────
 member posts:              task HIR-72             Cron ──► POST /api/scores/run
  "check-in HIR-72"         • status                          │
                            • description                     ▼
                            • assignee                 lib/score-service.ts
                            • comments                  (for each member, each day)
                            • commit link                     │
        ▲                        ▲                   ┌────────┴────────┐
        │ conversations.history  │ REST /issue     │                 │
        └──────── lib/slack.ts ──┴── lib/jira.ts ◄─┘                 ▼
                                                          lib/score-calc.ts (pure)
                                                          facts ──► points + flags
                                                                     │
                                                                     ▼
                                                          ScoreDay row (upsert)
                                                                     │
                       ┌─────────────────────────────────────────────┤
                       ▼                                             ▼
              GET /api/scores                                 /score  (member: self only)
                                                              /scores (admin: whole org)
```

## 2. Step by step — one member, one day

Example: **Asha** (member of Stacx org), scoring date **Tue 15 Dec**.

### Step 1 — Cron fires
At the configured time (e.g. 18:30 on weekdays) the server cron calls:

```
POST /api/scores/run
Authorization: Bearer <SCORE_CRON_TOKEN>
{ "date": "2026-12-15", "windowDays": 3 }      # body optional; defaults to today + trailing 3 days
```

- Wrong or missing token → `401`.
- Slack or Jira not configured → `503`.
- The route scores each date in the window, oldest first, then returns a summary.

### Step 2 — Decide who is scored today
For every ACTIVE member of every organization, the service asks the existing day-status logic (`lib/day-status.ts`) what Tuesday 15 Dec *is* for Asha:

| Day is… | Result | Stored |
|---------|--------|--------|
| Weekend or holiday | skip | `NOT_SCORED`, `reason: "weekend"` / `"holiday"` |
| Approved leave | skip | `NOT_SCORED`, `reason: "leave"` |
| Marked **Absent** by the admin | no further checks | `SCORED`, **real 0** |
| Working day (Present / Half Day / WFH) | continue to Step 3 | — |

> Attendance comes from this app's own `Attendance` + approved leave rows, not from a Slack roll-call. (Assumption — plan §9.1.)

### Step 3 — Read Slack once for the day
`lib/slack.ts` calls `conversations.history` for `C0B9FD2KB5L` over the local day, paginated, **once per run** (not once per member). The messages are grouped by Slack user id.

Asha's Slack id is resolved from her login email via `users.lookupByEmail` (already cached in `lib/slack.ts`).

| Slack outcome | What happens |
|---------------|--------------|
| Messages read | continue |
| `not_in_channel`, `missing_scope`, `429`, network error | every member's day → `NOT_SCORED`, `reason: "slack: <error>"` |
| Asha has no Slack account | her day → `NOT_SCORED`, `reason: "no slack account"` |

From Asha's posts the service derives two Slack facts:

- **`checkedIn`** — she posted at least once before the cutoff hour → **Check-in: 10**.
- **Task keys** — `extractTaskKeys(text, SCORE_PROJECT_PREFIXES)` pulls `HIR-72`, `HIR-80` out of her messages. Prose that merely looks like a key but has an unknown prefix is dropped here, so it never reaches Jira.

### Step 4 — Verify each task in Jira
For each key, `lib/jira.ts` fetches the issue (cached for the run, 5 at a time):

```
GET {JIRA_BASE_URL}/rest/api/3/issue/HIR-72
    ?fields=summary,description,status,assignee,parent,comment
```

| Jira outcome | Effect |
|--------------|--------|
| `404` not found | key **ignored** — not a task, not an error |
| Found, **assigned to someone else** | not Asha's task — ignored |
| Found, assigned to Asha | **confirmed picked task** |
| `401/403` or `5xx` / timeout | her whole day → `NOT_SCORED`, `reason: "jira: 503"` (other members continue) |

If she has **no confirmed task**, she keeps her check-in points only, with flag `no_tasks`; there is nothing to match, so the flow skips to Step 6.

### Step 5 — Read the facts from each confirmed task
For **HIR-72** (assigned to Asha):

| Check | Where it comes from | Rule |
|-------|---------------------|------|
| **Task id — 5** (day) | Slack + Jira agree | ≥ 1 confirmed task |
| **Description — 10** | Jira description → plain text | ≥ 30 characters |
| **Commit — 5** | Jira dev panel **or** a comment containing a commit URL / hex sha | either one |
| **Comment — 10** | Jira comments | written **by Asha**, created **that day**, ≥ 20 chars, not a repeat of her previous comment on the task |
| **Delivery — 60** | Jira status | Done 100% · In Review 50% (100% if a commit is present) · In Progress 25% · otherwise 0 |

Per-task checks are averaged across the day's confirmed tasks, so naming five tasks doesn't multiply the points.

### Step 6 — Pure scoring
All of the above is packed into one `ScoreFacts` object and passed to `scoreDay(facts)` in `lib/score-calc.ts`. That function does **no IO** and returns the column values for the row:

```
process  = checkin + picked + description + commit + comment      (max 40)
delivery = 60 × average delivery fraction across tasks            (max 60)
total    = process + delivery  (+ coordination, if enabled)       (may exceed 100)
band     = bandFor(total)
```

### Step 7 — Store
The service upserts on `[userId, date]`:

- `organizationId` is copied from Asha's stored `User` row — never from the request.
- `computedAt` is the run's time; `pickedTasks` holds the confirmed keys; `flags` holds things like `half_day`, `no_tasks`.
- A re-run **updates the same row**. That is how the 3-day trailing window picks up a Jira change made after the first run.

### Step 8 — Show it

| Viewer | Route | Sees |
|--------|-------|------|
| Member | `/score?y=2026&m=12` | Their own days only. The read takes **no user id**, so there is nothing to change into a colleague's. |
| Admin | `/scores?y=2026&m=12` | Every member of their own organization. |
| SuperAdmin | `/scores` | Read-only, any organization. |
| Anyone else | — | `403` |

The page shows the month's **weighted average** (Half Days count 0.5; Not Scored rows are left out; an empty month shows `—`, never `0`), the band, and per day: points per check, picked tasks, flags and the `reason` if not scored.

## 3. Worked example

Asha, Tue 15 Dec. Present. Slack: posted at 09:42 — *"Check-in. Working on HIR-72 today."* Jira HIR-72: assigned to Asha, description 240 chars, status **In Review**, a comment by her at 14:10 (62 chars) containing a commit URL, dev panel empty.

| Check | Points | Why |
|-------|-------:|-----|
| Check-in | 10 | posted before 18:00 |
| Task id | 5 | HIR-72 exists and is hers |
| Description | 10 | 240 ≥ 30 |
| Commit | 5 | commit URL in a comment |
| Comment | 10 | hers, today, 62 ≥ 20, not a repeat |
| Delivery | 60 | In Review counts 50%, but a commit id is present (in her comment), so it counts 100% |
| **Total** | **100** | band from `bandFor(100)` |

Had she posted no commit anywhere, delivery would be 30 (50% of 60) and the total 70. Task 3 of the plan has a unit test for exactly this pair.

## 4. Failure behaviour at a glance

```
Slack down ───────► every member NOT_SCORED  ("slack: …")
Jira down ────────► only that member's day NOT_SCORED ("jira: 503"); others continue
No Slack account ─► that member NOT_SCORED ("no slack account")
Key not in Jira ──► key ignored
Absent ───────────► real 0 (the only way to score zero)
Re-run ───────────► same rows updated, no duplicates
```

None of these ever writes a `0` in place of "unknown". A dashboard average that excludes Not Scored rows is therefore never silently dragged down by an outage.

## 5. Reruns and corrections

- The cron re-scores the trailing window every run, so a description added or a task moved to Done at 19:00 is reflected the next night.
- There is no edit button and no override. To correct a score, fix the source (Slack or Jira) and the next run changes it.
- To score a specific past day on demand: `POST /api/scores/run {"date":"2026-12-10"}`. With `?dryRun=1` it returns the computed rows without writing, for checking before the cron goes live.

## 6. Where each step lives in code

| Step | File |
|------|------|
| 1 Cron entry, auth | `app/api/scores/run/route.ts` |
| 2, 3, 4, 7 Orchestration and upsert | `lib/score-service.ts` |
| 3 Slack read, id lookup | `lib/slack.ts` |
| 3 Key extraction | `lib/task-keys.ts` |
| 4, 5 Jira read | `lib/jira.ts` |
| 6 Scoring maths | `lib/score-calc.ts` (weights from `lib/score-rules.ts`) |
| 8 Reads and screens | `lib/score-service.ts`, `app/api/scores/route.ts`, `app/(member)/score/page.tsx`, `app/(leave)/scores/page.tsx` |
