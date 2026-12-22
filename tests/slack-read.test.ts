import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearSlackCache, readChannelDay, slackUserIdForEmail } from "@/lib/slack";

const original = { ...process.env };

const slack = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

beforeEach(() => {
  process.env.SLACK_BOT_TOKEN = "xoxb-test";
  clearSlackCache();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  process.env = { ...original };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("readChannelDay", () => {
  it("returns human posts oldest first and follows the cursor", async () => {
    const pages = [
      {
        ok: true,
        has_more: true,
        response_metadata: { next_cursor: "c2" },
        messages: [
          { user: "U1", text: "later", ts: "200.1" },
          { user: "U9", text: "joined", ts: "150.0", subtype: "channel_join" },
          { user: "U2", text: "bot", ts: "160.0", bot_id: "B1" },
        ],
      },
      { ok: true, has_more: false, messages: [{ user: "U2", text: "earlier", ts: "100.5" }] },
    ];
    const fetchMock = vi.fn(async () => slack(pages.shift()));
    vi.stubGlobal("fetch", fetchMock);

    const result = await readChannelDay("C0B9FD2KB5L", 0, 1000);
    expect(result).toEqual({
      ok: true,
      posts: [
        { userId: "U2", text: "earlier", ts: 100.5 },
        { userId: "U1", text: "later", ts: 200.1 },
      ],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const body = (fetchMock.mock.calls[1] as unknown as [string, { body: URLSearchParams }])[1].body;
    expect(body.get("cursor")).toBe("c2");
    expect(body.get("channel")).toBe("C0B9FD2KB5L");
  });

  it.each(["not_in_channel", "missing_scope", "ratelimited"])("reports %s as a failure", async (error) => {
    vi.stubGlobal("fetch", async () => slack({ ok: false, error }));
    expect(await readChannelDay("C1", 0, 1)).toEqual({ ok: false, reason: `slack: ${error}` });
  });

  it("reports a network failure", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    expect(await readChannelDay("C1", 0, 1)).toEqual({ ok: false, reason: "slack: unavailable" });
  });

  it("fails without a token", async () => {
    delete process.env.SLACK_BOT_TOKEN;
    const result = await readChannelDay("C1", 0, 1);
    expect(result.ok).toBe(false);
  });
});

describe("slackUserIdForEmail", () => {
  it("finds an id, caches a miss, and does not cache a failure", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(slack({ ok: true, user: { id: "U7" } }))
      .mockResolvedValueOnce(slack({ ok: false, error: "users_not_found" }))
      .mockResolvedValueOnce(slack({ ok: false, error: "missing_scope" }))
      .mockResolvedValueOnce(slack({ ok: true, user: { id: "U8" } }));
    vi.stubGlobal("fetch", fetchMock);

    expect(await slackUserIdForEmail("A@x.com")).toBe("U7");
    expect(await slackUserIdForEmail("a@x.com")).toBe("U7");
    expect(await slackUserIdForEmail("none@x.com")).toBeNull();
    expect(await slackUserIdForEmail("none@x.com")).toBeNull();
    expect(await slackUserIdForEmail("b@x.com")).toBeUndefined();
    expect(await slackUserIdForEmail("b@x.com")).toBe("U8");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
