import { describe, expect, it } from "vitest";
import { threadProvisionEnvironmentIntentSchema as schema } from "../src/index.js";

describe("thread provision environment intent", () => {
  it("preserves reuse and provider intents from persisted startup payloads", () => {
    const reuse = { type: "reuse", environmentId: "env-1" };
    const provider = {
      type: "provider",
      environmentProviderId: "provider-1",
      machine: {
        type: "new",
        machineProviderId: "machine-1",
        inputs: { size: 2 },
      },
      inputs: { nested: [true, null] },
      selectionResolved: false,
    };
    expect(schema.parse(JSON.parse(JSON.stringify(reuse)))).toEqual(reuse);
    expect(schema.parse(JSON.parse(JSON.stringify(provider)))).toEqual(
      provider,
    );
  });

  it("defaults an omitted selectionResolved to true", () => {
    expect(
      schema.parse({
        type: "provider",
        environmentProviderId: "provider-1",
        machine: { type: "existing", hostId: "host-1" },
        inputs: null,
      }),
    ).toEqual({
      type: "provider",
      environmentProviderId: "provider-1",
      machine: { type: "existing", hostId: "host-1" },
      inputs: null,
      selectionResolved: true,
    });
  });

  it.each([
    { type: "reuse", environmentId: "" },
    {
      type: "provider",
      environmentProviderId: "",
      machine: { type: "existing", hostId: "host-1" },
      inputs: null,
    },
    {
      type: "provider",
      environmentProviderId: "provider-1",
      machine: { type: "new", machineProviderId: "machine-1" },
      inputs: null,
    },
    {
      type: "provider",
      environmentProviderId: "provider-1",
      machine: { type: "existing", hostId: "host-1" },
    },
    {
      type: "provider",
      environmentProviderId: "provider-1",
      machine: { type: "existing", hostId: "" },
      inputs: null,
    },
    { type: "other" },
  ])("rejects malformed intent %#", (intent) => {
    expect(schema.safeParse(intent).success).toBe(false);
  });
});
