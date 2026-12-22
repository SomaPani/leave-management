import { describe, expect, it } from "vitest";

import {
  type ScoreFacts,
  type TaskFacts,
  hasCommitReference,
  scoreDay,
  taskStatusOf,
} from "@/lib/score-calc";

const LONG = "A description that is comfortably longer than thirty characters.";
const COMMENT = "Pushed the fix and verified the flow end to end.";

function task(over: Partial<TaskFacts> = {}): TaskFacts {
  return {
    key: "HIR-72",
    status: "DONE",
    description: LONG,
    devPanelCommit: true,
    comments: [{ text: COMMENT, byMember: true, onDate: true, hasMedia: false }],
    ...over,
  };
}

function facts(over: Partial<ScoreFacts> = {}): ScoreFacts {
  return { attendance: "Present", checkedIn: true, tasks: [task()], ...over };
}

describe("scoreDay", () => {
  it("gives a perfect day 100", () => {
    const r = scoreDay(facts());
    expect(r.status).toBe("SCORED");
    expect(r.total).toBe(100);
    expect(r.process).toBe(40);
    expect(r.delivery).toBe(60);
    expect(r.pickedTasks).toEqual(["HIR-72"]);
  });

  it("leaves a day with no attendance mark Not Scored, never zero", () => {
    const r = scoreDay(facts({ attendance: "Unknown", checkedIn: false }));
    expect(r.status).toBe("NOT_SCORED");
    expect(r.reason).toBe("no attendance mark");
    expect(r.total).toBeNull();
  });

  it("scores Absent as a real zero, with no further checks", () => {
    const r = scoreDay(facts({ attendance: "Absent", slackError: "boom" }));
    expect(r.status).toBe("SCORED");
    expect(r.total).toBe(0);
    expect(r.checkinPts).toBe(0);
  });

  it.each(["Leave", "Weekend", "Holiday"] as const)("does not score %s", (attendance) => {
    const r = scoreDay(facts({ attendance }));
    expect(r.status).toBe("NOT_SCORED");
    expect(r.total).toBeNull();
    expect(r.checkinPts).toBeNull();
    expect(r.reason).toBe(attendance.toLowerCase());
  });

  it("does not score a day when Slack or Jira failed", () => {
    expect(scoreDay(facts({ slackError: "slack: not_in_channel" })).reason).toBe("slack: not_in_channel");
    const r = scoreDay(facts({ jiraError: "jira: 503" }));
    expect(r.status).toBe("NOT_SCORED");
    expect(r.reason).toBe("jira: 503");
    expect(r.total).toBeNull();
  });

  it("scores the process checks but not check-in when nobody posted", () => {
    const r = scoreDay(facts({ checkedIn: false }));
    expect(r.checkinPts).toBe(0);
    expect(r.total).toBe(90);
  });

  it("keeps only check-in when no task is confirmed", () => {
    const r = scoreDay(facts({ tasks: [] }));
    expect(r.total).toBe(10);
    expect(r.flags).toContain("no_tasks");
    expect(r.pickedTasks).toEqual([]);
  });

  it("fails a short description", () => {
    expect(scoreDay(facts({ tasks: [task({ description: "fix" })] })).descriptionPts).toBe(0);
    expect(scoreDay(facts({ tasks: [task({ description: null })] })).descriptionPts).toBe(0);
  });

  it("fails a comment by someone else, from another day, or too short", () => {
    const bad = (c: Partial<TaskFacts["comments"][number]>) =>
      scoreDay(
        facts({
          tasks: [
            task({ comments: [{ text: COMMENT, byMember: true, onDate: true, hasMedia: false, ...c }] }),
          ],
        }),
      ).commentPts;
    expect(bad({ byMember: false })).toBe(0);
    expect(bad({ onDate: false })).toBe(0);
    expect(bad({ text: "ok" })).toBe(0);
  });

  it("counts a screenshot comment with no text", () => {
    const r = scoreDay(
      facts({ tasks: [task({ comments: [{ text: "", byMember: true, onDate: true, hasMedia: true }] })] }),
    );
    expect(r.commentPts).toBe(10);
  });

  it("fails a comment that repeats the member's earlier one", () => {
    const r = scoreDay(
      facts({
        tasks: [
          task({
            comments: [
              { text: "  " + COMMENT.toUpperCase() + " ", byMember: true, onDate: true, hasMedia: false },
              { text: COMMENT, byMember: true, onDate: false, hasMedia: false },
            ],
          }),
        ],
      }),
    );
    expect(r.commentPts).toBe(0);
  });

  it("takes a commit from the dev panel or from any comment", () => {
    const noPanel = task({ devPanelCommit: false, comments: [] });
    expect(scoreDay(facts({ tasks: [noPanel] })).commitPts).toBe(0);
    const inComment = task({
      devPanelCommit: false,
      comments: [
        { text: "see https://github.com/x/y/commit/1a2b3c4d5e", byMember: false, onDate: false, hasMedia: false },
      ],
    });
    expect(scoreDay(facts({ tasks: [inComment] })).commitPts).toBe(5);
  });

  it("pays delivery by status, lifting In Review with a commit", () => {
    const d = (t: Partial<TaskFacts>) => scoreDay(facts({ tasks: [task(t)] })).delivery;
    expect(d({ status: "DONE" })).toBe(60);
    expect(d({ status: "IN_REVIEW", devPanelCommit: true })).toBe(60);
    expect(d({ status: "IN_REVIEW", devPanelCommit: false, comments: [] })).toBe(30);
    expect(d({ status: "IN_PROGRESS" })).toBe(15);
    expect(d({ status: "OTHER" })).toBe(0);
  });

  it("averages per-task checks, so more tasks do not mean more points", () => {
    const good = task({ key: "HIR-1" });
    const bad = task({ key: "HIR-2", status: "OTHER", description: null, devPanelCommit: false, comments: [] });
    const r = scoreDay(facts({ tasks: [good, bad] }));
    expect(r.descriptionPts).toBe(5);
    expect(r.commitPts).toBe(2.5);
    expect(r.commentPts).toBe(5);
    expect(r.deliveryPts).toBe(30);
    expect(r.pickedTasks).toEqual(["HIR-1", "HIR-2"]);
    expect(r.tasksDone).toBe(1);
  });

  it("flags a half day but still scores it", () => {
    const r = scoreDay(facts({ attendance: "Half Day" }));
    expect(r.status).toBe("SCORED");
    expect(r.flags).toContain("half_day");
  });

  it("is deterministic", () => {
    expect(scoreDay(facts())).toEqual(scoreDay(facts()));
  });
});

describe("hasCommitReference", () => {
  it("finds a commit url and a hex id, not a Jira key or a plain word", () => {
    expect(hasCommitReference("https://github.com/o/r/commit/abc1234")).toBe(true);
    expect(hasCommitReference("fixed in 9f2c1ab")).toBe(true);
    expect(hasCommitReference("deadbeef")).toBe(false);
    expect(hasCommitReference("HIR-72 and 1234567")).toBe(false);
    expect(hasCommitReference("nothing here")).toBe(false);
  });
});

describe("taskStatusOf", () => {
  it("maps Jira status to a delivery stage", () => {
    expect(taskStatusOf("Done", "done")).toBe("DONE");
    expect(taskStatusOf("In Review", "indeterminate")).toBe("IN_REVIEW");
    expect(taskStatusOf("Code review", "indeterminate")).toBe("IN_REVIEW");
    expect(taskStatusOf("In Progress", "indeterminate")).toBe("IN_PROGRESS");
    expect(taskStatusOf("To Do", "new")).toBe("OTHER");
  });
});

describe("periodAverage", () => {
  it("drops Not Scored days and weights a Half Day at 0.5", async () => {
    const { periodAverage } = await import("@/lib/score-calc");
    expect(
      periodAverage([
        { status: "SCORED", attendance: "Present", total: 100 },
        { status: "SCORED", attendance: "Half Day", total: 40 },
        { status: "NOT_SCORED", attendance: "Leave", total: null },
      ]),
    ).toBe(80);
  });

  it("keeps a real zero in the average", async () => {
    const { periodAverage } = await import("@/lib/score-calc");
    expect(
      periodAverage([
        { status: "SCORED", attendance: "Present", total: 100 },
        { status: "SCORED", attendance: "Absent", total: 0 },
      ]),
    ).toBe(50);
  });

  it("is null, not 0, when nothing was scored", async () => {
    const { periodAverage } = await import("@/lib/score-calc");
    expect(periodAverage([])).toBeNull();
    expect(periodAverage([{ status: "NOT_SCORED", attendance: "Leave", total: null }])).toBeNull();
  });
});
