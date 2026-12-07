import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  internalProviderAuthKeeperServerRetirementCasSchema,
  internalProviderAuthKeeperProofFactHashInput,
  type InternalProviderAuthKeeperRetirementEvidence,
  type InternalProviderAuthKeeperLeasePin,
} from "@bb/domain/internal-provider-auth-keeper";
import { keeperV2Lease } from "./runtime-auth-keeper-v2-fixture.js";
export async function keeperV2SessionFixture() {
  const root = await mkdtemp(join(tmpdir(), "bb-keeper-v2-session-"));
  const socketRoot = join("/tmp", "bbk-" + randomUUID());
  const lease = keeperV2Lease();
  const epoch = randomUUID();
  const artifact = join(root, "artifact.mjs");
  const source = `import {readFileSync,writeFileSync} from 'node:fs';import {join} from 'node:path';
const root=process.argv[4];const head=JSON.parse(readFileSync(join(root,'inventory',${JSON.stringify(
    createHash("sha256")
      .update(
        JSON.stringify([
          lease.identity.hostId,
          lease.identity.providerId,
          lease.identity.profileId,
        ]),
      )
      .digest("hex"),
  )},'head'),'utf8'));
const fence=JSON.parse(readFileSync(join(root,'inventory',${JSON.stringify(
    createHash("sha256")
      .update(
        JSON.stringify([
          lease.identity.hostId,
          lease.identity.providerId,
          lease.identity.profileId,
        ]),
      )
      .digest("hex"),
  )},head.leasePin.leaseId,'effect-fence'),'utf8'));
writeFileSync(join(root,'artifact-imported'),fence.kind);
export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const request=JSON.parse(line);let result;if(request.method==='initialize')result={protocolVersion:request.params.protocolVersion,capabilities:{}};else if(request.method.endsWith('/context'))result={bridgeEpoch:${JSON.stringify(epoch)},profileFingerprint:'b'.repeat(64)};else{const p=request.params;result={runId:p.runId,generation:p.generation,bridgeEpoch:p.bridgeEpoch,profileId:p.profileId,deadlineAt:p.deadlineAt,state:request.method.endsWith('/cancel')?'cancelled':'waiting',quiescent:request.method.endsWith('/cancel')};writeFileSync(join(root,'native-'+request.method.split('/').at(-1)),JSON.stringify(p));}process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result})+'\\n');}};`;
  await writeFile(artifact, source, { mode: 0o600 });
  const startup = {
    inventoryRoot: join(root, "inventory"),
    socketRoot,
    workspacePath: root,
    anchorEntryArgs: [
      "--conditions=source",
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(new URL("../runtime-auth-keeper-anchor-entry.ts", import.meta.url)),
    ],
    workerArgs: [
      "--conditions=source",
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(
        new URL(
          "../../../provider-bridge-protocol/src/auth-bridge-worker-entry.ts",
          import.meta.url,
        ),
      ),
      artifact,
      "synthetic-v2-auth",
      root,
      JSON.stringify({
        hostId: lease.identity.hostId,
        hostSessionId: lease.identity.originalHostSessionId,
      }),
    ],
    identity: lease.identity,
    attemptPin: lease.attemptPin,
    attemptPinHash: lease.attemptPinHash,
    renewalAuthority: null,
    workerArtifactDigest: createHash("sha256")
      .update(await readFile(artifact))
      .digest("hex"),
    timing: { contextMs: 5000, maxNativeMs: 60000, cleanupMs: 100 },
    env: {
      HOME: root,
      USERPROFILE: root,
      XDG_CONFIG_HOME: root,
      PATH: process.env.PATH ?? "",
      BB_PROVIDER_BRIDGE_RECORD_DIR: "",
      NODE_OPTIONS: "",
    },
  };
  return {
    root,
    socketRoot,
    startup,
    epoch,
    cleanup: async () => {
      await rm(socketRoot, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    },
  };
}
export function keeperFixtureCas(
  evidence: InternalProviderAuthKeeperRetirementEvidence,
  leasePin: InternalProviderAuthKeeperLeasePin,
  leasePinHash: string,
) {
  return internalProviderAuthKeeperServerRetirementCasSchema.parse({
    retirementCasId: randomUUID(),
    attemptPinHash: leasePin.attemptPinHash,
    leasePinHash,
    proofRef: {
      kind: evidence.kind,
      id:
        evidence.kind === "native-retired"
          ? evidence.terminalProofId
          : evidence.decision.fenceDecisionId,
    },
    evidenceDigest: createHash("sha256")
      .update(internalProviderAuthKeeperProofFactHashInput(evidence))
      .digest("hex"),
    cleanupClaimId: null,
    appliedAt: Date.now(),
  });
}
