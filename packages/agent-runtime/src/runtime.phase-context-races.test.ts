import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import type { DynamicTool, ThreadEvent } from "@bb/domain";
import {
  createScriptedEchoRuntime,
  createScriptedEchoRequestRecord,
  createScriptedEchoProcessLog,
  scriptedEchoProcessEnv,
  fullRuntimeOptions,
} from "./test/runtime-test-harness.js";

const planning: DynamicTool[] = [
  {
    name: "graph_dispatch",
    description: "plan",
    inputSchema: { type: "object" },
  },
];
const review: DynamicTool[] = [
  {
    name: "managed_verify",
    description: "review",
    inputSchema: { type: "object" },
  },
];
const slowResumeOptions = {
  ...fullRuntimeOptions,
  providerOptions: { scripted: { startDelayMs: 250 } },
};
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "m4-context-race-"));
  const record = createScriptedEchoRequestRecord();
  const processLog = createScriptedEchoProcessLog();
  const identityControlPath = join(root, "identity-control.json");
  const events: ThreadEvent[] = [];
  const runtime = createScriptedEchoRuntime({
    runtime: {
      workspacePath: root,
      env: {
        ...record.env,
        ...processLog.env,
        ...scriptedEchoProcessEnv({ identityControlPath }),
      },
      onEvent: (event) => events.push(event),
    },
  });
  const start = (
    threadId: string,
    dynamicTools: DynamicTool[],
    instructions: string,
  ) =>
    runtime.startThread({
      threadId,
      environmentId: "env-race",
      projectId: "project-race",
      providerId: "fake",
      options: fullRuntimeOptions,
      dynamicTools,
      instructions,
    });
  return {
    root,
    record,
    processLog,
    identityControlPath,
    events,
    runtime,
    start,
  };
}
for (const delivery of [
  "no-replacement",
  "before-receipt",
  "after-receipt",
] as const)
  it(`cannot resurrect a stopped context with ${delivery} identity delivery`, async () => {
    const ctx = fixture();
    const replaceAfterStop = delivery !== "no-replacement";
    try {
      await ctx.start("chief-race", planning, "PLAN_ONLY");
      await ctx.start("unrelated-race", [], "UNRELATED");
      const pending = Promise.allSettled([
        ctx.runtime.runTurn({
          threadId: "chief-race",
          clientRequestId: "creq_22222222d2",
          input: [{ type: "text", text: "old review input", mentions: [] }],
          options:
            delivery === "after-receipt"
              ? {
                  ...slowResumeOptions,
                  providerOptions: {
                    scripted: {
                      startDelayMs: 250,
                      identityAfterResponse: true,
                      identityAfterResponseDelayMs: 150,
                    },
                  },
                }
              : slowResumeOptions,
          dynamicTools: review,
          instructions: "REVIEW_ONLY",
        }),
      ]);
      await expect
        .poll(
          () =>
            ctx.record
              .read()
              .filter((request) => request.method === "thread/resume").length,
        )
        .toBe(1);
      await ctx.runtime.stopThread({ threadId: "chief-race" });
      expect(ctx.runtime.hasThread("chief-race")).toBe(false);
      const replacement = replaceAfterStop
        ? await ctx.start("chief-race", [], "NEW_FINAL_ONLY")
        : null;
      expect((await pending)[0]?.status).toBe("rejected");
      if (delivery === "after-receipt") {
        await expect
          .poll(() =>
            ctx.processLog
              .read()
              .some((line) => line.includes("late-thread-identity:chief-race")),
          )
          .toBe(true);
        await ctx.runtime.listModels({
          providerId: "fake",
          contributedEnv: [],
        });
      }
      if (replacement) {
        expect(
          ctx.runtime.getProviderSession("chief-race")?.providerThreadId,
        ).toBe(replacement.providerThreadId);
        const identities = ctx.events.filter(
          (event) =>
            event.type === "thread/identity" && event.threadId === "chief-race",
        );
        expect(identities.at(-1)).toMatchObject({
          providerThreadId: replacement.providerThreadId,
        });
      } else expect(ctx.runtime.hasThread("chief-race")).toBe(false);
      expect(ctx.runtime.hasThread("unrelated-race")).toBe(true);
      expect(
        ctx.record.read().filter((request) => request.method === "turn/start"),
      ).toEqual([]);
    } finally {
      await ctx.runtime.shutdown();
      rmSync(ctx.root, { recursive: true, force: true });
    }
  });

it("rejects a second direct resume while the original idle context refresh is pending", async () => {
  const ctx = fixture();
  try {
    const started = await ctx.start("chief-race", planning, "PLAN_ONLY");
    const pending = Promise.allSettled([
      ctx.runtime.runTurn({
        threadId: "chief-race",
        clientRequestId: "creq_22222222d3",
        input: [{ type: "text", text: "accepted review input", mentions: [] }],
        options: slowResumeOptions,
        dynamicTools: review,
        instructions: "REVIEW_ONLY",
      }),
    ]);
    await expect
      .poll(
        () =>
          ctx.record
            .read()
            .filter((request) => request.method === "thread/resume").length,
      )
      .toBe(1);
    const competing = await Promise.allSettled([
      ctx.runtime.resumeThread({
        threadId: "chief-race",
        environmentId: "env-race",
        projectId: "project-race",
        providerId: "fake",
        providerThreadId: started.providerThreadId,
        options: fullRuntimeOptions,
        dynamicTools: [],
        instructions: "COMPETING_FINAL",
      }),
    ]);
    expect((await pending)[0]?.status).toBe("fulfilled");
    expect(competing[0]?.status).toBe("rejected");
    expect(ctx.runtime.getProviderSession("chief-race")?.providerThreadId).toBe(
      started.providerThreadId,
    );
    expect(
      ctx.record.read().filter((request) => request.method === "thread/resume"),
    ).toHaveLength(1);
    expect(
      ctx.record.read().filter((request) => request.method === "turn/start"),
    ).toHaveLength(1);
  } finally {
    await ctx.runtime.shutdown();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

it("rejects an old runtime nonce when Stop replacement reuses the caller client request id and accepts only its fresh proof", async () => {
  const ctx = fixture();
  const callerId = "creq_22222222f2";
  try {
    const old = await ctx.start("chief-race", planning, "PLAN_ONLY");
    await ctx.start("unrelated-race", [], "UNRELATED");
    await ctx.runtime.runTurn({
      threadId: "chief-race",
      clientRequestId: callerId,
      input: [{ type: "text", text: "original review", mentions: [] }],
      options: fullRuntimeOptions,
      dynamicTools: review,
      instructions: "REVIEW_ONLY",
    });
    await expect
      .poll(
        () =>
          ctx.events.filter(
            (event) =>
              event.type === "turn/completed" &&
              event.threadId === "chief-race",
          ).length,
      )
      .toBe(1);
    const nonceSchema = z.object({
      params: z.object({ identityRequestId: z.string().uuid() }),
    });
    const oldNonce = nonceSchema.parse(ctx.record.last("turn/start")).params
      .identityRequestId;
    await ctx.runtime.stopThread({ threadId: "chief-race" });
    const replacement = await ctx.start("chief-race", review, "NEW_CONTEXT");
    const eventOffset = ctx.events.length;
    await ctx.runtime.runTurn({
      threadId: "chief-race",
      clientRequestId: callerId,
      input: [
        { type: "text", text: "new caller input reuses creq", mentions: [] },
      ],
      options: {
        ...fullRuntimeOptions,
        providerOptions: {
          scripted: {
            migrationIdentityBeforeCompletion: "current-request-migration",
            terminalNotificationsBeforeTurn: [
              {
                threadId: "chief-race",
                providerTurnId: "retired-provider-turn",
              },
            ],
            identityNotificationsBeforeTurn: [
              {
                threadId: "chief-race",
                providerThreadId: old.providerThreadId,
                identityRequestId: oldNonce,
              },
            ],
          },
        },
      },
    });
    await expect
      .poll(() =>
        ctx.events
          .slice(eventOffset)
          .some(
            (event) =>
              event.type === "turn/input/accepted" &&
              event.clientRequestId === callerId,
          ),
      )
      .toBe(true);
    const accepted = ctx.events
      .slice(eventOffset)
      .find(
        (event) =>
          event.type === "turn/input/accepted" &&
          event.clientRequestId === callerId,
      );
    if (
      accepted === undefined ||
      accepted.type !== "turn/input/accepted" ||
      accepted.scope.kind !== "turn"
    )
      throw new Error("Expected the fresh accepted turn");
    const acceptedTurnId = accepted.scope.turnId;
    await expect
      .poll(() =>
        ctx.events
          .slice(eventOffset)
          .some(
            (event) =>
              event.type === "turn/completed" &&
              event.scope.kind === "turn" &&
              event.scope.turnId === acceptedTurnId,
          ),
      )
      .toBe(true);
    expect(
      ctx.processLog
        .read()
        .some((line) => line.includes("retired-terminal:chief-race")),
    ).toBe(true);
    const freshNonce = nonceSchema.parse(ctx.record.last("turn/start")).params
      .identityRequestId;
    expect(freshNonce).not.toBe(oldNonce);
    expect(replacement.providerThreadId).not.toBe(old.providerThreadId);
    expect(ctx.runtime.getProviderSession("chief-race")?.providerThreadId).toBe(
      "current-request-migration",
    );
    const identities = ctx.events
      .slice(eventOffset)
      .filter((event) => event.type === "thread/identity");
    expect(
      identities.some(
        (event) => event.providerThreadId === old.providerThreadId,
      ),
    ).toBe(false);
    expect(identities.at(-1)).toMatchObject({
      providerThreadId: "current-request-migration",
      identityRequestId: freshNonce,
    });
  } finally {
    await ctx.runtime.shutdown();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

it("rejects a delayed old turn RPC after Stop and replacement before committing cached context or clearing replacement work", async () => {
  const ctx = fixture();
  try {
    await ctx.start("chief-race", planning, "PLAN_ONLY");
    await ctx.start("unrelated-race", [], "UNRELATED");
    const pending = Promise.allSettled([
      ctx.runtime.runTurn({
        threadId: "chief-race",
        clientRequestId: "creq_22222222j2",
        input: [{ type: "text", text: "old admitted input", mentions: [] }],
        options: {
          ...fullRuntimeOptions,
          providerOptions: { scripted: { turnStartResponseDelayMs: 250 } },
        },
        dynamicTools: review,
        instructions: "REVIEW_ONLY",
      }),
    ]);
    await expect
      .poll(
        () =>
          ctx.record.read().filter((request) => request.method === "turn/start")
            .length,
      )
      .toBe(1);
    await ctx.runtime.stopThread({ threadId: "chief-race" });
    const replacement = await ctx.start("chief-race", [], "REPLACEMENT_ONLY");
    expect((await pending)[0]?.status).toBe("rejected");
    expect(ctx.runtime.getProviderSession("chief-race")?.providerThreadId).toBe(
      replacement.providerThreadId,
    );
    const resumes = ctx.record
      .read()
      .filter((request) => request.method === "thread/resume").length;
    expect(
      await ctx.runtime.runTurn({
        threadId: "chief-race",
        clientRequestId: "creq_22222222j3",
        input: [{ type: "text", text: "fresh replacement work", mentions: [] }],
        options: fullRuntimeOptions,
        dynamicTools: [],
        instructions: "REPLACEMENT_ONLY",
      }),
    ).toEqual({ status: "started" });
    expect(
      ctx.record.read().filter((request) => request.method === "thread/resume"),
    ).toHaveLength(resumes);
    expect(ctx.runtime.hasThread("unrelated-race")).toBe(true);
  } finally {
    await ctx.runtime.shutdown();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});

it("never widens a completed strict command nonce into an ordinary migration authority", async () => {
  const ctx = fixture();
  try {
    const started = await ctx.start("chief-race", planning, "PLAN_ONLY");
    await ctx.runtime.runTurn({
      threadId: "chief-race",
      clientRequestId: "creq_22222222m2",
      input: [{ type: "text", text: "strict review input", mentions: [] }],
      options: fullRuntimeOptions,
      dynamicTools: review,
      instructions: "REVIEW_ONLY",
    });
    await expect
      .poll(
        () =>
          ctx.events.filter((event) => event.type === "turn/completed").length,
      )
      .toBe(1);
    const nonceSchema = z.object({
      params: z.object({ identityRequestId: z.string().uuid() }),
    });
    const strictNonce = nonceSchema.parse(ctx.record.last("turn/start")).params
      .identityRequestId;
    const offset = ctx.events.length;
    writeFileSync(
      ctx.identityControlPath,
      JSON.stringify({
        threadId: "chief-race",
        providerThreadId: "late-strict-conversation",
        identityRequestId: strictNonce,
      }),
    );
    await ctx.runtime.listModels({ providerId: "fake", contributedEnv: [] });
    expect(existsSync(ctx.identityControlPath)).toBe(false);
    expect(ctx.runtime.getProviderSession("chief-race")?.providerThreadId).toBe(
      started.providerThreadId,
    );
    expect(
      ctx.events
        .slice(offset)
        .some(
          (event) =>
            event.type === "thread/identity" &&
            event.providerThreadId === "late-strict-conversation",
        ),
    ).toBe(false);
    await ctx.runtime.runTurn({
      threadId: "chief-race",
      clientRequestId: "creq_22222222m3",
      input: [{ type: "text", text: "ordinary input", mentions: [] }],
      options: {
        ...fullRuntimeOptions,
        providerOptions: {
          scripted: {
            migrationIdentityBeforeCompletion: "fresh-ordinary-conversation",
          },
        },
      },
    });
    await expect
      .poll(
        () =>
          ctx.events.filter((event) => event.type === "turn/completed").length,
      )
      .toBe(2);
    const freshNonce = nonceSchema.parse(ctx.record.last("turn/start")).params
      .identityRequestId;
    expect(freshNonce).not.toBe(strictNonce);
    expect(ctx.runtime.getProviderSession("chief-race")?.providerThreadId).toBe(
      "fresh-ordinary-conversation",
    );
  } finally {
    await ctx.runtime.shutdown();
    rmSync(ctx.root, { recursive: true, force: true });
  }
});
