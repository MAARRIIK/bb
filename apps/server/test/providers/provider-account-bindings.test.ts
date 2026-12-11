import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import {
  bindThreadProviderAccountInTransaction,
  captureProviderAccountBindingInTransaction,
  environments,
  getProviderAccountBindingSnapshot,
  getProjectSourceByHost,
  hosts,
  projects,
  providerAccountBindings,
  threads,
} from "@bb/db";
import type { ProviderCurrentAccountIdentity } from "@bb/domain";
import {
  captureCurrentProviderAccountBinding,
  requestBoundProviderModels,
  requestBoundProviderModelsForPlacement,
  resolveThreadProviderAccountBinding,
} from "../../src/services/providers/provider-account-bindings.js";
import { setPluginAgentContributions } from "../../src/services/plugins/plugin-agent-contributions.js";
import {
  resolveSystemExecutionOptions,
  resolveSystemExecutionOptionsForValidation,
} from "../../src/services/system/execution-options.js";
import { previewProviderSwitch } from "../../src/services/threads/provider-switch.js";
import {
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import {
  installCatalogStore,
  modelList,
  requireRegistration,
} from "../helpers/provider-model-catalogs.js";
import {
  seedEnvironment,
  seedPrimaryHost,
  seedHostSession,
  seedThreadFixture,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const PROVIDER_ID = "binding-test-provider";
const identity: ProviderCurrentAccountIdentity = {
  evidenceVersion: 1,
  routeMode: "nativeDirect",
  assurance: "ephemeral-auth-owner-v1",
  profile: { kind: "current", fingerprint: "a".repeat(64) },
  account: { id: "test-workspace", userId: "test-user" },
};

type ProviderEnvResolver = NonNullable<
  NonNullable<
    Parameters<typeof setPluginAgentContributions>[0]
  >["resolveProviderEnv"]
>;

function contributeEnvironment(resolveProviderEnv: ProviderEnvResolver): void {
  setPluginAgentContributions({
    listSkillRootContributions: () => [],
    listAgentTools: () => [],
    listInstructionContributions: () => [],
    findAgentTool: () => undefined,
    invokeAgentTool: async () => ({ success: false, contentItems: [] }),
    resolveMention: async () => ({ ok: false, error: "unused" }),
    resolveProviderEnv,
  });
}

afterEach(() => {
  setPluginAgentContributions(undefined);
});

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
  return {
    ...seeded,
    registration,
    args: {
      environmentId: seeded.environment.id,
      providerId: PROVIDER_ID,
      threadId: seeded.thread.id,
    },
  };
}

type Fixture = ReturnType<typeof fixture>;

function captureStored(harness: TestAppHarness, context: Fixture) {
  const { binding } = harness.db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: context.host.id,
      providerId: PROVIDER_ID,
      identity,
    }),
  );
  const snapshot = getProviderAccountBindingSnapshot(harness.db, binding.id, {
    hostId: context.host.id,
    providerId: PROVIDER_ID,
  });
  harness.db.transaction((tx) =>
    bindThreadProviderAccountInTransaction(tx, {
      threadId: context.thread.id,
      snapshot,
    }),
  );
  return snapshot;
}

function modelAnswer(
  accountIdentity: ProviderCurrentAccountIdentity | null = identity,
): HostRpcHandlerResult {
  return {
    ok: true,
    result: {
      models: modelList("bound-model"),
      selectedOnlyModels: modelList("selected-model"),
      accountIdentity,
    },
  };
}

function responder(
  harness: TestAppHarness,
  context: Fixture,
  handle: Parameters<typeof registerHostRpcResponder>[1]["handle"],
) {
  return registerHostRpcResponder(harness, {
    hostId: context.host.id,
    sessionId: context.session.id,
    handle,
  });
}

function revoke(harness: TestAppHarness, bindingId: string): void {
  harness.db
    .update(providerAccountBindings)
    .set({ revokedAt: Date.now() })
    .where(eq(providerAccountBindings.id, bindingId))
    .run();
}

describe("provider account binding service", () => {
  it.each(["picker", "placement-picker", "thread-validation"] as const)(
    "keeps %s on its selected account instead of an unbound catalog",
    async (kind) => {
      await withTestHarness(async (harness) => {
        const context = fixture(harness);
        const binding = captureStored(harness, context);
        const store = installCatalogStore(harness, {
          clock: { now: Date.now() },
        });
        await store.remember(harness.deps, {
          hostId: context.host.id,
          provider: context.registration.info,
          cwd: context.environment.path,
          models: modelList("wrong-unbound-model"),
          selectedOnlyModels: [],
        });
        const rpc = responder(harness, context, () => modelAnswer());
        const query = {
          environmentId: context.environment.id,
          providerId: PROVIDER_ID,
        };
        const result =
          kind === "placement-picker"
            ? await resolveSystemExecutionOptions(harness.deps, {
                hostId: context.host.id,
                projectId: context.project.id,
                providerId: PROVIDER_ID,
                accountBindingId: binding.bindingId,
                preferCached: "true",
              })
            : kind === "picker"
              ? await resolveSystemExecutionOptions(harness.deps, {
                  ...query,
                  accountBindingId: binding.bindingId,
                  preferCached: "true",
                })
              : await resolveSystemExecutionOptionsForValidation(
                  harness.deps,
                  query,
                  "bound-model",
                  context.thread.id,
                );
        expect(result.models.map((model) => model.model)).toEqual([
          "bound-model",
        ]);
        expect(result.modelLoadError).toBeNull();
        expect(result.providers.map((provider) => provider.id)).toEqual([
          PROVIDER_ID,
        ]);
        expect(rpc.requests).toHaveLength(1);
        expect(rpc.requests[0]!.command).toMatchObject({
          type: "provider.list_models",
          accountBinding: binding,
          cwd:
            kind === "placement-picker"
              ? getProjectSourceByHost(
                  harness.db,
                  context.project.id,
                  context.host.id,
                )?.path
              : context.environment.path,
        });
      });
    },
  );

  it("probes the selected placement before a new environment exists without changing the account", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const binding = captureStored(harness, context);
      const rpc = responder(harness, context, () => modelAnswer());
      const result = await requestBoundProviderModelsForPlacement(
        harness.deps,
        {
          hostId: context.host.id,
          projectId: context.project.id,
          cwd: "/tmp/pending-bound-workspace",
          providerId: PROVIDER_ID,
          bindingId: binding.bindingId,
        },
      );
      expect(result.accountIdentity).toEqual(identity);
      expect(rpc.requests).toHaveLength(1);
      expect(rpc.requests[0]!.command).toMatchObject({
        cwd: "/tmp/pending-bound-workspace",
        accountBinding: binding,
      });
    });
  });

  it("rejects provider transfer of an account-bound conversation before probing a different provider", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      captureStored(harness, context);
      const rpc = responder(harness, context, () => modelAnswer());
      await expect(
        previewProviderSwitch(harness.deps, {
          threadId: context.thread.id,
          request: {
            providerId: "claude-code",
            model: "model",
            permissionMode: "full",
            reasoningLevel: "medium",
            serviceTier: "default",
            contextWindowTokens: null,
            contextTokenBudget: 1024,
            context: { mode: "recent-messages" },
          },
        }),
      ).rejects.toMatchObject({ body: { code: "account_binding_immutable" } });
      expect(rpc.requests).toHaveLength(0);
    });
  });
  it("captures only the requested host, workspace, provider and confirmed identity", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const envContexts: Parameters<ProviderEnvResolver>[0][] = [];
      contributeEnvironment(async (args) => {
        envContexts.push(args);
        return {
          entries: [
            {
              name: "BINDING_TEST_CONTEXT",
              value: "test-value",
              source: { plugin: "binding-test" },
              reason: "test",
            },
          ],
        };
      });
      const rpc = responder(harness, context, () => ({
        ok: true,
        result: identity,
      }));
      const captured = await captureCurrentProviderAccountBinding(
        harness.deps,
        context.args,
      );
      expect(captured).toMatchObject({
        created: true,
        binding: {
          hostId: context.host.id,
          providerId: PROVIDER_ID,
          identity,
          revokedAt: null,
        },
      });
      expect(envContexts).toEqual([
        {
          providerId: PROVIDER_ID,
          context: {
            hostId: context.host.id,
            projectId: context.project.id,
            threadId: context.thread.id,
          },
        },
      ]);
      expect(rpc.requests).toHaveLength(1);
      expect(rpc.requests[0]!.command).toMatchObject({
        type: "provider.account.current",
        providerId: PROVIDER_ID,
        cwd: context.environment.path,
        accountBinding: null,
        bridgeLaunch: { pluginId: context.registration.pluginId },
        contributedEnv: [
          {
            name: "BINDING_TEST_CONTEXT",
            value: "test-value",
            source: { plugin: "binding-test" },
            reason: "test",
          },
        ],
      });
      expect(
        harness.db.select().from(providerAccountBindings).all(),
      ).toHaveLength(1);
    });
  });

  it.each([
    "unsupported",
    "environment",
    "project",
    "host",
    "provider",
    "placement",
    "archived-thread",
  ] as const)(
    "rejects an unavailable %s context before contacting the provider",
    async (kind) => {
      await withTestHarness(async (harness) => {
        const context = fixture(harness, kind !== "unsupported");
        const rpc = responder(harness, context, () => ({
          ok: true,
          result: identity,
        }));
        let code = "account_binding_thread_mismatch";
        if (kind === "unsupported") code = "account_binding_unsupported";
        if (kind === "environment") {
          harness.db
            .update(environments)
            .set({ status: "provisioning" })
            .where(eq(environments.id, context.environment.id))
            .run();
          code = "account_binding_environment_unavailable";
        }
        if (kind === "project") {
          harness.db
            .update(projects)
            .set({ deletedAt: Date.now() })
            .where(eq(projects.id, context.project.id))
            .run();
          code = "account_binding_environment_unavailable";
        }
        if (kind === "host") {
          harness.db
            .update(hosts)
            .set({ phase: "suspended" })
            .where(eq(hosts.id, context.host.id))
            .run();
          code = "account_binding_host_unavailable";
        }
        if (kind === "provider")
          harness.db
            .update(threads)
            .set({ providerId: "codex" })
            .where(eq(threads.id, context.thread.id))
            .run();
        if (kind === "placement")
          harness.db
            .update(threads)
            .set({ environmentId: null })
            .where(eq(threads.id, context.thread.id))
            .run();
        if (kind === "archived-thread")
          harness.db
            .update(threads)
            .set({ archivedAt: Date.now() })
            .where(eq(threads.id, context.thread.id))
            .run();
        await expect(
          captureCurrentProviderAccountBinding(harness.deps, context.args),
        ).rejects.toMatchObject({ status: 409, body: { code } });
        expect(rpc.requests).toHaveLength(0);
        expect(
          harness.db.select().from(providerAccountBindings).all(),
        ).toHaveLength(0);
      });
    },
  );

  it("rechecks workspace placement after resolving contributed environment", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      contributeEnvironment(async () => {
        await Promise.resolve();
        harness.db
          .update(environments)
          .set({ path: "/tmp/replaced-workspace" })
          .where(eq(environments.id, context.environment.id))
          .run();
        return { entries: [] };
      });
      const rpc = responder(harness, context, () => ({
        ok: true,
        result: identity,
      }));
      await expect(
        captureCurrentProviderAccountBinding(harness.deps, context.args),
      ).rejects.toMatchObject({
        body: { code: "account_binding_context_changed" },
      });
      expect(rpc.requests).toHaveLength(0);
      expect(
        harness.db.select().from(providerAccountBindings).all(),
      ).toHaveLength(0);
    });
  });

  it("rechecks provider capability after resolving contributed environment", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      contributeEnvironment(async () => {
        await Promise.resolve();
        context.registration.info.maintenance.experimental_currentAccount = false;
        return { entries: [] };
      });
      const rpc = responder(harness, context, () => ({
        ok: true,
        result: identity,
      }));
      await expect(
        captureCurrentProviderAccountBinding(harness.deps, context.args),
      ).rejects.toMatchObject({
        body: { code: "account_binding_unsupported" },
      });
      expect(rpc.requests).toHaveLength(0);
    });
  });

  it("does not persist a capture after its context changed during the identity RPC", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      responder(harness, context, async () => {
        await Promise.resolve();
        harness.db
          .update(environments)
          .set({ path: "/tmp/replaced-workspace" })
          .where(eq(environments.id, context.environment.id))
          .run();
        return { ok: true, result: identity };
      });
      await expect(
        captureCurrentProviderAccountBinding(harness.deps, context.args),
      ).rejects.toMatchObject({
        body: { code: "account_binding_context_changed" },
      });
      expect(
        harness.db.select().from(providerAccountBindings).all(),
      ).toHaveLength(0);
    });
  });

  it("sanitizes an identity provider failure before exposing it to callers", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      responder(harness, context, () => ({
        ok: false,
        errorCode: "private-provider-code",
        errorMessage: "private-provider-auth-detail",
      }));
      await expect(
        captureCurrentProviderAccountBinding(harness.deps, context.args),
      ).rejects.toMatchObject({
        status: 409,
        body: {
          code: "account_identity_unavailable",
          message:
            "The provider could not confirm the current account identity",
        },
      });
      expect(
        harness.db.select().from(providerAccountBindings).all(),
      ).toHaveLength(0);
    });
  });

  it("requests an account-confirmed model catalog without reusing or overwriting the unbound cache", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const binding = captureStored(harness, context);
      const store = installCatalogStore(harness, {
        clock: { now: Date.now() },
      });
      await store.remember(harness.deps, {
        hostId: context.host.id,
        provider: context.registration.info,
        cwd: context.environment.path,
        models: modelList("unbound-cached-model"),
        selectedOnlyModels: [],
      });
      const rpc = responder(harness, context, () => modelAnswer());
      const catalog = await requestBoundProviderModels(harness.deps, {
        ...context.args,
        bindingId: binding.bindingId,
        selectedModel: "selected-model",
      });
      expect(catalog.models.map((model) => model.model)).toEqual([
        "bound-model",
      ]);
      expect(catalog.accountIdentity).toEqual(identity);
      expect(rpc.requests).toHaveLength(1);
      expect(rpc.requests[0]!.command).toMatchObject({
        type: "provider.list_models",
        providerId: PROVIDER_ID,
        cwd: context.environment.path,
        accountBinding: binding,
        selectedModel: "selected-model",
      });
      expect(
        store.getCachedModel(harness.deps, {
          hostId: context.host.id,
          providerId: PROVIDER_ID,
          workspacePaths: [context.environment.path!],
          model: "unbound-cached-model",
        })?.model,
      ).toBe("unbound-cached-model");
      expect(
        store.getCachedModel(harness.deps, {
          hostId: context.host.id,
          providerId: PROVIDER_ID,
          workspacePaths: [context.environment.path!],
          model: "bound-model",
        }),
      ).toBeNull();
    });
  });

  it.each(["different-account", "absent-receipt"] as const)(
    "rejects a catalog with %s",
    async (kind) => {
      await withTestHarness(async (harness) => {
        const context = fixture(harness);
        const binding = captureStored(harness, context);
        responder(harness, context, () =>
          modelAnswer(
            kind === "absent-receipt"
              ? null
              : {
                  ...identity,
                  account: { ...identity.account, userId: "different-user" },
                },
          ),
        );
        await expect(
          requestBoundProviderModels(harness.deps, {
            ...context.args,
            bindingId: binding.bindingId,
          }),
        ).rejects.toMatchObject({
          body: { code: "account_identity_mismatch" },
        });
      });
    },
  );

  it.each(["environment", "models"] as const)(
    "rechecks a binding revoked during %s resolution",
    async (stage) => {
      await withTestHarness(async (harness) => {
        const context = fixture(harness);
        const binding = captureStored(harness, context);
        if (stage === "environment")
          contributeEnvironment(async () => {
            await Promise.resolve();
            revoke(harness, binding.bindingId);
            return { entries: [] };
          });
        const rpc = responder(harness, context, async () => {
          await Promise.resolve();
          if (stage === "models") revoke(harness, binding.bindingId);
          return modelAnswer();
        });
        await expect(
          requestBoundProviderModels(harness.deps, {
            ...context.args,
            bindingId: binding.bindingId,
          }),
        ).rejects.toMatchObject({
          body: { code: "account_binding_unavailable" },
        });
        expect(rpc.requests).toHaveLength(stage === "environment" ? 0 : 1);
      });
    },
  );

  it("rejects a model response after its workspace context changed", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const binding = captureStored(harness, context);
      responder(harness, context, async () => {
        await Promise.resolve();
        harness.db
          .update(environments)
          .set({ path: "/tmp/replaced-workspace" })
          .where(eq(environments.id, context.environment.id))
          .run();
        return modelAnswer();
      });
      await expect(
        requestBoundProviderModels(harness.deps, {
          ...context.args,
          bindingId: binding.bindingId,
        }),
      ).rejects.toMatchObject({
        body: { code: "account_binding_context_changed" },
      });
    });
  });

  it("does not let an unbound thread borrow another binding", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const { binding } = harness.db.transaction((tx) =>
        captureProviderAccountBindingInTransaction(tx, {
          hostId: context.host.id,
          providerId: PROVIDER_ID,
          identity,
        }),
      );
      const rpc = responder(harness, context, () => modelAnswer());
      await expect(
        requestBoundProviderModels(harness.deps, {
          ...context.args,
          bindingId: binding.id,
        }),
      ).rejects.toMatchObject({
        body: { code: "account_binding_thread_mismatch" },
      });
      expect(rpc.requests).toHaveLength(0);
    });
  });

  it("sanitizes a bound-model provider failure", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const binding = captureStored(harness, context);
      responder(harness, context, () => ({
        ok: false,
        errorCode: "private-provider-code",
        errorMessage: "private-provider-auth-detail",
      }));
      await expect(
        requestBoundProviderModels(harness.deps, {
          ...context.args,
          bindingId: binding.bindingId,
        }),
      ).rejects.toMatchObject({
        status: 409,
        body: {
          code: "account_models_unavailable",
          message:
            "The provider could not confirm the model catalog for the selected account",
        },
      });
    });
  });

  it("keeps legacy unbound threads compatible and returns the exact active bound snapshot", async () => {
    await withTestHarness(async (harness) => {
      const context = fixture(harness);
      const args = {
        threadId: context.thread.id,
        hostId: context.host.id,
        providerId: PROVIDER_ID,
      };
      expect(resolveThreadProviderAccountBinding(harness.db, args)).toBeNull();
      const binding = captureStored(harness, context);
      expect(resolveThreadProviderAccountBinding(harness.db, args)).toEqual(
        binding,
      );
      revoke(harness, binding.bindingId);
      expect(() =>
        resolveThreadProviderAccountBinding(harness.db, args),
      ).toThrowError(
        expect.objectContaining({
          body: expect.objectContaining({
            code: "account_binding_unavailable",
          }),
        }),
      );
    });
  });

  it.each(["host", "provider", "environment-host", "archived-thread"] as const)(
    "rejects runtime binding %s drift",
    async (kind) => {
      await withTestHarness(async (harness) => {
        const context = fixture(harness);
        captureStored(harness, context);
        const args = {
          threadId: context.thread.id,
          hostId: kind === "host" ? "another-host" : context.host.id,
          providerId: kind === "provider" ? "codex" : PROVIDER_ID,
        };
        if (kind === "environment-host") {
          const { host } = seedHostSession(harness.deps);
          const environment = seedEnvironment(harness.deps, {
            hostId: host.id,
            projectId: context.project.id,
          });
          harness.db
            .update(threads)
            .set({ environmentId: environment.id })
            .where(eq(threads.id, context.thread.id))
            .run();
        }
        if (kind === "archived-thread")
          harness.db
            .update(threads)
            .set({ archivedAt: Date.now() })
            .where(eq(threads.id, context.thread.id))
            .run();
        expect(() =>
          resolveThreadProviderAccountBinding(harness.db, args),
        ).toThrowError(
          expect.objectContaining({
            body: expect.objectContaining({
              code: "account_binding_thread_mismatch",
            }),
          }),
        );
      });
    },
  );
});
