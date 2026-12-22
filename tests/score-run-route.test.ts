import { afterEach, beforeEach, describe, expect, it } from "vitest";

const { POST } = await import("@/app/api/scores/run/route");

const original = { ...process.env };
const call = (headers: Record<string, string> = {}, body = "") =>
  POST(new Request("http://localhost/api/scores/run", { method: "POST", headers, body: body || undefined }));

beforeEach(() => {
  process.env.SCORE_CRON_TOKEN = "secret";
  process.env.SLACK_BOT_TOKEN = "xoxb-test";
  process.env.JIRA_BASE_URL = "https://x.atlassian.net";
  process.env.JIRA_EMAIL = "bot@x.test";
  process.env.JIRA_API_TOKEN = "t";
});
afterEach(() => {
  process.env = { ...original };
});

describe("POST /api/scores/run", () => {
  it("refuses a missing or wrong token", async () => {
    expect((await call()).status).toBe(401);
    expect((await call({ authorization: "Bearer nope" })).status).toBe(401);
  });

  it("refuses everything when no token is configured", async () => {
    delete process.env.SCORE_CRON_TOKEN;
    expect((await call({ authorization: "Bearer " })).status).toBe(401);
  });

  it("is unavailable until Slack and Jira are configured", async () => {
    delete process.env.SLACK_BOT_TOKEN;
    expect((await call({ authorization: "Bearer secret" })).status).toBe(503);
    process.env.SLACK_BOT_TOKEN = "xoxb-test";
    delete process.env.JIRA_API_TOKEN;
    expect((await call({ authorization: "Bearer secret" })).status).toBe(503);
  });

  it("rejects a bad date or window before doing any work", async () => {
    const auth = { authorization: "Bearer secret" };
    expect((await call(auth, JSON.stringify({ date: "2026-02-30" }))).status).toBe(400);
    expect((await call(auth, JSON.stringify({ windowDays: 0 }))).status).toBe(400);
    expect((await call(auth, "not json")).status).toBe(400);
  });
});
