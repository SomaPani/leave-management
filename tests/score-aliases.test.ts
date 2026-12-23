import { describe, expect, it } from "vitest";

import { parseEmailAliases } from "@/lib/score-service";

describe("parseEmailAliases", () => {
  it("maps a login email to its Slack email, lower-cased and trimmed", () => {
    expect(parseEmailAliases(" Raghul@Stacx24.com = Raghul9510@gmail.com , a@x.com=b@y.com ")).toEqual({
      "raghul@stacx24.com": "raghul9510@gmail.com",
      "a@x.com": "b@y.com",
    });
  });

  it("ignores empty, missing and half-written entries", () => {
    expect(parseEmailAliases(undefined)).toEqual({});
    expect(parseEmailAliases("")).toEqual({});
    expect(parseEmailAliases("a@x.com,=b@y.com,c@x.com=")).toEqual({});
  });
});
