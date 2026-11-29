import { z } from "zod";
import type { GroupResult } from "./contracts.js";

export interface NativeRpc {
  request(method: string, params: Record<string, unknown>): Promise<unknown>;
}

export class NativeRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

const projectSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  metadata: z.record(z.string(), z.string()),
});
const projectListSchema = z.object({
  data: z.array(projectSchema),
  nextCursor: z.string().nullable(),
});
const threadReadSchema = z.object({
  thread: z.object({
    id: z.string(),
    projectId: z.string().nullable(),
  }),
});

export async function groupCodexConversation(
  rpc: NativeRpc,
  input: { sessionId: string; folderName: string },
): Promise<GroupResult> {
  try {
    const { thread } = threadReadSchema.parse(
      await rpc.request("thread/read", {
        threadId: input.sessionId,
        includeTurns: false,
      }),
    );
    if (thread.id !== input.sessionId)
      throw new Error("Codex returned a different conversation");
    if (thread.projectId !== null) {
      return {
        status: "preserved",
        projectId: thread.projectId,
        reason: "Conversation already belongs to a native project.",
      };
    }
    let project: z.infer<typeof projectSchema> | undefined;
    let cursor: string | null = null;
    const visited = new Set<string>();
    do {
      const page = projectListSchema.parse(
        await rpc.request("project/list", { cursor, limit: 100 }),
      );
      project = page.data.find(
        (item) =>
          item.name === input.folderName &&
          item.metadata["bb.owner"] === "native-session-folders",
      );
      cursor = page.nextCursor;
      if (cursor !== null) {
        if (visited.has(cursor))
          throw new Error("Codex repeated a project cursor");
        visited.add(cursor);
      }
    } while (project === undefined && cursor !== null);
    if (project === undefined) {
      const created = z.object({ project: projectSchema }).parse(
        await rpc.request("project/create", {
          name: input.folderName,
          roots: [],
          metadata: { "bb.owner": "native-session-folders" },
          idempotencyKey: `bb.native-session-folders:${input.folderName}`,
        }),
      );
      project = created.project;
    }
    await rpc.request("thread/metadata/update", {
      threadId: input.sessionId,
      projectId: project.id,
    });
    const verified = threadReadSchema.parse(
      await rpc.request("thread/read", {
        threadId: input.sessionId,
        includeTurns: false,
      }),
    );
    if (
      verified.thread.id !== input.sessionId ||
      verified.thread.projectId !== project.id
    ) {
      throw new Error("Codex did not persist the project assignment");
    }
    return { status: "grouped", projectId: project.id, reason: null };
  } catch (error) {
    if (error instanceof NativeRpcError && error.code === -32601) {
      return {
        status: "unsupported",
        projectId: null,
        reason:
          "This Codex CLI does not support native project assignment. Update Codex and retry.",
      };
    }
    throw error;
  }
}
