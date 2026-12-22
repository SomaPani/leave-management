import { timingSafeEqual } from "node:crypto";

import { errorResponse, readJson } from "@/lib/api";
import { parseDateParam } from "@/lib/attendance";
import { jiraEnabled } from "@/lib/jira";
import { HttpError } from "@/lib/rbac";
import { runScores } from "@/lib/score-service";
import { slackEnabled } from "@/lib/slack";

/**
 * POST /api/scores/run — called by a cron job on the server once a working
 * day (see Docs/score-api.md). Reads the check-in channel in Slack and the
 * tasks in Jira, scores every active member, and stores one row per member per
 * day. It re-scores the trailing window so a late Jira update corrects the
 * stored row.
 *
 * Body (all optional):  { "date": "2026-12-15", "windowDays": 3 }
 * Query:                ?dryRun=1  computes and returns the rows, writes none.
 *
 * Not a session route: it needs `Authorization: Bearer <SCORE_CRON_TOKEN>`.
 */
function authorized(request: Request): boolean {
  const expected = process.env.SCORE_CRON_TOKEN?.trim();
  if (!expected) return false;
  const given = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request): Promise<Response> {
  if (!authorized(request)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!slackEnabled()) {
    return Response.json({ error: "SLACK_BOT_TOKEN is not set" }, { status: 503 });
  }
  if (!jiraEnabled()) {
    return Response.json({ error: "JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN are not all set" }, { status: 503 });
  }

  try {
    const text = await request.text();
    const body = text.trim() ? await readJson(new Request(request.url, { method: "POST", body: text })) : {};

    const date = body.date === undefined ? undefined : parseDateParam(body.date, "date");
    let windowDays: number | undefined;
    if (body.windowDays !== undefined) {
      windowDays = Number(body.windowDays);
      if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 31) {
        throw new HttpError(400, "windowDays must be a whole number from 1 to 31.");
      }
    }
    const dryRun = new URL(request.url).searchParams.get("dryRun") === "1";

    const summary = await runScores({ date, windowDays, dryRun });
    return Response.json({ dryRun, ...summary });
  } catch (error) {
    if (error instanceof HttpError) return errorResponse(error);
    console.error("[score] run failed:", error);
    return Response.json({ error: "Score run failed" }, { status: 500 });
  }
}
