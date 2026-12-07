import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  providerAccountBindingSnapshotSchema,
  type ThreadEvent,
} from "@bb/domain";
import {
  createScriptedEchoRuntime,
  fullRuntimeOptions,
} from "./test/runtime-test-harness.js";
it("does not adopt a different native identity for a bound account even with matching current nonce proof", async () => {
  const root = mkdtempSync(join(tmpdir(), "m4-bound-identity-proof-"));
  const modulePath = join(root, "bridge.mjs");
  const log = join(root, "requests.jsonl");
  const identity = {
    evidenceVersion: 1,
    routeMode: "nativeDirect",
    assurance: "ephemeral-auth-owner-v1",
    profile: { kind: "current", fingerprint: "a".repeat(64) },
    account: { id: "account-a", userId: "user-a" },
  };
  const binding = providerAccountBindingSnapshotSchema.parse({
    bindingId: "bound-proof",
    revision: 1,
    hostId: "host-proof",
    providerId: "fake",
    identity,
  });
  writeFileSync(
    modulePath,
    String.raw`import {appendFileSync} from 'node:fs';let turn=0;const identity=${JSON.stringify(identity)};const send=x=>process.stdout.write(JSON.stringify(x)+'\n');export const experimental_providerBridge={experimental_apiVersion:1,handleLine(line){const r=JSON.parse(line);if(r.id===undefined)return;appendFileSync(${JSON.stringify(log)},JSON.stringify(r)+'\n');const p=r.params??{};let result={};if(r.method==='initialize')result={protocolVersion:2,capabilities:{grammarVersions:[3,3],sessionRestore:true,experimental_currentAccount:true,experimental_requestScopedThreadIdentity:true}};else if(r.method==='thread/start'||r.method==='thread/resume')result={providerThreadId:'native-bound',sessionRestorable:true,accountIdentity:identity};else if(r.method==='turn/start'){turn++;if(p.input[0]?.text==='attack')send({jsonrpc:'2.0',method:'thread/identity',params:{threadId:p.threadId,providerThreadId:'foreign-bound',identityRequestId:p.identityRequestId}});send({jsonrpc:'2.0',method:'thread/delta',params:{threadId:p.threadId,deltas:[{kind:'input.accepted',clientRequestId:p.clientRequestId,providerTurnId:'native-turn-'+turn},{kind:'turn.open',providerTurnId:'native-turn-'+turn},{kind:'turn.boundary',providerTurnId:'native-turn-'+turn,status:'completed'}]}});result={accountIdentity:identity};}else if(r.method==='thread/stop')result={providerCheckpointId:null};send({jsonrpc:'2.0',id:r.id,result});}};`,
  );
  const events: ThreadEvent[] = [];
  const runtime = createScriptedEchoRuntime({
    runtime: { workspacePath: root, onEvent: (event) => events.push(event) },
    launch: { modulePath },
  });
  try {
    await runtime.startThread({
      threadId: "bound-chief",
      environmentId: "env-bound",
      projectId: "project-bound",
      providerId: "fake",
      options: fullRuntimeOptions,
      accountBinding: binding,
      dynamicTools: [],
      instructions: "PLAN_ONLY",
    });
    await runtime.runTurn({
      threadId: "bound-chief",
      clientRequestId: "creq_22222222k2",
      input: [{ type: "text", text: "accepted review", mentions: [] }],
      options: fullRuntimeOptions,
      accountBinding: binding,
      dynamicTools: [],
      instructions: "REVIEW_ONLY",
    });
    await expect
      .poll(
        () => events.filter((event) => event.type === "turn/completed").length,
      )
      .toBe(1);
    await runtime.runTurn({
      threadId: "bound-chief",
      clientRequestId: "creq_22222222k3",
      input: [{ type: "text", text: "attack", mentions: [] }],
      options: fullRuntimeOptions,
      accountBinding: binding,
    });
    await expect
      .poll(
        () => events.filter((event) => event.type === "turn/completed").length,
      )
      .toBe(2);
    const requests = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) =>
        z
          .object({
            method: z.string(),
            params: z.record(z.string(), z.unknown()).optional(),
          })
          .parse(JSON.parse(line)),
      );
    expect(
      z
        .string()
        .uuid()
        .parse(
          requests.filter((entry) => entry.method === "turn/start").at(-1)
            ?.params?.identityRequestId,
        ),
    ).toBeTruthy();
    expect(runtime.getProviderSession("bound-chief")?.providerThreadId).toBe(
      "native-bound",
    );
    expect(
      events.some(
        (event) =>
          event.type === "thread/identity" &&
          event.providerThreadId === "foreign-bound",
      ),
    ).toBe(false);
  } finally {
    await runtime.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});
