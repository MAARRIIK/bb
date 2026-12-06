import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { ThreadQueuedMessage } from "@bb/domain";
import {
  runCommand,
  setupCommandOutputTestEnvironment,
  stubServerApi,
} from "../helpers/command-output-harness.js";
import type { CommandRegistrar } from "../helpers/command-output-harness.js";
import { registerThreadCommands } from "../../commands/thread/index.js";

function queuedMessage(
  overrides: Partial<ThreadQueuedMessage>,
): ThreadQueuedMessage {
  return {
    id: "queued-1",
    targetKind: "provider",
    teamIntentId: null,
    origin: null,
    originPluginId: null,
    initiator: "user",
    senderThreadId: null,
    threadId: "thread-1",
    content: [{ type: "text", text: "Follow up", mentions: [] }],
    providerId: "codex",
    providerSwitchPolicy: "manual",
    dependsOnQueuedMessageIds: [],
    model: "gpt-5",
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
    updatedAt: 1,
    ...overrides,
  };
}

describe("bb thread organization commands", () => {
  setupCommandOutputTestEnvironment();

  const register: CommandRegistrar = (program) =>
    registerThreadCommands(program, () => "http://server");

  it("creates a named thread section", async () => {
    const create = vi.fn(async () => ({
      id: "section-review",
      name: "Review",
      createdAt: 1,
      updatedAt: 1,
    }));
    stubServerApi({ "v1.thread-sections.$post": create });

    await runCommand(["thread", "section", "create", "Review"], register);

    expect(create).toHaveBeenCalledWith({ json: { name: "Review" } });
  });

  it.each([
    { flags: [], options: {} },
    {
      flags: ["--depends-on", "parent-a", "--depends-on", "parent-b"],
      options: { dependsOnQueuedMessageIds: ["parent-a", "parent-b"] },
    },
    {
      flags: [
        "--provider",
        "pi",
        "--model",
        "qwen-test",
        "--provider-switch-policy",
        "recent-messages",
        "--permission-mode",
        "full",
      ],
      options: {
        providerId: "pi",
        providerSwitchPolicy: "recent-messages",
        model: "qwen-test",
        permissionMode: "full",
      },
    },
  ])(
    "creates an explicitly assigned queued message with $flags",
    async ({ flags, options }) => {
      const create = vi.fn(async () => ({
        id: "queued-1",
        threadId: "thread-1",
        position: 1,
        groupBoundary: false,
        payload: {
          input: [{ type: "text", text: "next task", mentions: [] }],
        },
        createdAt: 1,
        updatedAt: 1,
      }));
      stubServerApi({ "v1.threads.:id.queued-messages.$post": create });

      await runCommand(
        ["thread", "queue", "create", "thread-1", "next task", ...flags],
        register,
      );

      expect(create).toHaveBeenCalledWith({
        param: { id: "thread-1" },
        json: {
          clientMutationId: expect.any(String),
          clientMessageId: expect.any(String),
          input: [{ type: "text", text: "next task", mentions: [] }],
          ...options,
        },
      });
    },
  );

  it("queues existing attachment tokens with text and a model without uploading", async () => {
    const create = vi.fn(async () => queuedMessage({}));
    stubServerApi({ "v1.threads.:id.queued-messages.$post": create });

    await runCommand(
      [
        "thread",
        "queue",
        "create",
        "thread-1",
        "review both",
        "--model",
        "gpt-5",
        "--file",
        "report.pdf",
        "--image",
        "one.png",
        "--image",
        "two.png",
      ],
      register,
    );

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledExactlyOnceWith({
      param: { id: "thread-1" },
      json: {
        clientMutationId: expect.any(String),
        clientMessageId: expect.any(String),
        model: "gpt-5",
        input: [
          { type: "text", text: "review both", mentions: [] },
          { type: "localFile", path: "report.pdf" },
          { type: "localImage", path: "one.png" },
          { type: "localImage", path: "two.png" },
        ],
      },
    });
  });

  it.each([
    ["image", "localImage", "blue image.png", "image/png"],
    ["file", "localFile", "report.pdf", "application/pdf"],
  ] as const)(
    "uploads CLI-local %s bytes to the thread project before queueing",
    async (flag, type, filename, mimeType) => {
      const dir = await mkdtemp(join(tmpdir(), "bb-queue-attachment-"));
      try {
        const path = join(dir, filename);
        const bytes = new Uint8Array([137, 80, 78, 71]);
        await writeFile(path, bytes);
        const get = vi.fn(async () => ({ projectId: "remote-project" }));
        const create = vi.fn(async () => queuedMessage({}));
        stubServerApi({
          "v1.threads.:id.$get": get,
          "v1.threads.:id.queued-messages.$post": create,
        });
        vi.mocked(globalThis.fetch).mockResolvedValue(
          new Response(
            JSON.stringify({
              type,
              path: "durable-token",
              name: filename,
              mimeType,
              sizeBytes: bytes.byteLength,
            }),
            { headers: { "content-type": "application/json" } },
          ),
        );

        await runCommand(
          [
            "thread",
            "queue",
            "create",
            "thread-1",
            "review this",
            "--" + flag,
            path,
            "--" + flag,
            pathToFileURL(path).href,
          ],
          register,
        );

        expect(get).toHaveBeenCalledExactlyOnceWith({
          param: { id: "thread-1" },
        });
        expect(globalThis.fetch).toHaveBeenCalledExactlyOnceWith(
          "http://server/api/v1/projects/remote-project/attachments",
          expect.objectContaining({
            method: "POST",
            body: expect.any(FormData),
          }),
        );
        const body = vi.mocked(globalThis.fetch).mock.calls[0]?.[1]?.body;
        if (!(body instanceof FormData)) throw new Error("Missing upload body");
        const file = body.get("file");
        if (!(file instanceof File)) throw new Error("Missing uploaded file");
        expect(file.name).toBe(filename);
        expect(file.type).toBe(mimeType);
        expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
        expect(create).toHaveBeenCalledExactlyOnceWith({
          param: { id: "thread-1" },
          json: {
            clientMutationId: expect.any(String),
            clientMessageId: expect.any(String),
            input: [
              { type: "text", text: "review this", mentions: [] },
              { type, path: "durable-token" },
              { type, path: "durable-token" },
            ],
          },
        });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it("does not enqueue the text when an attachment upload fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bb-queue-rejected-"));
    try {
      const path = join(dir, "blue.png");
      await writeFile(path, new Uint8Array([137, 80, 78, 71]));
      const create = vi.fn(async () => queuedMessage({}));
      stubServerApi({
        "v1.threads.:id.$get": vi.fn(async () => ({
          projectId: "remote-project",
        })),
        "v1.threads.:id.queued-messages.$post": create,
      });
      vi.mocked(globalThis.fetch).mockResolvedValue(
        new Response(JSON.stringify({ error: "Upload rejected" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
      );

      await expect(
        runCommand(
          [
            "thread",
            "queue",
            "create",
            "thread-1",
            "keep together",
            "--image",
            path,
          ],
          register,
        ),
      ).rejects.toThrow("process.exit:1");
      expect(globalThis.fetch).toHaveBeenCalledOnce();
      expect(create).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("shows agent and system senders in queued message rows", async () => {
    const list = vi.fn(async () => [
      queuedMessage({ id: "queued-user" }),
      queuedMessage({
        id: "queued-agent",
        initiator: "agent",
        senderThreadId: "thr_sender",
      }),
      queuedMessage({ id: "queued-system", initiator: "system" }),
    ]);
    stubServerApi({ "v1.queued-messages.$get": list });

    await runCommand(["thread", "queue", "list"], register);

    const output = vi
      .mocked(console.log)
      .mock.calls.map((args) => args.join(" "))
      .join("\n");
    expect(output).toContain("Sender");
    expect(output).toContain("thr_sender");
    expect(output).toContain("System");
  });

  it("titles a restart resume row as a resume and keeps other retry rows' text", async () => {
    const list = vi.fn(async () => [
      queuedMessage({
        id: "queued-resume",
        initiator: "system",
        content: [
          {
            type: "text",
            text: "[bb system] bb restarted while you were working",
            mentions: [],
            visibility: "agent-only",
          },
        ],
        payload: {
          kind: "retry",
          retryOfTurnRequestId: "creq_resume",
          attempt: 2,
          reason: "bb restarted",
        },
      }),
      queuedMessage({
        id: "queued-retry",
        initiator: "system",
        content: [
          {
            type: "text",
            text: "Please continue.",
            mentions: [],
            visibility: "agent-only",
          },
        ],
        payload: {
          kind: "retry",
          retryOfTurnRequestId: "creq_retry",
          attempt: 2,
          reason: "Rate limited",
        },
      }),
    ]);
    stubServerApi({ "v1.queued-messages.$get": list });

    await runCommand(["thread", "queue", "list"], register);

    const lines = vi
      .mocked(console.log)
      .mock.calls.map((args) => args.join(" "))
      .join("\n")
      .split("\n");
    const resumeRow = lines.find((line) => line.includes("queued-resume"));
    expect(resumeRow).toContain("Resume after bb restarted");
    expect(resumeRow).not.toContain("[bb system]");
    expect(lines.find((line) => line.includes("queued-retry"))).toContain(
      "Please continue.",
    );
  });

  it.each([false, true])(
    "shows failures and recovery commands in queue list (scoped: %s)",
    async (scoped) => {
      const failureReason =
        "The provider bridge is unavailable while the plugin is still building";
      const list = vi.fn(async () => [
        queuedMessage({
          state: "failed_exhausted",
          waitingOn: { kind: "host-offline", hostName: "Michael-M4" },
          failureReason,
        }),
      ]);
      stubServerApi({
        [scoped
          ? "v1.threads.:id.queued-messages.$get"
          : "v1.queued-messages.$get"]: list,
      });
      await runCommand(
        ["thread", "queue", "list", ...(scoped ? ["thread-1"] : [])],
        register,
      );
      const output = vi
        .mocked(console.log)
        .mock.calls.map((args) => args.join(" "))
        .join("\n");
      expect(output).toContain("failed_exhausted");
      expect(output).toContain(`Failed queued-1: ${failureReason}`);
      expect(output).toContain("bb thread queue send thread-1 queued-1");
      expect(output).not.toContain("waiting for Michael-M4 to reconnect");
    },
  );

  it("updates a queued message in place", async () => {
    const list = vi.fn(async () => [
      { id: "queued-1", updatedAt: 42 },
      { id: "queued-2", updatedAt: 43 },
    ]);
    const update = vi.fn(async () => ({ id: "queued-1" }));
    stubServerApi({
      "v1.threads.:id.queued-messages.$get": list,
      "v1.threads.:id.queued-messages.:queuedMessageId.$patch": update,
    });

    await runCommand(
      [
        "thread",
        "queue",
        "update",
        "thread-1",
        "queued-1",
        "revised task",
        "--file",
        "uploaded-spec.md",
        "--file",
        "uploaded-data.json",
        "--image",
        "mock-uploaded.png",
        "--image",
        "detail-uploaded.png",
      ],
      register,
    );

    expect(list).toHaveBeenCalledWith({ param: { id: "thread-1" } });
    expect(update).toHaveBeenCalledWith({
      param: { id: "thread-1", queuedMessageId: "queued-1" },
      json: {
        expectedUpdatedAt: 42,
        input: [
          { type: "text", text: "revised task", mentions: [] },
          { type: "localFile", path: "uploaded-spec.md" },
          { type: "localFile", path: "uploaded-data.json" },
          { type: "localImage", path: "mock-uploaded.png" },
          { type: "localImage", path: "detail-uploaded.png" },
        ],
      },
    });
    expect(list.mock.invocationCallOrder[0]).toBeLessThan(
      update.mock.invocationCallOrder[0],
    );
  });

  it.each([
    {
      flags: ["--send-at", "2h"],
      changes: { sendAt: Date.parse("2026-10-30T12:00:00Z") + 2 * 3_600_000 },
    },
    { flags: ["--clear-send-at"], changes: { sendAt: null } },
    {
      flags: ["--depends-on", "parent-a", "--depends-on", "parent-b"],
      changes: { dependsOnQueuedMessageIds: ["parent-a", "parent-b"] },
    },
    {
      flags: ["--clear-dependencies"],
      changes: { dependsOnQueuedMessageIds: [] },
    },
    {
      flags: ["--provider-switch-policy", "recent-messages"],
      changes: { providerSwitchPolicy: "recent-messages" },
    },
  ])(
    "updates a queued task without replacing its text with $flags",
    async ({ flags, changes }) => {
      vi.useFakeTimers({ now: Date.parse("2026-10-30T12:00:00Z") });
      try {
        const list = vi.fn(async () => [{ id: "queued-1", updatedAt: 42 }]);
        const update = vi.fn(async () => ({ id: "queued-1", ...changes }));
        stubServerApi({
          "v1.threads.:id.queued-messages.$get": list,
          "v1.threads.:id.queued-messages.:queuedMessageId.$patch": update,
        });

        await runCommand(
          ["thread", "queue", "update", "thread-1", "queued-1", ...flags],
          register,
        );

        expect(update).toHaveBeenCalledWith({
          param: { id: "thread-1", queuedMessageId: "queued-1" },
          json: { expectedUpdatedAt: 42, ...changes },
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("reassigns execution options, mapping workspace-write to accept-edits", async () => {
    const list = vi.fn(async () => [{ id: "queued-1", updatedAt: 42 }]);
    const update = vi.fn(async () => ({ id: "queued-1", sendAt: null }));
    stubServerApi({
      "v1.threads.:id.queued-messages.$get": list,
      "v1.threads.:id.queued-messages.:queuedMessageId.$patch": update,
    });

    await runCommand(
      [
        "thread",
        "queue",
        "update",
        "thread-1",
        "queued-1",
        "--provider",
        "pi",
        "--model",
        "gpt-5.1-codex",
        "--provider-switch-policy",
        "manual",
        "--reasoning-level",
        "high",
        "--permission-mode",
        "workspace-write",
      ],
      register,
    );

    expect(update).toHaveBeenCalledWith({
      param: { id: "thread-1", queuedMessageId: "queued-1" },
      json: {
        expectedUpdatedAt: 42,
        providerId: "pi",
        model: "gpt-5.1-codex",
        providerSwitchPolicy: "manual",
        permissionMode: "accept-edits",
        reasoningLevel: "high",
      },
    });
  });

  it("rejects a send time that has passed before contacting the server", async () => {
    const update = vi.fn();
    stubServerApi({
      "v1.threads.:id.queued-messages.:queuedMessageId.$patch": update,
    });

    await expect(
      runCommand(
        [
          "thread",
          "queue",
          "update",
          "thread-1",
          "queued-1",
          "--send-at",
          "2020-01-01T09:00",
        ],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(update).not.toHaveBeenCalled();
  });

  it("rejects an update when the queued message is absent", async () => {
    const list = vi.fn(async () => [{ id: "queued-2", updatedAt: 43 }]);
    const update = vi.fn();
    stubServerApi({
      "v1.threads.:id.queued-messages.$get": list,
      "v1.threads.:id.queued-messages.:queuedMessageId.$patch": update,
    });

    await expect(
      runCommand(
        ["thread", "queue", "update", "thread-1", "queued-1", "revised"],
        register,
      ),
    ).rejects.toThrow("process.exit:1");

    expect(console.error).toHaveBeenCalledWith(
      "Error: Queued message queued-1 not found on thread thread-1.",
    );
    expect(update).not.toHaveBeenCalled();
  });

  it("reports when sending a queued message leaves it waiting", async () => {
    const send = vi.fn(async () => ({
      ok: true,
      delivery: "queued",
      queuedMessage: {
        waitingOn: { kind: "provisioning" },
        sendAt: null,
      },
    }));
    stubServerApi({
      "v1.threads.:id.queued-messages.:queuedMessageId.send.$post": send,
    });

    await runCommand(
      ["thread", "queue", "send", "thread-1", "queued-1", "--mode", "steer"],
      register,
    );

    expect(send).toHaveBeenCalledWith({
      param: { id: "thread-1", queuedMessageId: "queued-1" },
      json: { mode: "steer" },
    });
    expect(console.log).toHaveBeenCalledWith(
      "Queued message queued-1 is still queued (waiting for the workspace)",
    );
  });

  it("reorders pinned threads with explicit neighbors", async () => {
    const reorder = vi.fn(async () => []);
    stubServerApi({ "v1.threads.:id.pin-order.$patch": reorder });

    await runCommand(
      [
        "thread",
        "reorder-pinned",
        "thread-2",
        "--after",
        "thread-1",
        "--before",
        "thread-3",
      ],
      register,
    );

    expect(reorder).toHaveBeenCalledWith({
      param: { id: "thread-2" },
      json: {
        previousThreadId: "thread-1",
        nextThreadId: "thread-3",
      },
    });
  });
});
