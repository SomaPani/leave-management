import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Role } from "@/generated/prisma/enums";
import type { Actor } from "@/lib/rbac";

/**
 * The Server Action behind the Apply screen.
 *
 * Same approach as holiday-actions.test.ts: the action is a plain async
 * function over `FormData`, so it is called directly. `redirect` and
 * `revalidatePath` are stubbed — the first records where the action sent the
 * caller and throws the way the real one does, which is how success
 * (`/requests?r=`) and failure (`?error=`) are both asserted.
 */

const { actorRef, nav, sendLeaveDecisionEmail } = vi.hoisted(() => ({
  actorRef: { current: null as Actor | null },
  nav: { redirectedTo: "", revalidated: [] as string[] },
  sendLeaveDecisionEmail: vi.fn<(id: string) => Promise<void>>(async () => undefined),
}));

// `after(fn)` runs `fn` at once here, so "was an email scheduled" is just
// "was the notifier called". The notifier itself has its own tests.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => {
    void task();
  },
}));

vi.mock("@/lib/leave-notifications", () => ({ sendLeaveDecisionEmail }));

vi.mock("@/lib/auth", () => ({
  currentActor: async () => actorRef.current,
  auth: async () => null,
  handlers: { GET: () => new Response(), POST: () => new Response() },
  signIn: async () => undefined,
  signOut: async () => undefined,
}));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    nav.redirectedTo = url;
    throw new Error("NEXT_REDIRECT");
  },
}));

vi.mock("next/cache", () => ({
  revalidatePath: (path: string) => nav.revalidated.push(path),
}));

const { prisma } = await import("@/lib/prisma");
const actions = await import("@/lib/leave-actions");
const requests = await import("@/lib/leave-service");
const { todayIso } = await import("@/lib/attendance");
const { addDays } = await import("@/lib/date");

const RUN = `lvact-${Date.now().toString(36)}`;
const email = (local: string) => `${RUN}-${local}@example.test`;

let orgId = "";
let adminId = "";
let memberId = "";
let casualId = "";
let shortId = "";
let member: Actor;

beforeAll(async () => {
  const org = await prisma.organization.create({ data: { name: `${RUN} Org` } });
  orgId = org.id;

  const admin = await prisma.user.create({
    data: {
      name: "Act Admin",
      email: email("admin"),
      passwordHash: "x",
      role: Role.ADMIN,
      organizationId: orgId,
    },
  });
  adminId = admin.id;

  const person = await prisma.user.create({
    data: {
      name: "Act Member",
      email: email("member"),
      passwordHash: "x",
      role: Role.MEMBER,
      organizationId: orgId,
      managerId: admin.id,
    },
  });
  memberId = person.id;
  member = { id: memberId, role: Role.MEMBER, organizationId: orgId };

  const casual = await prisma.leavePolicy.create({
    data: {
      organizationId: orgId,
      name: "Casual",
      allowance: 6,
      effectiveFrom: new Date("2026-01-01"),
    },
  });
  casualId = casual.id;

  const short = await prisma.leavePolicy.create({
    data: {
      organizationId: orgId,
      name: "Short leave",
      allowance: 4,
      unit: "USES",
      effectiveFrom: new Date("2026-01-01"),
      position: 20,
    },
  });
  shortId = short.id;
});

afterAll(async () => {
  await prisma.leaveRequest.deleteMany({ where: { organizationId: orgId } });
  await prisma.leavePolicy.deleteMany({ where: { organizationId: orgId } });
  await prisma.user.deleteMany({ where: { organizationId: orgId } });
  await prisma.organization.delete({ where: { id: orgId } });
  await prisma.$disconnect();
});

const adminActor = (): Actor => ({
  id: adminId,
  role: Role.ADMIN,
  organizationId: orgId,
});

beforeEach(async () => {
  await prisma.leaveRequest.deleteMany({ where: { organizationId: orgId } });
  actorRef.current = member;
  nav.redirectedTo = "";
  nav.revalidated = [];
  sendLeaveDecisionEmail.mockClear();
});

/** Runs the action and reports where it redirected. */
async function run(fields: Record<string, string>): Promise<string> {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);

  nav.redirectedTo = "";
  await expect(actions.submitLeaveRequestAction(form)).rejects.toThrow(
    "NEXT_REDIRECT",
  );
  return nav.redirectedTo;
}

/** The message an action attached to its redirect, decoded. */
function errorIn(url: string): string | null {
  const query = url.split("?")[1];
  return query ? new URLSearchParams(query).get("error") : null;
}

describe("submitting a leave request", () => {
  it("writes the row and comes back with its id", async () => {
    const url = await run({
      policyId: casualId,
      from: "",
      startDate: "2026-09-07",
      endDate: "2026-09-09",
      reason: "Family thing",
    });

    const stored = await prisma.leaveRequest.findFirst({
      where: { userId: memberId },
      select: { id: true, cost: true, status: true },
    });

    expect(stored).toMatchObject({ cost: 3, status: "PENDING" });
    expect(url).toBe(`/requests?r=${stored?.id}`);
    expect(nav.revalidated).toContain("/requests");
  });

  it("treats a disabled To field — which submits nothing — as a one-day request", async () => {
    await run({ policyId: casualId, startDate: "2026-09-07" });

    const stored = await prisma.leaveRequest.findFirst({
      where: { userId: memberId },
      select: { startDate: true, endDate: true },
    });
    expect(stored?.startDate).toEqual(stored?.endDate);
  });

  it("comes back to /apply with a readable message on an overlap", async () => {
    await run({ policyId: casualId, startDate: "2026-09-07", endDate: "2026-09-09" });

    const url = await run({
      policyId: casualId,
      startDate: "2026-09-08",
      endDate: "2026-09-10",
    });

    expect(url.startsWith("/apply?error=")).toBe(true);
    expect(errorIn(url)).toBe("You already have a request covering those dates.");
    expect(await prisma.leaveRequest.count({ where: { userId: memberId } })).toBe(1);
  });

  it("reports a reversed range rather than storing it", async () => {
    const url = await run({
      policyId: casualId,
      startDate: "2026-09-09",
      endDate: "2026-09-07",
    });

    expect(errorIn(url)).toBe('"endDate" must not be earlier than "startDate".');
    expect(await prisma.leaveRequest.count({ where: { userId: memberId } })).toBe(0);
  });

  it("reports a missing leave type", async () => {
    const url = await run({ startDate: "2026-09-07" });
    expect(errorIn(url)).toBe('"policyId" is required.');
  });

  it("re-authenticates rather than trusting the proxy", async () => {
    actorRef.current = null;

    const url = await run({ policyId: casualId, startDate: "2026-09-07" });

    expect(errorIn(url)).toBe("You must be signed in.");
    expect(await prisma.leaveRequest.count({ where: { userId: memberId } })).toBe(0);
  });
});

describe("reviewLeaveRequestAction", () => {
  it("approves and returns to the filter it came from", async () => {
    actorRef.current = member;
    const filed = await requests.createOwnLeaveRequest(member, {
      policyId: casualId,
      startDate: "2027-02-01",
      endDate: "2027-02-02",
      startTime: null,
      endTime: null,
      reason: null,
    });

    actorRef.current = adminActor();
    const form = new FormData();
    form.set("requestId", filed.id);
    form.set("intent", "approve");
    form.set("filter", "pending");
    form.set("note", "Fine.");

    await expect(actions.reviewLeaveRequestAction(form)).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(nav.redirectedTo).toBe(`/approvals?filter=pending&r=${filed.id}`);
    expect(nav.revalidated).toContain("/approvals");
  });

  it("puts a refusal back on the screen as a readable message", async () => {
    actorRef.current = member;
    const filed = await requests.createOwnLeaveRequest(member, {
      policyId: casualId,
      startDate: "2027-02-08",
      endDate: "2027-02-09",
      startTime: null,
      endTime: null,
      reason: null,
    });

    actorRef.current = adminActor();
    const form = new FormData();
    form.set("requestId", filed.id);
    form.set("intent", "reject");
    form.set("filter", "pending");
    form.set("note", "");

    await expect(actions.reviewLeaveRequestAction(form)).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(nav.redirectedTo).toContain("error=");
    expect(decodeURIComponent(nav.redirectedTo)).toContain("needs a reason");
  });
});

describe("reviewLeaveRequestAction — the member's email", () => {
  async function fileOne(startDate: string) {
    actorRef.current = member;
    return requests.createOwnLeaveRequest(member, {
      policyId: casualId,
      startDate,
      endDate: startDate,
      startTime: null,
      endTime: null,
      reason: null,
    });
  }

  async function decide(requestId: string, intent: string, note = "") {
    const form = new FormData();
    form.set("requestId", requestId);
    form.set("intent", intent);
    form.set("filter", "pending");
    form.set("note", note);
    await expect(actions.reviewLeaveRequestAction(form)).rejects.toThrow("NEXT_REDIRECT");
  }

  it("schedules one email for an approval", async () => {
    const filed = await fileOne("2027-03-01");
    actorRef.current = adminActor();

    await decide(filed.id, "approve");

    expect(sendLeaveDecisionEmail).toHaveBeenCalledOnce();
    expect(sendLeaveDecisionEmail).toHaveBeenCalledWith(filed.id);
  });

  it("schedules one email for a rejection with a reason", async () => {
    const filed = await fileOne("2027-03-02");
    actorRef.current = adminActor();

    await decide(filed.id, "reject", "Deadline week");

    expect(sendLeaveDecisionEmail).toHaveBeenCalledOnce();
    expect(sendLeaveDecisionEmail).toHaveBeenCalledWith(filed.id);
  });

  it("sends nothing when a rejection has no reason", async () => {
    const filed = await fileOne("2027-03-03");
    actorRef.current = adminActor();

    await decide(filed.id, "reject", "");

    expect(nav.redirectedTo).toContain("error=");
    expect(sendLeaveDecisionEmail).not.toHaveBeenCalled();
  });

  it("sends nothing for another organization's admin", async () => {
    const filed = await fileOne("2027-03-04");
    const other = await prisma.organization.create({ data: { name: `${RUN} Other` } });
    try {
      actorRef.current = { id: adminId, role: Role.ADMIN, organizationId: other.id };

      await decide(filed.id, "approve");

      expect(nav.redirectedTo).toContain("error=");
      expect(sendLeaveDecisionEmail).not.toHaveBeenCalled();
    } finally {
      await prisma.organization.delete({ where: { id: other.id } });
    }
  });

  it("sends nothing the second time a request is decided", async () => {
    const filed = await fileOne("2027-03-05");
    actorRef.current = adminActor();

    await decide(filed.id, "approve");
    await decide(filed.id, "reject", "Changed my mind");

    expect(nav.redirectedTo).toContain("error=");
    expect(sendLeaveDecisionEmail).toHaveBeenCalledOnce();
  });

  it("sends nothing when the member withdraws", async () => {
    const filed = await fileOne("2027-03-08");
    const form = new FormData();
    form.set("requestId", filed.id);

    await expect(actions.withdrawOwnRequestAction(form)).rejects.toThrow("NEXT_REDIRECT");

    expect(sendLeaveDecisionEmail).not.toHaveBeenCalled();
  });
});

describe("withdrawOwnRequestAction", () => {
  it("withdraws and returns to the request", async () => {
    actorRef.current = member;
    const filed = await requests.createOwnLeaveRequest(member, {
      policyId: casualId,
      startDate: "2027-02-15",
      endDate: "2027-02-16",
      startTime: null,
      endTime: null,
      reason: null,
    });

    const form = new FormData();
    form.set("requestId", filed.id);

    await expect(actions.withdrawOwnRequestAction(form)).rejects.toThrow(
      "NEXT_REDIRECT",
    );

    expect(nav.redirectedTo).toBe(`/requests?r=${filed.id}`);
    expect(nav.revalidated).toContain("/requests");
  });
});

describe("submitLeaveRequestAction — short leave", () => {
  /**
   * The action needs no code of its own for this: it already hands
   * `formBody(form)` to `leaveRequestInputFrom`. That is an assumption, and
   * an untested assumption about the one seam between the browser and the
   * service is the one worth pinning.
   */
  it("files a short leave with both times and sends the member to /requests", async () => {
    await run({
      policyId: shortId,
      startDate: todayIso(),
      startTime: "15:00",
      endTime: "17:00",
      reason: "Dentist",
    });

    const stored = await prisma.leaveRequest.findFirst({
      where: { userId: memberId, policyId: shortId },
      select: { startTime: true, endTime: true, cost: true },
    });
    expect(stored).toMatchObject({ startTime: 900, endTime: 1020, cost: 1 });
  });

  it("sends a four-hour refusal back to /apply with the message", async () => {
    const url = await run({
      policyId: shortId,
      startDate: todayIso(),
      startTime: "09:00",
      endTime: "14:00",
    });

    expect(url).toContain("/apply?error=");
    expect(errorIn(url)).toContain("four hours");
  });

  it("sends a date that is not today back to /apply", async () => {
    const url = await run({
      policyId: shortId,
      startDate: addDays(todayIso(), 1),
      startTime: "15:00",
      endTime: "17:00",
    });

    expect(errorIn(url)).toContain("today");
  });
});
