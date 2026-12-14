import { describe, expect, it } from "vitest";

import { BASE_POINTS, SCORE_SECTIONS } from "@/lib/score-rules";

describe("score rules", () => {
  it("scores a day out of 100 from Process and Delivery", () => {
    expect(BASE_POINTS).toBe(100);
  });

  it("makes Process 40 from its five parts", () => {
    const process = SCORE_SECTIONS.find((s) => s.name === "Process")!;
    expect(process.points).toBe(40);
    expect(process.parts.reduce((sum, p) => sum + Number(p.value), 0)).toBe(40);
  });

  it("adds Coordination as a bonus on top, not inside the 100", () => {
    const coordination = SCORE_SECTIONS.find((s) => s.name === "Coordination")!;
    expect(coordination.kind).toBe("bonus");
    expect(coordination.points).toBe(10);
  });
});
