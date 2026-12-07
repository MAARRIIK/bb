import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import {
  internalProviderAuthKeeperNoCreateFencePayloadSchema,
  internalProviderAuthKeeperNoCreateDecisionSchema,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate,
  internal_DO_NOT_USE_runtimeAuthKeeperInstallEffectRecord,
  internal_DO_NOT_USE_runtimeAuthKeeperReadNoCreateDecision,
} from "./runtime-auth-keeper-inventory.js";
const timing = vi.hoisted(() => ({ lateCleanup: false, offset: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      await actual.rm(...args);
      if (
        timing.lateCleanup &&
        typeof args[0] === "string" &&
        basename(args[0]).startsWith(".effect-candidate-")
      )
        timing.offset = 20_000;
    },
  };
});
it("retains the fixed winner but rejects success when final real cleanup IO exhausts the original operation budget", async () => {
  const root = await mkdtemp(join(tmpdir(), "bb-effect-late-cleanup-"));
  const directory = join(root, "known-lease-effect-record");
  await mkdir(directory, { mode: 0o700 });
  const raw: unknown = JSON.parse(
    await readFile(
      new URL(
        "./test/fixtures/runtime-auth-keeper-v2-vectors.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const vectors = z
    .strictObject({
      payload: internalProviderAuthKeeperNoCreateFencePayloadSchema,
      fenceSha256:
        internalProviderAuthKeeperNoCreateDecisionSchema.shape
          .winnerCommitDigest,
      decisionMac: internalProviderAuthKeeperNoCreateDecisionSchema.shape.mac,
    })
    .parse(raw);
  const now = Date.now();
  const payload = internalProviderAuthKeeperNoCreateFencePayloadSchema.parse({
    ...vectors.payload,
    fenceDecisionId: randomUUID(),
    winnerGrant: {
      ...vectors.payload.winnerGrant,
      grantId: randomUUID(),
      expiresAt: now + 30_000,
    },
    operationAdmittedAt: now,
  });
  const capability = "1".repeat(64);
  const record = internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate(
    payload,
    capability,
  );
  const realNow = performance.now.bind(performance);
  const clock = vi
    .spyOn(performance, "now")
    .mockImplementation(() => realNow() + timing.offset);
  try {
    timing.lateCleanup = true;
    await expect(
      internal_DO_NOT_USE_runtimeAuthKeeperInstallEffectRecord({
        directory,
        record,
        capability,
        stopAt: performance.now() + 5000,
      }),
    ).rejects.toThrow();
    expect(existsSync(join(directory, "effect-fence"))).toBe(true);
    timing.lateCleanup = false;
    timing.offset = 0;
    clock.mockRestore();
    const decision =
      await internal_DO_NOT_USE_runtimeAuthKeeperReadNoCreateDecision({
        directory,
        capability,
        attemptPinHash: payload.attemptPinHash,
        leasePinHash: payload.leasePinHash,
        stopAt: performance.now() + 5000,
      });
    expect(decision.fenceDecisionId).toBe(payload.fenceDecisionId);
  } finally {
    timing.lateCleanup = false;
    timing.offset = 0;
    clock.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
