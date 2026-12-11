import { createConnection } from "@bb/db";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { quotaNativeAnswerSchema } from "@bb/domain";
import { afterEach, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  captureProviderAccountBindingInTransaction,
  bindThreadProviderAccountInTransaction,
  threads,
  getQuotaAutoPolicy,
  listQuotaResetOperations,
  getQuotaResetDispatch,
  getQuotaResetClientRequest,
  providerAccountBindings,
} from "@bb/db";
import { withTestHarness, type TestAppHarness } from "./helpers/test-app.js";
import { seedThreadFixture } from "./helpers/seed.js";
import { createQuotaControls } from "../src/services/system/quota-controls.js";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/browser";
import { registerHostRpcResponder } from "./helpers/host-rpc.js";
const NOW = Date.now();

it("enabling account A leaves B OFF and repeated exhausted snapshots do not spend a second credit", async () =>
  withTestHarness(async (h) => {
    const a = fixture(h),
      b = fixture(h, "b");
    const controls = createQuotaControls(h.deps, async (_host, request) =>
      (request.threadId === a.target.threadId ? a : b).handler(request),
    );
    try {
      await controls.setPolicy(a.target, true, 0);
      expect((await controls.state(b.target)).policy).toBeNull();
      a.setUnknown(true);
      await controls.sweep();
      expect(a.keys.size).toBe(1);
      expect(b.keys.size).toBe(0);
      a.setUsage(100);
      a.setUnknown(false);
      await controls.sweep();
      expect(a.keys.size).toBe(1);
      expect(listQuotaResetOperations(h.db, a.owner)).toHaveLength(1);
      expect(a.credits).toBe(2);
      expect(b.credits).toBe(3);
    } finally {
      controls.dispose();
    }
  }));
afterEach(() => vi.restoreAllMocks());
const { createLiveQuotaResetHandler } = (await import(
  new URL(
    "../../../plugins/provider-codex/src/bridge/live-quota-reset.js",
    import.meta.url,
  ).href
)) as {
  createLiveQuotaResetHandler: (
    resolve: (id: string) => unknown,
  ) => (request: unknown) => Promise<unknown>;
};
function fixture(h: TestAppHarness, suffix = "a") {
  const seeded = seedThreadFixture(h, {
    environment: { status: "ready" },
    thread: { providerId: "codex", status: "idle" },
  });
  const identity = {
    evidenceVersion: 1 as const,
    routeMode: "nativeDirect" as const,
    assurance: "ephemeral-auth-owner-v1" as const,
    profile: { kind: "current" as const, fingerprint: suffix.repeat(64) },
    account: { id: "synthetic-" + suffix, userId: "user-" + suffix },
  };
  const captured = h.db.transaction((tx) =>
    captureProviderAccountBindingInTransaction(tx, {
      hostId: seeded.host.id,
      providerId: "codex",
      identity,
    }),
  );
  const binding = captured.binding;
  const { snapshot } = h.db.transaction((tx) =>
    bindThreadProviderAccountInTransaction(tx, {
      threadId: seeded.thread.id,
      snapshot: {
        bindingId: binding.id,
        revision: binding.revision,
        hostId: seeded.host.id,
        providerId: "codex",
        identity,
      },
    }),
  );
  const target = { threadId: seeded.thread.id, accountRef: binding.id },
    owner = "openai:chatgpt:synthetic-" + suffix;
  let credits = 3,
    used = 100,
    unknown = false,
    version = "0.174.0";
  const keys = new Set<string>();
  const seen: string[] = [];
  let hook: () => Promise<void> = async () => {};
  const handler = createLiveQuotaResetHandler((id) =>
    id !== target.threadId
      ? null
      : {
          scope: {
            binding: snapshot,
            accountRef: owner,
            transport: {
              leaseId: "synthetic-lease",
              generation: 1,
              ownerId: "test-server",
              connectionEpoch: "synthetic-epoch",
            },
            native: {
              cliVersion: version,
              platform: "darwin-arm64",
              binarySha256: null,
            },
          },
          assertCurrent: async () => {},
          connection: {
            async request(args: { method: string; params?: unknown }) {
              seen.push(args.method);
              if (args.method === "account/read")
                return {
                  account: { type: "chatgpt" },
                  userId: "user-" + suffix,
                  requiresOpenaiAuth: true,
                };
              if (args.method === "account/rateLimits/read") {
                await hook();
                return {
                  accountId: "synthetic-" + suffix,
                  ordinaryUsageAllowed: used < 100,
                  rateLimits: {
                    primary: {
                      usedPercent: used,
                      windowDurationMins: 300,
                      resetsAt: Math.floor(Date.now() / 1000) + 3600,
                    },
                    secondary: {
                      usedPercent: 25,
                      windowDurationMins: 10080,
                      resetsAt: Math.floor(Date.now() / 1000) + 604800,
                    },
                  },
                  rateLimitsByLimitId: null,
                  rateLimitResetCredits: {
                    availableCount: credits,
                    credits: [
                      {
                        id: "credit-" + credits,
                        resetType: "codexRateLimits",
                        status: "available",
                        grantedAt: Math.floor(NOW / 1000) - 100,
                        expiresAt: Math.floor(NOW / 1000) + 3600,
                        title: null,
                        description: null,
                      },
                    ],
                  },
                };
              }
              if (args.method === "account/rateLimitResetCredit/consume") {
                const key = (args.params as { idempotencyKey: string })
                    .idempotencyKey,
                  prior = keys.has(key);
                if (!prior) {
                  keys.add(key);
                  credits--;
                  used = 0;
                }
                if (unknown) throw new Error("PRIVATE-RESET-ERROR");
                return { outcome: prior ? "alreadyRedeemed" : "reset" };
              }
              throw new Error("Unexpected native method");
            },
          },
        },
  );
  return {
    target,
    owner,
    seen,
    keys,
    handler,
    setUnknown: (v: boolean) => (unknown = v),
    setVersion: (v: string) => (version = v),
    setUsage: (v: number) => (used = v),
    setHook: (v: () => Promise<void>) => (hook = v),
    get credits() {
      return credits;
    },
    seeded,
  };
}
it("HTTP SDK manual reset spends once and replays its original client request across a later exhaustion", async () =>
  withTestHarness(async (h) => {
    const f = fixture(h);
    registerHostRpcResponder(h, {
      hostId: f.seeded.host.id,
      sessionId: f.seeded.session.id,
      handle: async (request) => {
        if (request.command.type !== "provider.quota_reset")
          throw new Error("Unexpected host command");
        return {
          ok: true,
          result: quotaNativeAnswerSchema.parse(
            await f.handler(request.command.request),
          ),
        };
      },
    });
    const sdk = createBbSdk({
      transport: createHttpTransport({
        baseUrl: "http://localhost",
        runtime: "node",
        fetch: async (i, o) => h.app.fetch(new Request(i, o)),
      }),
    });
    expect(
      (await sdk.experimental_quota.resetTargets()).targets,
    ).toContainEqual({
      ...f.target,
      title: f.seeded.thread.title ?? "Codex",
      accountLabel: "synthetic-a",
    });
    const state = await sdk.experimental_quota.resetState(f.target);
    expect(state.reason).toBeNull();
    expect(state.availableCount).toBe(3);
    expect(state.policy).toBeNull();
    const clientRequestId = crypto.randomUUID();
    const first = await sdk.experimental_quota.resetManual({
      target: f.target,
      clientRequestId,
      confirmed: true,
    });
    expect(first?.state).toBe("confirmed");
    expect(f.credits).toBe(2);
    f.setUsage(100);
    expect(
      (
        await sdk.experimental_quota.resetManual({
          target: f.target,
          clientRequestId,
          confirmed: true,
        })
      )?.operationId,
    ).toBe(first?.operationId);
    expect(f.credits).toBe(2);
    expect(
      (await sdk.experimental_quota.resetState(f.target)).availableCount,
    ).toBe(2);
    const directory = mkdtempSync(join(tmpdir(), "quota-client-reopen-")),
      path = join(directory, "core.sqlite");
    writeFileSync(path, h.db.$client.serialize());
    const reopened = createConnection(path);
    const recovered = createQuotaControls(
      { ...h.deps, db: reopened },
      async () => {
        throw new Error("Replay must not contact native");
      },
    );
    try {
      expect(
        (
          await recovered.manual(
            f.target,
            clientRequestId,
            new AbortController().signal,
          )
        )?.operationId,
      ).toBe(first?.operationId);
    } finally {
      recovered.dispose();
      reopened.$client.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }));
it("auto is OFF, remains account-specific, and disabling during fresh read prevents the atomic claim", async () =>
  withTestHarness(async (h) => {
    const f = fixture(h),
      controls = createQuotaControls(h.deps, async (_host, request) =>
        f.handler(request),
      );
    try {
      await controls.sweep();
      expect(f.keys.size).toBe(0);
      const policy = await controls.setPolicy(f.target, true, 0);
      expect(policy.enabled).toBe(true);
      let disabled = false;
      f.setHook(async () => {
        if (!disabled) {
          disabled = true;
          await controls.setPolicy(f.target, false, policy.revision);
        }
      });
      await controls.sweep();
      expect(f.keys.size).toBe(0);
      expect(listQuotaResetOperations(h.db, f.owner)).toHaveLength(0);
      expect(getQuotaAutoPolicy(h.db, f.target.accountRef)?.enabled).toBe(
        false,
      );
    } finally {
      controls.dispose();
    }
  }));
it("unknown manual outcome stays fenced after auto disable and reconciles the original credit/key", async () =>
  withTestHarness(async (h) => {
    const f = fixture(h),
      controls = createQuotaControls(h.deps, async (_host, request) =>
        f.handler(request),
      );
    try {
      await controls.setPolicy(f.target, true, 0);
      f.setUnknown(true);
      const first = await controls.manual(
        f.target,
        crypto.randomUUID(),
        new AbortController().signal,
      );
      expect(first?.state).toBe("uncertain");
      expect(f.credits).toBe(2);
      expect((await controls.state(f.target)).canReset).toBe(false);
      await controls.setPolicy(f.target, false, 1);
      f.setUnknown(false);
      await controls.sweep();
      expect(listQuotaResetOperations(h.db, f.owner)[0].state).toBe(
        "confirmed",
      );
      expect(f.credits).toBe(2);
      expect(f.keys.size).toBe(1);
    } finally {
      controls.dispose();
    }
  }));
it("wrong native version, Stop and a foreign selected binding never consume", async () =>
  withTestHarness(async (h) => {
    const f = fixture(h),
      controls = createQuotaControls(h.deps, async (_host, request) =>
        f.handler(request),
      );
    try {
      f.setVersion("0.173.0");
      expect((await controls.state(f.target)).supported).toBe(false);
      await expect(
        controls.manual(
          f.target,
          crypto.randomUUID(),
          new AbortController().signal,
        ),
      ).rejects.toThrow("Версия Codex");
      f.setVersion("0.174.0");
      h.db
        .update(threads)
        .set({ status: "stopping" })
        .where(eq(threads.id, f.target.threadId))
        .run();
      expect((await controls.state(f.target)).supported).toBe(false);
      await expect(
        controls.manual(
          { ...f.target, accountRef: "other-account" },
          crypto.randomUUID(),
          new AbortController().signal,
        ),
      ).rejects.toThrow("изменился");
      expect(f.keys.size).toBe(0);
    } finally {
      controls.dispose();
    }
  }));

it("crash at native dispatch preserves the atomic admitted operation, target and client UUID for restart recovery", async () =>
  withTestHarness(async (h) => {
    const f = fixture(h),
      id = crypto.randomUUID(),
      directory = mkdtempSync(join(tmpdir(), "quota-crash-")),
      path = join(directory, "core.sqlite");
    let saved = false;
    const controls = createQuotaControls(h.deps, async (_host, request) => {
      if (request.action === "consume") {
        expect(
          getQuotaResetDispatch(h.db, request.proof.intent.idempotencyKey)
            ?.target,
        ).toEqual(f.target);
        expect(getQuotaResetClientRequest(h.db, id)?.key).toBe(
          request.proof.intent.idempotencyKey,
        );
        writeFileSync(path, h.db.$client.serialize());
        saved = true;
        throw new Error("Synthetic process termination before native send");
      }
      return f.handler(request);
    });
    let reopened: ReturnType<typeof createConnection> | undefined;
    let recovered: ReturnType<typeof createQuotaControls> | undefined;
    try {
      expect(
        (await controls.manual(f.target, id, new AbortController().signal))
          ?.state,
      ).toBe("uncertain");
      expect(saved).toBe(true);
      expect(f.keys.size).toBe(0);
      controls.dispose();
      reopened = createConnection(path);
      expect(listQuotaResetOperations(reopened, f.owner)[0].state).toBe(
        "admitted",
      );
      recovered = createQuotaControls(
        { ...h.deps, db: reopened },
        async (_host, request) => f.handler(request),
      );
      await recovered.sweep();
      const replay = await recovered.manual(
        f.target,
        id,
        new AbortController().signal,
      );
      expect(replay?.state).toBe("confirmed");
      expect(f.keys.size).toBe(1);
      expect(f.credits).toBe(2);
      expect(listQuotaResetOperations(reopened, f.owner)).toHaveLength(1);
    } finally {
      controls.dispose();
      recovered?.dispose();
      reopened?.$client.close();
      rmSync(directory, { recursive: true, force: true });
    }
  }));
it.each(["abort", "Stop", "shutdown", "logout", "rebind"] as const)(
  "%s during the authoritative read cancels an unadmitted reset without scheduling a retry",
  async (kind) =>
    withTestHarness(async (h) => {
      const f = fixture(h),
        abort = new AbortController();
      const controls = createQuotaControls(h.deps, async (_host, request) =>
        f.handler(request),
      );
      let changed = false;
      f.setHook(async () => {
        if (changed) return;
        changed = true;
        if (kind === "abort") abort.abort();
        if (kind === "Stop")
          h.db
            .update(threads)
            .set({ status: "stopping" })
            .where(eq(threads.id, f.target.threadId))
            .run();
        if (kind === "shutdown") controls.dispose();
        if (kind === "logout")
          h.db
            .update(providerAccountBindings)
            .set({ revokedAt: Date.now() })
            .where(eq(providerAccountBindings.id, f.target.accountRef))
            .run();
        if (kind === "rebind")
          h.db
            .update(providerAccountBindings)
            .set({ revision: 2 })
            .where(eq(providerAccountBindings.id, f.target.accountRef))
            .run();
      });
      try {
        await expect(
          controls.manual(f.target, crypto.randomUUID(), abort.signal),
        ).rejects.toThrow();
        expect(listQuotaResetOperations(h.db, f.owner)).toHaveLength(0);
        expect(f.keys.size).toBe(0);
      } finally {
        controls.dispose();
      }
    }),
);
it("parallel manual requests and auto sweep keep one account operation and one credit", async () =>
  withTestHarness(async (h) => {
    const f = fixture(h),
      controls = createQuotaControls(h.deps, async (_host, request) =>
        f.handler(request),
      );
    try {
      await controls.setPolicy(f.target, true, 0);
      const id = crypto.randomUUID();
      await Promise.all([
        controls.manual(f.target, id, new AbortController().signal),
        controls.manual(f.target, id, new AbortController().signal),
        controls.sweep(),
      ]);
      expect(f.keys.size).toBe(1);
      expect(f.credits).toBe(2);
      expect(listQuotaResetOperations(h.db, f.owner)).toHaveLength(1);
      expect(getQuotaResetClientRequest(h.db, id)).not.toBeNull();
    } finally {
      controls.dispose();
    }
  }));

it("shared quota owners across host/thread aliases retain one unresolved operation and never inherit auto opt-in", async () =>
  withTestHarness(async (h) => {
    const a = fixture(h),
      alias = fixture(h);
    a.setUnknown(true);
    alias.setUnknown(true);
    const controls = createQuotaControls(h.deps, async (_host, request) =>
      (request.threadId === a.target.threadId ? a : alias).handler(request),
    );
    try {
      await controls.setPolicy(a.target, true, 0);
      expect((await controls.state(alias.target)).policy?.enabled).toBe(false);
      const results = await Promise.allSettled([
        controls.manual(
          a.target,
          crypto.randomUUID(),
          new AbortController().signal,
        ),
        controls.manual(
          alias.target,
          crypto.randomUUID(),
          new AbortController().signal,
        ),
      ]);
      expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((x) => x.status === "rejected")).toHaveLength(1);
      expect(a.keys.size + alias.keys.size).toBe(1);
      expect(listQuotaResetOperations(h.db, a.owner)).toHaveLength(1);
    } finally {
      controls.dispose();
    }
  }));
