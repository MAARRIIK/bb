import { expect, it } from "vitest";
import { providerAccountProfileAuthRuns } from "@bb/db";
import { createProviderProfileSignInService } from "../../src/services/providers/provider-profile-sign-in.js";
import { seedThreadFixture } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

it("does not project an unproven persisted legacy awaiting-capture Boolean as capture-ready", async () => {
  await withTestHarness(async (harness) => {
    const f = seedThreadFixture(harness, { thread: { providerId: "codex" } });
    const now = Date.now();
    const epoch = "22222222-2222-4222-8222-222222222222";
    harness.db
      .insert(providerAccountProfileAuthRuns)
      .values({
        runId: "legacy-status-projection",
        hostId: f.host.id,
        providerId: "codex",
        profileId: "profile_11111111-1111-4111-8111-111111111111",
        projectId: f.project.id,
        environmentId: f.environment.id,
        hostSessionId: f.session.id,
        clientRequestId: "legacy-status",
        requestHash: "a".repeat(64),
        generation: 1,
        ownerServerEpoch: epoch,
        phase: "awaiting_capture",
        nativeState: "awaiting_capture",
        bridgeEpoch: "33333333-3333-4333-8333-333333333333",
        profileFingerprint: "b".repeat(64),
        quiescentAt: now,
        finishedAt: now,
        createdAt: now,
        updatedAt: now,
        deadlineAt: now + 900_000,
      })
      .run();
    const service = createProviderProfileSignInService(harness.deps, {
      ownerServerEpoch: epoch,
      enabled: true,
    });
    const result = await service.status({ runId: "legacy-status-projection" });
    expect(result.state).toBe("uncertain");
    expect(result.quiescent).toBe(false);
  });
});
