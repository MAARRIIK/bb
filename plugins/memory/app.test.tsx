// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { memoryBrowseInputSchema } from "./browse.js";
const app = await loadPluginApp(() => import("./app"));
const memory = {
  id: "mem_1",
  scope: "project",
  projectId: "proj_1",
  name: "validation",
  summary: "Run focused tests.",
  details: "Use the repository test command.",
  kind: "procedure",
  tags: ["testing"],
  importance: 60,
  pinned: false,
  version: 1,
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
  sourceThreadId: null,
  writeReason: "Durable procedure",
};
afterEach(cleanup);
describe("memory scoped settings", () => {
  it("loads only the selected project, edits through version CAS and preserves a conflicting draft", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        context: { projectId: "proj_1" },
        sdk: { projects: { list: async () => [] } },
        rpc: {
          browseMemories: () => ({ memories: [memory], nextCursor: null }),
          updateMemory: () => {
            throw Error("version conflict");
          },
        },
      },
    );
    await slot.findByText("validation");
    expect(slot.rpcCalls).toContainEqual({
      method: "browseMemories",
      input: {
        scope: "project",
        projectId: "proj_1",
        query: "",
        after: null,
        limit: 20,
      },
    });
    expect(slot.rpcCalls.some((x) => x.method === "listMemories")).toBe(false);
    fireEvent.click(slot.getByRole("button", { name: "Edit" }));
    fireEvent.change(slot.getByLabelText("Memory summary"), {
      target: { value: "A draft to keep" },
    });
    fireEvent.click(slot.getByRole("button", { name: "Save" }));
    await slot.findByText("version conflict");
    expect(slot.getByLabelText("Memory summary")).toHaveProperty(
      "value",
      "A draft to keep",
    );
    expect(slot.rpcCalls).toContainEqual({
      method: "updateMemory",
      input: expect.objectContaining({
        id: memory.id,
        expectedVersion: 1,
        summary: "A draft to keep",
      }),
    });
  });
  it("does not fetch global memory until explicit selection and ignores the old project's late reply", async () => {
    let resolve!: (x: unknown) => void;
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        context: { projectId: "proj_1" },
        sdk: { projects: { list: async () => [] } },
        rpc: {
          browseMemories: (input) =>
            memoryBrowseInputSchema.parse(input).scope === "project"
              ? new Promise((r) => {
                  resolve = r;
                })
              : { memories: [], nextCursor: null },
        },
      },
    );
    await waitFor(() => expect(slot.rpcCalls.length).toBe(1));
    expect(slot.rpcCalls[0]!.input).toMatchObject({ scope: "project" });
    fireEvent.change(slot.getByLabelText("Memory scope"), {
      target: { value: "global" },
    });
    await slot.findByText("No memories stored yet.");
    await act(async () => resolve({ memories: [memory], nextCursor: null }));
    expect(slot.queryByText("validation")).toBeNull();
    expect(slot.rpcCalls).toContainEqual({
      method: "browseMemories",
      input: {
        scope: "global",
        projectId: null,
        query: "",
        after: null,
        limit: 20,
      },
    });
  });
  it("shows scoped history and requires an inline deletion confirmation", async () => {
    let deleted = false;
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      {
        context: { projectId: "proj_1" },
        sdk: { projects: { list: async () => [] } },
        rpc: {
          browseMemories: () => ({
            memories: deleted ? [] : [memory],
            nextCursor: null,
          }),
          memoryHistory: () => ({
            history: [
              {
                version: 1,
                action: "created",
                snapshot_json: JSON.stringify(memory),
                source_thread_id: null,
                write_reason: "Durable procedure",
                created_at: memory.createdAt,
              },
            ],
          }),
          deleteMemory: () => {
            deleted = true;
            return { deleted: { id: memory.id, version: 2 } };
          },
        },
      },
    );
    await slot.findByText("validation");
    fireEvent.click(slot.getByRole("button", { name: "Version history" }));
    await slot.findByText("Durable procedure");
    expect(slot.rpcCalls).toContainEqual({
      method: "memoryHistory",
      input: { scope: "project", projectId: "proj_1", id: "mem_1", limit: 20 },
    });
    fireEvent.click(slot.getByRole("button", { name: "Delete" }));
    expect(deleted).toBe(false);
    fireEvent.click(slot.getByRole("button", { name: "Cancel delete" }));
    expect(deleted).toBe(false);
    fireEvent.click(slot.getByRole("button", { name: "Delete" }));
    fireEvent.click(slot.getByRole("button", { name: "Confirm delete" }));
    await slot.findByText("No memories stored yet.");
    expect(slot.rpcCalls).toContainEqual({
      method: "deleteMemory",
      input: { id: "mem_1", expectedVersion: 1 },
    });
  });
  it("does not load any scope until an explicit project is available", async () => {
    const slot = renderSlot(
      app.settingsSections[0]!,
      {},
      { sdk: { projects: { list: async () => [] } } },
    );
    await slot.findByText(
      "Choose a project to load memory. Global memory is not loaded implicitly.",
    );
    expect(slot.rpcCalls).toEqual([]);
  });
});
