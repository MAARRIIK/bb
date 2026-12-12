import { sites, siteId, isSiteUrl, type SiteId } from "./sites.js";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  experimental_PluginRpcRefusal,
  type BbPluginApi,
  type ExperimentalPluginRpcCaller,
} from "@get-bb/plugin-sdk";
import {
  bindingSchema,
  browserTargetSchema,
  legacyBindingSchema,
  executionStatusSchema,
  hostContract,
  inspectionSchema,
} from "./contracts.js";
import { buildExchangeScript, buildInspectScript } from "./browser-driver.js";
import {
  actionResultSchema,
  exchangeOutputSchema,
  exchangeReplyModeSchema,
  exchangeDiagnosticSchema,
  type ExchangeReplyMode,
  PROVIDER_ID,
  type WebAction,
} from "./vocabulary.js";

const browserOutput = z.object({
  text: z.string().max(300_000),
  exitCode: z.number().int(),
});
const browserSession = z
  .object({
    id: z.string().uuid(),
    threadId: z.string().min(1),
    hostId: z.string().min(1),
    backend: z.literal("desktop"),
    state: z.literal("ready"),
    createdAt: z.number().int(),
    expiresAt: z.number().int(),
    desktopTarget: z
      .object({
        hostId: z.string().min(1),
        instanceId: z.string().min(1),
        generation: z.string().min(1),
        tabId: z.string().min(1),
      })
      .strict(),
  })
  .strict();

function admittedSession(
  value: unknown,
  threadId: string,
  target: {
    hostId: string;
    instanceId: string;
    generation: string;
    tabId: string;
  },
) {
  const session = browserSession.parse(value);
  if (
    session.threadId !== threadId ||
    session.hostId !== target.hostId ||
    session.desktopTarget.hostId !== target.hostId ||
    session.desktopTarget.instanceId !== target.instanceId ||
    session.desktopTarget.generation !== target.generation ||
    session.desktopTarget.tabId !== target.tabId
  )
    throw new Error(
      "Browser session target identity does not match the selected thread and window",
    );
  return session;
}
const browserAvailabilitySession = z.object({
  id: z.string().uuid(),
  threadId: z.string().min(1),
  hostId: z.string().min(1),
  backend: z.enum(["desktop", "local"]),
  state: z.enum(["ready", "stopped", "closed"]),
  expiresAt: z.number().int(),
  desktopTarget: z
    .object({
      hostId: z.string().min(1),
      instanceId: z.string().min(1),
      generation: z.string().min(1),
      tabId: z.string().min(1),
    })
    .optional(),
});
const browserExchange = z.union([
  exchangeOutputSchema.options[0].extend({
    conversationUrl: z.url(),
  }),
  exchangeOutputSchema.options[1],
]);
const approval = z.object({ approved: z.boolean() }).strict();
const journalWorkspace = z
  .object({
    version: z.literal(2),
    providerId: siteId,
    environmentId: z.string().min(1),
    hostId: z.string().min(1),
    path: z.string().min(1),
  })
  .strict();
const actionJournal = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("approval"),
      hash: z.string(),
      workspace: journalWorkspace,
    })
    .strict(),
  z
    .object({
      state: z.literal("running"),
      hash: z.string(),
      workspace: journalWorkspace,
    })
    .strict(),
  z
    .object({
      state: z.literal("uncertain"),
      hash: z.string(),
      workspace: journalWorkspace,
    })
    .strict(),
  z
    .object({
      state: z.literal("completed"),
      hash: z.string(),
      result: actionResultSchema,
      workspace: journalWorkspace,
    })
    .strict(),
]);
const routeIdentitySchema = bindingSchema.pick({
  profile: true,
  version: true,
  providerId: true,
  routeBindingId: true,
  hostId: true,
  instanceId: true,
  generation: true,
  tabId: true,
});
const exchangeJournal = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("running"),
      replyMode: exchangeReplyModeSchema.optional(),
      identity: routeIdentitySchema,
      workspace: journalWorkspace,
    })
    .strict(),
  z
    .object({
      state: z.literal("completed"),
      replyMode: exchangeReplyModeSchema.optional(),
      identity: routeIdentitySchema,
      workspace: journalWorkspace,
      output: exchangeOutputSchema,
    })
    .strict(),
]);
type BrowserTarget = z.output<typeof browserTargetSchema>;
type Binding = z.output<typeof bindingSchema>;
type LegacyBinding = z.output<typeof legacyBindingSchema>;
type StoredBinding =
  | { kind: "none" }
  | { kind: "bound"; value: Binding }
  | { kind: "legacy"; value: LegacyBinding }
  | { kind: "unsupported" };
function routeIdentity(value: Binding) {
  return routeIdentitySchema.parse({
    profile: value.profile,
    version: value.version,
    providerId: value.providerId,
    routeBindingId: value.routeBindingId,
    hostId: value.hostId,
    instanceId: value.instanceId,
    generation: value.generation,
    tabId: value.tabId,
  });
}
function targetOf(value: BrowserTarget): BrowserTarget {
  return {
    hostId: value.hostId,
    instanceId: value.instanceId,
    generation: value.generation,
  };
}
function sameTarget(left: BrowserTarget, right: BrowserTarget) {
  return (
    left.hostId === right.hostId &&
    left.instanceId === right.instanceId &&
    left.generation === right.generation
  );
}
function workspaceIdentity(value: {
  id: string;
  hostId: string;
  path: string;
  webProviderId: SiteId;
}) {
  return journalWorkspace.parse({
    version: 2,
    providerId: value.webProviderId,
    environmentId: value.id,
    hostId: value.hostId,
    path: value.path,
  });
}
function requireManualClient(caller: ExperimentalPluginRpcCaller | undefined) {
  if (caller?.kind !== "client")
    throw new experimental_PluginRpcRefusal({
      code: "forbidden",
      message:
        "Only an explicit client action can change the manual browser connection.",
    });
}
const executionRecordSchema = z
  .object({
    requestId: z.uuid(),
    threadId: z.string().min(1),
    digest: z.string().nullable(),
    createdAt: z.number(),
  })
  .strict();
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const bindingKey = (threadId: string) =>
  `bindings/${encodeURIComponent(threadId)}`;
const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
class ExchangeRefusal extends Error {
  constructor(
    message: string,
    readonly code: z.infer<
      typeof exchangeDiagnosticSchema
    >["code"] = "invalid_reply",
  ) {
    super(message);
  }
}
const blocked = (
  reason: string,
  diagnostic?: z.infer<typeof exchangeDiagnosticSchema>,
): z.infer<typeof exchangeOutputSchema> => ({
  status: "blocked",
  reason: reason.slice(0, 4_000),
  ...(diagnostic ? { diagnostic } : {}),
});

export function createDeepSeekWebService(bb: BbPluginApi) {
  type ExecutionStatus = z.infer<typeof executionStatusSchema>;
  interface ExecutionJob {
    threadId: string;
    digest: string | null;
    controller: AbortController;
    status: ExecutionStatus;
    done: Promise<void>;
  }
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const queue = new Map<string, Promise<void>>();
  const jobs = new Map<string, ExecutionJob>();
  let registry = Promise.resolve();
  const lifecycle = new AbortController();
  bb.onDispose(async () => {
    lifecycle.abort();
    for (const job of jobs.values()) job.controller.abort();
    await registry;
    await Promise.all([...jobs.values()].map((job) => job.done));
  });

  function registryOperation<T>(operation: () => Promise<T>): Promise<T> {
    const result = registry.then(() => {
      lifecycle.signal.throwIfAborted();
      return operation();
    });
    registry = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  function ownedJob(threadId: string, requestId: string) {
    const job = jobs.get(requestId);
    if (job !== undefined && job.threadId !== threadId)
      throw new Error("This execution request belongs to another thread.");
    return job;
  }

  async function createJob(
    threadId: string,
    requestId: string,
    digest: string | null,
  ): Promise<ExecutionJob> {
    const key = `execution-jobs/${requestId}`;
    const previous = await bb.storage.kv.get<unknown>(key);
    if (previous !== null && previous !== undefined) {
      const record = executionRecordSchema.parse(previous);
      if (record.threadId !== threadId)
        throw new Error("This execution request belongs to another thread.");
      throw new Error(
        "This execution request is uncertain after a plugin restart. Inspect the workspace; automatic replay is refused.",
      );
    }
    const records = await Promise.all(
      (await bb.storage.kv.list("execution-jobs/")).map(async (recordKey) => ({
        key: recordKey,
        record: executionRecordSchema.parse(
          await bb.storage.kv.get<unknown>(recordKey),
        ),
      })),
    );
    records.sort(
      (left, right) => left.record.createdAt - right.record.createdAt,
    );
    let count = records.length;
    for (const entry of records) {
      const job = jobs.get(entry.record.requestId);
      if (job?.status.state === "running") continue;
      if (count < 100 && Date.now() - entry.record.createdAt < 3_600_000)
        continue;
      await bb.storage.kv.delete(entry.key);
      jobs.delete(entry.record.requestId);
      count--;
    }
    if (count >= 100)
      throw new Error(
        "Too many active execution requests. Finish or cancel one first.",
      );
    lifecycle.signal.throwIfAborted();
    await bb.storage.kv.set(key, {
      requestId,
      threadId,
      digest,
      createdAt: Date.now(),
    });
    const job: ExecutionJob = {
      threadId,
      digest,
      controller: new AbortController(),
      status: { requestId, state: digest === null ? "cancelled" : "running" },
      done: Promise.resolve(),
    };
    if (digest === null) job.controller.abort();
    jobs.set(requestId, job);
    return job;
  }

  async function serialized<T>(
    threadId: string,
    signal: AbortSignal,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const combined = AbortSignal.any([signal, lifecycle.signal]);
    if (queue.has(threadId))
      throw new Error(
        "Another DeepSeek operation is in progress. Resolve any pending workspace approval or stop the turn before changing the browser connection.",
      );
    const previous = Promise.resolve();
    const work = previous.then(() => {
      combined.throwIfAborted();
      return operation(combined);
    });
    const tail = work.then(
      () => {},
      () => {},
    );
    queue.set(threadId, tail);
    void tail.then(() => {
      if (queue.get(threadId) === tail) queue.delete(threadId);
    });
    return work;
  }

  async function workspace(threadId: string): Promise<
    Awaited<ReturnType<typeof bb.sdk.environments.get>> & {
      path: string;
      webProviderId: SiteId;
    }
  > {
    const thread = await bb.sdk.threads.get({ threadId });
    const provider = siteId.safeParse(thread.providerId);
    if (!provider.success || thread.deletedAt !== null)
      throw new Error(
        "Select the DeepSeek Web provider or another supported website provider on a live thread first.",
      );
    if (thread.environmentId === null)
      throw new Error("The DeepSeek thread needs a workspace.");
    const environment = await bb.sdk.environments.get({
      environmentId: thread.environmentId,
    });
    if (environment.path === null || environment.status !== "ready")
      throw new Error("The thread workspace is not ready.");
    return {
      ...environment,
      path: environment.path,
      webProviderId: provider.data,
    };
  }

  async function storedBinding(threadId: string): Promise<StoredBinding> {
    const value = await bb.storage.kv.get<unknown>(bindingKey(threadId));
    if (value === null || value === undefined) return { kind: "none" };
    const current = bindingSchema.safeParse(value);
    if (current.success) return { kind: "bound", value: current.data };
    const legacy = legacyBindingSchema.safeParse(value);
    const shared = bindingSchema
      .omit({ profile: true })
      .extend({ version: z.literal(2) })
      .safeParse(value);
    if (shared.success)
      return {
        kind: "legacy",
        value: legacyBindingSchema.parse({
          sessionId: shared.data.sessionId,
          hostId: shared.data.hostId,
          instanceId: shared.data.instanceId,
          generation: shared.data.generation,
          tabId: shared.data.tabId,
          conversationUrl: shared.data.conversationUrl,
        }),
      };
    return legacy.success
      ? { kind: "legacy", value: legacy.data }
      : { kind: "unsupported" };
  }
  async function binding(threadId: string) {
    const stored = await storedBinding(threadId);
    return stored.kind === "bound" ? stored.value : null;
  }
  function recovery(stored: StoredBinding) {
    if (stored.kind === "legacy")
      return {
        target: targetOf(stored.value),
        reason: "legacy_manual_reconnect" as const,
      };
    if (stored.kind === "unsupported")
      return {
        target: null,
        reason: "unsupported_binding" as const,
      };
    return null;
  }
  async function retireAdmittedSession(threadId: string, sessionId: string) {
    const closedSchema = z.object({ state: z.literal("closed") });
    try {
      closedSchema.parse(
        await bb.sdk.plugins.callRpc({
          pluginId: "browser-automation",
          method: "close",
          input: { threadId, sessionId },
          outputSchema: closedSchema,
          signal: AbortSignal.timeout(10_000),
        }),
      );
      return null;
    } catch (error) {
      return new Error(
        "Browser cleanup could not be confirmed. Inspect the original AI IDE window before reconnecting.",
        { cause: error },
      );
    }
  }

  async function browserReady(
    threadId: string,
    current: z.infer<typeof bindingSchema>,
    signal: AbortSignal,
  ): Promise<boolean> {
    const sessions = await bb.sdk.plugins.callRpc({
      pluginId: "browser-automation",
      method: "list",
      input: { threadId },
      outputSchema: z.array(browserAvailabilitySession).max(64),
      signal,
    });
    signal.throwIfAborted();
    const matching = sessions.filter(
      (session) => session.id === current.sessionId,
    );
    if (matching.length !== 1) return false;
    const session = matching[0];
    return (
      session !== undefined &&
      session.state === "ready" &&
      session.expiresAt > Date.now() &&
      session.threadId === threadId &&
      session.hostId === current.hostId &&
      session.backend === "desktop" &&
      (session.desktopTarget === undefined ||
        (session.desktopTarget.hostId === current.hostId &&
          session.desktopTarget.instanceId === current.instanceId &&
          session.desktopTarget.generation === current.generation &&
          session.desktopTarget.tabId === current.tabId))
    );
  }

  async function browserRun(
    threadId: string,
    sessionId: string,
    script: string,
    signal: AbortSignal,
    timeoutMs: number,
  ) {
    signal.throwIfAborted();
    const cancellation: { pending: Promise<Error | null> | null } = {
      pending: null,
    };
    const stop = () => {
      cancellation.pending = (async () => {
        try {
          await bb.sdk.plugins.callRpc({
            pluginId: "browser-automation",
            method: "stop",
            input: { threadId, sessionId },
            outputSchema: z.object({ state: z.enum(["stopped", "closed"]) }),
            signal: AbortSignal.timeout(10_000),
          });
          return null;
        } catch (error) {
          return new Error(
            "Browser cancellation could not be confirmed. Inspect the dedicated tab before reconnecting.",
            { cause: error },
          );
        }
      })();
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      const output = await bb.sdk.plugins.callRpc({
        pluginId: "browser-automation",
        method: "run",
        input: { threadId, sessionId, script, timeoutMs },
        outputSchema: browserOutput,
        signal,
      });
      signal.throwIfAborted();
      if (output.exitCode !== 0)
        throw new Error(
          "Browser execution failed. Inspect the dedicated tab before trying again.",
        );
      return output.text;
    } finally {
      signal.removeEventListener("abort", stop);
      const failure = await cancellation.pending;
      if (failure !== null) throw failure;
    }
  }

  async function privateProfile(
    profileId: string,
    hostId: string,
    providerId: SiteId,
  ) {
    const { profiles } = await bb.sdk.experimental_webConnections.list({
      hostId,
    });
    const profile = profiles.find((item) => item.id === profileId);
    if (
      !profile ||
      profile.hostId !== hostId ||
      profile.providerId !== providerId ||
      profile.state !== "unverified" ||
      profile.sessionId === null ||
      profile.pendingStorageGeneration !== null
    )
      throw new Error(
        "Finish manual sign-in for the exact website private profile on this host.",
      );
    return {
      profileId: profile.id,
      storageGeneration: profile.storageGeneration,
      sessionGeneration: profile.sessionGeneration,
      sessionId: profile.sessionId,
    };
  }
  async function connected(threadId: string) {
    const environment = await workspace(threadId);
    const current = await binding(threadId);
    if (current === null)
      throw new Error("Connect a dedicated website browser tab first.");
    if (
      current.providerId !== environment.webProviderId ||
      current.hostId !== environment.hostId
    )
      throw new Error(
        "The browser binding is on another workspace host. Disconnect and choose this host explicitly.",
      );
    const profile = await privateProfile(
      current.profile.profileId,
      current.hostId,
      current.providerId,
    );
    if (JSON.stringify(profile) !== JSON.stringify(current.profile))
      throw new Error(
        "The private WEB session generation changed. Disconnect and select the profile explicitly.",
      );
    return { current, environment };
  }
  async function profileMatches(current: Binding) {
    try {
      return (
        JSON.stringify(
          await privateProfile(
            current.profile.profileId,
            current.hostId,
            current.providerId,
          ),
        ) === JSON.stringify(current.profile)
      );
    } catch {
      return false;
    }
  }

  async function connectFresh(
    threadId: string,
    hostId: string,
    instanceId: string,
    generation: string,
    signal: AbortSignal,
    profile: Binding["profile"],
    providerId: SiteId,
  ) {
    signal.throwIfAborted();
    const desktop = bb.sdk.experimental_desktopBrowsers;
    const scope = { hostId, instanceId, generation, threadId };
    const created = await desktop.createTab({
      ...scope,
      url:
        sites[providerId].origin +
        (sites[providerId].home === "/" ? "" : sites[providerId].home),
      presentation: "reveal",
      webProfileId: profile.profileId,
    });
    let admitted: ReturnType<typeof admittedSession> | null = null;
    try {
      signal.throwIfAborted();
      const session = await bb.sdk.plugins.callRpc({
        pluginId: "browser-automation",
        method: "open",
        input: {
          threadId,
          selection: {
            backend: "desktop",
            hostId,
            instanceId,
            expectedGeneration: generation,
            tabId: created.tab.tabId,
          },
        },
        outputSchema: browserSession,
        signal,
      });
      admitted = admittedSession(session, threadId, {
        ...scope,
        tabId: created.tab.tabId,
      });
      signal.throwIfAborted();
      const opened = await workspace(threadId);
      if (opened.webProviderId !== providerId || opened.hostId !== hostId)
        throw new Error(
          "The workspace host changed while opening the browser session",
        );
      signal.throwIfAborted();
      const record = bindingSchema.parse({
        version: 3,
        profile,
        providerId,
        routeBindingId: randomUUID(),
        conversationUrl: null,
        sessionId: admitted.id,
        hostId,
        instanceId,
        tabId: created.tab.tabId,
        generation,
      });
      if (
        JSON.stringify(
          await privateProfile(profile.profileId, hostId, providerId),
        ) !== JSON.stringify(profile)
      )
        throw new Error("Private WEB profile changed while connecting");
      await bb.storage.kv.set(bindingKey(threadId), record);
      return record;
    } catch (error) {
      const cleanupFailure =
        admitted === null
          ? null
          : await retireAdmittedSession(threadId, admitted.id);
      await desktop
        .closeTab({ ...scope, tabId: created.tab.tabId })
        .catch(() => {});
      if (cleanupFailure !== null)
        throw new Error(`${errorMessage(error)} ${cleanupFailure.message}`, {
          cause: cleanupFailure,
        });
      throw error;
    }
  }

  const service = {
    async website(threadId: string) {
      return (await workspace(threadId)).webProviderId;
    },
    async profiles(threadId: string) {
      const environment = await workspace(threadId);
      const { profiles } = await bb.sdk.experimental_webConnections.list({
        hostId: environment.hostId,
      });
      return profiles
        .filter((p) => p.providerId === environment.webProviderId)
        .map((p) => ({
          id: p.id,
          label: p.label,
          ready:
            p.state === "unverified" &&
            p.sessionId !== null &&
            p.pendingStorageGeneration === null,
        }));
    },
    async desktops(threadId: string) {
      const environment = await workspace(threadId);
      const { instances } =
        await bb.sdk.experimental_desktopBrowsers.listInstances({
          hostId: environment.hostId,
        });
      return instances
        .filter((instance) => instance.hostId === environment.hostId)
        .map((instance) => ({
          target: {
            hostId: instance.hostId,
            instanceId: instance.instanceId,
            generation: instance.generation,
          },
          label: instance.label,
        }));
    },
    connect(
      threadId: string,
      target: BrowserTarget,
      signal: AbortSignal,
      caller: ExperimentalPluginRpcCaller | undefined,
      profileId: string,
    ) {
      requireManualClient(caller);
      const { instanceId } = target;
      return serialized(threadId, signal, async (activeSignal) => {
        const environment = await workspace(threadId);
        if (target.hostId !== environment.hostId)
          throw new Error(
            "The selected AI IDE window belongs to another workspace host.",
          );
        const stored = await storedBinding(threadId);
        if (stored.kind === "legacy")
          throw new Error(
            "The shared-session binding was preserved. Disconnect explicitly, finish manual sign-in in a private profile, then connect again.",
          );
        if (
          stored.kind === "bound" &&
          stored.value.providerId !== environment.webProviderId
        )
          throw new Error("Disconnect before switching website providers.");
        const profile = await privateProfile(
          profileId,
          target.hostId,
          environment.webProviderId,
        );
        if (
          stored.kind === "bound" &&
          JSON.stringify(stored.value.profile) !== JSON.stringify(profile)
        )
          throw new Error(
            "Disconnect before choosing another private profile or session generation.",
          );
        if (stored.kind === "unsupported")
          throw new Error(
            "The unsupported browser binding was preserved. Reconnect cannot safely choose another tab or identity.",
          );
        const existing = stored.kind === "bound" ? stored.value : null;
        if (existing !== null) {
          if (!sameTarget(existing, target))
            throw new Error(
              "Disconnect the current browser binding before choosing another desktop.",
            );
          const desktop = bb.sdk.experimental_desktopBrowsers;
          const { instances } = await desktop.listInstances({
            hostId: environment.hostId,
          });
          const selected = instances.find(
            (instance) =>
              instance.instanceId === instanceId &&
              instance.hostId === target.hostId,
          );
          if (
            selected === undefined ||
            selected.generation !== existing.generation
          )
            throw new Error(
              "The original browser generation is unavailable or changed. Disconnect explicitly; the conversation was not replaced.",
            );
          const scope = {
            hostId: existing.hostId,
            instanceId,
            generation: existing.generation,
            threadId,
          };
          const { tabs } = await desktop.listTabs(scope);
          const originalTab = tabs.find(
            (tab) => tab.tabId === existing.tabId && tab.threadId === threadId,
          );
          if (originalTab === undefined)
            throw new Error(
              "The original dedicated tab is missing or belongs to another thread. Disconnect explicitly; no new conversation was created.",
            );
          activeSignal.throwIfAborted();
          try {
            const closed = await bb.sdk.plugins.callRpc({
              pluginId: "browser-automation",
              method: "close",
              input: { threadId, sessionId: existing.sessionId },
              outputSchema: z.object({ state: z.literal("closed") }),
              signal: activeSignal,
            });
            if (closed.state !== "closed")
              throw new Error(
                "The previous automation session was not closed.",
              );
          } catch {
            activeSignal.throwIfAborted();
            const sessions = await bb.sdk.plugins.callRpc({
              pluginId: "browser-automation",
              method: "list",
              input: { threadId },
              outputSchema: z.array(
                z.object({
                  id: z.string().uuid(),
                  state: z.enum(["ready", "stopped", "closed"]),
                }),
              ),
              signal: activeSignal,
            });
            if (
              !sessions.some(
                (session) =>
                  session.id === existing.sessionId &&
                  session.state === "closed",
              )
            )
              throw new Error(
                "Could not verify closure of the previous automation session. The original binding was retained; reconnect was not attempted.",
              );
          }
          activeSignal.throwIfAborted();
          let admitted: ReturnType<typeof admittedSession> | null = null;
          try {
            const session = await bb.sdk.plugins.callRpc({
              pluginId: "browser-automation",
              method: "open",
              input: {
                threadId,
                selection: {
                  backend: "desktop",
                  hostId: existing.hostId,
                  instanceId,
                  expectedGeneration: existing.generation,
                  tabId: existing.tabId,
                },
              },
              outputSchema: browserSession,
              signal: activeSignal,
            });
            admitted = admittedSession(session, threadId, existing);
            activeSignal.throwIfAborted();
            const reopened = await workspace(threadId);
            if (
              reopened.webProviderId !== existing.providerId ||
              reopened.hostId !== existing.hostId
            )
              throw new Error(
                "The workspace host changed while reopening the browser session",
              );
            activeSignal.throwIfAborted();
            const record = bindingSchema.parse({
              ...existing,
              version: 3,
              profile,
              providerId: existing.providerId,
              routeBindingId: existing.routeBindingId,
              sessionId: admitted.id,
            });
            await bb.storage.kv.set(bindingKey(threadId), record);
            return record;
          } catch (error) {
            const cleanupFailure =
              admitted === null
                ? null
                : await retireAdmittedSession(threadId, admitted.id);
            if (cleanupFailure !== null)
              throw new Error(
                `${errorMessage(error)} ${cleanupFailure.message}`,
                { cause: cleanupFailure },
              );
            throw error;
          }
        }
        const desktop = bb.sdk.experimental_desktopBrowsers;
        const { instances } = await desktop.listInstances({
          hostId: environment.hostId,
        });
        const selected = instances.find(
          (instance) =>
            instance.instanceId === instanceId &&
            instance.generation === target.generation &&
            instance.hostId === target.hostId,
        );
        if (selected === undefined)
          throw new Error(
            "The selected AI IDE window is unavailable or its generation changed. Refresh the list and choose explicitly again.",
          );
        return connectFresh(
          threadId,
          target.hostId,
          instanceId,
          target.generation,
          activeSignal,
          profile,
          environment.webProviderId,
        );
      });
    },
    async status(threadId: string, signal: AbortSignal) {
      const activeSignal = AbortSignal.any([signal, lifecycle.signal]);
      activeSignal.throwIfAborted();
      const environment = await workspace(threadId);
      const stored = await storedBinding(threadId);
      if (
        stored.kind === "bound" &&
        stored.value.hostId !== environment.hostId
      ) {
        return {
          binding: null,
          inspection: null,
          recovery: {
            target: null,
            routeBindingId: stored.value.routeBindingId,
            reason: "host_changed" as const,
          },
        };
      }
      if (
        stored.kind === "bound" &&
        stored.value.hostId === environment.hostId
      ) {
        const current = stored.value;
        const changed = current.providerId !== environment.webProviderId;
        if (changed || !(await profileMatches(current))) {
          return {
            binding: null,
            inspection: null,
            recovery: {
              target: targetOf(current),
              routeBindingId: current.routeBindingId,
              reason: changed
                ? ("provider_changed" as const)
                : ("profile_changed" as const),
            },
          };
        }
      }
      const pendingRecovery = recovery(stored);
      if (stored.kind !== "bound")
        return { binding: null, inspection: null, recovery: pendingRecovery };
      const { current: checked } = await connected(threadId);
      if (queue.has(threadId))
        return { binding: checked, inspection: null, recovery: null };
      try {
        const text = await browserRun(
          threadId,
          checked.sessionId,
          buildInspectScript(checked.providerId),
          activeSignal,
          15_000,
        );
        const inspection = inspectionSchema.parse(JSON.parse(text));
        if (
          inspection.status !== "login_required" &&
          inspection.status !== "verification_required" &&
          checked.conversationUrl !== null &&
          inspection.url !== checked.conversationUrl
        )
          return {
            binding: checked,
            recovery: null,
            inspection: {
              status: "layout_changed" as const,
              hint: "The dedicated tab shows another conversation. Restore the original chat manually before continuing.",
              url: inspection.url,
            },
          };
        return {
          binding: checked,
          recovery: null,
          inspection,
        };
      } catch {
        activeSignal.throwIfAborted();
        return {
          binding: checked,
          recovery: null,
          inspection: {
            status: "layout_changed" as const,
            hint: "Browser inspection is unavailable. Reconnect the same dedicated tab; the conversation was not replaced.",
            url: sites[checked.providerId].origin,
          },
        };
      }
    },
    disconnect(
      threadId: string,
      signal: AbortSignal,
      caller: ExperimentalPluginRpcCaller | undefined,
      expectedRouteBindingId?: string,
      forgetMovedHost = false,
    ) {
      requireManualClient(caller);
      return serialized(threadId, signal, async (activeSignal) => {
        const environment = await workspace(threadId);
        const stored = await storedBinding(threadId);
        if (stored.kind === "none") return null;
        if (stored.kind === "unsupported")
          throw new Error(
            "The unsupported browser binding was preserved; no arbitrary session was closed.",
          );
        const current = stored.value;
        if (
          expectedRouteBindingId !== undefined &&
          (stored.kind !== "bound" ||
            stored.value.routeBindingId !== expectedRouteBindingId)
        )
          throw new Error("Connection changed. Refresh before disconnecting.");
        // A moved workspace cannot control a tab on its previous host.
        // Only forget this thread's exact, explicitly selected route.
        if (forgetMovedHost) {
          if (
            stored.kind !== "bound" ||
            current.hostId === environment.hostId ||
            !expectedRouteBindingId ||
            expectedRouteBindingId !== stored.value.routeBindingId
          )
            throw new Error(
              "Connection changed. Refresh before disconnecting.",
            );
          activeSignal.throwIfAborted();
          await bb.storage.kv.delete(bindingKey(threadId));
          return null;
        }
        if (
          (expectedRouteBindingId === undefined &&
            (stored.kind === "bound"
              ? stored.value.providerId
              : PROVIDER_ID) !== environment.webProviderId) ||
          current.hostId !== environment.hostId
        )
          throw new Error(
            "The browser binding is on another workspace host and was preserved.",
          );
        await bb.sdk.plugins.callRpc({
          pluginId: "browser-automation",
          method: "close",
          input: { threadId, sessionId: current.sessionId },
          outputSchema: z.unknown(),
          signal: activeSignal,
        });
        await bb.storage.kv.delete(bindingKey(threadId));
        return null;
      });
    },
    async exchange(
      threadId: string,
      turnKey: string,
      text: string,
      signal: AbortSignal,
      replyMode: ExchangeReplyMode = "workspace",
      offerConnection = false,
    ) {
      let confirmedRoute: string | undefined;
      let initialWorkspace: string | undefined;
      const connectionNeeded = async () => {
        const receipt = await bb.storage.kv.get<unknown>(
          `exchanges/${encodeURIComponent(threadId)}/${turnKey}/${hash(text)}`,
        );
        if (receipt != null) return null;

        const stored = await storedBinding(threadId);
        if (stored.kind === "none") return workspace(threadId);
        if (stored.kind !== "bound") return null;
        const current = stored.value;
        const environment = await workspace(threadId);
        if (current.hostId !== environment.hostId) return environment;
        if (
          current.providerId !== environment.webProviderId ||
          !(await profileMatches(current))
        )
          return environment;
        const checkSignal = AbortSignal.any([signal, lifecycle.signal]);
        try {
          return (await browserReady(threadId, current, checkSignal))
            ? null
            : environment;
        } catch {
          checkSignal.throwIfAborted();
          return null;
        }
      };
      const initial = offerConnection ? await connectionNeeded() : null;
      if (initial) {
        initialWorkspace = JSON.stringify(workspaceIdentity(initial));
        const waitSignal = AbortSignal.any([signal, lifecycle.signal]);
        waitSignal.throwIfAborted();
        const decision = await bb.ui.requestInput(
          {
            threadId,
            rendererId: "connect-before-send",
            title: sites[initial.webProviderId].name + " Web",
            payload: { providerId: initial.webProviderId },
          },
          { signal: waitSignal },
        );
        waitSignal.throwIfAborted();
        if (decision.outcome !== "submitted")
          return blocked("Connection cancelled. No message was sent.", {
            code: "cancelled",
            sendOutcome: "not_sent",
            automaticRetry: false,
          });
        confirmedRoute = z
          .object({ routeBindingId: z.uuid() })
          .strict()
          .parse(decision.value).routeBindingId;
      }
      return serialized(threadId, signal, async (activeSignal) => {
        const environment = await workspace(threadId);
        const current = await binding(threadId);
        if (
          confirmedRoute !== undefined &&
          (current?.routeBindingId !== confirmedRoute ||
            JSON.stringify(workspaceIdentity(environment)) !== initialWorkspace)
        )
          return blocked(
            "The selected connection or workspace changed. No message was sent.",
          );
        if (current === null)
          return blocked(
            "Connect explicitly to a selected AI IDE window first. An older or unsupported connection requires manual recovery; no message was sent.",
          );
        if (current.providerId !== environment.webProviderId)
          return blocked(
            "The website provider changed. Release the previous connection and select a new profile. No message was sent.",
          );
        if (current.hostId !== environment.hostId)
          return blocked(
            "The browser binding belongs to another workspace host. Choose the connection explicitly; no receipt or message was reused.",
          );
        if (current.providerId !== PROVIDER_ID && replyMode !== "text")
          return blocked("This website supports text only.");
        const identity = routeIdentity(current);
        if (!(await profileMatches(current)))
          return blocked(
            "The private WEB profile or session changed. Sign in and reconnect explicitly; no receipt or message was reused.",
          );
        const workspaceSnapshot = workspaceIdentity(environment);
        const key = `exchanges/${encodeURIComponent(threadId)}/${turnKey}/${hash(text)}`;
        const stored = await bb.storage.kv.get<unknown>(key);
        if (stored !== null && stored !== undefined) {
          const latestEnvironment = await workspace(threadId);
          const latestBinding = await binding(threadId);
          if (!(await profileMatches(current)))
            return blocked(
              "The private WEB profile changed while reading its receipt; no result was returned.",
            );
          activeSignal.throwIfAborted();
          if (
            latestBinding === null ||
            JSON.stringify(routeIdentity(latestBinding)) !==
              JSON.stringify(identity) ||
            JSON.stringify(workspaceIdentity(latestEnvironment)) !==
              JSON.stringify(workspaceSnapshot)
          )
            return blocked(
              "The browser route or workspace changed while reading its receipt. No result was returned or request replayed.",
            );
          const parsed = exchangeJournal.safeParse(stored);
          if (!parsed.success)
            return blocked(
              "This exchange has an unknown legacy identity. Its saved receipt was preserved; no result was returned or request replayed.",
            );
          const journal = parsed.data;
          if (
            JSON.stringify(journal.identity) !== JSON.stringify(identity) ||
            JSON.stringify(journal.workspace) !==
              JSON.stringify(workspaceSnapshot)
          )
            return blocked(
              "This exchange belongs to another browser route or workspace. Its receipt was preserved; no result was returned or request replayed.",
            );
          if ((journal.replyMode ?? "workspace") !== replyMode)
            return blocked(
              "This exchange was recorded with another reply mode. Its receipt was preserved; no request was replayed.",
            );
          if (
            replyMode === "text" &&
            journal.state === "completed" &&
            journal.output.status === "reply" &&
            journal.output.reply.kind !== "final"
          )
            return blocked(
              "A saved text-only exchange contains workspace actions. Its receipt was preserved; no request was replayed.",
            );
          return journal.state === "completed"
            ? journal.output
            : blocked(
                "This browser exchange may already have been sent. Inspect the existing conversation; automatic resubmission is refused.",
              );
        }
        let ready: boolean;
        try {
          ready = await browserReady(threadId, current, activeSignal);
        } catch {
          activeSignal.throwIfAborted();
          return blocked(
            "Browser session availability could not be confirmed. Reconnect explicitly before a new request; no message was sent.",
          );
        }
        if (!ready)
          return blocked(
            "The dedicated browser session is stopped, expired or changed. Reconnect explicitly before a new request; no message was sent.",
          );
        const availableBinding = await binding(threadId);
        const availableEnvironment = await workspace(threadId);
        const availableProfile = await profileMatches(current);
        activeSignal.throwIfAborted();
        if (
          !availableProfile ||
          availableBinding === null ||
          JSON.stringify(availableBinding) !== JSON.stringify(current) ||
          JSON.stringify(workspaceIdentity(availableEnvironment)) !==
            JSON.stringify(workspaceSnapshot)
        )
          return blocked(
            "The browser route or workspace changed during its availability check. No message was sent.",
          );
        const script = buildExchangeScript(
          text,
          current.conversationUrl,
          replyMode,
          current.providerId,
        );
        if (script.length > 128_000)
          return blocked(
            "The escaped message exceeds the browser script limit. Shorten the request; no message was sent.",
          );
        activeSignal.throwIfAborted();
        await bb.storage.kv.set(key, {
          state: "running",
          replyMode,
          identity,
          workspace: workspaceSnapshot,
        });
        let output: z.infer<typeof exchangeOutputSchema>;
        try {
          const response = await browserRun(
            threadId,
            current.sessionId,
            script,
            activeSignal,
            65_000,
          );
          const latestEnvironment = await workspace(threadId);
          const latestBinding = await binding(threadId);
          if (!(await profileMatches(current)))
            throw new ExchangeRefusal(
              "The private WEB profile changed while the exchange was running; its result was not returned.",
              "profile_changed",
            );
          activeSignal.throwIfAborted();
          if (
            latestBinding === null ||
            JSON.stringify(routeIdentity(latestBinding)) !==
              JSON.stringify(identity) ||
            JSON.stringify(workspaceIdentity(latestEnvironment)) !==
              JSON.stringify(workspaceSnapshot)
          )
            throw new ExchangeRefusal(
              "The browser route or workspace changed while the exchange was running; its result was not returned.",
              "profile_changed",
            );
          const observed = browserExchange.parse(JSON.parse(response));
          if (observed.status === "reply") {
            if (!isSiteUrl(current.providerId, observed.conversationUrl))
              throw new ExchangeRefusal(
                "The reply does not belong to this website.",
              );
            if (replyMode === "text" && observed.reply.kind !== "final")
              throw new ExchangeRefusal(
                "A text-only exchange cannot return workspace actions.",
              );
            if (
              current.conversationUrl !== null &&
              current.conversationUrl !== observed.conversationUrl
            )
              throw new ExchangeRefusal(
                "The browser returned a reply from another conversation.",
              );
            await bb.storage.kv.set(bindingKey(threadId), {
              ...current,
              conversationUrl: observed.conversationUrl,
            });
          }
          output = exchangeOutputSchema.parse(
            observed.status === "reply"
              ? { status: observed.status, reply: observed.reply }
              : observed,
          );
          activeSignal.throwIfAborted();
        } catch (error) {
          output = blocked(
            activeSignal.aborted
              ? "The browser exchange was cancelled. No reply was delivered. Inspect the existing conversation; do not resubmit automatically."
              : error instanceof ExchangeRefusal
                ? error.message
                : "The browser exchange is uncertain. Inspect the existing conversation; do not resubmit automatically.",
            {
              code: activeSignal.aborted
                ? "cancelled"
                : error instanceof ExchangeRefusal
                  ? error.code
                  : "send_uncertain",
              sendOutcome: "unknown",
              automaticRetry: false,
            },
          );
        }
        if (Buffer.byteLength(JSON.stringify(output), "utf8") > 200_000)
          output = blocked(
            "The website response exceeds the journal size limit. Inspect the existing conversation; do not resubmit automatically.",
          );
        await bb.storage.kv.set(key, {
          state: "completed",
          replyMode,
          identity,
          workspace: workspaceSnapshot,
          output,
        });
        if (output.status === "reply") {
          try {
            activeSignal.throwIfAborted();
            const finalEnvironment = await workspace(threadId);
            const finalBinding = await binding(threadId);
            const finalProfile = await profileMatches(current);
            activeSignal.throwIfAborted();
            if (
              !finalProfile ||
              finalBinding === null ||
              JSON.stringify(routeIdentity(finalBinding)) !==
                JSON.stringify(identity) ||
              JSON.stringify(workspaceIdentity(finalEnvironment)) !==
                JSON.stringify(workspaceSnapshot)
            )
              throw new ExchangeRefusal(
                "The private WEB profile, route or workspace changed before delivery; no result was returned.",
                "profile_changed",
              );
          } catch {
            output = blocked(
              activeSignal.aborted
                ? "The browser exchange was cancelled. No reply was delivered. Inspect the existing conversation; do not resubmit automatically."
                : "The private WEB profile, route or workspace could not be confirmed before delivery. No result was returned; inspect the existing conversation manually.",
              {
                code: activeSignal.aborted ? "cancelled" : "profile_changed",
                sendOutcome: "unknown",
                automaticRetry: false,
              },
            );
            await bb.storage.kv.set(key, {
              state: "completed",
              replyMode,
              identity,
              workspace: workspaceSnapshot,
              output,
            });
          }
        }
        return output;
      });
    },
    execute(
      threadId: string,
      turnKey: string,
      actions: WebAction[],
      signal: AbortSignal,
    ) {
      return serialized(threadId, signal, async (activeSignal) => {
        const ids = new Set(actions.map((action) => action.id));
        if (ids.size !== actions.length)
          throw new Error(
            "Action IDs must be unique within an execution request.",
          );
        const results: z.infer<typeof actionResultSchema>[] = [];
        for (const action of actions) {
          activeSignal.throwIfAborted();
          const environment = await workspace(threadId);
          if (environment.webProviderId !== PROVIDER_ID)
            throw new Error("This website does not support workspace actions.");
          const identity = workspaceIdentity(environment);
          const key = `actions/${encodeURIComponent(threadId)}/${turnKey}/${action.id}`;
          const digest = hash(JSON.stringify(action));
          const stored = await bb.storage.kv.get<unknown>(key);
          if (stored !== null && stored !== undefined) {
            const latestEnvironment = await workspace(threadId);
            activeSignal.throwIfAborted();
            if (
              JSON.stringify(workspaceIdentity(latestEnvironment)) !==
              JSON.stringify(identity)
            )
              throw new Error(
                "The workspace changed while reading its action receipt. Its result was not returned and execution was not repeated.",
              );
            const parsed = actionJournal.safeParse(stored);
            if (!parsed.success)
              throw new Error(
                "The previous action journal has no supported workspace identity. Inspect the original workspace; automatic replay is refused.",
              );
            const journal = parsed.data;
            if (
              journal.workspace.providerId !== identity.providerId ||
              journal.workspace.environmentId !== identity.environmentId ||
              journal.workspace.hostId !== identity.hostId ||
              journal.workspace.path !== identity.path
            )
              throw new Error(
                "This action belongs to another workspace. Its previous receipt cannot be reused and execution will not be repeated.",
              );
            if (journal.hash !== digest)
              throw new Error(
                "An action ID was reused with changed arguments; execution is refused.",
              );
            if (journal.state !== "completed")
              throw new Error(
                "This action has an unresolved or uncertain previous attempt. Inspect the workspace; automatic replay is refused.",
              );
            results.push(journal.result);
            continue;
          }
          if (action.kind === "write" || action.kind === "command") {
            await bb.storage.kv.set(key, {
              state: "approval",
              hash: digest,
              workspace: identity,
            });
            let approved = false;
            try {
              const decision = await bb.ui.requestInput(
                {
                  threadId,
                  rendererId: "approve-actions",
                  title:
                    action.kind === "command"
                      ? "Approve local command (not sandboxed)"
                      : "Approve full file replacement",
                  payload: {
                    actions: [action],
                  },
                  presentation: {
                    label: {
                      pending: "Reviewing workspace action",
                      completed: "Reviewed workspace action",
                    },
                    icon: { glyph: "Globe" },
                  },
                },
                { signal: activeSignal },
              );
              activeSignal.throwIfAborted();
              approved =
                decision.outcome === "submitted" &&
                approval.parse(decision.value).approved;
            } catch (error) {
              await bb.storage.kv.set(key, {
                state: "uncertain",
                hash: digest,
                workspace: identity,
              });
              throw error;
            }
            if (!approved) {
              const result = {
                id: action.id,
                output:
                  "The user did not approve this action. Nothing was executed.",
                exitCode: 1,
              };
              await bb.storage.kv.set(key, {
                state: "completed",
                hash: digest,
                workspace: identity,
                result,
              });
              results.push(result);
              continue;
            }
          }
          activeSignal.throwIfAborted();
          const current = await workspace(threadId);
          if (
            current.webProviderId !== environment.webProviderId ||
            current.id !== environment.id ||
            current.hostId !== environment.hostId ||
            current.path !== environment.path
          )
            throw new Error(
              "The workspace changed during approval; execution is refused.",
            );
          await bb.storage.kv.set(key, {
            state: "running",
            hash: digest,
            workspace: identity,
          });
          try {
            activeSignal.throwIfAborted();
            const result = actionResultSchema.parse(
              await host.call(
                "execute",
                { cwd: current.path, action },
                {
                  hostId: current.hostId,
                  signal: activeSignal,
                  timeoutMs: 40_000,
                },
              ),
            );
            if (result.id !== action.id)
              throw new Error(
                "The host returned a receipt for another action.",
              );
            await bb.storage.kv.set(key, {
              state: "completed",
              hash: digest,
              workspace: identity,
              result,
            });
            results.push(result);
          } catch (error) {
            await bb.storage.kv.set(key, {
              state: "uncertain",
              hash: digest,
              workspace: identity,
            });
            throw error;
          }
        }
        return { results };
      });
    },
    executionStart(
      threadId: string,
      requestId: string,
      turnKey: string,
      actions: WebAction[],
    ): Promise<ExecutionStatus> {
      return registryOperation(async () => {
        const digest = hash(JSON.stringify({ turnKey, actions }));
        const existing = ownedJob(threadId, requestId);
        if (existing !== undefined) {
          if (existing.digest !== null && existing.digest !== digest)
            throw new Error(
              "An execution request ID was reused with changed arguments.",
            );
          return existing.status;
        }
        const job = await createJob(threadId, requestId, digest);
        job.done = service
          .execute(threadId, turnKey, actions, job.controller.signal)
          .then(
            (output) => {
              job.status = { requestId, state: "completed", output };
            },
            (error: unknown) => {
              job.status =
                job.controller.signal.aborted || lifecycle.signal.aborted
                  ? { requestId, state: "cancelled" }
                  : {
                      requestId,
                      state: "failed",
                      error: errorMessage(error).slice(0, 4_000),
                    };
            },
          );
        return job.status;
      });
    },
    executionStatus(threadId: string, requestId: string): ExecutionStatus {
      const job = ownedJob(threadId, requestId);
      if (job === undefined)
        throw new Error(
          "This execution request is unknown or expired, possibly after a plugin restart. Inspect the workspace; automatic replay is refused.",
        );
      return job.status;
    },
    async executionCancel(
      threadId: string,
      requestId: string,
    ): Promise<ExecutionStatus> {
      const job = await registryOperation(async () => {
        const entry =
          ownedJob(threadId, requestId) ??
          (await createJob(threadId, requestId, null));
        if (entry.status.state === "running") entry.controller.abort();
        return entry;
      });
      await job.done;
      return job.status;
    },
  };
  return service;
}
