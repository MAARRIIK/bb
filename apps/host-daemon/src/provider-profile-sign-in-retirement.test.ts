import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { internal_DO_NOT_USE_RuntimeAuthProviderProcessManager as AuthManager } from "@bb/agent-runtime";
import {
  INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS,
  internalProviderAuthKeeperCanonicalJson,
  internalProviderAuthKeeperHashInput,
  internalProviderAuthKeeperProofFactHashInput,
} from "@bb/domain/internal-provider-auth-keeper";
import { RuntimeAuthKeeperPrivateRecoveryClient } from "@bb/agent-runtime/internal-auth-keeper-recovery";
import type { HostDaemonBridgeLaunch } from "@bb/host-daemon-contract";
import { PROVIDER_BRIDGE_PROTOCOL_VERSION } from "@bb/provider-bridge-protocol";
import { ProviderProfileSignIn } from "./provider-profile-sign-in.js";
import { resolveProviderProfileSignInSocketRoot } from "./provider-profile-sign-in-socket-root.js";

it("exposes awaiting-capture to the host only after its TERM-resistant native descendants have retired", async () => {
  const root = await mkdtemp("/tmp/bb-host-term-");
  const alive = join(root, "alive");
  const heartbeat = join(root, "heartbeat");
  await writeFile(alive, "fixture-only");
  const writer = join(root, "writer.mjs");
  await writeFile(
    writer,
    `import {appendFileSync,existsSync} from 'node:fs';process.on('SIGTERM',()=>{});
const pulse=()=>{if(!existsSync(${JSON.stringify(alive)}))process.exit(0);appendFileSync(${JSON.stringify(heartbeat)},'x');};
pulse();setInterval(pulse,20);process.send?.({writerPid:process.pid});`,
  );
  const leader = join(root, "leader.mjs");
  await writeFile(
    leader,
    `import {spawn} from 'node:child_process';
const child=spawn(process.execPath,[${JSON.stringify(writer)}],{stdio:['ignore','ignore','ignore','ipc']});
child.once('message',value=>{child.kill('SIGTERM');process.send?.(value,()=>process.exit(0));});`,
  );
  const artifact = join(root, "bridge.mjs");
  const source = `import {spawn} from 'node:child_process';import {appendFileSync,existsSync} from 'node:fs';import {randomUUID} from 'node:crypto';
const epoch=randomUUID();let ready;
setInterval(()=>{if(!existsSync(${JSON.stringify(alive)}))process.exit(0);},20);
export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const r=JSON.parse(line);const reply=result=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n');
if(r.method==='initialize'){reply({protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}});return;}
if(r.method.endsWith('/context')){reply({bridgeEpoch:epoch,profileFingerprint:'a'.repeat(64)});return;}
const a=r.params;const view=(state,quiescent)=>({runId:a.runId,generation:a.generation,bridgeEpoch:a.bridgeEpoch,profileId:a.profileId,deadlineAt:a.deadlineAt,state,quiescent});
if(r.method.endsWith('/start')){appendFileSync(${JSON.stringify(join(root, "starts"))},'start\\n');ready=new Promise(resolve=>{const child=spawn(process.execPath,[${JSON.stringify(leader)}],{stdio:['ignore','ignore','ignore','ipc']});child.once('message',()=>child.once('exit',()=>resolve()));});ready.then(()=>reply(view('waiting',false)));return;}
ready.then(()=>reply(view(r.method.endsWith('/cancel')?'cancelled':'awaiting_capture',true)));}};`;
  await writeFile(artifact, source);
  const launch: HostDaemonBridgeLaunch = {
    pluginId: "provider-codex",
    source: {
      kind: "artifact",
      digest: createHash("sha256").update(source).digest("hex"),
      byteLength: Buffer.byteLength(source),
    },
    providerOptions: {},
    envPassthrough: [],
    capabilities: {
      providerInstallation: false,
      supportsServiceTier: false,
      permissionModes: ["full"],
      supportsThreadArchive: false,
      supportsThreadRename: false,
      fork: "none",
    },
  };
  const daemonIncarnation = randomUUID();
  const currentAuthority = {
    hostId: "fixture-host",
    currentHostSessionId: "original-session",
    currentEnrollmentId: "actual-fixture-key-issuance",
    currentDaemonIncarnation: daemonIncarnation,
  };
  class LostShutdownResponseManager extends AuthManager {
    override async shutdown(): Promise<void> {
      await super.shutdown();
      throw new Error("fixture-only lost shutdown response");
    }
  }
  let resourceAcknowledged = false;
  const helper = new ProviderProfileSignIn({
    hostId: "fixture-host",
    daemonIncarnation,
    dataDir: root,
    resolveBridgeLaunch: async () => ({
      ...launch,
      dataDir: root,
      source: {
        kind: "artifact",
        digest: launch.source.digest,
        artifactPath: artifact,
      },
    }),
    createManager: (options) =>
      new LostShutdownResponseManager({
        ...options,
        bridgeNodeEnv: { HOME: root, USERPROFILE: root },
      }),
  });
  onTestFinished(async () => {
    try {
      await rm(alive, { force: true });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const stopped = await readFile(heartbeat, "utf8").catch(() => "");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await readFile(heartbeat, "utf8").catch(() => "")).toBe(stopped);
    } finally {
      try {
        if (contextResult !== null && !resourceAcknowledged) {
          const client = await RuntimeAuthKeeperPrivateRecoveryClient.open({
            inventoryRoot: join(root, "provider-auth-keepers"),
            socketRoot: await resolveProviderProfileSignInSocketRoot(
              () => undefined,
            ),
            attemptPin,
            attemptPinHash,
            leasePin: contextResult.keeper.leasePin,
            leasePinHash: contextResult.keeper.leasePinHash,
            currentAuthority,
          });
          const grant = {
            grantId: randomUUID(),
            hostId: attemptPin.hostId,
            leaseId: contextResult.keeper.leasePin.leaseId,
            leasePinHash: contextResult.keeper.leasePinHash,
            originalEnrollmentId: attemptPin.originalEnrollmentId,
            currentEnrollmentId: currentAuthority.currentEnrollmentId,
            currentHostSessionId: currentAuthority.currentHostSessionId,
            currentDaemonIncarnation: currentAuthority.currentDaemonIncarnation,
            attemptPinHash,
            binding: {
              ownerServerEpoch: attemptPin.originalOwnerServerEpoch,
              runId: attemptPin.runId,
              generation: attemptPin.generation,
              bridgeEpoch: contextResult.context.bridgeEpoch,
              deadlineAt: attemptPin.deadlineAt,
            },
            expiresAt: Date.now() + 10_000,
          };
          const result = await client.retire(grant);
          expect(result.kind).toBe("confirmed");
          if (result.kind === "confirmed") {
            const evidence = result.evidence;
            const fixtureResourceCas = {
              retirementCasId: randomUUID(),
              attemptPinHash,
              leasePinHash: contextResult.keeper.leasePinHash,
              proofRef:
                evidence.kind === "native-retired"
                  ? { kind: evidence.kind, id: evidence.terminalProofId }
                  : {
                      kind: evidence.kind,
                      id: evidence.decision.fenceDecisionId,
                    },
              evidenceDigest: createHash("sha256")
                .update(internalProviderAuthKeeperProofFactHashInput(evidence))
                .digest("hex"),
              cleanupClaimId: grant.grantId,
              appliedAt: Date.now(),
            };
            expect(
              await client.acknowledgeRetirement(fixtureResourceCas),
            ).toMatchObject({ acknowledged: true });
          }
        }
        await helper.shutdown().catch((error: unknown) => {
          expect(error).toMatchObject({
            code: "provider_profile_signin_quiescence_unknown",
          });
        });
      } finally {
        await writeFile(
          join(root, "test-resource-retention.json"),
          JSON.stringify(
            {
              root,
              observedAt: Date.now(),
              testWorkerPid: process.pid,
              resourceAcknowledged,
              attemptPin,
              attemptPinHash,
              currentAuthority,
              reason:
                "Preserve private native inventory until scoped actual child-exit verification; ACK is resource response, NOTnewnativeproof",
            },
            null,
            2,
          ) + "\n",
          { mode: 0o600 },
        );
        console.info("Retained host TERM-resistant test-only inventory", root);
      }
    }
  });
  helper.setSession({
    sessionId: currentAuthority.currentHostSessionId,
    credentialEnrollmentId: currentAuthority.currentEnrollmentId,
  });
  const common = {
    hostId: "fixture-host",
    hostSessionId: currentAuthority.currentHostSessionId,
    providerId: "codex" as const,
    profileId: "profile_00000000-0000-4000-8000-000000000001",
    bridgeLaunch: launch,
  };
  const signal = new AbortController().signal;
  const attemptPin = {
    version: 1 as const,
    hostId: common.hostId,
    providerId: common.providerId,
    profileId: common.profileId,
    runId: randomUUID(),
    generation: 1,
    originalOwnerServerEpoch: randomUUID(),
    originalHostSessionId: currentAuthority.currentHostSessionId,
    originalEnrollmentId: currentAuthority.currentEnrollmentId,
    originalDaemonIncarnation: daemonIncarnation,
    deadlineAt: Date.now() + 60_000,
    launchDigest: createHash("sha256")
      .update(internalProviderAuthKeeperCanonicalJson(launch))
      .digest("hex"),
  };
  const attemptPinHash = createHash("sha256")
    .update(
      internalProviderAuthKeeperHashInput(
        INTERNAL_PROVIDER_AUTH_KEEPER_HASH_DOMAINS.attempt,
        attemptPin,
      ),
    )
    .digest("hex");
  let contextResult: Awaited<
    ReturnType<ProviderProfileSignIn["context"]>
  > | null = null;
  const context = await helper.context(
    {
      type: "provider.profile.signin.context",
      ...common,
      attemptPin,
      attemptPinHash,
      renewalAuthority: null,
      timing: { contextMs: 20000, maxNativeMs: 900000, cleanupMs: 10000 },
    },
    signal,
  );
  contextResult = context;
  const admission = {
    ...common,
    ...context.context,
    attemptPinHash,
    leasePinHash: context.keeper.leasePinHash,
    runId: attemptPin.runId,
    generation: attemptPin.generation,
    deadlineAt: attemptPin.deadlineAt,
  };
  expect(
    await helper.start(
      { type: "provider.profile.signin.start", ...admission },
      signal,
    ),
  ).toMatchObject({
    kind: "view",
    view: { state: "waiting", quiescent: false },
  });
  const before = (await readFile(heartbeat, "utf8")).length;
  await expect
    .poll(async () => (await readFile(heartbeat, "utf8")).length)
    .toBeGreaterThan(before);
  const terminal = await helper.status(
    { type: "provider.profile.signin.status", ...admission },
    signal,
  );
  expect(terminal).toMatchObject({
    kind: "view",
    view: {
      state: "awaiting_capture",
      quiescent: true,
    },
    keeper: { retirementEvidence: { kind: "native-retired" } },
  });
  const retired = await readFile(heartbeat, "utf8");
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(await readFile(heartbeat, "utf8")).toBe(retired);
  expect(
    (await readFile(join(root, "starts"), "utf8")).trim().split("\n"),
  ).toHaveLength(1);
  const evidence = terminal.keeper.retirementEvidence;
  if (evidence === null || evidence.kind !== "native-retired")
    throw new Error("Expected actual native retirement evidence");
  const replacementAuthority = {
    ...currentAuthority,
    currentHostSessionId: "replacement-session",
  };
  helper.setSession({
    sessionId: replacementAuthority.currentHostSessionId,
    credentialEnrollmentId: replacementAuthority.currentEnrollmentId,
  });
  const nativeFence = helper.captureSessionFence();
  await expect.poll(nativeFence).toBe(false);
  expect(helper.captureSessionFence({ recovery: true })()).toBe(true);
  const fixtureServerCas = {
    retirementCasId: randomUUID(),
    attemptPinHash,
    leasePinHash: context.keeper.leasePinHash,
    proofRef: { kind: evidence.kind, id: evidence.terminalProofId },
    evidenceDigest: createHash("sha256")
      .update(internalProviderAuthKeeperProofFactHashInput(evidence))
      .digest("hex"),
    cleanupClaimId: null,
    appliedAt: Date.now(),
  };
  const ackCommand = {
    type: "provider.profile.signin.retirement_ack" as const,
    attemptPin,
    attemptPinHash,
    leasePin: context.keeper.leasePin,
    leasePinHash: context.keeper.leasePinHash,
    currentAuthority: replacementAuthority,
    retirementCas: fixtureServerCas,
  };
  await expect(
    helper.retirementAck(
      {
        ...ackCommand,
        retirementCas: { ...fixtureServerCas, evidenceDigest: "0".repeat(64) },
      },
      signal,
    ),
  ).rejects.toMatchObject({ code: "provider_profile_signin_conflict" });
  expect(nativeFence()).toBe(false);
  expect(await helper.retirementAck(ackCommand, signal)).toMatchObject({
    acknowledged: true,
    attemptPinHash,
    leasePinHash: context.keeper.leasePinHash,
    retirementCasId: fixtureServerCas.retirementCasId,
  });
  resourceAcknowledged = true;
  expect(nativeFence()).toBe(true);
});
