/**
 * A minimal Slack Web API client for the attendance notifications.
 *
 * Configured only by environment variables:
 *
 *   SLACK_BOT_TOKEN          xoxb-… token of the Stacx24 Slack app (required;
 *                            without it nothing is sent)
 *   SLACK_ATTENDANCE_CHANNEL channel id to post in (default: #stacx_admin)
 *
 * Every function here swallows its own failures and reports them on the server
 * log: a Slack outage, a wrong token or a missing scope must never stop an
 * admin from marking attendance.
 */

const API = "https://slack.com/api";

/** #stacx_admin */
export const DEFAULT_ATTENDANCE_CHANNEL = "C0CM0FHAM8B";

export function slackEnabled(): boolean {
  return Boolean(process.env.SLACK_BOT_TOKEN?.trim());
}

function attendanceChannel(): string {
  return process.env.SLACK_ATTENDANCE_CHANNEL?.trim() || DEFAULT_ATTENDANCE_CHANNEL;
}

type SlackMessage = { user?: string; text?: string; ts?: string; subtype?: string; bot_id?: string };

type SlackReply = {
  ok: boolean;
  error?: string;
  user?: { id?: string };
  messages?: SlackMessage[];
  has_more?: boolean;
  response_metadata?: { next_cursor?: string };
};

async function callSlack(method: string, params: Record<string, string>): Promise<SlackReply | null> {
  const token = process.env.SLACK_BOT_TOKEN?.trim();
  if (!token) return null;
  try {
    const res = await fetch(`${API}/${method}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(10_000),
    });
    const reply = (await res.json()) as SlackReply;
    if (!reply.ok && reply.error !== "users_not_found") {
      console.error(`[slack] ${method} failed: ${reply.error ?? res.status}`);
    }
    return reply;
  } catch (error) {
    console.error(`[slack] ${method} failed:`, error instanceof Error ? error.message : error);
    return null;
  }
}

/** Post `text` in the attendance channel. True when Slack accepted it. */
export async function postAttendanceMessage(text: string): Promise<boolean> {
  const reply = await callSlack("chat.postMessage", { channel: attendanceChannel(), text });
  return reply?.ok === true;
}

// Slack user ids by email. A miss is cached too, so someone without a Slack
// account is not looked up on every mark; restarting the app clears it.
const userIdByEmail = new Map<string, string | null>();

/**
 * `<@U…>` — a real tag that notifies the person — when their leave-management
 * email has a Slack account; otherwise their name in bold.
 */
export async function slackMention(person: { email: string; name: string }): Promise<string> {
  const email = person.email.trim().toLowerCase();
  if (!userIdByEmail.has(email)) {
    const reply = await callSlack("users.lookupByEmail", { email });
    // A failed call (network, missing scope) is not cached, so it is retried.
    if (reply === null || (!reply.ok && reply.error !== "users_not_found")) {
      return `*${person.name}*`;
    }
    userIdByEmail.set(email, reply.ok ? (reply.user?.id ?? null) : null);
  }
  const id = userIdByEmail.get(email);
  return id ? `<@${id}>` : `*${person.name}*`;
}

/** Slack user id for a login email, or null when they have no Slack account. */
export async function slackUserIdForEmail(email: string): Promise<string | null | undefined> {
  const key = email.trim().toLowerCase();
  if (!userIdByEmail.has(key)) {
    const reply = await callSlack("users.lookupByEmail", { email: key });
    // undefined = the lookup itself failed, so the caller can tell it from "no account".
    if (reply === null || (!reply.ok && reply.error !== "users_not_found")) return undefined;
    userIdByEmail.set(key, reply.ok ? (reply.user?.id ?? null) : null);
  }
  return userIdByEmail.get(key);
}

export type ChannelPost = { userId: string; text: string; ts: number };

export type ChannelRead = { ok: true; posts: ChannelPost[] } | { ok: false; reason: string };

/**
 * Every human post in `channel` between `oldest` and `latest` (epoch
 * seconds), oldest first. Needs the bot in the channel and the
 * `channels:history` (public) or `groups:history` (private) scope. Any
 * failure comes back as `{ ok: false }` so the caller can mark the day Not
 * Scored instead of scoring it zero.
 */
export async function readChannelDay(
  channel: string,
  oldest: number,
  latest: number,
): Promise<ChannelRead> {
  if (!slackEnabled()) return { ok: false, reason: "slack: SLACK_BOT_TOKEN is not set" };
  const posts: ChannelPost[] = [];
  let cursor = "";
  for (let page = 0; page < 20; page += 1) {
    const params: Record<string, string> = {
      channel,
      oldest: String(oldest),
      latest: String(latest),
      inclusive: "true",
      limit: "200",
    };
    if (cursor) params.cursor = cursor;
    const reply = await callSlack("conversations.history", params);
    if (reply === null) return { ok: false, reason: "slack: unavailable" };
    if (!reply.ok) return { ok: false, reason: `slack: ${reply.error ?? "error"}` };
    for (const message of reply.messages ?? []) {
      // Join/leave notices and bot posts are not a person checking in.
      if (!message.user || message.bot_id || message.subtype) continue;
      posts.push({ userId: message.user, text: message.text ?? "", ts: Number(message.ts) });
    }
    cursor = reply.response_metadata?.next_cursor ?? "";
    if (!reply.has_more || !cursor) break;
  }
  posts.sort((a, b) => a.ts - b.ts);
  return { ok: true, posts };
}

/** For tests. */
export function clearSlackCache(): void {
  userIdByEmail.clear();
}
