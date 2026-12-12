import { afterEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  migrations,
  createAutomation,
  claimAutomationScheduledRun,
  getAutomationTeamDispatch,
  listAutomationRuns,
  getAutomation,
  setAutomationEnabled,
  parseAutomationExecution,
} from "./data.js";
import {
  executeAgentRun,
  reconcileRunningAutomationRuns,
  type AgentRunApi,
  type ReconcileApi,
} from "./run.js";
const clean: Array<() => void> = [];
afterEach(() => {
  while (clean.length) clean.pop()?.();
});
function fixture(once = false, graphRevision?: number) {
  const directory = mkdtempSync(join(tmpdir(), "automation-team-")),
    path = join(directory, "plugin.sqlite");
  let db = new Database(path);
  for (const migration of migrations) db.exec(migration);
  clean.push(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const execution = {
    mode: "agent" as const,
    team: { teamId: "team-a", revision: 1 },
    prompt: "Do scoped work",
    providerId: "codex",
    model: "model-a",
    reasoningLevel: "medium",
    permissionMode: "accept-edits" as const,
    environment: { type: "project-default" as const },
  };
  const automation = createAutomation(db, {
    projectId: "project-a",
    name: "Team scheduled work",
    enabled: true,
    trigger: once
      ? { triggerType: "once", runAt: 1000 }
      : {
          triggerType: "schedule",
          cron: "* * * * *",
          timezone: "America/New_York",
        },
    runMode: "agent",
    execution,
    origin: "human",
    createdByThreadId: null,
    nextRunAt: 1000,
  });
  const claim = claimAutomationScheduledRun(db, {
    automationId: automation.id,
    expectedNextRunAt: 1000,
    newNextRunAt: once ? null : 61000,
    now: 1000,
  });
  if (!claim.advanced) throw new Error("Missing occurrence");
  let lost = true,
    teamPresent = true,
    disableDuringRead = false;
  const accepted = new Map<string, string>(),
    requests: Array<Parameters<AgentRunApi["sdk"]["threads"]["spawn"]>[0]> = [];
  const bb: AgentRunApi & ReconcileApi = {
    realtime: { publish: () => {} },
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    sdk: {
      experimental_agentTeams: {
        async list(options) {
          if (disableDuringRead)
            setAutomationEnabled(db, {
              projectId: automation.projectId,
              automationId: automation.id,
              enabled: false,
              nextRunAt: null,
              lastError: null,
            });
          return {
            ...(graphRevision && options.controllerRoute
              ? {
                  controllerRoute: {
                    teamId: "team-a",
                    revision: graphRevision,
                  },
                }
              : {}),
            teams: teamPresent
              ? [
                  {
                    id: "team-a",
                    revision: 1,
                    projectId: "project-a",
                    edges: [],
                    ...(graphRevision
                      ? {
                          execution: {
                            mode: "graph-v1",
                            graph: { version: 2 },
                          },
                        }
                      : {}),
                  },
                ]
              : [],
            binding: {
              projectId: "project-a",
              teamId: teamPresent ? "team-a" : "other",
            },
          };
        },
      },
      threads: {
        async spawn(args) {
          requests.push(args);
          const key = args.clientMutationId!;
          if (!accepted.has(key)) accepted.set(key, "thread-once");
          if (lost) throw new Error("Synthetic accepted response lost");
          return {
            id: accepted.get(key),
            archivedAt: null,
            deletedAt: null,
            status: "active",
          };
        },
        async get() {
          return {
            id: "thread-once",
            archivedAt: null,
            deletedAt: null,
            status: "active",
          };
        },
        async send() {
          return {};
        },
        queue: {
          async list() {
            return [];
          },
        },
      },
    },
  };
  return {
    get db() {
      return db;
    },
    automation: claim.automation,
    execution,
    run: claim.run,
    bb,
    accepted,
    requests,
    setLost: (value: boolean) => (lost = value),
    setTeam: (value: boolean) => (teamPresent = value),
    disableDuringRead: () => (disableDuringRead = true),
    reopen() {
      db.close();
      db = new Database(path);
    },
  };
}
it("dispatches a claimed one-shot team occurrence once despite its automatic disarm", async () => {
  const f = fixture(true);
  f.setLost(false);
  const failure = vi.fn();
  expect(getAutomation(f.db, f.automation.id)?.enabled).toBe(false);
  await executeAgentRun(f.bb, f.db, {
    automation: f.automation,
    run: f.run,
    execution: f.execution,
    onFailure: failure,
  });
  expect(failure).not.toHaveBeenCalled();
  expect(f.requests).toHaveLength(1);
  f.reopen();
  expect(getAutomation(f.db, f.automation.id)?.nextRunAt).toBeNull();
  expect(
    claimAutomationScheduledRun(f.db, {
      automationId: f.automation.id,
      expectedNextRunAt: 1000,
      newNextRunAt: null,
      now: 2000,
    }).advanced,
  ).toBe(false);
});
it.each([undefined, 1])(
  "one scheduled occurrence reuses the same team revision and message IDs after accepted response loss and SQLite reopen (%s)",
  async (graphRevision) => {
    const f = fixture(false, graphRevision),
      failure = vi.fn();
    await executeAgentRun(f.bb, f.db, {
      automation: f.automation,
      run: f.run,
      execution: f.execution,
      onFailure: failure,
    });
    expect(f.accepted.size).toBe(1);
    expect(failure).not.toHaveBeenCalled();
    expect(getAutomationTeamDispatch(f.db, f.run.id)).not.toBeNull();
    expect(
      listAutomationRuns(f.db, { automationId: f.automation.id, limit: 10 })[0]
        .threadId,
    ).toBeNull();
    f.reopen();
    f.setLost(false);
    f.setTeam(false);
    await reconcileRunningAutomationRuns(f.bb, f.db, new Set([f.run.id]));
    expect(f.accepted.size).toBe(1);
    expect(f.requests).toHaveLength(2);
    expect(f.requests[0]).toEqual(f.requests[1]);
    expect(f.requests[0].expectedProjectTeam).toEqual({
      teamId: "team-a",
      revision: 1,
    });
    expect(
      listAutomationRuns(f.db, { automationId: f.automation.id, limit: 10 })[0]
        .threadId,
    ).toBe("thread-once");
    expect(
      claimAutomationScheduledRun(f.db, {
        automationId: f.automation.id,
        expectedNextRunAt: 1000,
        newNextRunAt: 61000,
        now: 2000,
      }).advanced,
    ).toBe(false);
  },
);
it.each(["removed", "disabled", "disabled once", "stale controller"] as const)(
  "a %s assigned team configuration never falls back to normal agent spawn",
  async (kind) => {
    const f = fixture(
      kind === "disabled once",
      kind === "stale controller" ? 2 : undefined,
    );
    f.setLost(false);
    if (kind === "removed") f.setTeam(false);
    else if (kind !== "stale controller") f.disableDuringRead();
    const failure = vi.fn();
    await executeAgentRun(f.bb, f.db, {
      automation: f.automation,
      run: f.run,
      execution: f.execution,
      onFailure: failure,
    });
    expect(f.requests).toHaveLength(0);
    expect(failure).toHaveBeenCalledTimes(1);
    expect(getAutomation(f.db, f.automation.id)).not.toBeNull();
    expect(parseAutomationExecution(f.automation.execution).mode).toBe("agent");
  },
);
