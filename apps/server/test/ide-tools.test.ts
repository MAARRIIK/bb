import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { threads, threadRunDispatches } from "@bb/db";
import { createBbSdk } from "@bb/sdk/core";
import { createHttpTransport } from "@bb/sdk/browser";
import { withTestHarness, type TestAppHarness } from "./helpers/test-app.js";
import { seedThreadFixture } from "./helpers/seed.js";
import { registerHostRpcResponder } from "./helpers/host-rpc.js";
function client(h: TestAppHarness) {
  return createBbSdk({
    transport: createHttpTransport({
      baseUrl: "http://localhost",
      runtime: "node",
      fetch: async (i, o) => h.app.fetch(new Request(i, o)),
    }),
  });
}
describe("IDE tools common HTTP SDK", () => {
  it("denies machine credentials and foreign browser origins before validating owner inputs", async () =>
    withTestHarness(async (h) => {
      for (const path of [
        "prepare",
        "search",
        "diagnostics",
        "preferences/export",
        "preferences/apply",
        "preferences/reset",
      ]) {
        const response = await h.app.request("/api/v1/ide-tools/" + path, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-bb-gate-auth": "machine",
          },
          body: "{}",
        });
        expect(response.status).toBe(403);
      }
      const response = await h.app.request("/api/v1/ide-tools/prepare", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://foreign.example",
          "Sec-Fetch-Site": "cross-site",
        },
        body: JSON.stringify({ question: "q", context: "" }),
      });
      expect(response.status).toBe(403);
    }));
  it("prepares only explicit context without touching a thread, account or model", async () =>
    withTestHarness(async (h) => {
      const f = seedThreadFixture(h);
      const api = client(h).experimental_ideTools;
      const before = h.deps.db
        .select()
        .from(threads)
        .where(eq(threads.id, f.thread.id))
        .get();
      const proposal = await api.prepare({
        question: "How do I change an account?",
        context: "Selected text only",
      });
      expect(proposal.automaticModelCalls).toBe(0);
      expect(proposal.action).toBe("review-in-composer");
      expect(proposal.draft).toContain("Selected text only");
      expect(proposal.draft).not.toContain(f.thread.id);
      expect(
        h.deps.db
          .select()
          .from(threads)
          .where(eq(threads.id, f.thread.id))
          .get(),
      ).toEqual(before);
      await expect(
        api.prepare({ question: "", context: "" }),
      ).rejects.toThrow();
      await expect(
        api.prepare({ question: "q", context: "x".repeat(8001) }),
      ).rejects.toThrow();
    }));
  it("keeps bounded keyset title search in the exact project/host and binds cursor to scope", async () =>
    withTestHarness(async (h) => {
      const a = seedThreadFixture(h),
        b = seedThreadFixture(h),
        c = seedThreadFixture(h);
      for (const f of [a, b, c])
        h.deps.db
          .update(threads)
          .set({ title: "Needle title" })
          .where(eq(threads.id, f.thread.id))
          .run();
      h.deps.db
        .update(threads)
        .set({ projectId: a.project.id, environmentId: a.environment.id })
        .where(eq(threads.id, b.thread.id))
        .run();
      const api = client(h).experimental_ideTools,
        input = {
          projectId: a.project.id,
          hostId: a.host.id,
          environmentId: null,
          query: "Needle",
          cursor: null,
          limit: 1,
        };
      const page = await api.search(input);
      expect(page.results.map((x) => x.id)).toHaveLength(1);
      expect(page.nextCursor).not.toBeNull();
      const next = await api.search({ ...input, cursor: page.nextCursor });
      expect(next.results.map((x) => x.id)).toHaveLength(1);
      expect(next.results[0]!.id).not.toBe(page.results[0]!.id);
      expect([...page.results, ...next.results].map((x) => x.id)).not.toContain(
        c.thread.id,
      );
      await expect(
        api.search({ ...input, hostId: c.host.id, cursor: page.nextCursor }),
      ).rejects.toThrow("different query or scope");
      await expect(
        api.search({ ...input, query: "Other", cursor: page.nextCursor }),
      ).rejects.toThrow();
      expect(
        (await api.search({ ...input, hostId: c.host.id })).results,
      ).toEqual([]);
      expect((await api.search({ ...input, query: "%_" })).results).toEqual([]);
    }));
  it("validates environment scope before file RPC and never switches hosts on failure", async () =>
    withTestHarness(async (h) => {
      const a = seedThreadFixture(h),
        b = seedThreadFixture(h);
      const seen: string[] = [];
      registerHostRpcResponder(h, {
        hostId: a.host.id,
        sessionId: a.session.id,
        handle(request) {
          if (request.command.type !== "host.list_paths")
            throw Error("unexpected");
          seen.push(request.command.path);
          return {
            ok: true,
            result: {
              paths: [
                {
                  path: "src/needle.ts",
                  name: "needle.ts",
                  kind: "file",
                  score: 1,
                  positions: [],
                },
              ],
              truncated: false,
            },
          };
        },
      });
      const api = client(h).experimental_ideTools,
        input = {
          projectId: a.project.id,
          hostId: a.host.id,
          environmentId: b.environment.id,
          query: "needle",
          cursor: null,
          limit: 2,
        };
      await expect(api.search(input)).rejects.toThrow("exact project and host");
      expect(seen).toEqual([]);
      const result = await api.search({
        ...input,
        environmentId: a.environment.id,
      });
      expect(result.fileStatus).toBe("ready");
      expect(result.results).toContainEqual({
        kind: "file",
        id: "src/needle.ts",
        label: "src/needle.ts",
      });
      expect(seen).toEqual([a.environment.path]);
    }));
  it("exports only allowed persisted fields with stable source observation time", async () =>
    withTestHarness(async (h) => {
      const f = seedThreadFixture(h);
      const secret = "sk-secret-personal-token-private@example.test";
      h.deps.db
        .update(threads)
        .set({
          title: secret,
          startupContext: secret,
          providerSessionId: secret,
          updatedAt: 12345,
        })
        .where(eq(threads.id, f.thread.id))
        .run();
      h.deps.db
        .insert(threadRunDispatches)
        .values({
          requestId: "req-safe",
          threadId: f.thread.id,
          executionId: "execution-safe",
          hostId: f.host.id,
          state: "uncertain",
          createdAt: 100,
          updatedAt: 110,
        })
        .run();
      const api = client(h).experimental_ideTools,
        a = await api.diagnostics({ threadId: f.thread.id }),
        b = await api.diagnostics({ threadId: f.thread.id });
      expect(a.observedAt).toBe(12345);
      expect(b.observedAt).toBe(a.observedAt);
      expect(JSON.stringify(a)).not.toContain(secret);
      expect(a.lineage).toEqual([
        {
          requestId: "req-safe",
          executionId: "execution-safe",
          observedAt: 110,
        },
      ]);
      expect(a.excluded).toContain("prompts");
      h.deps.db
        .update(threads)
        .set({ visibility: "hidden" })
        .where(eq(threads.id, f.thread.id))
        .run();
      await expect(api.diagnostics({ threadId: f.thread.id })).rejects.toThrow(
        "Thread not found",
      );
    }));
  it("imports all portable preferences atomically and refuses another window's stale revision", async () =>
    withTestHarness(async (h) => {
      const one = client(h),
        two = client(h),
        a = one.experimental_ideTools,
        b = two.experimental_ideTools;
      const first = await a.preferencesExport();
      const document = {
        ...first.document,
        values: {
          ...first.document.values,
          "threadContextCard.pinned": false,
          "sidebar.updates.providerCli": false,
        },
      };
      const applied = await a.preferencesApply({
        document,
        expectedRevisions: first.revisions,
      });
      expect(applied.document.values["threadContextCard.pinned"]).toBe(false);
      await expect(
        b.preferencesApply({
          document: {
            ...document,
            values: {
              ...document.values,
              "sidebar.updates.providerCli": true,
            },
          },
          expectedRevisions: first.revisions,
        }),
      ).rejects.toThrow("another client");
      expect(await b.preferencesExport()).toEqual(applied);
      const response = await h.app.request(
        "/api/v1/ide-tools/preferences/apply",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            document: { schemaVersion: 2, values: document.values },
            expectedRevisions: applied.revisions,
          }),
        },
      );
      expect(response.status).toBe(400);
      expect(await a.preferencesExport()).toEqual(applied);
    }));
  it("reset/import cannot touch history or account identity and reject unknown preference keys", async () =>
    withTestHarness(async (h) => {
      const f = seedThreadFixture(h),
        sdk = client(h),
        api = sdk.experimental_ideTools;
      const before = h.deps.db
        .select()
        .from(threads)
        .where(eq(threads.id, f.thread.id))
        .get();
      const snapshot = await api.preferencesExport();
      await api.preferencesReset({ expectedRevisions: snapshot.revisions });
      expect(
        h.deps.db
          .select()
          .from(threads)
          .where(eq(threads.id, f.thread.id))
          .get(),
      ).toEqual(before);
      const current = await api.preferencesExport();
      const response = await h.app.request(
        "/api/v1/ide-tools/preferences/apply",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            document: {
              ...current.document,
              values: {
                ...current.document.values,
                "credentials.token": "secret",
              },
            },
            expectedRevisions: current.revisions,
          }),
        },
      );
      expect(response.status).toBe(400);
      expect(await api.preferencesExport()).toEqual(current);
      expect(JSON.stringify(current)).not.toContain(f.project.id);
    }));
});
