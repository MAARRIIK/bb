import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { agentTeamDefinitionSchema } from "@bb/domain";
import { createMigratedConnection } from "../src/testing.js";
import { upsertHost } from "../src/data/hosts.js";
import { createProject } from "../src/data/projects.js";
import { createThread } from "../src/data/threads.js";
import { noopNotifier } from "../src/notifier.js";
import {
  claimProjectAttachments,
  claimUnreadyProjectAttachmentDeletion,
  getProjectAttachment,
  recordProjectAttachment,
  PROJECT_ATTACHMENT_GRACE_MS,
} from "../src/data/project-attachments.js";
import {
  agentTeamChatIntents,
  agentTeamChatSourceAttachmentRefs,
  agentTeams,
  environments,
  projectAttachmentBackfills,
  projectAttachmentThreads,
} from "../src/schema.js";
import type { DbConnection } from "../src/connection.js";

const open: DbConnection[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.$client.close();
});

function setup() {
  const db = createMigratedConnection();
  open.push(db);
  const host = upsertHost(db, noopNotifier, { name: "host" });
  const project = createProject(db, noopNotifier, {
    name: "source",
    source: { type: "local_path", hostId: host.id, path: "/tmp/source-pins" },
  }).project;
  const other = createProject(db, noopNotifier, {
    name: "files/other.txt",
    source: { type: "local_path", hostId: host.id, path: "/tmp/other-pins" },
  }).project;
  db.insert(environments)
    .values({
      id: "pin-env",
      projectId: project.id,
      hostId: host.id,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  const origin = createThread(db, noopNotifier, {
    projectId: project.id,
    environmentId: "pin-env",
    providerId: "codex",
    status: "idle",
  });
  const team = agentTeamDefinitionSchema.parse({
    id: "team-pins",
    name: "Team",
    projectId: project.id,
    revision: 1,
    entryRoleId: "lead",
    instructions: { rules: "", revision: 0 },
    limits: { maxConcurrentExecutions: 1, maxTasks: 2, maxDepth: 1 },
    roles: [
      {
        id: "lead",
        name: "lead",
        kind: "orchestrator",
        providerId: "codex",
        model: "model",
        reasoningLevel: "medium",
        permissionMode: "full",
        accountBindingId: null,
        instructions: { systemPrompt: "", rules: "", revision: 0 },
        delegation: {
          enabled: false,
          allowedRoleIds: [],
          maxChildren: 0,
          maxConcurrentChildren: 0,
        },
      },
    ],
    edges: [],
  });
  db.insert(agentTeams)
    .values({
      id: team.id,
      projectId: project.id,
      revision: 1,
      name: team.name,
      definition: team,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  for (const id of [project.id, other.id])
    db.insert(projectAttachmentBackfills)
      .values({
        projectId: id,
        phase: "done",
        threadCursor: "",
        inputCursor: 0,
        inputId: "",
        inputSequence: 0,
        attemptedAt: 1,
      })
      .run();
  const intent = (
    id: string,
    preparationState: "pending" | "resolving" | "prepared",
  ) => {
    const preparation =
      preparationState === "resolving"
        ? {
            preparationGeneration: 1,
            preparationClaimToken: "claim",
            preparationLeaseUntil: 100,
          }
        : preparationState === "prepared"
          ? {
              preparationGeneration: 1,
              executionInput: [
                {
                  type: "text" as const,
                  text: "files/ready.txt",
                  mentions: [],
                },
              ],
              executionHash: "b".repeat(64),
              preparationCompletedClaimToken: "claim",
              preparationCompletedAt: 2,
            }
          : {};
    db.insert(agentTeamChatIntents)
      .values({
        id,
        projectId: project.id,
        originThreadId: origin.id,
        clientMessageId: id,
        queuedMessageId: id,
        sourceInput: [{ type: "text", text: "source", mentions: [] }],
        sourceHash: "a".repeat(64),
        teamId: team.id,
        teamRevision: 1,
        snapshot: team,
        roleAccountBindings: {},
        originHostId: host.id,
        originEnvironmentIntent: { type: "reuse", environmentId: "pin-env" },
        permissionCeiling: "full",
        routeHash: "c".repeat(64),
        preparationState,
        createdAt: 1,
        updatedAt: 1,
        ...preparation,
      })
      .run();
  };
  const pin = (intentId: string, storedPath: string) => {
    const row = db
      .select()
      .from(agentTeamChatIntents)
      .where(eq(agentTeamChatIntents.id, intentId))
      .get()!;
    db.update(agentTeamChatIntents)
      .set({
        sourceInput: [
          ...row.sourceInput,
          { type: "localFile", path: storedPath, sourceProjectId: project.id },
        ],
      })
      .where(eq(agentTeamChatIntents.id, intentId))
      .run();
    db.insert(agentTeamChatSourceAttachmentRefs)
      .values({ intentId, sourceProjectId: project.id, storedPath })
      .run();
  };
  const record = (
    projectId: string,
    storedPath: string,
    readyAt: number | null,
  ) =>
    recordProjectAttachment(db, {
      projectId,
      storedPath,
      originalName: storedPath,
      mimeType: "text/plain",
      sizeBytes: 5,
      createdAt: 1,
      readyAt,
    });
  return { db, project, other, intent, pin, record };
}

describe("team source attachment pins", () => {
  it.each(["pending", "resolving", "prepared"] as const)(
    "protects ready and unready files during %s and releases after cancellation",
    (state) => {
      const { db, project, intent, pin, record } = setup();
      intent("intent", state);
      pin("intent", "files/ready.txt");
      pin("intent", "files/unready.txt");
      const ready = record(project.id, "files/ready.txt", 2);
      const unready = record(project.id, "files/unready.txt", null);
      expect(
        claimProjectAttachments(
          db,
          project.id,
          PROJECT_ATTACHMENT_GRACE_MS + 10,
        ),
      ).toEqual([]);
      claimUnreadyProjectAttachmentDeletion(db, {
        attachmentId: unready.id,
        claimedAt: 10,
      });
      expect(
        getProjectAttachment(db, project.id, "files/unready.txt")
          ?.deletionClaimedAt,
      ).toBeNull();
      expect(db.select().from(projectAttachmentThreads).all()).toEqual([]);
      db.update(agentTeamChatIntents)
        .set({ state: "cancelled", cancelledReason: "deleted" })
        .where(eq(agentTeamChatIntents.id, "intent"))
        .run();
      expect(
        claimProjectAttachments(
          db,
          project.id,
          PROJECT_ATTACHMENT_GRACE_MS + 10,
        )
          .map((row) => row.id)
          .sort(),
      ).toEqual([ready.id, unready.id].sort());
    },
  );
  it("allows the failed-write cleanup after the last pin is cancelled", () => {
    const { db, project, intent, pin, record } = setup();
    intent("intent", "pending");
    pin("intent", "files/failed.txt");
    const unready = record(project.id, "files/failed.txt", null);
    claimUnreadyProjectAttachmentDeletion(db, {
      attachmentId: unready.id,
      claimedAt: 10,
    });
    expect(
      getProjectAttachment(db, project.id, "files/failed.txt")
        ?.deletionClaimedAt,
    ).toBeNull();
    db.update(agentTeamChatIntents)
      .set({ state: "cancelled", cancelledReason: "deleted" })
      .where(eq(agentTeamChatIntents.id, "intent"))
      .run();
    claimUnreadyProjectAttachmentDeletion(db, {
      attachmentId: unready.id,
      claimedAt: 20,
    });
    expect(
      getProjectAttachment(db, project.id, "files/failed.txt")
        ?.deletionClaimedAt,
    ).toBe(20);
  });
  it("protects late inventory only for the referenced project and path", () => {
    const { db, project, other, intent, pin, record } = setup();
    intent("intent", "pending");
    pin("intent", "files/legacy.txt");
    expect(
      claimProjectAttachments(db, project.id, PROJECT_ATTACHMENT_GRACE_MS + 10),
    ).toEqual([]);
    const late = record(project.id, "files/legacy.txt", 2);
    const unrelated = record(project.id, "files/other.txt", 2);
    const otherProject = record(other.id, "files/legacy.txt", 2);
    expect(
      claimProjectAttachments(
        db,
        project.id,
        PROJECT_ATTACHMENT_GRACE_MS + 10,
      ).map((row) => row.id),
    ).toEqual([unrelated.id]);
    expect(
      claimProjectAttachments(
        db,
        other.id,
        PROJECT_ATTACHMENT_GRACE_MS + 10,
      ).map((row) => row.id),
    ).toEqual([otherProject.id]);
    expect(
      getProjectAttachment(db, project.id, "files/legacy.txt")
        ?.deletionClaimedAt,
    ).toBeNull();
    expect(late.projectId).toBe(project.id);
    expect(db.select().from(projectAttachmentThreads).all()).toEqual([]);
  });
});
