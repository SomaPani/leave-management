import { EmploymentStatus, Role, ScoreStatus } from "@/generated/prisma/enums";
import { ATTENDANCE_TIMEZONE, fromDbDate, toDbDate, todayIso } from "@/lib/attendance";
import { addDays } from "@/lib/date";
import type { ResolvedDay } from "@/lib/day-status";
import {
  type JiraIssue,
  type JiraResult,
  fetchIssue,
  isSamePerson,
  jiraDateIn,
} from "@/lib/jira";
import { MEMBER_FIELDS, resolveRange } from "@/lib/overview-service";
import { prisma } from "@/lib/prisma";
import { type Actor, HttpError, canListScores, visibleOrgId } from "@/lib/rbac";
import {
  type DayAttendance,
  type ScoreResult,
  type TaskFacts,
  periodAverage,
  scoreDay,
  taskStatusOf,
} from "@/lib/score-calc";
import { MIN_DESCRIPTION_CHARS } from "@/lib/score-rules";
import { dayWindow, localEpochSeconds } from "@/lib/score-time";
import { type ChannelRead, readChannelDay, slackUserIdForEmail } from "@/lib/slack";
import { extractTaskKeys } from "@/lib/task-keys";

/**
 * Computes, stores and reads the daily performance score.
 *
 * The run reads Slack once per day and Jira once per task, hands the facts to
 * the pure scorer in lib/score-calc.ts and upserts one `ScoreDay` per member.
 * Nothing in here decides what a point is worth; that lives in
 * lib/score-rules.ts and lib/score-calc.ts.
 *
 * Two rules shape the code below:
 *   - Not Scored is never zero. A Slack or Jira failure leaves the day Not
 *     Scored, and never overwrites a day that was already scored: a night's
 *     outage must not erase last night's good number.
 *   - `organizationId` is always copied from the stored user, never taken from
 *     a request.
 */

/* ------------------------------------------------------------------ config -- */

export type ScoreConfig = {
  channel: string;
  projectPrefixes: string[];
  cutoffHour: number;
  windowDays: number;
  timeZone: string;
  /** App login email (lower case) to the email the person uses in Slack, where they differ. */
  slackEmailAliases?: Record<string, string>;
};

/** Parses `a@x.com=b@y.com,c@x.com=d@y.com` into a lower-cased lookup. */
export function parseEmailAliases(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (raw ?? "").split(",")) {
    const [from, to] = pair.split("=").map((v) => v?.trim().toLowerCase());
    if (from && to) out[from] = to;
  }
  return out;
}

function intEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export function scoreConfig(): ScoreConfig {
  return {
    channel: process.env.SCORE_CHECKIN_CHANNEL?.trim() || "C0B9FD2KB5L",
    projectPrefixes: (process.env.SCORE_PROJECT_PREFIXES ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean),
    cutoffHour: Math.min(intEnv("SCORE_CUTOFF_HOUR", 18), 24),
    windowDays: Math.max(intEnv("SCORE_WINDOW_DAYS", 3), 1),
    timeZone: ATTENDANCE_TIMEZONE,
    slackEmailAliases: parseEmailAliases(process.env.SCORE_SLACK_EMAIL_ALIASES),
  };
}

/* -------------------------------------------------------------------- deps -- */

export type ScoreDeps = {
  readChannel: (channel: string, oldest: number, latest: number) => Promise<ChannelRead>;
  slackIdFor: (email: string) => Promise<string | null | undefined>;
  fetchIssue: (key: string) => Promise<JiraResult>;
};

const REAL_DEPS: ScoreDeps = {
  readChannel: readChannelDay,
  slackIdFor: slackUserIdForEmail,
  fetchIssue,
};

/* ------------------------------------------------------------------ helpers -- */

/** Runs `fn` over `items`, at most `limit` at a time. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function attendanceOf(day: ResolvedDay): DayAttendance {
  switch (day.kind) {
    case "ABSENT":
      return "Absent";
    case "LEAVE":
      return "Leave";
    case "HOLIDAY":
      return "Holiday";
    case "WEEKEND":
      return "Weekend";
    case "NOT_MARKED":
      return "Unknown";
    default:
      return day.detail === "Half day" ? "Half Day" : "Present";
  }
}

const NEEDS_SLACK = new Set<DayAttendance>(["Present", "Half Day"]);

/** A failure of ours or theirs, as opposed to a day nobody could measure. */
const isOutage = (reason: string | null) => reason !== null && /^(slack|jira)/.test(reason);

/** The day's Jira cache: one fetch per key however many members name it. */
function jiraCache(deps: ScoreDeps) {
  const cache = new Map<string, Promise<JiraResult>>();
  return (key: string): Promise<JiraResult> => {
    let hit = cache.get(key);
    if (!hit) {
      hit = deps.fetchIssue(key);
      cache.set(key, hit);
    }
    return hit;
  };
}

/* --------------------------------------------------------------------- run -- */

export type ScoreOutcome = {
  userId: string;
  name: string;
  date: string;
  status: "SCORED" | "NOT_SCORED";
  reason: string | null;
  total: number | null;
  /** The stored row was left alone because this run hit an outage. */
  kept?: boolean;
};

export type RunSummary = {
  dates: string[];
  scored: number;
  notScored: number;
  kept: number;
  outcomes: ScoreOutcome[];
};

export type RunOptions = {
  /** The newest day to score; defaults to today. */
  date?: string;
  /** Days scored ending at `date`, so late Jira updates correct earlier rows. */
  windowDays?: number;
  /** Compute and report, but write nothing. */
  dryRun?: boolean;
  config?: ScoreConfig;
  deps?: ScoreDeps;
  /** Limit the run to these members. */
  userIds?: string[];
};

export async function runScores(options: RunOptions = {}): Promise<RunSummary> {
  const config = options.config ?? scoreConfig();
  const deps = options.deps ?? REAL_DEPS;
  const today = todayIso();
  const newest = options.date && options.date < today ? options.date : today;
  const span = Math.max(options.windowDays ?? config.windowDays, 1);

  const dates: string[] = [];
  for (let i = span - 1; i >= 0; i -= 1) dates.push(addDays(newest, -i));

  const members = await prisma.user.findMany({
    where: {
      role: Role.MEMBER,
      status: EmploymentStatus.ACTIVE,
      organizationId: { not: null },
      ...(options.userIds ? { id: { in: options.userIds } } : {}),
    },
    select: { ...MEMBER_FIELDS, email: true },
    orderBy: [{ name: "asc" }],
  });

  const summary: RunSummary = { dates, scored: 0, notScored: 0, kept: 0, outcomes: [] };
  if (members.length === 0) return summary;

  const fetchJira = jiraCache(deps);

  for (const date of dates) {
    const days = await resolveRange(members, date, date, today);

    // Slack is read once for the day, and only when somebody needs it.
    const needSlack = members.filter((m) => {
      const day = days.get(m.id)?.[0];
      return day !== undefined && NEEDS_SLACK.has(attendanceOf(day));
    });
    let slack: ChannelRead | null = null;
    if (needSlack.length > 0) {
      const { oldest, latest } = dayWindow(date, config.timeZone);
      slack = await deps.readChannel(config.channel, oldest, latest);
    }
    const cutoff = localEpochSeconds(date, config.cutoffHour, config.timeZone);

    const results = await mapLimit(members, 5, async (member) => {
      const day = days.get(member.id)?.[0];
      if (!day) return null; // not joined yet, or in the future
      const attendance = attendanceOf(day);
      const facts = {
        attendance,
        checkedIn: false,
        tasks: [] as TaskFacts[],
        slackError: undefined as string | undefined,
        jiraError: undefined as string | undefined,
      };

      if (NEEDS_SLACK.has(attendance)) {
        if (!slack || !slack.ok) {
          facts.slackError = slack && !slack.ok ? slack.reason : "slack: unavailable";
        } else {
          const slackId = await deps.slackIdFor(config.slackEmailAliases?.[member.email.toLowerCase()] ?? member.email);
          if (slackId === undefined) facts.slackError = "slack: lookup failed";
          else if (slackId === null) facts.slackError = "no slack account";
          else {
            const posts = slack.posts.filter((p) => p.userId === slackId);
            facts.checkedIn = posts.some((p) => p.ts < cutoff);
            const keys = extractTaskKeys(posts.map((p) => p.text).join("\n"), config.projectPrefixes);
            const gathered = await gatherTasks(member, keys, date, config, fetchJira);
            facts.tasks = gathered.tasks;
            facts.jiraError = gathered.error;
          }
        }
      }

      return { member, result: scoreDay(facts) };
    });

    for (const entry of results) {
      if (!entry) continue;
      const { member, result } = entry;
      let kept = false;
      if (!options.dryRun) {
        kept = await store(member.id, member.organizationId as string, date, result);
      }
      if (kept) summary.kept += 1;
      if (result.status === "SCORED") summary.scored += 1;
      else summary.notScored += 1;
      summary.outcomes.push({
        userId: member.id,
        name: member.name,
        date,
        status: result.status,
        reason: result.reason,
        total: result.total,
        ...(kept ? { kept } : {}),
      });
    }
  }
  return summary;
}

/** Confirms each named key in Jira and reads the facts the scorer needs. */
async function gatherTasks(
  member: { name: string; email: string },
  keys: string[],
  date: string,
  config: ScoreConfig,
  fetchJira: (key: string) => Promise<JiraResult>,
): Promise<{ tasks: TaskFacts[]; error?: string }> {
  const tasks: TaskFacts[] = [];
  for (const key of keys) {
    const found = await fetchJira(key);
    if (!found.ok) {
      // A key Jira does not know is just prose; anything else is an outage.
      if (found.kind === "not_found") continue;
      return { tasks: [], error: found.reason };
    }
    const issue = found.issue;
    if (!isSamePerson(member, { name: issue.assigneeName, email: issue.assigneeEmail })) continue;

    let description = issue.description;
    if ((description?.length ?? 0) < MIN_DESCRIPTION_CHARS && issue.parentKey) {
      // A sub-task is documented by its parent.
      const parent = await fetchJira(issue.parentKey);
      if (parent.ok) description = parent.issue.description ?? description;
      else if (parent.kind !== "not_found") return { tasks: [], error: parent.reason };
    }
    tasks.push(taskFacts(issue, member, description, date, config.timeZone));
  }
  return { tasks };
}

function taskFacts(
  issue: JiraIssue,
  member: { name: string; email: string },
  description: string | null,
  date: string,
  timeZone: string,
): TaskFacts {
  const comments = issue.comments
    .map((c) => ({ c, day: jiraDateIn(c.created, timeZone) }))
    // Only what existed on the scoring day: a later comment must not make an
    // earlier day's comment look like a repeat when the day is re-scored.
    .filter(({ day }) => day !== null && day <= date)
    .map(({ c, day }) => ({
      text: c.text,
      byMember: isSamePerson(member, { name: c.authorName, email: c.authorEmail }),
      onDate: day === date,
      hasMedia: c.hasMedia,
    }));
  return {
    key: issue.key,
    status: taskStatusOf(issue.statusName, issue.statusCategory),
    description,
    devPanelCommit: issue.devPanelCommit,
    comments,
  };
}

/** Upserts the day. Returns true when an existing good row was kept instead. */
async function store(
  userId: string,
  organizationId: string,
  date: string,
  result: ScoreResult,
): Promise<boolean> {
  const dbDate = toDbDate(date);
  if (result.status === "NOT_SCORED" && isOutage(result.reason)) {
    const existing = await prisma.scoreDay.findUnique({
      where: { userId_date: { userId, date: dbDate } },
      select: { status: true },
    });
    if (existing?.status === ScoreStatus.SCORED) return true;
  }

  const data = {
    organizationId,
    status: result.status === "SCORED" ? ScoreStatus.SCORED : ScoreStatus.NOT_SCORED,
    reason: result.reason,
    attendance: result.attendance,
    checkinPts: result.checkinPts,
    pickedPts: result.pickedPts,
    descriptionPts: result.descriptionPts,
    commitPts: result.commitPts,
    commentPts: result.commentPts,
    deliveryPts: result.deliveryPts,
    coordinationPts: null,
    process: result.process,
    delivery: result.delivery,
    total: result.total,
    band: result.band,
    tasksPicked: result.tasksPicked,
    tasksDone: result.tasksDone,
    tasksCredit: result.tasksCredit,
    volumeFactor: null,
    pickedTasks: result.pickedTasks,
    flags: result.flags,
    computedAt: new Date(),
  };
  await prisma.scoreDay.upsert({
    where: { userId_date: { userId, date: dbDate } },
    create: { userId, date: dbDate, ...data },
    update: data,
  });
  return false;
}

/* ------------------------------------------------------------------- reads -- */

export type ScoreDayView = {
  userId: string;
  name: string;
  date: string;
  status: "SCORED" | "NOT_SCORED";
  reason: string | null;
  attendance: string;
  checkinPts: number | null;
  pickedPts: number | null;
  descriptionPts: number | null;
  commitPts: number | null;
  commentPts: number | null;
  deliveryPts: number | null;
  process: number | null;
  delivery: number | null;
  total: number | null;
  band: string | null;
  pickedTasks: string[];
  flags: string[];
};

export type ScoreMonth = {
  year: number;
  month: number;
  average: number | null;
  days: ScoreDayView[];
};

type Row = Awaited<ReturnType<typeof prisma.scoreDay.findMany>>[number] & { user: { name: string } };

function toView(row: Row): ScoreDayView {
  return {
    userId: row.userId,
    name: row.user.name,
    date: fromDbDate(row.date),
    status: row.status,
    reason: row.reason,
    attendance: row.attendance,
    checkinPts: row.checkinPts,
    pickedPts: row.pickedPts,
    descriptionPts: row.descriptionPts,
    commitPts: row.commitPts,
    commentPts: row.commentPts,
    deliveryPts: row.deliveryPts,
    process: row.process,
    delivery: row.delivery,
    total: row.total,
    band: row.band,
    pickedTasks: row.pickedTasks,
    flags: row.flags,
  };
}

function monthRange(year: number, month: number): { gte: Date; lt: Date } {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new HttpError(400, "Choose a valid month.");
  }
  return { gte: new Date(Date.UTC(year, month - 1, 1)), lt: new Date(Date.UTC(year, month, 1)) };
}

/**
 * The caller's own month. Takes no user id, deliberately: the person is the
 * session, so there is nothing in a URL for a member to change into a
 * colleague's.
 */
export async function listOwnScoreDays(actor: Actor, year: number, month: number): Promise<ScoreMonth> {
  if (actor.role === Role.SUPERADMIN || actor.organizationId === null) {
    throw new HttpError(403, "Your role does not permit this action.");
  }
  const rows = await prisma.scoreDay.findMany({
    where: { userId: actor.id, organizationId: actor.organizationId, date: monthRange(year, month) },
    include: { user: { select: { name: true } } },
    orderBy: [{ date: "asc" }],
  });
  const days = rows.map((r) => toView(r as Row));
  return { year, month, average: periodAverage(days), days };
}

/** Every member's month in the caller's organization (every organization for a SuperAdmin). */
export async function listOrgScoreDays(actor: Actor, year: number, month: number): Promise<ScoreMonth> {
  if (!canListScores(actor)) throw new HttpError(403, "Your role does not permit this action.");
  const organizationId = visibleOrgId(actor);
  const rows = await prisma.scoreDay.findMany({
    where: { ...(organizationId ? { organizationId } : {}), date: monthRange(year, month) },
    include: { user: { select: { name: true } } },
    orderBy: [{ date: "asc" }],
  });
  const days = rows.map((r) => toView(r as Row));
  return { year, month, average: periodAverage(days), days };
}

/** One member's average over a set of days, for the admin's people list. */
export function averageFor(days: ScoreDayView[], userId: string): number | null {
  return periodAverage(days.filter((d) => d.userId === userId));
}
