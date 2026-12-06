import { expect, it } from "vitest";
import { z } from "zod";
import { providerUsageWindowSchema } from "./provider-maintenance.js";

it("retains new duration in old passthrough readers and accepts old payloads in new readers", () => {
  const oldSchema = z
    .object({
      label: z.string().min(1),
      usedPercent: z.number().min(0).max(100),
      resetsAt: z.string().min(1).nullable(),
      cost: z
        .object({
          usedUsdCents: z.number().int().nonnegative(),
          limitUsdCents: z.number().int().positive(),
        })
        .optional(),
    })
    .passthrough();
  const legacy = { label: "Window", usedPercent: 12, resetsAt: null };
  const extended = { ...legacy, durationSeconds: 7200 };
  expect(providerUsageWindowSchema.parse(legacy)).toEqual(legacy);
  expect(oldSchema.parse(extended)).toEqual(extended);
  expect(providerUsageWindowSchema.parse(extended)).toEqual(extended);
  expect(
    providerUsageWindowSchema.safeParse({ ...legacy, durationSeconds: -1 })
      .success,
  ).toBe(false);
});
