import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { LeaveRequestStatus, Role } from "@/generated/prisma/enums";

/**
 * `sendLeaveDecisionEmail` against the Dockerized Postgres, with the mailer
 * mocked: it must find the member's work email from the row itself, send
 * nothing for a request that is not decided, and never throw.
 */
const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock("@/lib/mailer", () => ({ sendMail }));

const { prisma } = await import("@/lib/prisma");
const { sendLeaveDecisionEmail } = await import("@/lib/leave-notifications");

const RUN = `ln-${Date.now().toString(36)}`;

let orgId: string;
let memberEmail: string;
let approvedId: string;
let rejectedId: string;
let pendingId: string;
let withdrawnId: string;

beforeAll(async () => {
  const org = await prisma.organization.create({ data: { name: `${RUN} Org` } });
  orgId = org.id;

  const admin = await prisma.user.create({
    data: {
      name: "Run Admin",
      email: `${RUN}-admin@example.test`,
      passwordHash: "x",
      role: Role.ADMIN,
      organizationId: orgId,
    },
  });

  memberEmail = `${RUN}-member@example.test`;
  const member = await prisma.user.create({
    data: {
      name: "Run Member",
      email: memberEmail,
      passwordHash: "x",
      role: Role.MEMBER,
      organizationId: orgId,
    },
  });

  const policy = await prisma.leavePolicy.create({
    data: {
      organizationId: orgId,
      name: "Earned Leave (EL)",
      allowance: 12,
      effectiveFrom: new Date("2026-01-01"),
    },
  });

  const make = (day: string, status: LeaveRequestStatus, decisionNote?: string) =>
    prisma.leaveRequest.create({
      data: {
        organizationId: orgId,
        userId: member.id,
        policyId: policy.id,
        startDate: new Date(day),
        endDate: new Date(day),
        cost: 1,
        status,
        decisionNote: decisionNote ?? null,
        ...(status === LeaveRequestStatus.APPROVED || status === LeaveRequestStatus.REJECTED
          ? { decidedById: admin.id, decidedAt: new Date() }
          : {}),
      },
      select: { id: true },
    });

  approvedId = (await make("2026-12-14", LeaveRequestStatus.APPROVED)).id;
  rejectedId = (await make("2026-12-16", LeaveRequestStatus.REJECTED, "Deadline week")).id;
  pendingId = (await make("2026-12-18", LeaveRequestStatus.PENDING)).id;
  withdrawnId = (await make("2026-12-21", LeaveRequestStatus.WITHDRAWN)).id;
});

afterAll(async () => {
  await prisma.leaveRequest.deleteMany({ where: { organizationId: orgId } });
  await prisma.leavePolicy.deleteMany({ where: { organizationId: orgId } });
  await prisma.user.deleteMany({ where: { organizationId: orgId } });
  await prisma.organization.delete({ where: { id: orgId } });
  await prisma.$disconnect();
});

beforeEach(() => {
  sendMail.mockReset();
  sendMail.mockResolvedValue(undefined);
});

describe("sendLeaveDecisionEmail", () => {
  it("emails the member's work address about an approval", async () => {
    await sendLeaveDecisionEmail(approvedId);

    expect(sendMail).toHaveBeenCalledOnce();
    const message = sendMail.mock.calls[0]?.[0];
    expect(message.to).toBe(memberEmail);
    expect(message.subject).toBe("Your Earned Leave (EL) request was approved");
    expect(message.text).toContain("Approved by Run Admin");
  });

  it("carries the reason for a rejection", async () => {
    await sendLeaveDecisionEmail(rejectedId);

    expect(sendMail).toHaveBeenCalledOnce();
    expect(sendMail.mock.calls[0]?.[0].text).toContain("Reason: Deadline week");
  });

  it("sends nothing for a pending, withdrawn or missing request", async () => {
    await sendLeaveDecisionEmail(pendingId);
    await sendLeaveDecisionEmail(withdrawnId);
    await sendLeaveDecisionEmail("does-not-exist");

    expect(sendMail).not.toHaveBeenCalled();
  });

  it("resolves and logs when the mailer fails", async () => {
    sendMail.mockRejectedValue(new Error("provider down"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(sendLeaveDecisionEmail(approvedId)).resolves.toBeUndefined();
    expect(logged).toHaveBeenCalledWith(
      "[mail] leave decision email failed",
      expect.objectContaining({ requestId: approvedId }),
    );
    logged.mockRestore();
  });
});
