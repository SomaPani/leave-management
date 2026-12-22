import { describe, expect, it } from "vitest";

import { dayWindow, localEpochSeconds } from "@/lib/score-time";

describe("score time", () => {
  it("places local midnight in Asia/Kolkata 5h30 before UTC midnight", () => {
    const utcMidnight = Date.UTC(2026, 11, 15) / 1000;
    expect(localEpochSeconds("2026-12-15", 0, "Asia/Kolkata")).toBe(utcMidnight - 5.5 * 3600);
  });

  it("is the identity in UTC", () => {
    expect(localEpochSeconds("2026-12-15", 18, "UTC")).toBe(Date.UTC(2026, 11, 15, 18) / 1000);
  });

  it("spans exactly one day", () => {
    const { oldest, latest } = dayWindow("2026-12-15", "Asia/Kolkata");
    expect(latest - oldest).toBe(24 * 3600);
  });

  it("handles a 23-hour day across a daylight-saving change", () => {
    const { oldest, latest } = dayWindow("2026-03-08", "America/New_York");
    expect(latest - oldest).toBe(23 * 3600);
  });
});
