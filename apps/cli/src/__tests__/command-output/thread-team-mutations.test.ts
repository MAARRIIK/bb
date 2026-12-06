import { describe, expect, it, vi } from "vitest";
import type { ThreadQueuedMessage } from "@bb/domain";
import {
  collectLogLines,
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
  type CommandRegistrar,
} from "../helpers/command-output-harness.js";
import { makeThread } from "../helpers/command-output-fixtures.js";
import { registerThreadCommands } from "../../commands/thread/index.js";

function queued(
  overrides: Partial<ThreadQueuedMessage> = {},
): ThreadQueuedMessage {
  return {
    id: "queued-1",
    targetKind: "team",
    teamIntentId: "intent-original",
    origin: null,
    originPluginId: null,
    initiator: "user",
    senderThreadId: null,
    threadId: "thread-1",
    content: [{ type: "text", text: "Original", mentions: [] }],
    providerId: "codex",
    providerSwitchPolicy: "manual",
    dependsOnQueuedMessageIds: [],
    model: "entry-model",
    reasoningLevel: "medium",
    permissionMode: "auto",
    serviceTier: "default",
    groupWithNext: false,
    sendAt: null,
    state: "queued",
    waitingOn: null,
    failureReason: null,
    payload: { kind: "inline" },
    systemNotice: null,
    editable: true,
    createdAt: 1,
    updatedAt: 42,
    ...overrides,
  };
}
const identityFlags = [
  "--client-mutation-id",
  "stable-mutation",
  "--client-message-id",
  "stable-message",
];
const expectedFlags = [
  "--expected-intent-id",
  "intent-original",
  "--expected-updated-at",
  "42",
];
const historical = {
  kind: "historical-team-mutation",
  receipt: {
    clientMutationId: "stable-mutation",
    clientMessageId: "stable-message",
    intentId: "intent-original",
    queuedMessageId: "queued-1",
    state: "cancelled",
    cancelledReason: "replaced",
  },
};

describe("captured team queue mutations and CLI identities", () => {
  setupCommandOutputTestEnvironment();
  const register: CommandRegistrar = (program) =>
    registerThreadCommands(program, () => "http://server");

  it("freezes the listed team intent and timestamp and lets the SDK create mutation identities", async () => {
    const list = vi.fn(async () => [queued()]);
    const patch = vi.fn(async () =>
      queued({ teamIntentId: "intent-replaced", updatedAt: 43 }),
    );
    stubServerApi({
      "v1.threads.:id.queued-messages.$get": list,
      "v1.threads.:id.queued-messages.:queuedMessageId.$patch": patch,
    });
    await runCommand(
      ["thread", "queue", "update", "thread-1", "queued-1", "Revised"],
      register,
    );
    expect(list).toHaveBeenCalledOnce();
    expect(patch).toHaveBeenCalledWith({
      param: { id: "thread-1", queuedMessageId: "queued-1" },
      json: {
        expectedIntentId: "intent-original",
        expectedUpdatedAt: 42,
        clientMutationId: expect.any(String),
        clientMessageId: expect.any(String),
        input: [{ type: "text", text: "Revised", mentions: [] }],
      },
    });
    expect(collectLogLines(vi.mocked(console.log))).toContain(
      "Queued message queued-1 updated",
    );
  });

  it("replays an exact edit without listing a replaced row and prints only its historical acknowledgement", async () => {
    const patch = vi.fn(async () => historical);
    stubServerApi({
      "v1.threads.:id.queued-messages.:queuedMessageId.$patch": patch,
    });
    const args = [
      "thread",
      "queue",
      "update",
      "thread-1",
      "queued-1",
      "Same revised objective",
      ...identityFlags,
      ...expectedFlags,
      "--send-at",
      "2027-01-01T10:00:00Z",
    ];
    await runCommand(args, register);
    await runCommand(args, register);
    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch).toHaveBeenNthCalledWith(1, {
      param: { id: "thread-1", queuedMessageId: "queued-1" },
      json: {
        clientMutationId: "stable-mutation",
        clientMessageId: "stable-message",
        expectedIntentId: "intent-original",
        expectedUpdatedAt: 42,
        input: [{ type: "text", text: "Same revised objective", mentions: [] }],
        sendAt: Date.parse("2027-01-01T10:00:00Z"),
      },
    });
    expect(patch.mock.calls[0]).toEqual(patch.mock.calls[1]);
    const lines = collectLogLines(vi.mocked(console.log));
    expect(lines).toEqual(
      Array(2).fill(
        "Team mutation stable-mutation acknowledged for queued message queued-1; historical intent intent-original is cancelled (replaced)",
      ),
    );
    expect(lines.join(" ")).not.toContain("updated; sends");
  });

  it("preserves a historical acknowledgement as JSON without synthesizing a queued row", async () => {
    stubServerApi({
      "v1.threads.:id.queued-messages.:queuedMessageId.$patch": vi.fn(
        async () => historical,
      ),
    });
    await runCommand(
      [
        "thread",
        "queue",
        "update",
        "thread-1",
        "queued-1",
        "Revised",
        ...identityFlags,
        ...expectedFlags,
        "--json",
      ],
      register,
    );
    expect(
      JSON.parse(String(vi.mocked(console.log).mock.calls[0]?.[0])),
    ).toEqual(historical);
  });

  it("lists a team row before deletion and freezes its captured intent and timestamp", async () => {
    const list = vi.fn(async () => [queued()]);
    const remove = vi.fn(async () => ({ ok: true }));
    stubServerApi({
      "v1.threads.:id.queued-messages.$get": list,
      "v1.threads.:id.queued-messages.:queuedMessageId.$delete": remove,
    });
    await runCommand(
      ["thread", "queue", "delete", "thread-1", "queued-1"],
      register,
    );
    expect(list).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith({
      param: { id: "thread-1", queuedMessageId: "queued-1" },
      query: {
        clientMutationId: expect.any(String),
        expectedIntentId: "intent-original",
        expectedUpdatedAt: "42",
      },
    });
  });

  it("replays a deletion with the explicit old identity and does not require the deleted row", async () => {
    const remove = vi.fn(async () => ({ ok: true }));
    stubServerApi({
      "v1.threads.:id.queued-messages.:queuedMessageId.$delete": remove,
    });
    const args = [
      "thread",
      "queue",
      "delete",
      "thread-1",
      "queued-1",
      "--client-mutation-id",
      "stable-delete",
      ...expectedFlags,
    ];
    await runCommand(args, register);
    await runCommand(args, register);
    expect(remove).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledWith({
      param: { id: "thread-1", queuedMessageId: "queued-1" },
      query: {
        clientMutationId: "stable-delete",
        expectedIntentId: "intent-original",
        expectedUpdatedAt: "42",
      },
    });
  });

  it("keeps native deletion free of team mutation fields", async () => {
    const remove = vi.fn(async () => ({ ok: true }));
    stubServerApi({
      "v1.threads.:id.queued-messages.$get": vi.fn(async () => [
        queued({ targetKind: "provider", teamIntentId: null }),
      ]),
      "v1.threads.:id.queued-messages.:queuedMessageId.$delete": remove,
    });
    await runCommand(
      ["thread", "queue", "delete", "thread-1", "queued-1"],
      register,
    );
    expect(remove).toHaveBeenCalledWith(
      expect.objectContaining({
        param: { id: "thread-1", queuedMessageId: "queued-1" },
      }),
    );
    expect(remove).not.toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({ clientMutationId: expect.anything() }),
      }),
    );
  });

  it.each(["update", "delete"])(
    "rejects explicitly supplied native %s identities rather than ignoring them",
    async (command) => {
      const patch = vi.fn(async () => queued());
      const remove = vi.fn(async () => ({ ok: true }));
      stubServerApi({
        "v1.threads.:id.queued-messages.$get": vi.fn(async () => [
          queued({ targetKind: "provider", teamIntentId: null }),
        ]),
        "v1.threads.:id.queued-messages.:queuedMessageId.$patch": patch,
        "v1.threads.:id.queued-messages.:queuedMessageId.$delete": remove,
      });
      const args =
        command === "update"
          ? ["Revised", ...identityFlags]
          : ["--client-mutation-id", "stable-delete"];
      await expect(
        runCommand(
          ["thread", "queue", command, "thread-1", "queued-1", ...args],
          register,
        ),
      ).rejects.toThrow("process.exit:1");
      expect(patch).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(collectLogLines(vi.mocked(console.error)).join(" ")).toContain(
        "supported only for captured team messages",
      );
    },
  );

  it.each([
    ["thread", "create", "--project", "proj-1", "--prompt", "Objective"],
    ["thread", "send", "thread-1", "Objective"],
    ["thread", "queue", "create", "thread-1", "Objective"],
    ["thread", "queue", "update", "thread-1", "queued-1", "Objective"],
  ])(
    "rejects an incomplete stable identity before any request: %j",
    async (...args) => {
      stubServerApi({});
      await expect(
        runCommand([...args, "--client-mutation-id", "incomplete"], register),
      ).rejects.toThrow("process.exit:1");
      expect(collectLogLines(vi.mocked(console.error)).join(" ")).toContain(
        "Provide both --client-mutation-id and --client-message-id together",
      );
    },
  );

  it.each(["update", "delete"])(
    "requires both explicit queue expectation flags for %s",
    async (command) => {
      stubServerApi({});
      await expect(
        runCommand(
          [
            "thread",
            "queue",
            command,
            "thread-1",
            "queued-1",
            ...(command === "update" ? ["Revised"] : []),
            "--expected-intent-id",
            "intent-only",
          ],
          register,
        ),
      ).rejects.toThrow("process.exit:1");
      expect(collectLogLines(vi.mocked(console.error)).join(" ")).toContain(
        "Provide both --expected-intent-id and --expected-updated-at together",
      );
    },
  );

  it.each(["", " invalid", "has\ncontrol"])(
    "rejects invalid stable identities: %j",
    async (value) => {
      stubServerApi({});
      await expect(
        runCommand(
          [
            "thread",
            "send",
            "thread-1",
            "Objective",
            "--client-mutation-id",
            value,
            "--client-message-id",
            "stable-message",
          ],
          register,
        ),
      ).rejects.toThrow("process.exit:1");
      expect(collectLogLines(vi.mocked(console.error)).join(" ")).toContain(
        "--client-mutation-id must be a nonempty identifier",
      );
    },
  );

  it.each(["create", "send", "queue-create"])(
    "forwards both explicit stable identities unchanged for %s",
    async (command) => {
      const post = vi.fn(async () =>
        command === "create"
          ? makeThread({
              id: "thread-created",
              projectId: "proj-1",
              providerId: "codex",
            })
          : command === "send"
            ? { ok: true, delivery: "sent", messageSequence: 1 }
            : queued(),
      );
      const args =
        command === "create"
          ? [
              "thread",
              "create",
              "--project",
              "proj-1",
              "--environment",
              "env-ready",
              "--prompt",
              "Objective",
            ]
          : command === "send"
            ? ["thread", "send", "thread-1", "Objective"]
            : ["thread", "queue", "create", "thread-1", "Objective"];
      const route =
        command === "create"
          ? "v1.threads.$post"
          : command === "send"
            ? "v1.threads.:id.send.$post"
            : "v1.threads.:id.queued-messages.$post";
      stubServerApi({ [route]: post });
      await runCommand([...args, ...identityFlags], register);
      expect(post).toHaveBeenCalledWith(
        expect.objectContaining({
          json: expect.objectContaining({
            clientMutationId: "stable-mutation",
            clientMessageId: "stable-message",
            input: [{ type: "text", text: "Objective", mentions: [] }],
          }),
        }),
      );
    },
  );
});
