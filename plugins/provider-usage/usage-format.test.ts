import { expect, it } from "vitest";
import { formatUsageResetTimestamp } from "./usage-format.js";

it.each([
  { caseName: "null reset stays unknown", input: null },
  { caseName: "unparseable reset string", input: "not-a-date" },
  {
    caseName: "out-of-range reset string",
    input: "+275760-09-13T00:00:00.001Z",
  },
] as const)(
  "formatUsageResetTimestamp returns null for $caseName without throwing",
  ({ input }) => {
    expect(formatUsageResetTimestamp(input)).toBeNull();
  },
);

it("formats equivalent timezone offsets as the same reset instant", () => {
  const offset = formatUsageResetTimestamp("2026-01-01T10:00:00+02:00");
  const utc = formatUsageResetTimestamp("2026-01-01T08:00:00.000Z");
  expect(offset).not.toBeNull();
  expect(utc).not.toBeNull();
  expect(offset).toBe(utc);
});

it("treats the epoch as a valid observation time while null stays unknown", () => {
  const epoch = formatUsageResetTimestamp("1970-01-01T00:00:00.000Z");
  expect(epoch).not.toBeNull();
  expect(formatUsageResetTimestamp(null)).toBeNull();
});
