import {
  captureProviderAccountBindingInTransaction,
  noopNotifier,
  upsertHost,
} from "@bb/db";
import { describe, expect, it } from "vitest";
import { seedEnvironment, seedProjectWithSource } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

const identity = {
  evidenceVersion: 1 as const,
  routeMode: "nativeDirect" as const,
  assurance: "ephemeral-auth-owner-v1" as const,
  profile: { kind: "current" as const, fingerprint: "a".repeat(64) },
  account: { id: "private-workspace-subject", userId: "private-user-subject" },
};

describe("public provider account bindings", () => {
  it("reads only matching machine/provider metadata offline without exposing identity", async () => {
    await withTestHarness(async (harness) => {
      const host = upsertHost(harness.db, noopNotifier, { name: "offline" });
      const other = upsertHost(harness.db, noopNotifier, { name: "other" });
      const { project } = seedProjectWithSource(harness.deps, {
        hostId: host.id,
      });
      const environment = seedEnvironment(harness.deps, {
        hostId: host.id,
        projectId: project.id,
      });
      const captured = harness.db.transaction((tx) => {
        captureProviderAccountBindingInTransaction(tx, {
          hostId: other.id,
          providerId: "codex",
          identity,
        });
        captureProviderAccountBindingInTransaction(tx, {
          hostId: host.id,
          providerId: "other",
          identity,
        });
        return captureProviderAccountBindingInTransaction(tx, {
          hostId: host.id,
          providerId: "codex",
          identity,
        });
      });
      const response = await harness.app.request(
        `/api/v1/system/providers/codex/account-bindings?environmentId=${environment.id}`,
      );
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body).toEqual([
        {
          bindingId: captured.binding.id,
          hostId: host.id,
          providerId: "codex",
          revision: 1,
          profileKind: "current",
          profileId: null,
          createdAt: captured.binding.createdAt,
          revokedAt: null,
        },
      ]);
      const serialized = JSON.stringify(body);
      for (const secret of [
        identity.account.id,
        identity.account.userId,
        identity.profile.fingerprint,
        "identityHash",
        "identity",
      ])
        expect(serialized).not.toContain(secret);
    });
  });
  it("requires exact environment and rejects extra caller scope before capture", async () => {
    await withTestHarness(async (harness) => {
      const list = await harness.app.request(
        "/api/v1/system/providers/codex/account-bindings",
      );
      expect(list.status).toBe(400);
      const capture = await harness.app.request(
        "/api/v1/system/providers/codex/account-bindings/capture",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            environmentId: "environment",
            hostId: "injected-host",
          }),
        },
      );
      expect(capture.status).toBe(400);
    });
  });
});
