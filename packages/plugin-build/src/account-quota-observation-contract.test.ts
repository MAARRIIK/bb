import { expect, it } from "vitest";
interface Schema {
  parse(value: unknown): unknown;
  safeParse(value: unknown): { success: boolean; data?: unknown };
}

function isSchema(value: unknown): value is Schema {
  return (
    typeof value === "object" &&
    value !== null &&
    "parse" in value &&
    typeof value.parse === "function" &&
    "safeParse" in value &&
    typeof value.safeParse === "function"
  );
}

async function loadContract(relativePath: string) {
  const loaded: unknown = await import(
    new URL(relativePath, import.meta.url).href
  );
  if (
    typeof loaded !== "object" ||
    loaded === null ||
    !("usageObservationSchema" in loaded) ||
    !("usageObservationWindowSchema" in loaded)
  )
    throw new Error("Expected quota observation contract exports");
  const observation = loaded.usageObservationSchema;
  const window = loaded.usageObservationWindowSchema;
  if (!isSchema(observation) || !isSchema(window))
    throw new Error("Expected quota observation schemas");
  return { observation, window };
}

it("keeps separately forkable account quota producer and consumer v2 schemas compatible", async () => {
  const [producer, consumer] = await Promise.all([
    loadContract(
      "../../../plugins/account-pool/src/quota-observation-contract.ts",
    ),
    loadContract(
      "../../../plugins/provider-usage/quota-observation-contract.ts",
    ),
  ]);
  const producerSchema = producer.observation;
  const consumerSchema = consumer.observation;
  const producerWindowSchema = producer.window;
  const consumerWindowSchema = consumer.window;
  const window = {
    id: "primary",
    model: null,
    kind: "custom",
    durationSeconds: 18001,
    legacyDisplayMinutes: 300,
    state: "known",
    usedPercent: 123.456,
    utilizationPrecision: "exact-provider",
    resetsAt: null,
    observedAt: 2000,
    measurementSource: "header",
    utilizationObservedAt: 1000,
    utilizationSource: "usage",
    reportedStatus: "rejected",
  };
  const corpus = [
    window,
    { ...window, usedPercent: 0 },
    {
      ...window,
      usedPercent: null,
      state: "unknown",
      utilizationPrecision: "unknown",
      utilizationObservedAt: null,
      utilizationSource: null,
    },
    { ...window, observedAt: Number.MAX_SAFE_INTEGER + 1 },
    { ...window, kind: "weekly" },
    { ...window, extra: true },
    { ...window, utilizationPrecision: "approximate" },
  ];
  for (const item of corpus) {
    const producer = producerWindowSchema.safeParse(item);
    const consumer = consumerWindowSchema.safeParse(item);
    expect(consumer.success).toBe(producer.success);
    if (producer.success && consumer.success)
      expect(consumer.data).toEqual(producer.data);
  }
  const observation = {
    resource: {
      id: "selected",
      providerId: "codex",
      accountKey: null,
      label: "Selected",
      scope: { kind: "shared" },
    },
    observedAt: 2000,
    availability: "observed",
    refreshError: null,
    windows: [window],
  };
  expect(consumerSchema.parse(observation)).toEqual(
    producerSchema.parse(observation),
  );
  for (const item of [
    {
      ...observation,
      resource: { ...observation.resource, secret: "not-allowed" },
    },
    { ...observation, refreshError: "raw-provider-error" },
    { ...observation, observedAt: -1 },
    { ...observation, availability: "expired" },
  ]) {
    expect(producerSchema.safeParse(item).success).toBe(false);
    expect(consumerSchema.safeParse(item).success).toBe(false);
  }
});
