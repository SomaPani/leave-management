import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adfHasMedia, adfToText, fetchIssue, isSamePerson, jiraDateIn, parseIssue } from "@/lib/jira";

const doc = (...paragraphs: string[]) => ({
  type: "doc",
  content: paragraphs.map((p) => ({ type: "paragraph", content: [{ type: "text", text: p }] })),
});

const ISSUE = {
  key: "HIR-72",
  id: "10072",
  fields: {
    status: { name: "In Review", statusCategory: { key: "indeterminate" } },
    assignee: { displayName: "Asha Rao", emailAddress: "asha@stacx24.com" },
    parent: { key: "HIR-70" },
    description: doc("First line.", "Second line."),
    comment: {
      comments: [
        {
          author: { displayName: "Asha Rao", emailAddress: "asha@stacx24.com" },
          created: "2026-12-15T14:10:00.000+0530",
          body: doc("Pushed the fix."),
        },
        {
          author: { displayName: "Ravi" },
          created: "2026-12-15T15:00:00.000+0530",
          body: { type: "doc", content: [{ type: "mediaSingle", content: [{ type: "media" }] }] },
        },
      ],
    },
  },
};

describe("adf", () => {
  it("flattens a document to text", () => {
    expect(adfToText(doc("One.", "Two.")).trim()).toBe("One.\nTwo.");
    expect(adfToText("plain")).toBe("plain");
    expect(adfToText(null)).toBe("");
  });

  it("spots attached media", () => {
    expect(adfHasMedia(doc("text"))).toBe(false);
    expect(adfHasMedia({ type: "doc", content: [{ type: "mediaGroup", content: [] }] })).toBe(true);
  });
});

describe("parseIssue", () => {
  it("reads status, assignee, parent, description and comments", () => {
    const issue = parseIssue(ISSUE);
    expect(issue.key).toBe("HIR-72");
    expect(issue.statusName).toBe("In Review");
    expect(issue.statusCategory).toBe("indeterminate");
    expect(issue.assigneeEmail).toBe("asha@stacx24.com");
    expect(issue.parentKey).toBe("HIR-70");
    expect(issue.description).toBe("First line.\nSecond line.");
    expect(issue.comments).toHaveLength(2);
    expect(issue.comments[1].hasMedia).toBe(true);
  });

  it("copes with an empty issue", () => {
    const issue = parseIssue({});
    expect(issue.description).toBeNull();
    expect(issue.comments).toEqual([]);
    expect(issue.assigneeName).toBeNull();
  });
});

describe("isSamePerson", () => {
  const member = { name: "Malleshwaran", email: "mallesh@stacx24.com" };
  it("matches by email first", () => {
    expect(isSamePerson(member, { name: "Someone Else", email: "MALLESH@stacx24.com" })).toBe(true);
  });
  it("falls back to names sharing every word of the shorter one", () => {
    expect(isSamePerson(member, { name: "Malleshwaran M", email: null })).toBe(true);
    expect(isSamePerson(member, { name: "Gokul N", email: null })).toBe(false);
    expect(isSamePerson(member, { name: null, email: null })).toBe(false);
  });
});

describe("jiraDateIn", () => {
  it("reads the calendar date in the given zone", () => {
    expect(jiraDateIn("2026-12-15T23:30:00.000+0530", "Asia/Kolkata")).toBe("2026-12-15");
    expect(jiraDateIn("2026-12-15T23:30:00.000+0000", "Asia/Kolkata")).toBe("2026-12-16");
    expect(jiraDateIn("garbage", "UTC")).toBeNull();
  });
});

describe("fetchIssue", () => {
  const original = { ...process.env };
  beforeEach(() => {
    process.env.JIRA_BASE_URL = "https://stacx.atlassian.net/";
    process.env.JIRA_EMAIL = "bot@stacx24.com";
    process.env.JIRA_API_TOKEN = "token";
  });
  afterEach(() => {
    process.env = { ...original };
    vi.unstubAllGlobals();
  });

  const respond = (status: number, body: unknown = {}) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("returns the issue, with the development panel read separately", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.includes("dev-status")
        ? respond(200, { summary: { repository: { overall: { count: 2 } } } })
        : respond(200, ISSUE),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchIssue("HIR-72");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.issue.devPanelCommit).toBe(true);
      expect(result.issue.statusName).toBe("In Review");
    }
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://stacx.atlassian.net/rest/api/3/issue/HIR-72?fields=summary,description,status,assignee,parent,comment");
    expect((init.headers as Record<string, string>).Authorization).toMatch(/^Basic /);
  });

  it("treats a missing development panel as no commit", async () => {
    vi.stubGlobal("fetch", async (url: string) => (url.includes("dev-status") ? respond(500) : respond(200, ISSUE)));
    const result = await fetchIssue("HIR-72");
    expect(result.ok && result.issue.devPanelCommit).toBe(false);
  });

  it.each([
    [404, "not_found"],
    [401, "auth"],
    [403, "auth"],
    [503, "unavailable"],
  ])("maps HTTP %i to %s", async (status, kind) => {
    vi.stubGlobal("fetch", async () => respond(status));
    const result = await fetchIssue("HIR-1");
    expect(result).toMatchObject({ ok: false, kind });
  });

  it("reports a network failure as unavailable", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new Error("offline");
    });
    expect(await fetchIssue("HIR-1")).toMatchObject({ ok: false, kind: "unavailable" });
  });

  it("is unavailable when not configured", async () => {
    delete process.env.JIRA_API_TOKEN;
    expect(await fetchIssue("HIR-1")).toMatchObject({ ok: false, kind: "unavailable" });
  });
});
