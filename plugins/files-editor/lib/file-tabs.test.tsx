// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useFileTabs } from "../components/use-file-tabs";
const rpc = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("@get-bb/plugin-sdk/app", () => ({ useRpc: () => rpc }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const file = (content = "disk", sha256 = "old-hash") => ({ kind: "text", content, sha256, sizeBytes: content.length, absolutePath: "/workspace/file.txt", editable: true });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
it("sends one CAS write for two same-frame saves and preserves text typed while the write is pending", async () => {
  const write = deferred<{ outcome: string; sha256: string; sizeBytes: number }>();
  rpc.call.mockImplementation((method) => method === "read" ? Promise.resolve(file()) : write.promise);
  const { result } = renderHook(() => useFileTabs({ kind: "environment", id: "env-a" }));
  act(() => result.current.open("file.txt"));
  await waitFor(() => expect(result.current.activeTab?.file?.kind).toBe("text"));
  act(() => result.current.setDraft("file.txt", "first edit"));
  act(() => { result.current.save(); result.current.save(); });
  expect(rpc.call.mock.calls.filter(call => call[0] === "write")).toHaveLength(1);
  expect(rpc.call).toHaveBeenLastCalledWith("write", { scope: { kind: "environment", id: "env-a" }, path: "file.txt", content: "first edit", expectedSha256: "old-hash" });
  act(() => result.current.setDraft("file.txt", "second edit"));
  await act(async () => { write.resolve({ outcome: "written", sha256: "new-hash", sizeBytes: 10 }); });
  expect(result.current.activeTab?.draft).toBe("second edit");
  expect(result.current.activeTab?.sha256).toBe("new-hash");
  act(() => result.current.save());
  expect(rpc.call.mock.calls.filter(call => call[0] === "write")).toHaveLength(2);
  expect(rpc.call).toHaveBeenLastCalledWith("write", expect.objectContaining({ expectedSha256: "new-hash", content: "second edit" }));
});
it("keeps a conflicting draft and its original guard until explicit overwrite", async () => {
  rpc.call.mockImplementation((method) => Promise.resolve(method === "read" ? file() : { outcome: "conflict", currentSha256: "external-hash" }));
  const { result } = renderHook(() => useFileTabs({ kind: "thread", id: "thread-a" }));
  act(() => result.current.open("file.txt"));
  await waitFor(() => expect(result.current.activeTab?.file?.kind).toBe("text"));
  act(() => result.current.setDraft("file.txt", "my draft"));
  act(() => result.current.save());
  await waitFor(() => expect(result.current.activeTab?.save.kind).toBe("conflict"));
  expect(result.current.activeTab?.draft).toBe("my draft");
  act(() => result.current.overwrite());
  expect(rpc.call).toHaveBeenLastCalledWith("write", { scope: { kind: "thread", id: "thread-a" }, path: "file.txt", content: "my draft" });
});
it("does not apply an old workspace read to the same relative file in a new workspace", async () => {
  const old = deferred<ReturnType<typeof file>>();
  rpc.call.mockImplementation((_, args) => args.scope.id === "env-a" ? old.promise : Promise.resolve(file("new workspace")));
  const { result, rerender } = renderHook(({ id }) => useFileTabs({ kind: "environment", id }), { initialProps: { id: "env-a" } });
  act(() => result.current.open("file.txt"));
  rerender({ id: "env-b" });
  act(() => result.current.open("file.txt"));
  await waitFor(() => expect(result.current.activeTab?.file).toMatchObject({ content: "new workspace" }));
  await act(async () => { old.resolve(file("old workspace")); });
  expect(result.current.activeTab?.file).toMatchObject({ content: "new workspace" });
});

