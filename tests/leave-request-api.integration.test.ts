import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Role } from "@/generated/prisma/enums";
import type { Actor } from "@/lib/rbac";

/**
 * `PATCH /api/leave-requests/[id]` and the member's email.
 *
 * A successful decision schedules exactly one email; a withdrawal and every
 * refusal schedule none. `after(fn)` runs `fn` at once here, and the notifier
 * is mocked — it has its own tests.
 */
const { actorRef, sendLeaveDecisionEmail } = vi.hoisted(() => ({
  actorRef: { current: null as Actor | null },
  sendLeaveDecisionEmail: vi.fn<(id: string) => Promise<void>>(async () => undefined),
}));

vi.mock("@/lib/auth", () => ({
  currentActor: async () => actorRef.current,
  auth: async () => null,
  handlers: { GET: () => new Response(), POST: () => new Response() },
  signIn: async () => undefined,
  signOut: async () => undefined,
}));

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (task: () => unknown) => {
    void task();
  },
}));

vi.mock("@/lib/leave-notifications", () => ({ sendLeaveDecisionEmail }));

const { prisma } = await import("@/lib/prisma");
const requests = await import("@/lib/leave-service");
const route = await import("@/app/api/leave-requests/[id]/route");

const RUN = `lvapi-${Date.now().toString(36)}`;

let orgId = "";
let otherOrgId = "";
let adminId = "";
let casualId = "";
let member: Actor;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `${RUN} Org` } })).id;
  otherOrgId = (await prisma.organization.create({ data: { name: `${RUN} Other` } })).id;

  adminId = (
    await prisma.user.create({
      data: {
        name: "Api Admin",
        email: `${RUN}-admin@example.test`,
        passwordHash: "x",
        role: Role.ADMIN,
        organizationId: orgId,
      },
    })
  ).id;

  const person = await prisma.user.create({
    data: {
      name: "Api Member",
      email: `${RUN}-member@example.test`,
      passwordHash: "x",
      role: Role.MEMBER,
      organizationId: orgId,
      managerId: adminId,
    },
  });
  member = { id: person.id, role: Role.MEMBER, organizationId: orgId };

  casualId = (
    await prisma.leavePolicy.create({
      data: {
        organizationId: orgId,
        name: "Casual",
        allowance: 12,
        effectiveFrom: new Date("2026-01-01"),
      },
    })
  ).id;
});

afterAll(async () => {
  await prisma.leaveRequest.deleteMany({ where: { organizationId: orgId } });
  await prisma.leavePolicy.deleteMany({ where: { organizationId: orgId } });
  await prisma.user.deleteMany({ where: { organizationId: orgId } });
  await prisma.organization.delete({ where: { id: orgId } });
  await prisma.organization.delete({ where: { id: otherOrgId } });
  await prisma.$disconnect();
});

beforeEach(() => {
  sendLeaveDecisionEmail.mockClear();
});

const admin = (): Actor => ({ id: adminId, role: Role.ADMIN, organizationId: orgId });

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

async function patch(id: string, body: Record<string, unknown>): Promise<Response> {
  return route.PATCH(
    new Request(`http://localhost/api/leave-requests/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
}

describe("PATCH /api/leave-requests/[id] — the member's email", () => {
  it("schedules one email for an approval", async () => {
    const filed = await fileOne("2027-04-05");
    actorRef.current = admin();

    const response = await patch(filed.id, { intent: "approve" });

    expect(response.status).toBe(200);
    expect(sendLeaveDecisionEmail).toHaveBeenCalledOnce();
    expect(sendLeaveDecisionEmail).toHaveBeenCalledWith(filed.id);
  });

  it("schedules one email for a rejection with a reason", async () => {
    const filed = await fileOne("2027-04-06");
    actorRef.current = admin();

    const response = await patch(filed.id, { intent: "reject", note: "Deadline week" });

    expect(response.status).toBe(200);
    expect(sendLeaveDecisionEmail).toHaveBeenCalledOnce();
  });

  it("sends nothing for a rejection without a reason", async () => {
    const filed = await fileOne("2027-04-07");
    actorRef.current = admin();

    const response = await patch(filed.id, { intent: "reject" });

    expect(response.status).toBe(400);
    expect(sendLeaveDecisionEmail).not.toHaveBeenCalled();
  });

  it("sends nothing for another organization's admin", async () => {
    const filed = await fileOne("2027-04-08");
    actorRef.current = { id: adminId, role: Role.ADMIN, organizationId: otherOrgId };

    const response = await patch(filed.id, { intent: "approve" });

    expect(response.status).toBe(404);
    expect(sendLeaveDecisionEmail).not.toHaveBeenCalled();
  });

  it("sends nothing for a member trying to decide", async () => {
    const filed = await fileOne("2027-04-09");

    const response = await patch(filed.id, { intent: "approve" });

    expect(response.status).toBe(403);
    expect(sendLeaveDecisionEmail).not.toHaveBeenCalled();
  });

  it("sends nothing the second time", async () => {
    const filed = await fileOne("2027-04-12");
    actorRef.current = admin();

    await patch(filed.id, { intent: "approve" });
    const again = await patch(filed.id, { intent: "reject", note: "No" });

    expect(again.status).toBe(409);
    expect(sendLeaveDecisionEmail).toHaveBeenCalledOnce();
  });

  it("sends nothing when the member withdraws", async () => {
    const filed = await fileOne("2027-04-13");

    const response = await patch(filed.id, { intent: "withdraw" });

    expect(response.status).toBe(200);
    expect(sendLeaveDecisionEmail).not.toHaveBeenCalled();
  });
});
