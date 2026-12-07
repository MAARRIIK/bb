import { expect, it } from "vitest";
import {
  normalizeUsageMeasurement,
  selectUsageResources,
} from "./usage-normalization.js";
import { usageMeasurementSchema } from "./usage-source-contract.js";

it("merges only matching provider-issued identities, preferring shared observations without summing limits", () => {
  const host = {
    id: "machine",
    providerId: "custom",
    accountKey: "issuer:account:1",
    scope: { kind: "host" as const },
    percent: 40,
  };
  const shared = {
    ...host,
    id: "pool",
    scope: { kind: "shared" as const },
    percent: 50,
  };
  const unknown = { ...host, id: "unknown", accountKey: null };
  const other = { ...host, id: "other", accountKey: "issuer:account:2" };
  const differentProvider = { ...shared, providerId: "different" };
  expect(
    selectUsageResources(
      [
        host,
        shared,
        unknown,
        { ...unknown, id: "unknown2" },
        other,
        differentProvider,
      ],
      (resource) => resource,
    ),
  ).toEqual([
    shared,
    unknown,
    { ...unknown, id: "unknown2" },
    other,
    differentProvider,
  ]);
  expect(selectUsageResources([host], (resource) => resource)).toEqual([host]);
});

it("normalizes structured plans and windows while retaining custom provider labels", () => {
  const raw = usageMeasurementSchema.parse({
    observedAt: 123,
    usage: {
      status: "ok",
      accountEmail: null,
      planLabel: "max",
      plan: { id: "max", multiplier: 20 },
      windows: [
        {
          id: "weekly",
          kind: "weekly",
          label: "168 hour window",
          model: null,
          usedPercent: 50,
          resetsAt: null,
          cost: null,
        },
        {
          id: "fable",
          kind: "weekly",
          label: "Fable",
          model: "fable",
          usedPercent: 25,
          resetsAt: null,
          cost: null,
        },
        {
          id: "custom",
          label: "Monthly tokens",
          model: null,
          usedPercent: 5,
          resetsAt: null,
          cost: null,
        },
      ],
    },
  });
  expect(
    normalizeUsageMeasurement({ ...raw, observedAt: 1e18 }).observedAt,
  ).toBeNull();
  expect(normalizeUsageMeasurement(raw)).toMatchObject({
    accountKey: null,
    usage: {
      planLabel: "Max (20x)",
      windows: [
        { label: "Weekly limit" },
        { label: "Weekly · Fable" },
        { label: "Monthly tokens" },
      ],
    },
  });
});

it.each([
  { caseName: "epoch zero", inputObservedAt: 0, expectedObservedAt: 0 },
  {
    caseName: "exact Date upper boundary",
    inputObservedAt: 8_640_000_000_000_000,
    expectedObservedAt: 8_640_000_000_000_000,
  },
  {
    caseName: "one past the exact Date upper boundary",
    inputObservedAt: 8_640_000_000_000_001,
    expectedObservedAt: null,
  },
] as const)(
  "$caseName keeps observedAt policy and preserves distinct five-hour/weekly windows",
  ({ inputObservedAt, expectedObservedAt }) => {
    const raw = usageMeasurementSchema.parse({
      observedAt: inputObservedAt,
      usage: {
        status: "ok",
        accountEmail: null,
        planLabel: null,
        plan: null,
        windows: [
          {
            id: "five-hour",
            kind: "five-hour",
            label: "5 hour window",
            model: null,
            usedPercent: 12,
            resetsAt: "2026-01-01T05:00:00.000Z",
            cost: null,
          },
          {
            id: "weekly",
            kind: "weekly",
            label: "week window",
            model: null,
            usedPercent: 87,
            resetsAt: "2026-01-08T00:00:00.000Z",
            cost: null,
          },
        ],
      },
    });
    const before = structuredClone(raw);
    const normalized = normalizeUsageMeasurement(raw);
    expect(normalized.observedAt).toBe(expectedObservedAt);
    expect(normalized).toMatchObject({
      usage: {
        planLabel: null,
        windows: [
          {
            id: "five-hour",
            kind: "five-hour",
            label: "Five-hour limit",
            usedPercent: 12,
            resetsAt: "2026-01-01T05:00:00.000Z",
            model: null,
            cost: null,
          },
          {
            id: "weekly",
            kind: "weekly",
            label: "Weekly limit",
            usedPercent: 87,
            resetsAt: "2026-01-08T00:00:00.000Z",
            model: null,
            cost: null,
          },
        ],
      },
    });
    if (normalized.usage.status !== "ok")
      throw new Error("Expected normalized successful usage");
    expect(normalized.usage.windows[0]!.resetsAt).not.toBe(
      normalized.usage.windows[1]!.resetsAt,
    );
    expect(raw).toEqual(before);
  },
);

it.each(["not_installed", "unauthenticated", "expired", "error"] as const)(
  "keeps non-ok status %s unnormalized while nulling the unsafe timestamp",
  (status) => {
    const raw = usageMeasurementSchema.parse({
      observedAt: 8_640_000_000_000_001,
      usage:
        status === "error"
          ? {
              status,
              accountEmail: null,
              planLabel: "Provider-specific unavailable plan",
              plan: { id: "pro", multiplier: null },
              message: "Sanitized usage unavailable",
            }
          : {
              status,
              accountEmail: null,
              planLabel: "Provider-specific unavailable plan",
              plan: { id: "pro", multiplier: null },
            },
    });
    const before = structuredClone(raw);
    const normalized = normalizeUsageMeasurement(raw);
    expect(normalized.observedAt).toBeNull();
    expect(normalized.usage).toStrictEqual(before.usage);
    expect(raw).toStrictEqual(before);
  },
);
