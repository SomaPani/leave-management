# Daily score — setup and operation

The app scores every active member once per working day from two sources:

- **Slack** — a post in the check-in channel (`SCORE_CHECKIN_CHANNEL`, default `C0B9FD2KB5L`) before the cutoff hour is the check-in. The Jira keys in the member's posts that day are the task ids. A member is matched to their Slack account by login email.
- **Jira** — each key must exist and be assigned to the member. Jira then supplies the description, commit, comment and status.

Design: [`2026-12-15-score-api-plan.md`](./2026-12-15-score-api-plan.md) and [`2026-12-15-score-api-flow.md`](./2026-12-15-score-api-flow.md).

## What a day is worth

| Check | Points | Source |
| --- | --- | --- |
| Check-in | 10 | Slack post before the cutoff |
| Task id | 5 | a key that Jira confirms is assigned to the member |
| Description | 10 | at least 30 characters (a sub-task inherits its parent's) |
| Commit | 5 | development panel, or a commit URL / hex id in a comment |
| Comment | 10 | the member's own comment that day, at least 20 characters, not a repeat |
| Delivery | 60 | Done 100%, In Review 50% (100% with a commit), In Progress 25% |

Per-task checks are averaged across the day's tasks. The coordination bonus is not built yet.

A day nobody could measure is **Not Scored**, never zero: leave, a weekend, a holiday, no attendance mark, no Slack account, or a Slack or Jira failure. Only an Absent day is a real 0. A failed run never overwrites a day that was already scored.

## Set up

1. **Slack.** The bot in `SLACK_BOT_TOKEN` needs the `channels:history` scope (`groups:history` for a private channel), `users:read.email` (already used for mentions), and must be invited to the check-in channel (`/invite @bot`).
2. **Jira.** Create an API token for a read-only account at id.atlassian.com, then set `JIRA_BASE_URL` (`https://<site>.atlassian.net`), `JIRA_EMAIL` and `JIRA_API_TOKEN`. Jira often hides account emails, so members are matched to assignees and comment authors by name when the email is missing: keep Jira display names close to the names in this app.
3. **Config.** Set `SCORE_CRON_TOKEN` to a long random string, and `SCORE_PROJECT_PREFIXES` to the Jira project keys your team uses (for example `HIR,BHA`).
4. **Cron.** Run it after the cutoff on working days, for example 18:30 Monday to Friday:

```cron
30 18 * * 1-5  curl -fsS -X POST https://<app>/api/scores/run -H "Authorization: Bearer $SCORE_CRON_TOKEN"
```

## The route

`POST /api/scores/run`, `Authorization: Bearer <SCORE_CRON_TOKEN>`. Answers 401 without the token and 503 until Slack and Jira are configured.

| Body field | Meaning |
| --- | --- |
| `date` | Newest day to score, `YYYY-MM-DD`. Default today. Never a future day. |
| `windowDays` | Days scored ending at `date`, 1 to 31. Default `SCORE_WINDOW_DAYS` (3). |

`?dryRun=1` computes everything and returns it without writing.

```bash
# Check yesterday before trusting the cron
curl -X POST "https://<app>/api/scores/run?dryRun=1" \
  -H "Authorization: Bearer $SCORE_CRON_TOKEN" \
  -H "Content-Type: application/json" -d '{"date":"2026-12-15","windowDays":1}'
```

The reply lists `scored`, `notScored`, `kept` (rows left alone because of an outage) and one outcome per member per day, with the reason for every Not Scored day.

`GET /api/scores?y=2026&m=12` reads a month: a member gets their own days, an admin their whole organization.

## Corrections

There is no manual override. To change a score, fix the source in Slack or Jira; the next run re-scores the trailing window and updates the same row.
