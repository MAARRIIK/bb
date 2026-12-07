import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { PROVIDER_BRIDGE_PROTOCOL_VERSION } from "@bb/provider-bridge-protocol";
import type { RuntimeAuthProviderProcessManager } from "./runtime-auth-provider-process.js";

type KeeperMetadata = NonNullable<
  ReturnType<RuntimeAuthProviderProcessManager["capturedKeeperEvidence"]>
>;

interface DriverResult {
  admitted: boolean;
  value?: { bridgeEpoch: string; profileFingerprint: string };
  keeper?: KeeperMetadata | null;
}

async function fixture(leaderExits: boolean) {
  const root = await mkdtemp("/tmp/bb-orphan-");
  const alive = join(root, "alive");
  const heartbeat = join(root, "heartbeat");
  const starts = join(root, "starts");
  await writeFile(alive, "fixture-only");
  const writer = join(root, "writer.mjs");
  await writeFile(
    writer,
    `import {appendFileSync,existsSync} from 'node:fs';
process.on('SIGTERM',()=>{});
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
  await writeFile(
    artifact,
    `import {spawn} from 'node:child_process';import {appendFileSync,existsSync} from 'node:fs';import {randomUUID} from 'node:crypto';const epoch=randomUUID();
setInterval(()=>{if(!existsSync(${JSON.stringify(alive)}))process.exit(0);},20);
let ready;
export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const r=JSON.parse(line);
if(r.method==='initialize'){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{protocolVersion:${PROVIDER_BRIDGE_PROTOCOL_VERSION}}})+'\\n');return;}
ready??=new Promise(resolve=>{appendFileSync(${JSON.stringify(starts)},'start\\n');const child=spawn(process.execPath,[${JSON.stringify(leaderExits ? leader : writer)}],{stdio:['ignore','ignore','ignore','ipc']});child.once('message',value=>{${leaderExits ? "child.once('exit',()=>resolve(value));" : "resolve(value);"}});});
ready.then(()=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result:{bridgeEpoch:epoch,profileFingerprint:'a'.repeat(64)}})+'\\n'));}};`,
  );
  const artifactSource = await readFile(artifact);
  const artifactDigest = createHash("sha256")
    .update(artifactSource)
    .digest("hex");
  const driver = join(root, "daemon.mjs");
  const managerUrl = new URL(
    "./runtime-auth-provider-process.ts",
    import.meta.url,
  ).href;
  await writeFile(
    driver,
    `import {RuntimeAuthProviderProcessManager} from ${JSON.stringify(managerUrl)};import {z} from ${JSON.stringify(import.meta.resolve("zod"))};
const root=${JSON.stringify(root)};
const currentAuthority={hostId:'fixture-host',currentHostSessionId:process.argv[2],currentEnrollmentId:process.argv[3],currentDaemonIncarnation:process.argv[4]};
const manager=new RuntimeAuthProviderProcessManager({workspacePath:root,authScope:{hostId:'fixture-host',hostSessionId:process.argv[2]},persistentOwner:{inventoryRoot:root+'/keeper-inventory',socketRoot:root+'/keeper-sockets',currentAuthority},bridgeNodeExecutablePath:process.execPath,bridgeNodeEnv:{HOME:root,USERPROFILE:root}});
const scope={providerId:'codex',bridgeLaunch:{pluginId:'fixture-auth',dataDir:root,source:{kind:'artifact',digest:${JSON.stringify(artifactDigest)},artifactPath:${JSON.stringify(artifact)}},providerOptions:{},envPassthrough:[],capabilities:{providerInstallation:false,supportsServiceTier:false,permissionModes:['full'],supportsThreadArchive:false,supportsThreadRename:false,fork:'none'}}};
const admittedLaunch={...scope.bridgeLaunch,source:{kind:'artifact',digest:scope.bridgeLaunch.source.digest,byteLength:${artifactSource.byteLength}}};delete admittedLaunch.dataDir;
const canonical=value=>value!==null&&typeof value==='object'?(Array.isArray(value)?value.map(canonical):Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,canonical(v)]))):value;
const {createHash}=await import('node:crypto');
scope.profileId='profile_00000000-0000-4000-8000-000000000001';scope.admittedLaunch=admittedLaunch;scope.attemptPin={version:1,hostId:'fixture-host',providerId:'codex',profileId:scope.profileId,runId:process.argv[5],generation:1,originalOwnerServerEpoch:'00000000-0000-4000-8000-000000000003',originalHostSessionId:process.argv[2],originalEnrollmentId:process.argv[3],originalDaemonIncarnation:process.argv[4],deadlineAt:Date.now()+60000,launchDigest:createHash('sha256').update(JSON.stringify(canonical(admittedLaunch))).digest('hex')};scope.renewalAuthority=null;scope.timing={contextMs:15000,maxNativeMs:60000,cleanupMs:1000};
try{await manager.ensureProvider(scope);const value=await manager.request({...scope,method:'provider/account/profiles/sign-in/context',params:{providerId:'codex',profileId:scope.profileId},resultSchema:z.object({bridgeEpoch:z.string().uuid(),profileFingerprint:z.string()})});const handle=manager.captureProviderHandle(scope);const keeper=handle!==null&&typeof manager.capturedKeeperEvidence==='function'?manager.capturedKeeperEvidence(handle):undefined;process.send?.({admitted:true,value,keeper});}catch{process.send?.({admitted:false});}
setInterval(()=>{},1000);`,
  );
  const daemons: ChildProcess[] = [];
  const keepers: KeeperMetadata[] = [];
  const endpointUrl = new URL(
    "./runtime-auth-keeper-endpoint.ts",
    import.meta.url,
  ).href;
  const cleanupDriver = join(root, "cleanup.mjs");
  async function cleanupKeepers() {
    if (keepers.length === 0) return;
    await writeFile(
      cleanupDriver,
      `import {randomUUID,createHash} from 'node:crypto';
import {RuntimeAuthKeeperPrivateRecoveryClient} from ${JSON.stringify(endpointUrl)};
import {internalProviderAuthKeeperProofFactHashInput} from ${JSON.stringify(import.meta.resolve("@bb/domain/internal-provider-auth-keeper"))};
const currentAuthority={hostId:'fixture-host',currentEnrollmentId:'credential-cleanup',currentHostSessionId:'cleanup-fixture-session',currentDaemonIncarnation:'00000000-0000-4000-8000-000000000013'};
try{for(const keeper of ${JSON.stringify(keepers)}){const client=await RuntimeAuthKeeperPrivateRecoveryClient.open({inventoryRoot:${JSON.stringify(join(root, "keeper-inventory"))},socketRoot:${JSON.stringify(join(root, "keeper-sockets"))},attemptPin:keeper.attemptPin,attemptPinHash:keeper.attemptPinHash,leasePin:keeper.leasePin,leasePinHash:keeper.leasePinHash,currentAuthority});
const grant={grantId:randomUUID(),hostId:currentAuthority.hostId,leaseId:keeper.leasePin.leaseId,leasePinHash:keeper.leasePinHash,originalEnrollmentId:keeper.attemptPin.originalEnrollmentId,currentEnrollmentId:currentAuthority.currentEnrollmentId,currentHostSessionId:currentAuthority.currentHostSessionId,currentDaemonIncarnation:currentAuthority.currentDaemonIncarnation,attemptPinHash:keeper.attemptPinHash,binding:null,expiresAt:Date.now()+30000};
const result=await client.retire(grant);if(result.kind!=='confirmed')throw new Error('Fixture cleanup unconfirmed');const evidence=result.evidence;const proofRef=evidence.kind==='native-retired'?{kind:evidence.kind,id:evidence.terminalProofId}:{kind:evidence.kind,id:evidence.decision.fenceDecisionId};
const fixtureResourceCas={retirementCasId:randomUUID(),attemptPinHash:keeper.attemptPinHash,leasePinHash:keeper.leasePinHash,proofRef,evidenceDigest:createHash('sha256').update(internalProviderAuthKeeperProofFactHashInput(evidence)).digest('hex'),cleanupClaimId:grant.grantId,appliedAt:Date.now()};
const ack=await client.acknowledgeRetirement(fixtureResourceCas);if(!('acknowledged'in ack)||ack.acknowledged!==true)throw new Error('Fixture resource close unconfirmed');}
process.send?.({cleaned:true},()=>process.exit(0));}catch{process.send?.({cleaned:false},()=>process.exit(1));}`,
    );
    const child = spawn(
      process.execPath,
      [
        "--conditions=source",
        "--import",
        import.meta.resolve("tsx"),
        cleanupDriver,
      ],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          USERPROFILE: root,
          NODE_OPTIONS: "",
        },
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      },
    );
    daemons.push(child);
    const result = await new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Fixture cleanup timed out")),
        20000,
      );
      child.once("message", (value: unknown) => {
        clearTimeout(timer);
        resolve(
          value !== null &&
            typeof value === "object" &&
            Reflect.get(value, "cleaned") === true,
        );
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", (code) => {
        if (code !== 0) {
          clearTimeout(timer);
          reject(new Error("Fixture cleanup failed"));
        }
      });
    });
    expect(result).toBe(true);
  }
  onTestFinished(async () => {
    try {
      await rm(alive, { force: true });
      await cleanupKeepers();
      await new Promise((resolve) => setTimeout(resolve, 200));
      const stopped = await readFile(heartbeat, "utf8").catch(() => "");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await readFile(heartbeat, "utf8").catch(() => "")).toBe(stopped);
    } finally {
      for (const child of daemons)
        if (child.exitCode === null && child.signalCode === null)
          await new Promise<void>((resolve, reject) => {
            const exited = () => {
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(() => {
              child.off("exit", exited);
              reject(new Error("Owned fixture daemon exit not observed"));
            }, 3000);
            child.once("exit", exited);
            child.kill("SIGKILL");
          });
      await rm(alive, { force: true });
      await writeFile(
        join(root, "test-resource-retention.json"),
        JSON.stringify(
          {
            root,
            observedAt: Date.now(),
            testWorkerPid: process.pid,
            reason:
              "Actual fixture daemons exited; native keeper ownership handled by real cleanup proof/ACK, preserve inventory until scoped native child-exit verification. NOTnativeproof",
            keepers: keepers.map((item) => ({
              attemptPin: item.attemptPin,
              attemptPinHash: item.attemptPinHash,
              leasePin: item.leasePin,
              leasePinHash: item.leasePinHash,
            })),
          },
          null,
          2,
        ) + "\n",
        { mode: 0o600 },
      );
      console.info("Retained orphan test-only inventory", root);
    }
  });
  async function run(session: string) {
    const replacement = session === "replacement-session";
    const child = spawn(
      process.execPath,
      [
        "--conditions=source",
        "--import",
        import.meta.resolve("tsx"),
        driver,
        session,
        replacement ? "credential-replacement" : "credential-original",
        replacement
          ? "00000000-0000-4000-8000-000000000012"
          : "00000000-0000-4000-8000-000000000011",
        replacement ? "attempt-replacement" : "attempt-original",
      ],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          USERPROFILE: root,
          NODE_OPTIONS: "",
        },
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      },
    );
    daemons.push(child);
    let stderr = "";
    child.stderr?.on("data", (value) => {
      stderr += String(value);
    });
    const result = await new Promise<DriverResult>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Fixture daemon timed out: " + stderr)),
        25_000,
      );
      child.once("message", (value: DriverResult) => {
        clearTimeout(timer);
        resolve(value);
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("Fixture daemon exited: " + stderr));
      });
    });
    if (result.keeper !== undefined && result.keeper !== null)
      keepers.push(result.keeper);
    return { child, result };
  }
  const pulses = async () => (await readFile(heartbeat, "utf8")).length;
  return { root, starts, run, pulses };
}

it.each([
  {
    name: "surviving writer",
    leaderExits: false,
  },
  {
    name: "surviving grandchild writer after direct leader exit",
    leaderExits: true,
  },
])(
  "denies replacement admission after actual daemon death until its $name has trusted retirement proof",
  async ({ leaderExits }) => {
    const f = await fixture(leaderExits);
    const original = await f.run("original-session");
    expect(original.result.admitted).toBe(true);
    const before = await f.pulses();
    const exited = new Promise((resolve) => original.child.once("exit", resolve));
    original.child.kill("SIGKILL");
    await exited;
    await expect.poll(f.pulses).toBeGreaterThan(before);
    const replacement = await f.run("replacement-session");
    expect(replacement.result.admitted).toBe(false);
    expect((await readFile(f.starts, "utf8")).trim().split("\n")).toHaveLength(1);
  },
  45_000,
);
