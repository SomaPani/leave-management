/**
 * A minimal read-only Jira Cloud client for the daily score.
 *
 * Configured only by environment variables:
 *
 *   JIRA_BASE_URL   https://<site>.atlassian.net
 *   JIRA_EMAIL      the account the API token belongs to
 *   JIRA_API_TOKEN  an Atlassian API token (read access is enough)
 *
 * Nothing here throws. Every outcome is a typed result so the caller can tell
 * "that key is not a task" (ignore it) from "Jira is down" (the day cannot be
 * scored, which is not the same as scoring it zero).
 */

export type JiraComment = {
  authorName: string;
  authorEmail: string | null;
  /** ISO timestamp from Jira. */
  created: string;
  text: string;
  hasMedia: boolean;
};

export type JiraIssue = {
  key: string;
  id: string;
  statusName: string;
  /** Jira's status category key: new, indeterminate or done. */
  statusCategory: string;
  assigneeName: string | null;
  assigneeEmail: string | null;
  /** Plain text, or null when the issue has none. */
  description: string | null;
  parentKey: string | null;
  comments: JiraComment[];
  /** True when the development panel shows a commit, branch or pull request. */
  devPanelCommit: boolean;
};

export type JiraResult =
  | { ok: true; issue: JiraIssue }
  | { ok: false; kind: "not_found" | "auth" | "unavailable"; reason: string };

export function jiraEnabled(): boolean {
  return Boolean(
    process.env.JIRA_BASE_URL?.trim() &&
      process.env.JIRA_EMAIL?.trim() &&
      process.env.JIRA_API_TOKEN?.trim(),
  );
}

/* ------------------------------------------------------------------ ADF -- */

type AdfNode = { type?: string; text?: string; content?: AdfNode[] };

const MEDIA_NODES = new Set(["media", "mediaSingle", "mediaGroup", "mediaInline"]);

/** Atlassian Document Format to plain text. A plain string passes through. */
export function adfToText(node: unknown): string {
  if (typeof node === "string") return node;
  if (typeof node !== "object" || node === null) return "";
  const { type, text, content } = node as AdfNode;
  if (typeof text === "string") return text;
  const inner = (content ?? []).map((child) => adfToText(child));
  const block = type === "paragraph" || type === "heading" || type === "listItem" || type === "codeBlock";
  return block ? `${inner.join("")}\n` : inner.join("");
}

export function adfHasMedia(node: unknown): boolean {
  if (typeof node !== "object" || node === null) return false;
  const { type, content } = node as AdfNode;
  if (type && MEDIA_NODES.has(type)) return true;
  return (content ?? []).some((child) => adfHasMedia(child));
}

/* -------------------------------------------------------------- parsing -- */

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (typeof v === "object" && v !== null ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** Turns one issue response into the shape the score needs. */
export function parseIssue(raw: unknown): JiraIssue {
  const issue = obj(raw);
  const fields = obj(issue.fields);
  const status = obj(fields.status);
  const assignee = obj(fields.assignee);
  const parent = obj(fields.parent);
  const comments = obj(fields.comment).comments;
  const description = adfToText(fields.description).trim();

  return {
    key: str(issue.key) ?? "",
    id: str(issue.id) ?? "",
    statusName: str(status.name) ?? "",
    statusCategory: str(obj(status.statusCategory).key) ?? "",
    assigneeName: str(assignee.displayName),
    assigneeEmail: str(assignee.emailAddress),
    description: description || null,
    parentKey: str(parent.key),
    comments: (Array.isArray(comments) ? comments : []).map((c) => {
      const comment = obj(c);
      const author = obj(comment.author);
      return {
        authorName: str(author.displayName) ?? "",
        authorEmail: str(author.emailAddress),
        created: str(comment.created) ?? "",
        text: adfToText(comment.body).trim(),
        hasMedia: adfHasMedia(comment.body),
      };
    }),
    devPanelCommit: false,
  };
}

/* ------------------------------------------------------------- identity -- */

const words = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

/**
 * Is this Jira user that member? Email first, because it is exact; Jira often
 * hides it, so fall back to the names sharing every word of the shorter one
 * ("Malleshwaran M" matches "Malleshwaran").
 */
export function isSamePerson(
  member: { name: string; email: string },
  jira: { name: string | null; email: string | null },
): boolean {
  if (jira.email && jira.email.trim().toLowerCase() === member.email.trim().toLowerCase()) return true;
  if (!jira.name) return false;
  const a = words(member.name);
  const b = words(jira.name);
  if (a.length === 0 || b.length === 0) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.every((w) => long.includes(w));
}

/** Jira timestamps carry an offset (`2026-12-15T14:10:00.000+0530`); the date is read in `timeZone`. */
export function jiraDateIn(created: string, timeZone: string): string | null {
  const time = Date.parse(created.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  if (Number.isNaN(time)) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(time));
}

/* --------------------------------------------------------------- client -- */

const TIMEOUT_MS = 10_000;

async function get(path: string): Promise<Response | null> {
  const base = process.env.JIRA_BASE_URL?.trim().replace(/\/+$/, "");
  const email = process.env.JIRA_EMAIL?.trim();
  const token = process.env.JIRA_API_TOKEN?.trim();
  if (!base || !email || !token) return null;
  try {
    return await fetch(`${base}${path}`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString("base64")}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    console.error("[jira] request failed:", error instanceof Error ? error.message : error);
    return null;
  }
}

async function hasDevPanelCommit(issueId: string): Promise<boolean> {
  // Best effort: a Jira without a source-control link answers with zero counts
  // or an error, and either way the commit check then falls back to comments.
  const res = await get(`/rest/dev-status/latest/issue/summary?issueId=${encodeURIComponent(issueId)}`);
  if (!res || !res.ok) return false;
  try {
    const summary = obj(obj((await res.json()) as unknown).summary);
    return ["repository", "branch", "pullrequest"].some((kind) => {
      const overall = obj(obj(summary[kind]).overall);
      return typeof overall.count === "number" && overall.count > 0;
    });
  } catch {
    return false;
  }
}

export async function fetchIssue(key: string): Promise<JiraResult> {
  if (!jiraEnabled()) return { ok: false, kind: "unavailable", reason: "jira: not configured" };
  const fields = "summary,description,status,assignee,parent,comment";
  const res = await get(`/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields}`);
  if (!res) return { ok: false, kind: "unavailable", reason: "jira: unavailable" };
  if (res.status === 404) return { ok: false, kind: "not_found", reason: "jira: 404" };
  if (res.status === 401 || res.status === 403) {
    return { ok: false, kind: "auth", reason: `jira: ${res.status}` };
  }
  if (!res.ok) return { ok: false, kind: "unavailable", reason: `jira: ${res.status}` };

  let issue: JiraIssue;
  try {
    issue = parseIssue(await res.json());
  } catch {
    return { ok: false, kind: "unavailable", reason: "jira: bad response" };
  }
  if (!issue.key) issue.key = key;
  issue.devPanelCommit = issue.id ? await hasDevPanelCommit(issue.id) : false;
  return { ok: true, issue };
}
