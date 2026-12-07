import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  open,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  internalProviderAuthKeeperNoCreateFencePayloadSchema,
  internalProviderAuthKeeperNoCreateDecisionSchema,
  internalProviderAuthKeeperSpawnFenceSchema,
} from "@bb/domain/internal-provider-auth-keeper";
import {
  internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate,
  internal_DO_NOT_USE_runtimeAuthKeeperInstallEffectRecord,
  internal_DO_NOT_USE_runtimeAuthKeeperReadNoCreateDecision,
} from "./runtime-auth-keeper-inventory.js";

const capability = "1".repeat(64);
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "bb-keeper-effect-record-"));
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
  const spawn = internalProviderAuthKeeperSpawnFenceSchema.parse({
    version: 2,
    kind: "spawn-admitted",
    attemptPinHash: payload.attemptPinHash,
    leasePinHash: payload.leasePinHash,
    keeperIncarnation: randomUUID(),
    anchorIncarnation: randomUUID(),
    workerIncarnation: randomUUID(),
    workerReadyAdmissionNonceDigest: "c".repeat(64),
  });
  return { root, directory, payload, spawn, vectors };
}
const install = internal_DO_NOT_USE_runtimeAuthKeeperInstallEffectRecord;
const readDecision = internal_DO_NOT_USE_runtimeAuthKeeperReadNoCreateDecision;
it("matches independent no-create digest and seal bytes only after fixed-destination membership", async () => {
  const f = await fixture();
  try {
    const known = internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate(
      f.vectors.payload,
      capability,
    );
    if (!("payload" in known)) throw new Error("Expected known sealed fixture");
    expect(known.decision.winnerCommitDigest).toBe(f.vectors.fenceSha256);
    expect(known.decision.mac).toBe(f.vectors.decisionMac);
    const sealed = internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate(
      f.payload,
      capability,
    );
    if (!("payload" in sealed))
      throw new Error("Expected fresh sealed fixture");
    await writeFile(
      join(f.directory, "signed-but-uninstalled"),
      JSON.stringify(sealed),
      { mode: 0o600 },
    );
    await expect(
      readDecision({
        directory: f.directory,
        capability,
        attemptPinHash: f.payload.attemptPinHash,
        leasePinHash: f.payload.leasePinHash,
        stopAt: performance.now() + 5000,
      }),
    ).rejects.toThrow();
    const result = await install({
      directory: f.directory,
      record: sealed,
      capability,
      stopAt: performance.now() + 5000,
    });
    expect(result.installed).toBe(true);
    const decision = await readDecision({
      directory: f.directory,
      capability,
      attemptPinHash: f.payload.attemptPinHash,
      leasePinHash: f.payload.leasePinHash,
      stopAt: performance.now() + 5000,
    });
    expect(decision.winnerCommitDigest).toBe(
      sealed.decision.winnerCommitDigest,
    );
    expect(decision.mac).toBe(sealed.decision.mac);
    expect(decision.fenceDecisionId).toBe(f.payload.fenceDecisionId);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
it("denies an invalid seal before installing any fixed winner", async () => {
  const f = await fixture();
  try {
    const sealed = internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate(
      f.payload,
      capability,
    );
    if (!("payload" in sealed)) throw new Error("Expected sealed fixture");
    await expect(
      install({
        directory: f.directory,
        record: {
          ...sealed,
          decision: { ...sealed.decision, mac: "0".repeat(64) },
        },
        capability,
        stopAt: performance.now() + 5000,
      }),
    ).rejects.toThrow();
    expect(existsSync(join(f.directory, "effect-fence"))).toBe(false);
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
it("does not replace a SPAWN winner with a staged signed no-create loser", async () => {
  const f = await fixture();
  try {
    const sealed = internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate(
      f.payload,
      capability,
    );
    await install({
      directory: f.directory,
      record: f.spawn,
      capability,
      stopAt: performance.now() + 5000,
    });
    const before = await readFile(join(f.directory, "effect-fence"));
    const staged = await open(
      join(f.directory, "losing-signed-candidate"),
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await staged.writeFile(JSON.stringify(sealed));
      await staged.sync();
    } finally {
      await staged.close();
    }
    const result = await install({
      directory: f.directory,
      record: sealed,
      capability,
      stopAt: performance.now() + 5000,
    });
    expect(result.installed).toBe(false);
    expect(await readFile(join(f.directory, "effect-fence"))).toEqual(before);
    await expect(
      readDecision({
        directory: f.directory,
        capability,
        attemptPinHash: f.payload.attemptPinHash,
        leasePinHash: f.payload.leasePinHash,
        stopAt: performance.now() + 5000,
      }),
    ).rejects.toThrow();
  } finally {
    await rm(f.root, { recursive: true, force: true });
  }
});
const childResultSchema = z.strictObject({
  kind: z.literal("done"),
  installed: z.boolean(),
  winner: z.enum(["spawn-admitted", "no-create"]),
});
async function competitor(driver: string, config: object) {
  const child = spawn(
    process.execPath,
    ["--conditions=source", "--import", import.meta.resolve("tsx"), driver],
    {
      env: { ...process.env, NODE_OPTIONS: "", HOME: join(driver, "..") },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  child.stdout?.on("data", () => undefined);
  child.stderr?.on("data", () => undefined);
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );
  let next: {
    resolve(value: unknown): void;
    reject(error: Error): void;
  } | null = null;
  const queue: unknown[] = [];
  child.on("message", (value: unknown) => {
    if (next !== null) {
      const pending = next;
      next = null;
      pending.resolve(value);
    } else queue.push(value);
  });
  child.on("error", () => {
    next?.reject(new Error("Effect fixture child unavailable"));
    next = null;
  });
  const receive = () =>
    new Promise<unknown>((resolve, reject) => {
      if (queue.length > 0) {
        resolve(queue.shift());
        return;
      }
      const timer = setTimeout(() => {
        if (next !== null) {
          next = null;
          reject(new Error("Effect fixture child timeout"));
        }
      }, 5000);
      next = {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });
  child.send(config);
  expect(await receive()).toEqual({ kind: "ready" });
  return {
    child,
    closed,
    go: () => child.send({ kind: "go" }),
    receive,
    close: async () => {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await closed;
    },
  };
}
async function driverFile(root: string) {
  const driver = join(root, "effect-driver.mjs");
  const moduleUrl = pathToFileURL(
    fileURLToPath(
      new URL("./runtime-auth-keeper-inventory.ts", import.meta.url),
    ),
  ).href;
  await writeFile(
    driver,
    `import {internal_DO_NOT_USE_runtimeAuthKeeperInstallEffectRecord as install,internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate as seal} from ${JSON.stringify(moduleUrl)};
process.once('message',config=>{const record=config.role==='no-create'?seal(config.payload,config.capability):config.spawn;process.send({kind:'ready'});process.once('message',async()=>{try{const result=await install({directory:config.directory,record,capability:config.capability,stopAt:performance.now()+5000});process.send({kind:'done',installed:result.installed,winner:'payload'in result.record?'no-create':'spawn-admitted'});if(config.hold)setInterval(()=>{},1000);else process.disconnect();}catch{process.send({kind:'failed'});process.disconnect();}});});`,
  );
  return driver;
}
it.each(["spawn-first", "no-create-first", "concurrent"] as const)(
  "keeps one immutable effect winner across actual process contenders: %s",
  async (order) => {
    const f = await fixture();
    let first: Awaited<ReturnType<typeof competitor>> | null = null;
    let second: Awaited<ReturnType<typeof competitor>> | null = null;
    try {
      const driver = await driverFile(f.root);
      first = await competitor(driver, {
        directory: f.directory,
        role: "spawn",
        payload: f.payload,
        spawn: f.spawn,
        capability,
        hold: false,
      });
      second = await competitor(driver, {
        directory: f.directory,
        role: "no-create",
        payload: f.payload,
        spawn: f.spawn,
        capability,
        hold: false,
      });
      let a: unknown;
      let b: unknown;
      if (order === "spawn-first") {
        first.go();
        a = await first.receive();
        second.go();
        b = await second.receive();
      } else if (order === "no-create-first") {
        second.go();
        b = await second.receive();
        first.go();
        a = await first.receive();
      } else {
        first.go();
        second.go();
        [a, b] = await Promise.all([first.receive(), second.receive()]);
      }
      const results = [childResultSchema.parse(a), childResultSchema.parse(b)];
      expect(results.filter((result) => result.installed)).toHaveLength(1);
      expect(new Set(results.map((result) => result.winner)).size).toBe(1);
      if (order === "spawn-first")
        expect(results[0]?.winner).toBe("spawn-admitted");
      if (order === "no-create-first")
        expect(results[0]?.winner).toBe("no-create");
    } finally {
      await first?.close();
      await second?.close();
      await rm(f.root, { recursive: true, force: true });
    }
  },
);
it("retains the complete signed installed decision after its creator dies before any external attestation", async () => {
  const f = await fixture();
  let actor: Awaited<ReturnType<typeof competitor>> | null = null;
  try {
    const driver = await driverFile(f.root);
    actor = await competitor(driver, {
      directory: f.directory,
      role: "no-create",
      payload: f.payload,
      spawn: f.spawn,
      capability,
      hold: true,
    });
    actor.go();
    expect(childResultSchema.parse(await actor.receive())).toMatchObject({
      installed: true,
      winner: "no-create",
    });
    actor.child.kill("SIGKILL");
    await actor.closed;
    const decision = await readDecision({
      directory: f.directory,
      capability,
      attemptPinHash: f.payload.attemptPinHash,
      leasePinHash: f.payload.leasePinHash,
      stopAt: performance.now() + 5000,
    });
    const expected = internal_DO_NOT_USE_runtimeAuthKeeperSealNoCreate(
      f.payload,
      capability,
    );
    if (!("payload" in expected))
      throw new Error("Expected fresh sealed fixture");
    expect(decision.fenceDecisionId).toBe(f.payload.fenceDecisionId);
    expect(decision.winnerCommitDigest).toBe(
      expected.decision.winnerCommitDigest,
    );
    expect(decision.mac).toBe(expected.decision.mac);
  } finally {
    await actor?.close();
    await rm(f.root, { recursive: true, force: true });
  }
});
