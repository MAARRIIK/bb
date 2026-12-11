import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  bindThreadProviderAccountInTransaction,
  captureProviderAccountBindingInTransaction,
  getProviderAccountBindingSnapshot,
  getThreadProviderAccountBinding,
  providerAccountBindings,
  queuedThreadMessages,
  threadProviderAccountBindings,
  threads,
  upsertProjectExecutionDefaults,
  updateProviderAccountRegistryInTransaction,
} from "@bb/db";
import type {
  AvailableModel,
  ProviderCurrentAccountIdentity,
} from "@bb/domain";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import { requestBoundProviderModels } from "../../src/services/providers/provider-account-bindings.js";
import type { ThreadCreateServiceRequestInput } from "../../src/services/threads/thread-create-request.js";
import { availableModelFixture } from "../helpers/available-models.js";
import { installFakeEnvironmentProvider } from "../helpers/environment-provider.js";
import {
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import { textInput } from "../helpers/prompt-input.js";
import {
  installCatalogStore,
  modelList,
  requireRegistration,
} from "../helpers/provider-model-catalogs.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedThreadFixture,
  seedThreadIdentity,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const PROVIDER_ID = "binding-create-provider";
const identity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "b".repeat(64) },
  account: { id: "test-create-workspace", userId: "test-create-user" },
};

function fixture(harness: TestAppHarness, supported = true) {
  const original = requireRegistration(harness, "codex");
  const registration = {
    ...original,
    info: {
      ...original.info,
      id: PROVIDER_ID,
      maintenance: {
        ...original.info.maintenance,
        experimental_currentAccount: supported,
      },
    },
  };
  harness.deps.providerRegistry.register(registration);
  const seeded = seedThreadFixture(harness, {
    thread: { providerId: PROVIDER_ID },
  });
  seedPrimaryHost(harness.deps, seeded.host.id);
  const { binding } = harness.db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: seeded.host.id,
      providerId: PROVIDER_ID,
      identity,
    }),
  );
  const snapshot = getProviderAccountBindingSnapshot(harness.db, binding.id, {
    hostId: seeded.host.id,
    providerId: PROVIDER_ID,
  });
  const request: ThreadCreateServiceRequestInput = {
    accountBindingId: binding.id,
    environment: { type: "reuse", environmentId: seeded.environment.id },
    input: textInput("Create with an explicit account"),
    origin: "app",
    projectId: seeded.project.id,
    providerId: PROVIDER_ID,
    startedOnBehalfOf: null,
    sendAt: Date.now() + 60_000,
  };
  return { ...seeded, registration, snapshot, request };
}

type Fixture = ReturnType<typeof fixture>;

function bindSource(harness: TestAppHarness, context: Fixture): void {
  harness.db.transaction((tx) =>
    bindThreadProviderAccountInTransaction(tx, {
      threadId: context.thread.id,
      snapshot: context.snapshot,
    }),
  );
  seedThreadIdentity(harness.deps, {
    threadId: context.thread.id,
    providerThreadId: "binding-source-session",
  });
}

function catalogResponder(
  harness: TestAppHarness,
  context: Fixture,
  args: {
    models?: AvailableModel[];
    selectedOnlyModels?: AvailableModel[];
    beforeResult?: () => void;
  } = {},
) {
  return registerHostRpcResponder(harness, {
    hostId: context.host.id,
    sessionId: context.session.id,
    handle: ({ command }): HostRpcHandlerResult => {
      if (command.type !== "provider.list_models")
        throw new Error(`Unexpected RPC ${command.type}`);
      args.beforeResult?.();
      return {
        ok: true,
        result: {
          accountIdentity: identity,
          models: args.models ?? modelList("bound-default"),
          selectedOnlyModels: args.selectedOnlyModels ?? [],
        },
      };
    },
  });
}

function requireBindingBeforeQueue(harness: TestAppHarness): void {
  harness.db.$client.exec(
    "CREATE TEMP TRIGGER require_binding_before_queue BEFORE INSERT ON queued_thread_messages WHEN NEW.provider_id = 'binding-create-provider' AND NOT EXISTS (SELECT 1 FROM thread_provider_account_bindings WHERE thread_id = NEW.thread_id) BEGIN SELECT RAISE(ABORT, 'queue preceded account binding'); END",
  );
}

function queued(harness: TestAppHarness, threadId: string) {
  return harness.db
    .select()
    .from(queuedThreadMessages)
    .where(eq(queuedThreadMessages.threadId, threadId))
    .all();
}

describe("thread creation with an account binding", () => {
  it("queues A/B/C snapshots independently on two hosts and refuses cross-host reuse of the same profile ID", async () => {
    await withTestHarness(async (harness) => {
      const first = fixture(harness);
      const second = seedThreadFixture(harness, {
        thread: { providerId: PROVIDER_ID },
      });
      requireBindingBeforeQueue(harness);
      const contexts = [first, second];
      const responders = contexts.map((context) =>
        registerHostRpcResponder(harness, {
          hostId: context.host.id,
          sessionId: context.session.id,
          handle: ({ command }): HostRpcHandlerResult => {
            if (
              command.type !== "provider.list_models" ||
              command.accountBinding == null
            )
              throw new Error("Expected exact bound catalog");
            expect(command.accountBinding.hostId).toBe(context.host.id);
            expect(command.cwd).toBe(context.environment.path);
            return {
              ok: true,
              result: {
                accountIdentity: command.accountBinding.identity,
                models: modelList(
                  "model-" + command.accountBinding.identity.account.userId,
                ),
                selectedOnlyModels: [],
              },
            };
          },
        }),
      );
      const snapshots = contexts.map((context) =>
        [1, 2, 3].map((n) => {
          const binding = harness.db.transaction((tx) =>
            captureProviderAccountBindingInTransaction(tx, {
              hostId: context.host.id,
              providerId: PROVIDER_ID,
              identity: {
                ...identity,
                profile: {
                  kind: "registered",
                  profileId: `profile_00000000-0000-4000-8000-00000000000${n}`,
                  fingerprint: String(n).repeat(64),
                },
                account: { id: "workspace-" + n, userId: "user-" + n },
              },
            }),
          ).binding;
          return getProviderAccountBindingSnapshot(harness.db, binding.id, {
            hostId: context.host.id,
            providerId: PROVIDER_ID,
          });
        }),
      );
      expect(
        new Set(snapshots.flat().map((value) => value.bindingId)).size,
      ).toBe(6);
      for (const [index, context] of contexts.entries())
        for (const snapshot of snapshots[index]!) {
          const created = await createThreadFromRequest(harness.deps, {
            ...first.request,
            projectId: context.project.id,
            environment: {
              type: "reuse",
              environmentId: context.environment.id,
            },
            accountBindingId: snapshot.bindingId,
          });
          expect(
            getThreadProviderAccountBinding(harness.db, created.id),
          ).toEqual(snapshot);
          expect(queued(harness, created.id)).toMatchObject([
            {
              model: "model-" + snapshot.identity.account.userId,
              providerId: PROVIDER_ID,
            },
          ]);
        }
      const before = responders.map((rpc) => rpc.requests.length);
      await expect(
        createThreadFromRequest(harness.deps, {
          ...first.request,
          projectId: second.project.id,
          environment: { type: "reuse", environmentId: second.environment.id },
          accountBindingId: snapshots[0]![0]!.bindingId,
        }),
      ).rejects.toMatchObject({
        status: 409,
        body: { code: "account_binding_unavailable" },
      });
      expect(responders.map((rpc) => rpc.requests.length)).toEqual(before);
      expect(before).toEqual([3, 3]);
    });
  });
  it("uses the root-thread default once and preserves its snapshot when the default changes during catalog admission", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const b = harness.db.transaction((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          hostId: context.host.id,
          providerId: PROVIDER_ID,
          identity: {
            ...identity,
            account: { ...identity.account, userId: "second-user" },
          },
        }),
      ).binding;
      const scope = { hostId: context.host.id, providerId: PROVIDER_ID };
      harness.db.transaction((tx) =>
        updateProviderAccountRegistryInTransaction(tx, {
          ...scope,
          operation: "default",
          accountRef: context.snapshot.bindingId,
        }),
      );
      const rpc = registerHostRpcResponder(harness, {
        hostId: context.host.id,
        sessionId: context.session.id,
        handle: ({ command }): HostRpcHandlerResult => {
          if (
            command.type !== "provider.list_models" ||
            command.accountBinding == null
          )
            throw new Error("Default must use the exact bound catalog");
          harness.db.transaction((tx) =>
            updateProviderAccountRegistryInTransaction(tx, {
              ...scope,
              operation: "default",
              accountRef: b.id,
            }),
          );
          return {
            ok: true,
            result: {
              accountIdentity: command.accountBinding.identity,
              models: modelList("bound-default"),
              selectedOnlyModels: [],
            },
          };
        },
      });
      const first = await createThreadFromRequest(harness.deps, {
        ...context.request,
        accountBindingId: undefined,
      });
      expect(getThreadProviderAccountBinding(harness.db, first.id)).toEqual(
        context.snapshot,
      );
      const second = await createThreadFromRequest(harness.deps, {
        ...context.request,
        accountBindingId: undefined,
      });
      expect(
        getThreadProviderAccountBinding(harness.db, second.id)?.bindingId,
      ).toBe(b.id);
      expect(getThreadProviderAccountBinding(harness.db, first.id)).toEqual(
        context.snapshot,
      );
      expect(rpc.requests).toHaveLength(2);
      expect(rpc.requests.map((request) => request.command)).toMatchObject([
        { accountBinding: { bindingId: context.snapshot.bindingId } },
        { accountBinding: { bindingId: b.id } },
      ]);
      harness.db.transaction((tx) =>
        updateProviderAccountRegistryInTransaction(tx, {
          ...scope,
          operation: "remove",
          accountRef: context.snapshot.bindingId,
          now: Date.now(),
        }),
      );
      const currentModels = await requestBoundProviderModels(harness.deps, {
        environmentId: context.environment.id,
        providerId: PROVIDER_ID,
        threadId: first.id,
        bindingId: context.snapshot.bindingId,
      });
      expect(currentModels.accountIdentity).toEqual(context.snapshot.identity);
      expect(getThreadProviderAccountBinding(harness.db, first.id)).toEqual(
        context.snapshot,
      );
      expect(rpc.requests.at(-1)?.command).toMatchObject({
        accountBinding: context.snapshot,
      });
    });
  });

  it.each(["removed", "unsupported"] as const)(
    "fails a %s default before catalog fallback and leaves the existing binding intact",
    async (state) => {
      await withTestHarness(async (harness) => {
        const context = fixture(harness, state !== "unsupported");
        bindSource(harness, context);
        harness.db.transaction((tx) =>
          updateProviderAccountRegistryInTransaction(tx, {
            hostId: context.host.id,
            providerId: PROVIDER_ID,
            operation: "default",
            accountRef: context.snapshot.bindingId,
          }),
        );
        if (state === "removed")
          harness.db.transaction((tx) =>
            updateProviderAccountRegistryInTransaction(tx, {
              hostId: context.host.id,
              providerId: PROVIDER_ID,
              operation: "remove",
              accountRef: context.snapshot.bindingId,
              now: Date.now(),
            }),
          );
        const rpc = catalogResponder(harness, context);
        await expect(
          createThreadFromRequest(harness.deps, {
            ...context.request,
            accountBindingId: undefined,
          }),
        ).rejects.toMatchObject({
          status: 409,
          body: {
            code:
              state === "removed"
                ? "account_binding_unavailable"
                : "account_binding_unsupported",
          },
        });
        expect(rpc.requests).toEqual([]);
        expect(
          getThreadProviderAccountBinding(harness.db, context.thread.id),
        ).toEqual(context.snapshot);
      });
    },
  );

  it("allows explicit current-account creation to bypass a removed default without changing it", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const scope = { hostId: context.host.id, providerId: PROVIDER_ID };
      harness.db.transaction((tx) => {
        updateProviderAccountRegistryInTransaction(tx, {
          ...scope,
          operation: "default",
          accountRef: context.snapshot.bindingId,
        });
        updateProviderAccountRegistryInTransaction(tx, {
          ...scope,
          operation: "remove",
          accountRef: context.snapshot.bindingId,
          now: Date.now(),
        });
      });
      const store = installCatalogStore(harness, {
        clock: { now: Date.now() },
      });
      await store.remember(harness.deps, {
        hostId: context.host.id,
        provider: context.registration.info,
        cwd: context.environment.path,
        models: modelList("explicit-current"),
        selectedOnlyModels: [],
      });
      const rpc = catalogResponder(harness, context);
      const thread = await createThreadFromRequest(harness.deps, {
        ...context.request,
        accountBindingId: null,
      });
      expect(getThreadProviderAccountBinding(harness.db, thread.id)).toBeNull();
      expect(queued(harness, thread.id)).toMatchObject([
        { model: "explicit-current" },
      ]);
      expect(rpc.requests).toEqual([]);
    });
  });

  it("persists the exact snapshot before its first queue and resolves the default from the bound catalog", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const store = installCatalogStore(harness, {
        clock: { now: Date.now() },
      });
      await store.remember(harness.deps, {
        hostId: context.host.id,
        provider: context.registration.info,
        cwd: context.environment.path,
        models: modelList("unbound-default"),
        selectedOnlyModels: [],
      });
      requireBindingBeforeQueue(harness);
      const rpc = catalogResponder(harness, context);
      const thread = await createThreadFromRequest(
        harness.deps,
        context.request,
      );
      expect(getThreadProviderAccountBinding(harness.db, thread.id)).toEqual(
        context.snapshot,
      );
      expect(queued(harness, thread.id)).toMatchObject([
        { model: "bound-default", providerId: PROVIDER_ID },
      ]);
      expect(rpc.requests).toHaveLength(1);
      expect(rpc.requests[0]!.command).toMatchObject({
        type: "provider.list_models",
        providerId: PROVIDER_ID,
        cwd: context.environment.path,
        accountBinding: context.snapshot,
      });
      expect(
        harness.db.select().from(threadProviderAccountBindings).all(),
      ).toHaveLength(1);
    });
  });

  it("sends the durable snapshot in the first native start command", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      requireBindingBeforeQueue(harness);
      const rpc = registerHostRpcResponder(harness, {
        hostId: context.host.id,
        sessionId: context.session.id,
        handle: ({ command }): HostRpcHandlerResult => {
          if (command.type === "provider.list_models")
            return {
              ok: true,
              result: {
                accountIdentity: identity,
                models: modelList("bound-default"),
                selectedOnlyModels: [],
              },
            };
          if (command.type === "host.read_workspace_agent_context")
            return {
              ok: true,
              result: {
                agentInstructions: null,
                projectSkills: [],
                projectSkillsTruncated: false,
                sharedSkills: [],
                folders: [],
              },
            };
          if (command.type === "thread.start") {
            expect(
              getThreadProviderAccountBinding(harness.db, command.threadId),
            ).toEqual(context.snapshot);
            expect(command.accountBinding).toEqual(context.snapshot);
            return {
              ok: true,
              result: {
                providerThreadId: "bound-new-session",
                accountIdentity: identity,
              },
            };
          }
          throw new Error(`Unexpected RPC ${command.type}`);
        },
      });
      const thread = await createThreadFromRequest(harness.deps, {
        ...context.request,
        sendAt: undefined,
      });
      await expect
        .poll(() =>
          rpc.requests.some(({ command }) => command.type === "thread.start"),
        )
        .toBe(true);
      const start = rpc.requests.find(
        ({ command }) => command.type === "thread.start",
      );
      expect(start?.command).toMatchObject({
        type: "thread.start",
        threadId: thread.id,
        accountBinding: context.snapshot,
      });
      expect(getThreadProviderAccountBinding(harness.db, thread.id)).toEqual(
        context.snapshot,
      );
    });
  });

  it("accepts a selected-only model only from the confirmed bound catalog", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      catalogResponder(harness, context, {
        selectedOnlyModels: modelList("bound-selected"),
      });
      const thread = await createThreadFromRequest(harness.deps, {
        ...context.request,
        model: "bound-selected",
      });
      expect(queued(harness, thread.id)[0]?.model).toBe("bound-selected");
      expect(getThreadProviderAccountBinding(harness.db, thread.id)).toEqual(
        context.snapshot,
      );
    });
  });

  it("chooses compatible session-option defaults from the bound catalog", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      catalogResponder(harness, context, {
        models: [
          {
            ...availableModelFixture({ model: "bound-fixed", isDefault: true }),
            sessionOptions: [
              {
                type: "boolean",
                id: "daybreak",
                label: "Daybreak",
                value: false,
                fixed: true,
              },
            ],
          },
          {
            ...availableModelFixture({ model: "bound-flexible" }),
            sessionOptions: [
              {
                type: "boolean",
                id: "daybreak",
                label: "Daybreak",
                value: false,
                fixed: false,
              },
            ],
          },
        ],
      });
      const thread = await createThreadFromRequest(harness.deps, {
        ...context.request,
        sessionOptions: { daybreak: true },
      });
      expect(queued(harness, thread.id)[0]?.model).toBe("bound-flexible");
    });
  });

  it("rejects an unbound-cache-only model without creating a conversation", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const store = installCatalogStore(harness, {
        clock: { now: Date.now() },
      });
      await store.remember(harness.deps, {
        hostId: context.host.id,
        provider: context.registration.info,
        cwd: context.environment.path,
        models: modelList("unbound-only"),
        selectedOnlyModels: [],
      });
      catalogResponder(harness, context);
      await expect(
        createThreadFromRequest(harness.deps, {
          ...context.request,
          model: "unbound-only",
        }),
      ).rejects.toMatchObject({ body: { code: "invalid_request" } });
      expect(harness.db.select().from(threads).all()).toHaveLength(1);
      expect(
        harness.db.select().from(threadProviderAccountBindings).all(),
      ).toHaveLength(0);
      expect(harness.db.select().from(queuedThreadMessages).all()).toHaveLength(
        0,
      );
    });
  });

  it.each(["revoked", "wrong-host", "wrong-provider", "unsupported"] as const)(
    "rejects %s bindings before any model RPC",
    async (kind) => {
      await withTestHarness(async (harness) => {
        const context = fixture(harness, kind !== "unsupported");
        if (kind === "revoked")
          harness.db
            .update(providerAccountBindings)
            .set({ revokedAt: Date.now() })
            .where(eq(providerAccountBindings.id, context.snapshot.bindingId))
            .run();
        if (kind === "wrong-host") {
          const { host } = seedHostSession(harness.deps);
          harness.db
            .update(providerAccountBindings)
            .set({ hostId: host.id })
            .where(eq(providerAccountBindings.id, context.snapshot.bindingId))
            .run();
        }
        if (kind === "wrong-provider")
          harness.db
            .update(providerAccountBindings)
            .set({ providerId: "codex" })
            .where(eq(providerAccountBindings.id, context.snapshot.bindingId))
            .run();
        const rpc = catalogResponder(harness, context);
        await expect(
          createThreadFromRequest(harness.deps, context.request),
        ).rejects.toMatchObject({
          status: 409,
          body: {
            code:
              kind === "unsupported"
                ? "account_binding_unsupported"
                : "account_binding_unavailable",
          },
        });
        expect(rpc.requests).toHaveLength(0);
        expect(harness.db.select().from(threads).all()).toHaveLength(1);
      });
    },
  );

  it("does not switch to a different default provider for an explicit binding", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      upsertProjectExecutionDefaults(harness.db, {
        projectId: context.project.id,
        providerId: "codex",
        model: "unbound-default",
        reasoningLevel: "low",
        permissionMode: "accept-edits",
        serviceTier: "default",
      });
      const rpc = catalogResponder(harness, context);
      await expect(
        createThreadFromRequest(harness.deps, {
          ...context.request,
          providerId: undefined,
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(rpc.requests).toHaveLength(0);
      expect(harness.db.select().from(threads).all()).toHaveLength(1);
    });
  });

  it("rejects revocation while models are awaited without persisting the new thread", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      catalogResponder(harness, context, {
        beforeResult: () => {
          harness.db
            .update(providerAccountBindings)
            .set({ revokedAt: Date.now() })
            .where(eq(providerAccountBindings.id, context.snapshot.bindingId))
            .run();
        },
      });
      await expect(
        createThreadFromRequest(harness.deps, context.request),
      ).rejects.toMatchObject({
        body: { code: "account_binding_unavailable" },
      });
      expect(harness.db.select().from(threads).all()).toHaveLength(1);
      expect(
        harness.db.select().from(threadProviderAccountBindings).all(),
      ).toHaveLength(0);
    });
  });

  it("preserves legacy unbound creation when the account choice is omitted", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const rpc = catalogResponder(harness, context);
      const thread = await createThreadFromRequest(harness.deps, {
        ...context.request,
        accountBindingId: undefined,
        model: "legacy-model",
      });
      expect(getThreadProviderAccountBinding(harness.db, thread.id)).toBeNull();
      expect(queued(harness, thread.id)[0]?.model).toBe("legacy-model");
      expect(rpc.requests).toHaveLength(0);
    });
  });

  it("binds a pending provider workspace on its known existing host before queueing", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const provider = installFakeEnvironmentProvider({
        id: "test-bound-workspace",
        pluginId: "test-bound-workspace",
        displayName: "Bound workspace",
        requires: {
          projectCheckout: true,
          gitCheckout: false,
          gitRemote: false,
          projectless: false,
        },
        decide: () => ({ action: "wait", reason: "not dispatched yet" }),
      });
      requireBindingBeforeQueue(harness);
      const rpc = catalogResponder(harness, context);
      const thread = await createThreadFromRequest(harness.deps, {
        ...context.request,
        environment: {
          type: "provider",
          environmentProviderId: "test-bound-workspace",
          machine: { type: "existing", hostId: context.host.id },
          inputs: null,
        },
      });
      expect(thread.environmentId).toBeNull();
      expect(getThreadProviderAccountBinding(harness.db, thread.id)).toEqual(
        context.snapshot,
      );
      expect(queued(harness, thread.id)).toHaveLength(1);
      expect(rpc.requests[0]!.command).toMatchObject({
        type: "provider.list_models",
        cwd: "/tmp/test-project",
        accountBinding: context.snapshot,
      });
      expect(provider.contexts).toHaveLength(0);
    });
  });

  it("refuses an account-bound create on a machine that has not been selected yet", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      installFakeEnvironmentProvider({
        id: "test-bound-workspace",
        pluginId: "test-bound-workspace",
        displayName: "Bound workspace",
        requires: {
          projectCheckout: true,
          gitCheckout: false,
          gitRemote: false,
          projectless: false,
        },
        decide: () => ({ action: "wait", reason: "not dispatched yet" }),
      });
      const rpc = catalogResponder(harness, context);
      await expect(
        createThreadFromRequest(harness.deps, {
          ...context.request,
          environment: {
            type: "provider",
            environmentProviderId: "test-bound-workspace",
            machine: {
              type: "new",
              machineProviderId: "not-launched",
              inputs: null,
            },
            inputs: null,
          },
        }),
      ).rejects.toMatchObject({
        body: { code: "account_binding_placement_unavailable" },
      });
      expect(rpc.requests).toHaveLength(0);
      expect(harness.db.select().from(threads).all()).toHaveLength(1);
    });
  });

  it("keeps binding and thread creation atomic when the managed callback rejects", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      catalogResponder(harness, context);
      let observedBindings = 0;
      await expect(
        createThreadFromRequest(
          harness.deps,
          {
            ...context.request,
            model: "bound-default",
            reasoningLevel: "low",
            permissionMode: "accept-edits",
            serviceTier: "default",
          },
          {
            managedTask: {
              taskId: "not-reached",
              taskGeneration: 0,
              requestGeneration: 0,
              beforeCommit: (tx) => {
                observedBindings = tx
                  .select()
                  .from(threadProviderAccountBindings)
                  .all().length;
                throw new Error("planned managed callback failure");
              },
            },
          },
        ),
      ).rejects.toThrow("planned managed callback failure");
      expect(observedBindings).toBe(1);
      expect(harness.db.select().from(threads).all()).toHaveLength(1);
      expect(
        harness.db.select().from(threadProviderAccountBindings).all(),
      ).toHaveLength(0);
      expect(harness.db.select().from(queuedThreadMessages).all()).toHaveLength(
        0,
      );
    });
  });

  it("inherits the exact frozen source binding on a fork when the choice is omitted", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      bindSource(harness, context);
      catalogResponder(harness, context);
      const fork = await createThreadFromRequest(harness.deps, {
        ...context.request,
        accountBindingId: undefined,
        originKind: "fork",
        sourceThreadId: context.thread.id,
      });
      expect(getThreadProviderAccountBinding(harness.db, fork.id)).toEqual(
        context.snapshot,
      );
      expect(queued(harness, fork.id)).toHaveLength(1);
    });
  });

  it.each(["clear", "replace"] as const)(
    "refuses to %s a bound fork account",
    async (kind) => {
      await withTestHarness(async (harness) => {
        const context = fixture(harness);
        bindSource(harness, context);
        const rpc = catalogResponder(harness, context);
        await expect(
          createThreadFromRequest(harness.deps, {
            ...context.request,
            accountBindingId: kind === "clear" ? null : "another-binding",
            originKind: "fork",
            sourceThreadId: context.thread.id,
          }),
        ).rejects.toMatchObject({
          body: { code: "account_binding_source_mismatch" },
        });
        expect(rpc.requests).toHaveLength(0);
        expect(harness.db.select().from(threads).all()).toHaveLength(1);
      });
    },
  );

  it("does not attach a new account to an unbound native fork history", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      seedThreadIdentity(harness.deps, {
        threadId: context.thread.id,
        providerThreadId: "unbound-native-session",
      });
      const rpc = catalogResponder(harness, context);
      await expect(
        createThreadFromRequest(harness.deps, {
          ...context.request,
          originKind: "fork",
          sourceThreadId: context.thread.id,
        }),
      ).rejects.toMatchObject({
        body: { code: "account_binding_source_mismatch" },
      });
      expect(rpc.requests).toHaveLength(0);
      expect(harness.db.select().from(threads).all()).toHaveLength(1);
    });
  });
});
