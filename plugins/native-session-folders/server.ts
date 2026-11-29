import { cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  folderNameSchema,
  hostContract,
  rpcContract,
  type SyncResult,
} from "./contracts.js";

const identitySchema = z.object({ providerThreadId: z.uuid() });
const completedSchema = z.object({
  sessionId: z.string(),
  folderName: z.string(),
  result: rpcContract.syncThread.output,
});

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    enabled: {
      type: "boolean",
      label: "Group native Codex conversations",
      default: true,
    },
    folderName: {
      type: "string",
      label: "Native project name",
      default: "AI IDE",
      experimental_schema: folderNameSchema,
    },
  });
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const lifecycle = new AbortController();
  const pending = new Map<string, Promise<SyncResult>>();
  bb.onDispose(() => lifecycle.abort());

  async function synchronize(threadId: string): Promise<SyncResult> {
    const config = await settings.get();
    const thread = await bb.sdk.threads.get({ threadId });
    const result = (
      status: SyncResult["status"],
      reason: string,
    ): SyncResult => ({ threadId, status, projectId: null, reason });
    if (!config.enabled)
      return result("skipped", "Native grouping is disabled.");
    if (thread.providerId !== "codex")
      return result(
        "unsupported",
        "Native folder assignment is currently supported only for Codex.",
      );
    if (thread.environmentId === null)
      return result(
        "skipped",
        "Conversation has no execution environment yet.",
      );
    const identities = await bb.sdk.threads.events.list({
      threadId,
      types: ["thread/identity"],
      order: "desc",
      limit: "1",
    });
    const identity = identitySchema.safeParse(identities[0]?.data);
    if (!identity.success)
      return result(
        "skipped",
        "Conversation has no native session identity yet.",
      );
    const sessionId = identity.data.providerThreadId;
    const key = `completed/${threadId}`;
    const completed = completedSchema.safeParse(await bb.storage.kv.get(key));
    if (
      completed.success &&
      completed.data.sessionId === sessionId &&
      completed.data.folderName === config.folderName
    )
      return completed.data.result;
    const environment = await bb.sdk.environments.get({
      environmentId: thread.environmentId,
    });
    if (environment.hostId === null)
      return result("skipped", "Execution machine is unavailable.");
    const grouped = await host.call(
      "groupCodex",
      { sessionId, folderName: config.folderName },
      {
        hostId: environment.hostId,
        signal: lifecycle.signal,
        timeoutMs: 40_000,
      },
    );
    const answer: SyncResult = { threadId, ...grouped };
    if (grouped.status !== "unsupported")
      await bb.storage.kv.set(key, {
        sessionId,
        folderName: config.folderName,
        result: answer,
      });
    return answer;
  }

  function syncThread(threadId: string): Promise<SyncResult> {
    const existing = pending.get(threadId);
    if (existing !== undefined) return existing;
    const work = synchronize(threadId)
      .catch((error: unknown): SyncResult => ({
        threadId,
        status: "failed",
        projectId: null,
        reason: error instanceof Error ? error.message : String(error),
      }))
      .finally(() => pending.delete(threadId));
    pending.set(threadId, work);
    return work;
  }

  async function syncAll(): Promise<SyncResult[]> {
    const results: SyncResult[] = [];
    for (const archived of [false, true]) {
      for (let offset = 0; ; offset += 100) {
        const threads = await bb.sdk.threads.list({
          archived,
          includeHidden: true,
          limit: 100,
          offset,
        });
        for (const thread of threads)
          if (thread.providerId === "codex")
            results.push(await syncThread(thread.id));
        if (threads.length < 100) break;
      }
    }
    return results;
  }

  for (const event of ["thread.idle", "thread.failed"] as const)
    bb.events.on(event, async ({ thread }) => {
      if (thread.providerId !== "codex") return;
      const result = await syncThread(thread.id);
      if (result.status === "failed" || result.status === "unsupported")
        bb.log.warn(
          `Native project grouping for ${thread.id}: ${result.reason}`,
        );
    });
  bb.rpc.register(
    rpcContract,
    {
      syncThread: ({ threadId }) => syncThread(threadId),
      syncAll,
    },
    {
      experimental_discoverable: true,
      experimental_description: "Native conversation project assignment",
    },
  );
  bb.cli.register(
    defineCli({
      name: "native-sessions",
      summary: "Group IDE-created conversations in native provider projects",
      commands: {
        sync: cliCommand({
          summary:
            "Group the current Codex conversation, or all IDE Codex conversations with --all",
          options: {
            thread: {
              type: "string",
              description: "BB thread ID; defaults to the current thread",
            },
            all: {
              type: "boolean",
              description:
                "Include current and archived IDE Codex conversations",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run(input, context) {
            if (input.options.all && input.options.thread !== undefined)
              return { exitCode: 1, stderr: "Choose --all or --thread." };
            const threadId = input.options.thread ?? context.threadId;
            if (!input.options.all && threadId === undefined)
              return { exitCode: 1, stderr: "Pass --thread <id> or --all." };
            const results = input.options.all
              ? await syncAll()
              : threadId === undefined
                ? []
                : [await syncThread(threadId)];
            const ok = results.every(
              (item) =>
                item.status !== "failed" && item.status !== "unsupported",
            );
            return {
              exitCode: ok ? 0 : 1,
              stdout: input.options.json
                ? JSON.stringify({ ok, results })
                : results
                    .map(
                      (item) =>
                        `${item.threadId}: ${item.status}${item.reason === null ? "" : ` — ${item.reason}`}`,
                    )
                    .join("\n"),
            };
          },
        }),
      },
    }),
  );
}
