import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AttendanceStatus, Role } from "@/generated/prisma/enums";
import type { JiraIssue, JiraResult } from "@/lib/jira";
import { prisma } from "@/lib/prisma";
import type { Actor } from "@/lib/rbac";
import type { ScoreConfig, ScoreDeps } from "@/lib/score-service";

const { runScores, listOwnScoreDays, listOrgScoreDays } = await import("@/lib/score-service");

/**
 * The score run against the Dockerized Postgres, with Slack and Jira replaced
 * by in-memory fakes: the reads, the upsert, the outage rule and the scoping.
 */
const RUN = `sc-${Date.now().toString(36)}`;
const DAY = "2026-12-14"; // Monday
const SUNDAY = "2026-12-13";

const CONFIG: ScoreConfig = {
  channel: "C-TEST",
  projectPrefixes: ["HIR"],
  cutoffHour: 18,
  windowDays: 1,
  timeZone: "UTC",
};

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const at = (iso: string, hour: number) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8), hour) / 1000;

let orgId = "";
let otherOrgId = "";
let admin: Actor;
let ashaActor: Actor;
let asha = { id: "", email: "" };
let ravi = { id: "", email: "" };
let otherMember = { id: "", email: "" };
let nina = { id: "", email: "" };
let ids: string[] = [];

const ISSUE: JiraIssue = {
  key: "HIR-72",
  id: "1",
  statusName: "Done",
  statusCategory: "done",
  assigneeName: "Asha Rao",
  assigneeEmail: null,
  description: "A description that is comfortably longer than thirty characters.",
  parentKey: null,
  devPanelCommit: true,
  comments: [
    {
      authorName: "Asha Rao",
      authorEmail: null,
      created: `${DAY}T10:00:00.000+0000`,
      text: "Pushed the fix and verified the flow end to end.",
      hasMedia: false,
    },
  ],
};

let jiraDown = false;
let slackDown = false;

const deps: ScoreDeps = {
  readChannel: async () =>
    slackDown
      ? { ok: false, reason: "slack: not_in_channel" }
      : { ok: true, posts: [{ userId: "U-ASHA", text: "Check-in. Working on HIR-72 today.", ts: at(DAY, 9) }] },
  slackIdFor: async (email) => (email === asha.email ? "U-ASHA" : null),
  fetchIssue: async (key): Promise<JiraResult> =>
    jiraDown
      ? { ok: false, kind: "unavailable", reason: "jira: 503" }
      : key === "HIR-72"
        ? { ok: true, issue: ISSUE }
        : { ok: false, kind: "not_found", reason: "jira: 404" },
};

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `${RUN} Org` } })).id;
  otherOrgId = (await prisma.organization.create({ data: { name: `${RUN} Other` } })).id;

  const user = (name: string, role: Role, org: string) =>
    prisma.user.create({
      data: { name, email: `${RUN}-${name.replace(/\s/g, "").toLowerCase()}@example.test`, passwordHash: "x", role, organizationId: org },
    });

  const a = await user("Run Admin", Role.ADMIN, orgId);
  admin = { id: a.id, role: Role.ADMIN, organizationId: orgId };
  const asha_ = await user("Asha Rao", Role.MEMBER, orgId);
  asha = { id: asha_.id, email: asha_.email };
  ashaActor = { id: asha.id, role: Role.MEMBER, organizationId: orgId };
  const ravi_ = await user("Ravi Kumar", Role.MEMBER, orgId);
  ravi = { id: ravi_.id, email: ravi_.email };
  const other_ = await user("Other Person", Role.MEMBER, otherOrgId);
  otherMember = { id: other_.id, email: other_.email };
  const nina_ = await user("Nina Unmarked", Role.MEMBER, orgId);
  nina = { id: nina_.id, email: nina_.email };
  ids = [asha.id, ravi.id, otherMember.id, nina.id];

  // Ravi is absent; Asha and the other member are present, so they are scored from Slack.
  // Nina has no mark at all, so her day is Not Scored.
  await prisma.attendance.createMany({
    data: [
      { userId: ravi.id, organizationId: orgId, date: d(DAY), status: AttendanceStatus.ABSENT, markedById: a.id },
      { userId: asha.id, organizationId: orgId, date: d(DAY), status: AttendanceStatus.PRESENT, markedById: a.id },
      { userId: otherMember.id, organizationId: otherOrgId, date: d(DAY), status: AttendanceStatus.PRESENT, markedById: a.id },
    ],
  });
});

afterAll(async () => {
  for (const id of [orgId, otherOrgId]) {
    await prisma.scoreDay.deleteMany({ where: { organizationId: id } });
    await prisma.attendance.deleteMany({ where: { organizationId: id } });
    await prisma.user.deleteMany({ where: { organizationId: id } });
    await prisma.organization.delete({ where: { id } });
  }
  await prisma.$disconnect();
});

const row = (userId: string, date = DAY) => prisma.scoreDay.findUnique({ where: { userId_date: { userId, date: d(date) } } });

describe("runScores", () => {
  it("scores a member from Slack and Jira and stores one row", async () => {
    const summary = await runScores({ date: DAY, windowDays: 1, config: CONFIG, deps, userIds: ids });
    expect(summary.dates).toEqual([DAY]);

    const stored = await row(asha.id);
    expect(stored).toMatchObject({ status: "SCORED", total: 100, band: "Excellent", organizationId: orgId });
    expect(stored?.pickedTasks).toEqual(["HIR-72"]);
  });

  it("finds a Slack account through an email alias", async () => {
    const aliased = await runScores({
      date: DAY,
      windowDays: 1,
      dryRun: true,
      config: { ...CONFIG, slackEmailAliases: { [asha.email.toLowerCase()]: "other-slack@example.test" } },
      deps: { ...deps, slackIdFor: async (email) => (email === "other-slack@example.test" ? "U-ASHA" : null) },
      userIds: [asha.id],
    });
    expect(aliased.outcomes[0]).toMatchObject({ status: "SCORED", total: 100 });
  });

  it("leaves a member with no attendance mark Not Scored, never zero", async () => {
    expect(await row(nina.id)).toMatchObject({
      status: "NOT_SCORED",
      reason: "no attendance mark",
      total: null,
    });
  });

  it("gives an absent day a real zero and an unlinked Slack account Not Scored", async () => {
    expect(await row(ravi.id)).toMatchObject({ status: "SCORED", total: 0, attendance: "Absent" });
    expect(await row(otherMember.id)).toMatchObject({
      status: "NOT_SCORED",
      reason: "no slack account",
      total: null,
      checkinPts: null,
    });
  });

  it("stores a weekend as Not Scored", async () => {
    await runScores({ date: SUNDAY, windowDays: 1, config: CONFIG, deps, userIds: ids });
    expect(await row(asha.id, SUNDAY)).toMatchObject({ status: "NOT_SCORED", reason: "weekend" });
  });

  it("re-running updates the same row instead of adding one", async () => {
    await runScores({ date: DAY, windowDays: 1, config: CONFIG, deps, userIds: ids });
    expect(await prisma.scoreDay.count({ where: { userId: asha.id, date: d(DAY) } })).toBe(1);
  });

  it("does not overwrite a scored day when Jira is down", async () => {
    jiraDown = true;
    const summary = await runScores({ date: DAY, windowDays: 1, config: CONFIG, deps, userIds: [asha.id] });
    jiraDown = false;
    expect(summary.outcomes[0]).toMatchObject({ status: "NOT_SCORED", reason: "jira: 503", kept: true });
    expect(await row(asha.id)).toMatchObject({ status: "SCORED", total: 100 });
  });

  it("does not overwrite a scored day when Slack is down", async () => {
    slackDown = true;
    await runScores({ date: DAY, windowDays: 1, config: CONFIG, deps, userIds: [asha.id] });
    slackDown = false;
    expect(await row(asha.id)).toMatchObject({ status: "SCORED", total: 100 });
  });

  it("stores an outage as Not Scored when there was nothing before", async () => {
    await prisma.scoreDay.delete({ where: { userId_date: { userId: asha.id, date: d(DAY) } } });
    jiraDown = true;
    await runScores({ date: DAY, windowDays: 1, config: CONFIG, deps, userIds: [asha.id] });
    jiraDown = false;
    expect(await row(asha.id)).toMatchObject({ status: "NOT_SCORED", reason: "jira: 503", total: null });
    await runScores({ date: DAY, windowDays: 1, config: CONFIG, deps, userIds: [asha.id] });
    expect(await row(asha.id)).toMatchObject({ status: "SCORED", total: 100 });
  });

  it("writes nothing on a dry run", async () => {
    await prisma.scoreDay.delete({ where: { userId_date: { userId: asha.id, date: d(DAY) } } });
    const summary = await runScores({ date: DAY, windowDays: 1, config: CONFIG, deps, userIds: [asha.id], dryRun: true });
    expect(summary.outcomes[0].total).toBe(100);
    expect(await row(asha.id)).toBeNull();
    await runScores({ date: DAY, windowDays: 1, config: CONFIG, deps, userIds: [asha.id] });
  });
});

describe("reads", () => {
  it("shows a member only their own days, and averages them", async () => {
    const month = await listOwnScoreDays(ashaActor, 2026, 12);
    expect(month.days.every((x) => x.userId === asha.id)).toBe(true);
    expect(month.days.some((x) => x.date === DAY && x.total === 100)).toBe(true);
    expect(month.average).toBe(100);
  });

  it("shows an admin their own organization and nobody else's", async () => {
    const month = await listOrgScoreDays(admin, 2026, 12);
    const users = new Set(month.days.map((x) => x.userId));
    expect(users.has(asha.id)).toBe(true);
    expect(users.has(ravi.id)).toBe(true);
    expect(users.has(otherMember.id)).toBe(false);
    // Asha 100 and Ravi 0 average to 50; Not Scored days are left out.
    expect(month.average).toBe(50);
  });

  it("refuses a member the organization-wide read", async () => {
    await expect(listOrgScoreDays(ashaActor, 2026, 12)).rejects.toMatchObject({ status: 403 });
  });

  it("returns a null average for a month with nothing scored", async () => {
    const month = await listOwnScoreDays(ashaActor, 2025, 1);
    expect(month.days).toEqual([]);
    expect(month.average).toBeNull();
  });

  it("rejects an invalid month", async () => {
    await expect(listOwnScoreDays(ashaActor, 2026, 13)).rejects.toMatchObject({ status: 400 });
  });
});
