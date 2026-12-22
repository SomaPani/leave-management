import { describe, expect, it } from "vitest";

import { Role } from "@/generated/prisma/enums";
import {
  type Actor,
  HttpError,
  assertOrgInvariant,
  canApplyForLeave,
  canClaimCompOff,
  canListCompOffClaims,
  canCreateAdmin,
  canCreateMember,
  canCreateOrganization,
  canDeleteAdmin,
  canDeleteMember,
  canDeleteOrganization,
  canGrantCompOff,
  canRevokeCompOffGrant,
  canListAttendance,
  canListHolidays,
  canListLeavePolicies,
  canListLeaveRequests,
  canReviewCompOff,
  canListMembers,
  canListOrganizations,
  canListRegions,
  canManageHolidays,
  canManageRegions,
  canMarkAttendance,
  canReadOwnAttendance,
  canReviewLeave,
  canUpdateAdmin,
  canUpdateMember,
  canUpdateOrganization,
  memberOrganizationFor,
  requireActor,
  requireOrg,
  requireRole,
  visibleOrgId,
} from "@/lib/rbac";

/** The full allow/deny matrix, with no database or session involved. */

const ORG_A = "org-a";
const ORG_B = "org-b";

const superadmin: Actor = { id: "su", role: Role.SUPERADMIN, organizationId: null };
const adminA: Actor = { id: "a1", role: Role.ADMIN, organizationId: ORG_A };
const adminB: Actor = { id: "a2", role: Role.ADMIN, organizationId: ORG_B };
const memberA: Actor = { id: "m1", role: Role.MEMBER, organizationId: ORG_A };

describe("who can create an organization", () => {
  it("allows a superadmin", () => {
    expect(canCreateOrganization(superadmin)).toBe(true);
  });

  it("denies admins and members", () => {
    expect(canCreateOrganization(adminA)).toBe(false);
    expect(canCreateOrganization(memberA)).toBe(false);
  });
});

describe("who can create an admin", () => {
  it("allows a superadmin", () => {
    expect(canCreateAdmin(superadmin)).toBe(true);
  });

  it("denies admins and members", () => {
    expect(canCreateAdmin(adminA)).toBe(false);
    expect(canCreateAdmin(memberA)).toBe(false);
  });
});

describe("who can create a member", () => {
  it("allows an admin inside their own organization", () => {
    expect(canCreateMember(adminA, ORG_A)).toBe(true);
  });

  it("denies an admin in someone else's organization", () => {
    expect(canCreateMember(adminA, ORG_B)).toBe(false);
    expect(canCreateMember(adminB, ORG_A)).toBe(false);
  });

  it("denies members", () => {
    expect(canCreateMember(memberA, ORG_A)).toBe(false);
  });

  it("denies a superadmin — the creation chain runs through an admin", () => {
    expect(canCreateMember(superadmin, ORG_A)).toBe(false);
  });
});

describe("who can manage regions", () => {
  it("allows an admin inside their own organization", () => {
    expect(canManageRegions(adminA, ORG_A)).toBe(true);
  });

  it("denies an admin in someone else's organization", () => {
    expect(canManageRegions(adminA, ORG_B)).toBe(false);
    expect(canManageRegions(adminB, ORG_A)).toBe(false);
  });

  it("denies members", () => {
    expect(canManageRegions(memberA, ORG_A)).toBe(false);
  });

  it("denies a superadmin — what is inside an org is its admin's to manage", () => {
    expect(canManageRegions(superadmin, ORG_A)).toBe(false);
  });
});

describe("list scoping", () => {
  it("lets only a superadmin list organizations", () => {
    expect(canListOrganizations(superadmin)).toBe(true);
    expect(canListOrganizations(adminA)).toBe(false);
    expect(canListOrganizations(memberA)).toBe(false);
  });

  it("lets superadmins and admins list members", () => {
    expect(canListMembers(superadmin)).toBe(true);
    expect(canListMembers(adminA)).toBe(true);
    expect(canListMembers(memberA)).toBe(false);
  });

  it("lets a superadmin read regions they cannot manage", () => {
    expect(canListRegions(superadmin)).toBe(true);
    expect(canManageRegions(superadmin, ORG_A)).toBe(false);
    expect(canListRegions(adminA)).toBe(true);
    expect(canListRegions(memberA)).toBe(false);
  });

  it("scopes a superadmin to every organization and an admin to their own", () => {
    expect(visibleOrgId(superadmin)).toBeNull();
    expect(visibleOrgId(adminA)).toBe(ORG_A);
    expect(visibleOrgId(adminB)).toBe(ORG_B);
  });
});

describe("memberOrganizationFor", () => {
  it("derives the organization from the admin's session", () => {
    expect(memberOrganizationFor(adminA)).toBe(ORG_A);
  });

  it("ignores a matching claim from the request body", () => {
    expect(memberOrganizationFor(adminA, ORG_A)).toBe(ORG_A);
  });

  it("rejects a cross-org claim rather than silently rewriting it", () => {
    expect(() => memberOrganizationFor(adminA, ORG_B)).toThrowError(HttpError);
    try {
      memberOrganizationFor(adminA, ORG_B);
    } catch (error) {
      expect((error as HttpError).status).toBe(403);
    }
  });

  it("rejects non-admins", () => {
    expect(() => memberOrganizationFor(superadmin, ORG_A)).toThrowError(HttpError);
    expect(() => memberOrganizationFor(memberA, ORG_A)).toThrowError(HttpError);
  });
});

describe("guards", () => {
  it("requireActor rejects a signed-out caller with 401", () => {
    try {
      requireActor(null);
      expect.unreachable("should have thrown");
    } catch (error) {
      expect((error as HttpError).status).toBe(401);
    }
  });

  it("requireRole allows a listed role and rejects others with 403", () => {
    expect(requireRole(adminA, Role.ADMIN)).toBe(adminA);
    try {
      requireRole(memberA, Role.ADMIN, Role.SUPERADMIN);
      expect.unreachable("should have thrown");
    } catch (error) {
      expect((error as HttpError).status).toBe(403);
    }
  });

  it("requireOrg lets a superadmin into any organization", () => {
    expect(requireOrg(superadmin, ORG_A)).toBe(superadmin);
    expect(requireOrg(superadmin, ORG_B)).toBe(superadmin);
  });

  it("requireOrg confines everyone else to their own", () => {
    expect(requireOrg(adminA, ORG_A)).toBe(adminA);
    try {
      requireOrg(adminA, ORG_B);
      expect.unreachable("should have thrown");
    } catch (error) {
      expect((error as HttpError).status).toBe(403);
    }
  });
});

describe("assertOrgInvariant", () => {
  it("accepts a superadmin with no organization", () => {
    expect(() => assertOrgInvariant(Role.SUPERADMIN, null)).not.toThrow();
  });

  it("rejects a superadmin that belongs to one", () => {
    expect(() => assertOrgInvariant(Role.SUPERADMIN, ORG_A)).toThrowError(HttpError);
  });

  it("requires an organization for admins and members", () => {
    expect(() => assertOrgInvariant(Role.ADMIN, null)).toThrowError(HttpError);
    expect(() => assertOrgInvariant(Role.MEMBER, null)).toThrowError(HttpError);
    expect(() => assertOrgInvariant(Role.ADMIN, ORG_A)).not.toThrow();
    expect(() => assertOrgInvariant(Role.MEMBER, ORG_A)).not.toThrow();
  });
});

describe("who can update and delete organizations", () => {
  it("allows a superadmin", () => {
    expect(canUpdateOrganization(superadmin)).toBe(true);
    expect(canDeleteOrganization(superadmin)).toBe(true);
  });

  it("denies admins and members", () => {
    for (const actor of [adminA, memberA]) {
      expect(canUpdateOrganization(actor)).toBe(false);
      expect(canDeleteOrganization(actor)).toBe(false);
    }
  });
});

describe("who can update and delete admins", () => {
  it("allows a superadmin", () => {
    expect(canUpdateAdmin(superadmin)).toBe(true);
    expect(canDeleteAdmin(superadmin)).toBe(true);
  });

  it("denies admins and members", () => {
    for (const actor of [adminA, memberA]) {
      expect(canUpdateAdmin(actor)).toBe(false);
      expect(canDeleteAdmin(actor)).toBe(false);
    }
  });
});

describe("who can update and delete members", () => {
  it("allows the admin of the member's own organization", () => {
    expect(canUpdateMember(adminA, ORG_A)).toBe(true);
    expect(canDeleteMember(adminA, ORG_A)).toBe(true);
  });

  it("denies an admin from another organization", () => {
    expect(canUpdateMember(adminA, ORG_B)).toBe(false);
    expect(canDeleteMember(adminB, ORG_A)).toBe(false);
  });

  it("denies members and superadmins, matching who can create them", () => {
    for (const actor of [memberA, superadmin]) {
      expect(canUpdateMember(actor, ORG_A)).toBe(false);
      expect(canDeleteMember(actor, ORG_A)).toBe(false);
    }
  });

  it("denies an orphaned member with no organization", () => {
    expect(canUpdateMember(adminA, null)).toBe(false);
  });
});

describe("who can mark attendance", () => {
  it("allows an admin inside their own organization", () => {
    expect(canMarkAttendance(adminA, ORG_A)).toBe(true);
  });

  it("denies an admin from another organization", () => {
    expect(canMarkAttendance(adminB, ORG_A)).toBe(false);
  });

  it("denies a member, even for their own row", () => {
    expect(canMarkAttendance(memberA, ORG_A)).toBe(false);
  });

  it("denies a superadmin — they create organizations, not attendance", () => {
    expect(canMarkAttendance(superadmin, ORG_A)).toBe(false);
  });

  it("denies an orphaned member with no organization", () => {
    expect(canMarkAttendance(adminA, null)).toBe(false);
  });
});

describe("who can read attendance", () => {
  it("allows an admin and a superadmin, matching canListMembers", () => {
    expect(canListAttendance(adminA)).toBe(true);
    expect(canListAttendance(superadmin)).toBe(true);
  });

  it("denies a member the whole roster's attendance", () => {
    expect(canListAttendance(memberA)).toBe(false);
  });
});

describe("who can read holidays", () => {
  it("allows every signed-in role — a member needs their own calendar", () => {
    expect(canListHolidays(memberA)).toBe(true);
    expect(canListHolidays(adminA)).toBe(true);
    expect(canListHolidays(superadmin)).toBe(true);
  });
});

describe("who can manage holidays", () => {
  it("allows an admin inside their own organization", () => {
    expect(canManageHolidays(adminA, ORG_A)).toBe(true);
  });

  it("denies an admin from another organization", () => {
    expect(canManageHolidays(adminB, ORG_A)).toBe(false);
  });

  it("denies members and superadmins, matching canManageRegions", () => {
    expect(canManageHolidays(memberA, ORG_A)).toBe(false);
    expect(canManageHolidays(superadmin, ORG_A)).toBe(false);
  });

  it("denies an orphaned holiday with no organization", () => {
    expect(canManageHolidays(adminA, null)).toBe(false);
  });
});

describe("who can read one person's attendance", () => {
  it("allows the person themselves", () => {
    expect(canReadOwnAttendance(memberA, memberA.id)).toBe(true);
  });

  it("denies reading somebody else's, even inside one organization", () => {
    expect(canReadOwnAttendance(memberA, "m2")).toBe(false);
    expect(canReadOwnAttendance(adminA, memberA.id)).toBe(false);
  });
});

describe("who can read leave policies", () => {
  it("allows a member and an admin inside an organization", () => {
    expect(canListLeavePolicies(memberA)).toBe(true);
    expect(canListLeavePolicies(adminA)).toBe(true);
  });

  it("denies a superadmin, who belongs to no organization to have policies in", () => {
    expect(canListLeavePolicies(superadmin)).toBe(false);
  });
});

describe("who can apply for leave", () => {
  it("allows a member", () => {
    expect(canApplyForLeave(memberA)).toBe(true);
  });

  it("allows an admin — admins take leave too", () => {
    expect(canApplyForLeave(adminA)).toBe(true);
  });

  it("denies a superadmin", () => {
    expect(canApplyForLeave(superadmin)).toBe(false);
  });

  it("denies an org-bound role whose organization is somehow missing", () => {
    expect(canApplyForLeave({ ...memberA, organizationId: null })).toBe(false);
  });
});

describe("reviewing a leave request", () => {
  it("allows an admin of the organization it was filed in", () => {
    expect(canReviewLeave(adminA, ORG_A, "someone-else")).toBe(true);
  });

  it("denies an admin of another organization", () => {
    expect(canReviewLeave(adminA, ORG_B, "someone-else")).toBe(false);
  });

  it("denies a member, who has no queue to work", () => {
    expect(canReviewLeave(memberA, ORG_A, "someone-else")).toBe(false);
  });

  it("denies a superadmin, who reads an organization but does not run it", () => {
    expect(canReviewLeave(superadmin, ORG_A, "someone-else")).toBe(false);
  });

  it("denies an admin their own request — canApplyForLeave admits admins", () => {
    expect(canReviewLeave(adminA, ORG_A, adminA.id)).toBe(false);
  });
});

describe("listing leave requests across a roster", () => {
  it("allows an admin", () => {
    expect(canListLeaveRequests(adminA)).toBe(true);
  });

  it("allows a superadmin, who reads every organization", () => {
    expect(canListLeaveRequests(superadmin)).toBe(true);
  });

  it("denies a member — /api/leave-requests stays self-scoped for them", () => {
    expect(canListLeaveRequests(memberA)).toBe(false);
  });
});

describe("canClaimCompOff", () => {
  it("allows a member of an organization", () => {
    expect(canClaimCompOff(memberA)).toBe(true);
  });

  it("allows an admin - an admin is a person who works weekends too", () => {
    expect(canClaimCompOff(adminA)).toBe(true);
  });

  it("denies a superadmin, who belongs to no organization", () => {
    expect(canClaimCompOff(superadmin)).toBe(false);
  });

  it("denies a member with no organization", () => {
    expect(canClaimCompOff({ ...memberA, organizationId: null })).toBe(false);
  });
});

describe("canReviewCompOff", () => {
  it("allows an admin of the claim's own organization", () => {
    expect(canReviewCompOff(adminA, ORG_A, memberA.id)).toBe(true);
  });

  it("denies an admin of a different organization", () => {
    expect(canReviewCompOff(adminB, ORG_A, memberA.id)).toBe(false);
  });

  it("denies the claimant their own claim - canClaimCompOff admits admins", () => {
    expect(canReviewCompOff(adminA, ORG_A, adminA.id)).toBe(false);
  });

  it("denies a member", () => {
    expect(canReviewCompOff(memberA, ORG_A, "someone-else")).toBe(false);
  });

  it("denies a superadmin, who may read a queue but not decide in it", () => {
    expect(canReviewCompOff(superadmin, ORG_A, memberA.id)).toBe(false);
  });
});

describe("canListCompOffClaims", () => {
  it("allows an admin", () => {
    expect(canListCompOffClaims(adminA)).toBe(true);
  });

  it("allows a superadmin, who reads every organization", () => {
    expect(canListCompOffClaims(superadmin)).toBe(true);
  });

  it("denies a member - their own claims come from a self-scoped read", () => {
    expect(canListCompOffClaims(memberA)).toBe(false);
  });
});

describe("canGrantCompOff", () => {
  it("allows an admin granting to a member of their own organization", () => {
    expect(canGrantCompOff(adminA, memberA.id)).toBe(true);
  });

  it("allows an admin granting to another admin - admins work weekends too", () => {
    expect(canGrantCompOff(adminA, "a-colleague")).toBe(true);
  });

  it("denies an admin granting to themselves - nobody mints their own credit", () => {
    expect(canGrantCompOff(adminA, adminA.id)).toBe(false);
  });

  it("denies a member", () => {
    expect(canGrantCompOff(memberA, "someone-else")).toBe(false);
  });

  it("denies a superadmin, who belongs to no organization and has no roster", () => {
    expect(canGrantCompOff(superadmin, memberA.id)).toBe(false);
  });
});

describe("canRevokeCompOffGrant", () => {
  it("allows an admin of the grant's own organization", () => {
    expect(canRevokeCompOffGrant(adminA, ORG_A)).toBe(true);
  });

  it("denies an admin of a different organization", () => {
    expect(canRevokeCompOffGrant(adminB, ORG_A)).toBe(false);
  });

  it("denies a member", () => {
    expect(canRevokeCompOffGrant(memberA, ORG_A)).toBe(false);
  });

  it("denies a superadmin, who grants nothing and so revokes nothing", () => {
    expect(canRevokeCompOffGrant(superadmin, ORG_A)).toBe(false);
  });
});

describe("reading organization scores", () => {
  it("allows an admin and a superadmin, never a member", async () => {
    const { canListScores } = await import("@/lib/rbac");
    expect(canListScores(adminA)).toBe(true);
    expect(canListScores(superadmin)).toBe(true);
    expect(canListScores(memberA)).toBe(false);
  });
});
