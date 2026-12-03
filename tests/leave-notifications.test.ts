import { describe, expect, it } from "vitest";

import { leaveDecisionMessage } from "@/lib/leave-notifications";
import type { ReviewRequestRecord } from "@/lib/leave-review-service";

const APP = "https://leave-management.stacx24.com";

function record(overrides: Partial<ReviewRequestRecord> = {}): ReviewRequestRecord {
  return {
    id: "req-1",
    policy: { id: "pol-1", name: "Earned Leave (EL)", unit: "DAYS" },
    startDate: "2026-12-14",
    endDate: "2026-12-15",
    cost: 2,
    startTime: null,
    endTime: null,
    reason: "Family function",
    status: "APPROVED",
    approver: null,
    createdAt: "2026-12-01T09:00:00.000Z",
    decidedAt: "2026-12-02T09:00:00.000Z",
    decisionNote: null,
    applicant: { id: "u-1", name: "Sahil Thakur" },
    decidedBy: { id: "a-1", name: "Stacx24" },
    ...overrides,
  } as ReviewRequestRecord;
}

describe("leaveDecisionMessage", () => {
  it("describes an approval", () => {
    const m = leaveDecisionMessage(record(), "sahil@stacx24.com", APP);

    expect(m.to).toBe("sahil@stacx24.com");
    expect(m.subject).toBe("Your Earned Leave (EL) request was approved");
    expect(m.text).toContain("Hi Sahil Thakur");
    expect(m.text).toContain("Dec 14 – Dec 15");
    expect(m.text).toContain("2 days");
    expect(m.text).toContain("Approved by Stacx24");
    expect(m.text).not.toContain("Reason:");
  });

  it("describes a rejection with its reason", () => {
    const m = leaveDecisionMessage(
      record({ status: "REJECTED", decisionNote: "Project deadline that week" }),
      "sahil@stacx24.com",
      APP,
    );

    expect(m.subject).toBe("Your Earned Leave (EL) request was rejected");
    expect(m.text).toContain("Rejected by Stacx24");
    expect(m.text).toContain("Reason: Project deadline that week");
    expect(m.html).toContain("Project deadline that week");
  });

  it("says one day in the singular", () => {
    const m = leaveDecisionMessage(
      record({ endDate: "2026-12-14", cost: 1 }),
      "sahil@stacx24.com",
      APP,
    );
    expect(m.text).toContain("1 day");
    expect(m.text).not.toContain("1 days");
  });

  it("describes a short leave by its times and in uses", () => {
    const m = leaveDecisionMessage(
      record({
        policy: { id: "pol-2", name: "Short leave", unit: "USES" },
        startDate: "2026-10-30",
        endDate: "2026-10-30",
        startTime: 600,
        endTime: 720,
        cost: 1,
      }),
      "sahil@stacx24.com",
      APP,
    );
    expect(m.text).toContain("Oct 30 · 10:00 AM – 12:00 PM");
    expect(m.text).toContain("1 use");
    expect(m.text).not.toContain("day");
  });

  it("links to the request in both bodies", () => {
    const m = leaveDecisionMessage(record(), "sahil@stacx24.com", APP);
    const link = `${APP}/requests?r=req-1`;
    expect(m.text).toContain(link);
    expect(m.html).toContain(link);
  });

  it("does not name a decider that no longer exists", () => {
    const m = leaveDecisionMessage(record({ decidedBy: null }), "s@x.test", APP);
    expect(m.text).toContain("was approved.");
    expect(m.text).not.toContain("by null");
  });

  it("escapes free text in the HTML but not in the text", () => {
    const note = "<script>alert(1)</script> & co";
    const m = leaveDecisionMessage(
      record({
        status: "REJECTED",
        decisionNote: note,
        applicant: { id: "u-1", name: 'Sahil "<b>" Thakur' },
      }),
      "sahil@stacx24.com",
      APP,
    );

    expect(m.text).toContain(note);
    expect(m.html).not.toContain("<script>");
    expect(m.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; co");
    expect(m.html).not.toContain("<b>");
  });
});
