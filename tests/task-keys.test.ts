import { describe, expect, it } from "vitest";

import { extractTaskKeys } from "@/lib/task-keys";

describe("extractTaskKeys", () => {
  it("reads a plain key", () => {
    expect(extractTaskKeys("Working on HIR-72 today", ["HIR"])).toEqual(["HIR-72"]);
  });

  it("tolerates spaces around the dash and lower case", () => {
    expect(extractTaskKeys("hir - 72 and BHA- 79", ["HIR", "BHA"])).toEqual(["HIR-72", "BHA-79"]);
  });

  it("reads a key from a Jira browse link", () => {
    const text = "see https://stacx.atlassian.net/browse/HIR-80?focusedId=1";
    expect(extractTaskKeys(text, ["HIR"])).toEqual(["HIR-80"]);
  });

  it("collapses duplicates and keeps first-seen order", () => {
    expect(extractTaskKeys("HIR-2, HIR-1, HIR-2", ["HIR"])).toEqual(["HIR-2", "HIR-1"]);
  });

  it("drops keys whose project is not allowed", () => {
    expect(extractTaskKeys("ST-11 and HIR-5", ["HIR"])).toEqual(["HIR-5"]);
  });

  it("accepts any project-shaped key when no prefixes are configured", () => {
    expect(extractTaskKeys("ST-11 and HIR-5", [])).toEqual(["ST-11", "HIR-5"]);
  });

  it("does not match inside a longer word", () => {
    expect(extractTaskKeys("XHIR-5 and HIR-5x", ["HIR"])).toEqual([]);
  });

  it("returns nothing for text without a key", () => {
    expect(extractTaskKeys("check-in, no task yet", ["HIR"])).toEqual([]);
  });
});
