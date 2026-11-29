import { describe, expect, it } from "vitest";
import {
  groupCodexConversation,
  NativeRpcError,
  type NativeRpc,
} from "./codex.js";

const input = {
  sessionId: "01a226d3-9471-7992-b0ab-3836c0bb4956",
  folderName: "AI IDE",
};
const project = {
  id: "native-project",
  name: "AI IDE",
  metadata: { "bb.owner": "native-session-folders" },
};

function nativeServer(
  options: { assigned?: string; existing?: boolean; failUpdate?: boolean } = {},
) {
  let assigned = options.assigned ?? null;
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const rpc: NativeRpc = {
    async request(method, params) {
      calls.push({ method, params });
      if (method === "thread/read")
        return {
          thread: {
            id: input.sessionId,
            projectId: assigned,
            cwd: "/real/workspace",
          },
        };
      if (method === "project/list")
        return { data: options.existing ? [project] : [], nextCursor: null };
      if (method === "project/create") return { project };
      if (method === "thread/metadata/update") {
        if (options.failUpdate) throw new Error("Native database is busy");
        assigned = project.id;
        return {};
      }
      throw new Error(`Unexpected method: ${method}`);
    },
  };
  return { rpc, calls };
}

describe("native Codex grouping", () => {
  it("creates a native project once, assigns the exact session and verifies persistence without changing cwd", async () => {
    const { rpc, calls } = nativeServer();
    expect(await groupCodexConversation(rpc, input)).toEqual({
      status: "grouped",
      projectId: project.id,
      reason: null,
    });
    expect(
      calls.find((call) => call.method === "project/create")?.params,
    ).toEqual({
      name: "AI IDE",
      roots: [],
      metadata: project.metadata,
      idempotencyKey: "bb.native-session-folders:AI IDE",
    });
    expect(
      calls.find((call) => call.method === "thread/metadata/update")?.params,
    ).toEqual({ threadId: input.sessionId, projectId: project.id });
    expect(
      calls.some(
        (call) =>
          "cwd" in call.params ||
          call.method === "thread/start" ||
          call.method === "thread/resume",
      ),
    ).toBe(false);
    expect((await groupCodexConversation(rpc, input)).status).toBe("preserved");
    expect(
      calls.filter((call) => call.method === "project/create"),
    ).toHaveLength(1);
  });

  it("reuses the managed project and does not modify a manually assigned conversation", async () => {
    const managed = nativeServer({ existing: true });
    await groupCodexConversation(managed.rpc, input);
    expect(managed.calls.some((call) => call.method === "project/create")).toBe(
      false,
    );
    const manual = nativeServer({ assigned: "user-project" });
    expect((await groupCodexConversation(manual.rpc, input)).status).toBe(
      "preserved",
    );
    expect(manual.calls.map((call) => call.method)).toEqual(["thread/read"]);
  });

  it("paginates projects and ignores an unrelated project with the same name", async () => {
    const server = nativeServer();
    const request = server.rpc.request;
    server.rpc.request = async (method, params) => {
      if (method !== "project/list") return request(method, params);
      return params.cursor === null
        ? {
            data: [{ ...project, id: "unrelated", metadata: {} }],
            nextCursor: "second",
          }
        : { data: [project], nextCursor: null };
    };
    expect((await groupCodexConversation(server.rpc, input)).projectId).toBe(
      project.id,
    );
    expect(server.calls.some((call) => call.method === "project/create")).toBe(
      false,
    );
  });

  it("reports unsupported CLI methods while surfacing real failures", async () => {
    const rpc: NativeRpc = {
      async request() {
        throw new NativeRpcError(-32601, "Method not found");
      },
    };
    expect((await groupCodexConversation(rpc, input)).status).toBe(
      "unsupported",
    );
    await expect(
      groupCodexConversation(nativeServer({ failUpdate: true }).rpc, input),
    ).rejects.toThrow("Native database is busy");
  });

  it("refuses mismatched identities before creating or moving anything", async () => {
    const calls: string[] = [];
    const rpc: NativeRpc = {
      async request(method) {
        calls.push(method);
        return { thread: { id: "another-session", projectId: null } };
      },
    };
    await expect(groupCodexConversation(rpc, input)).rejects.toThrow(
      "different conversation",
    );
    expect(calls).toEqual(["thread/read"]);
  });

  it("does not claim success when the provider ignores the assignment", async () => {
    const server = nativeServer({ existing: true });
    const request = server.rpc.request;
    server.rpc.request = async (method, params) =>
      method === "thread/metadata/update" ? {} : request(method, params);
    await expect(groupCodexConversation(server.rpc, input)).rejects.toThrow(
      "did not persist",
    );
  });
});
