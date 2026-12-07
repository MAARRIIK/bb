import { createHash } from "node:crypto";
import {
  internalProviderAuthKeeperAttemptPinSchema,
  internalProviderAuthKeeperLeasePinSchema,
  internalProviderAuthKeeperPrivateWorkerReadySchema,
  internalProviderAuthKeeperPrivateWorkerPermitSchema,
  internalProviderAuthKeeperHashInput,
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
} from "@bb/domain/internal-provider-auth-keeper";
import { z } from "zod";
import { providerProfileSignInAdmissionSchema } from "@bb/provider-bridge-protocol";
import {
  runtimeAuthKeeperIdentitySchema,
  runtimeAuthKeeperRunBindingSchema,
} from "./runtime-auth-keeper-protocol.js";
import { runtimeAuthKeeperTimingSchema } from "./runtime-auth-keeper-deadline.js";

const scope = {
  leaseId: z.string().uuid(),
  anchorIncarnation: z.string().uuid(),
  workerIncarnation: z.string().uuid(),
};
const digest = z.string().regex(/^[a-f0-9]{64}$/);

export const runtimeAuthKeeperAnchorConfigSchema = z.strictObject({
  kind: z.literal("initialize"),
  ...scope,
  workerArgs: z.array(z.string().max(4096)).min(1).max(64),
  workspacePath: z.string().min(1).max(4096),
  identity: runtimeAuthKeeperIdentitySchema,
  timing: runtimeAuthKeeperTimingSchema,
  attemptPin: internalProviderAuthKeeperAttemptPinSchema,
  leasePin: internalProviderAuthKeeperLeasePinSchema,
  leasePinHash: digest,
  artifactDigest: digest,
});

export const runtimeAuthKeeperAnchorBindSchema = z
  .strictObject({
    kind: z.literal("bind-deadline"),
    ...scope,
    digest,
    binding: runtimeAuthKeeperRunBindingSchema,
    admission: providerProfileSignInAdmissionSchema,
  })
  .superRefine((value, context) => {
    if (
      value.binding.runId !== value.admission.runId ||
      value.binding.generation !== value.admission.generation ||
      value.binding.bridgeEpoch !== value.admission.bridgeEpoch ||
      value.binding.deadlineAt !== value.admission.deadlineAt ||
      value.digest !==
        hashRuntimeAuthKeeperAdmission(value.binding, value.admission)
    )
      context.addIssue({ code: "custom", message: "Invalid anchor binding" });
  });

export const runtimeAuthKeeperAnchorMessageSchema = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      kind: z.literal("ready"),
      ...scope,
      contextDeadlineAt: z
        .number()
        .int()
        .nonnegative()
        .max(Number.MAX_SAFE_INTEGER),
      workerReady: internalProviderAuthKeeperPrivateWorkerReadySchema,
    }),
    z.strictObject({
      kind: z.literal("effects-permitted"),
      ...scope,
      nonce: digest,
    }),
    z.strictObject({ kind: z.literal("worker-exited"), ...scope }),
    z.strictObject({ kind: z.literal("retirement-started"), ...scope }),
    z.strictObject({
      kind: z.literal("bound-deadline"),
      ...scope,
      digest,
      deadlineAt: z.number().int().nonnegative(),
    }),
    z.strictObject({ kind: z.literal("failed") }),
  ],
);

export function hashRuntimeAuthKeeperAdmission(
  binding: z.infer<typeof runtimeAuthKeeperRunBindingSchema>,
  admission: z.infer<typeof providerProfileSignInAdmissionSchema>,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "bb-auth-keeper-deadline-v1",
        runtimeAuthKeeperRunBindingSchema.parse(binding),
        providerProfileSignInAdmissionSchema.parse(admission),
      ]),
    )
    .digest("hex");
}

export const runtimeAuthKeeperAnchorPermitSchema = z.strictObject({
  kind: z.literal("permit-worker"),
  ...scope,
  permit: internalProviderAuthKeeperPrivateWorkerPermitSchema,
});
export function hashRuntimeAuthKeeperSpawnPermit(
  ready: z.infer<typeof internalProviderAuthKeeperPrivateWorkerReadySchema>,
): string {
  return createHash("sha256")
    .update(
      internalProviderAuthKeeperHashInput(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.spawnFence,
        {
          version: 2,
          kind: "spawn-admitted",
          attemptPinHash: ready.attemptPinHash,
          leasePinHash: ready.leasePinHash,
          keeperIncarnation: ready.keeperIncarnation,
          anchorIncarnation: ready.anchorIncarnation,
          workerIncarnation: ready.workerIncarnation,
          workerReadyAdmissionNonceDigest: createHash("sha256")
            .update(ready.nonce)
            .digest("hex"),
        },
      ),
    )
    .digest("hex");
}
