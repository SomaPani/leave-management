import {
  CHECKIN_PTS,
  COMMENT_PTS,
  COMMIT_PTS,
  DELIVERY_DONE,
  DELIVERY_IN_PROGRESS,
  DELIVERY_IN_REVIEW,
  DELIVERY_IN_REVIEW_WITH_COMMIT,
  DELIVERY_PTS,
  DESCRIPTION_PTS,
  MIN_COMMENT_CHARS,
  MIN_DESCRIPTION_CHARS,
  PICKED_PTS,
  bandFor,
} from "@/lib/score-rules";

/**
 * One member's score for one day, from facts already read out of Slack and
 * Jira. Pure on purpose: no clock, no network, no randomness, so the same
 * facts always give the same score and every rule can be pinned by a test.
 *
 * Not Scored is never zero. A day nobody could measure (leave, a weekend, a
 * Slack or Jira failure) comes back with every number null; only an Absent
 * day is a real 0.
 */

export type DayAttendance = "Present" | "Half Day" | "Absent" | "Leave" | "Weekend" | "Holiday" | "Unknown";

/** Where a task stands, reduced from Jira's status name and category. */
export type TaskStatus = "DONE" | "IN_REVIEW" | "IN_PROGRESS" | "OTHER";

export type CommentFacts = {
  text: string;
  byMember: boolean;
  /** Created on the scoring date. */
  onDate: boolean;
  hasMedia: boolean;
};

/** A task Jira confirmed exists and is assigned to the member. */
export type TaskFacts = {
  key: string;
  status: TaskStatus;
  /** Plain text, already inherited from the parent where the task has none. */
  description: string | null;
  /** A commit, branch or pull request in Jira's development panel. */
  devPanelCommit: boolean;
  comments: CommentFacts[];
};

export type ScoreFacts = {
  attendance: DayAttendance;
  /** A post in the check-in channel before the cutoff. */
  checkedIn: boolean;
  tasks: TaskFacts[];
  slackError?: string;
  jiraError?: string;
};

export type ScoreResult = {
  status: "SCORED" | "NOT_SCORED";
  reason: string | null;
  attendance: DayAttendance;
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
  tasksPicked: number | null;
  tasksDone: number | null;
  tasksCredit: number | null;
  pickedTasks: string[];
  flags: string[];
};

/* ---------------------------------------------------------------- checks -- */

const COMMIT_URL = /\/commits?\/[0-9a-f]{7,40}(?![0-9a-z])/i;
// 7-40 hex characters with at least one digit and one letter a-f, standing
// alone, so a plain number such as 1234567 is not taken for a commit.
const COMMIT_TOKEN = /(?<![A-Za-z0-9-])(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}(?![A-Za-z0-9-])/i;

export function hasCommitReference(text: string): boolean {
  return COMMIT_URL.test(text) || COMMIT_TOKEN.test(text);
}

export function taskStatusOf(name: string, categoryKey: string): TaskStatus {
  if (categoryKey === "done") return "DONE";
  if (/review/i.test(name)) return "IN_REVIEW";
  if (categoryKey === "indeterminate") return "IN_PROGRESS";
  return "OTHER";
}

const normalise = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

function hasCommit(task: TaskFacts): boolean {
  return task.devPanelCommit || task.comments.some((c) => hasCommitReference(c.text));
}

function hasDescription(task: TaskFacts): boolean {
  return (task.description?.trim().length ?? 0) >= MIN_DESCRIPTION_CHARS;
}

function hasComment(task: TaskFacts): boolean {
  const earlier = new Set(
    task.comments.filter((c) => c.byMember && !c.onDate).map((c) => normalise(c.text)),
  );
  return task.comments.some((c) => {
    if (!c.byMember || !c.onDate) return false;
    if (c.hasMedia) return true;
    const text = normalise(c.text);
    return text.length >= MIN_COMMENT_CHARS && !earlier.has(text);
  });
}

function deliveryShare(task: TaskFacts): number {
  switch (task.status) {
    case "DONE":
      return DELIVERY_DONE;
    case "IN_REVIEW":
      return hasCommit(task) ? DELIVERY_IN_REVIEW_WITH_COMMIT : DELIVERY_IN_REVIEW;
    case "IN_PROGRESS":
      return DELIVERY_IN_PROGRESS;
    default:
      return 0;
  }
}

const round = (n: number) => Math.round(n * 100) / 100;

/* ----------------------------------------------------------------- score -- */

function notScored(attendance: DayAttendance, reason: string): ScoreResult {
  return {
    status: "NOT_SCORED",
    reason,
    attendance,
    checkinPts: null,
    pickedPts: null,
    descriptionPts: null,
    commitPts: null,
    commentPts: null,
    deliveryPts: null,
    process: null,
    delivery: null,
    total: null,
    band: null,
    tasksPicked: null,
    tasksDone: null,
    tasksCredit: null,
    pickedTasks: [],
    flags: [],
  };
}

export function scoreDay(facts: ScoreFacts): ScoreResult {
  const { attendance } = facts;

  if (attendance === "Absent") {
    return {
      ...notScored(attendance, ""),
      status: "SCORED",
      reason: null,
      checkinPts: 0,
      pickedPts: 0,
      descriptionPts: 0,
      commitPts: 0,
      commentPts: 0,
      deliveryPts: 0,
      process: 0,
      delivery: 0,
      total: 0,
      band: bandFor(0),
      tasksPicked: 0,
      tasksDone: 0,
      tasksCredit: 0,
    };
  }
  if (attendance === "Leave" || attendance === "Weekend" || attendance === "Holiday") {
    return notScored(attendance, attendance.toLowerCase());
  }
  if (attendance === "Unknown") return notScored(attendance, "no attendance mark");
  if (facts.slackError) return notScored(attendance, facts.slackError);
  if (facts.jiraError) return notScored(attendance, facts.jiraError);

  const tasks = facts.tasks;
  const count = tasks.length;
  const average = (points: number, passes: (t: TaskFacts) => boolean) =>
    count === 0 ? 0 : round((points * tasks.filter(passes).length) / count);

  const checkinPts = facts.checkedIn ? CHECKIN_PTS : 0;
  const pickedPts = count > 0 ? PICKED_PTS : 0;
  const descriptionPts = average(DESCRIPTION_PTS, hasDescription);
  const commitPts = average(COMMIT_PTS, hasCommit);
  const commentPts = average(COMMENT_PTS, hasComment);

  const credit = tasks.reduce((sum, t) => sum + deliveryShare(t), 0);
  const deliveryPts = count === 0 ? 0 : round((DELIVERY_PTS * credit) / count);

  const process = round(checkinPts + pickedPts + descriptionPts + commitPts + commentPts);
  const total = round(process + deliveryPts);

  const flags: string[] = [];
  if (attendance === "Half Day") flags.push("half_day");
  if (count === 0) flags.push("no_tasks");

  return {
    status: "SCORED",
    reason: null,
    attendance,
    checkinPts,
    pickedPts,
    descriptionPts,
    commitPts,
    commentPts,
    deliveryPts,
    process,
    delivery: deliveryPts,
    total,
    band: bandFor(total),
    tasksPicked: count,
    tasksDone: tasks.filter((t) => t.status === "DONE").length,
    tasksCredit: round(credit),
    pickedTasks: tasks.map((t) => t.key),
    flags,
  };
}

/* --------------------------------------------------------------- periods -- */

export type PeriodDay = { status: "SCORED" | "NOT_SCORED"; attendance: string; total: number | null };

/**
 * The average of a period's days. Not Scored days are dropped entirely, a Half
 * Day counts at half weight, and an empty period is null: not 0, and it must
 * not be shown as 0.
 */
export function periodAverage(days: PeriodDay[]): number | null {
  let weighted = 0;
  let weight = 0;
  for (const day of days) {
    if (day.status !== "SCORED" || day.total === null) continue;
    const w = day.attendance === "Half Day" ? 0.5 : 1;
    weighted += day.total * w;
    weight += w;
  }
  return weight === 0 ? null : Math.round((weighted / weight) * 100) / 100;
}
