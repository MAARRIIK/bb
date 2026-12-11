// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { useDraftSubmission } from "./useDraftSubmission";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

it("serializes the same draft across mounts while an independent draft can send", async () => {
  const first = renderHook(() => useDraftSubmission("shared-root-draft"));
  const peer = renderHook(() => useDraftSubmission("shared-root-draft"));
  const other = renderHook(() =>
    useDraftSubmission("independent-thread-draft"),
  );
  let finish!: () => void;
  const action = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  let pending!: Promise<void>;
  act(() => {
    pending = first.result.current.submitDraft(action);
  });
  expect(first.result.current.isSubmitting).toBe(true);
  expect(peer.result.current.isSubmitting).toBe(true);
  await act(async () => {
    await expect(peer.result.current.submitDraft(action)).rejects.toThrow(
      "already being submitted",
    );
    await other.result.current.submitDraft(async () => undefined);
    finish();
    await pending;
  });
  expect(action).toHaveBeenCalledTimes(1);
  expect(peer.result.current.isSubmitting).toBe(false);
});

it("retains the request identity after an ambiguous failure, replaces it on edit, and clears it only after acceptance", async () => {
  const hook = renderHook(() => useDraftSubmission("retry-draft"));
  const payload = {
    projectId: "project-real",
    environment: { type: "reuse", environmentId: "environment-real" },
    input: [
      { type: "text", text: "Keep my attachment" },
      { type: "localFile", path: "uploads/file", name: "file.txt" },
    ],
  };
  let first!: Awaited<
    ReturnType<typeof hook.result.current.identifyRequest<typeof payload>>
  >;
  await act(async () => {
    await expect(
      hook.result.current.submitDraft(async () => {
        first = await hook.result.current.identifyRequest(payload);
        throw new Error("Response lost");
      }),
    ).rejects.toThrow("Response lost");
  });
  const retry = await hook.result.current.identifyRequest(
    structuredClone(payload),
  );
  expect(retry).toEqual(first);
  expect(payload).not.toHaveProperty("clientMutationId");
  expect(retry.input).toEqual(payload.input);
  const edited = await hook.result.current.identifyRequest({
    ...payload,
    accountBindingId: "binding-b",
  });
  expect(edited.clientMutationId).not.toBe(first.clientMutationId);
  expect(edited.clientMessageId).not.toBe(first.clientMessageId);
  await act(() => hook.result.current.submitDraft(async () => undefined));
  expect(
    (await hook.result.current.identifyRequest(payload)).clientMutationId,
  ).not.toBe(first.clientMutationId);
});
it("keeps retry identity across navigation and stores only a fingerprint and IDs for page recovery", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const first = renderHook(() => useDraftSubmission("persisted-retry"));
  const payload = {
    projectId: "project-a",
    input: [{ type: "text", text: "DRAFT-CONTENT-CANARY" }],
    attachments: ["PRIVATE-ATTACHMENT-CANARY"],
  };
  let identified!: Awaited<
    ReturnType<typeof first.result.current.identifyRequest<typeof payload>>
  >;
  await act(async () => {
    await expect(
      first.result.current.submitDraft(async () => {
        identified = await first.result.current.identifyRequest(payload);
        throw new Error("Lost response");
      }),
    ).rejects.toThrow("Lost response");
  });
  const raw = sessionStorage.getItem("bb.draftSubmission.persisted-retry");
  expect(raw).not.toContain("DRAFT-CONTENT-CANARY");
  expect(raw).not.toContain("PRIVATE-ATTACHMENT-CANARY");
  expect(JSON.parse(raw!)).toEqual({
    fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u),
    clientMutationId: identified.clientMutationId,
    clientMessageId: identified.clientMessageId,
  });
  first.unmount();
  const remounted = renderHook(() => useDraftSubmission("persisted-retry"));
  expect(await remounted.result.current.identifyRequest(payload)).toEqual(
    identified,
  );
  await act(() => remounted.result.current.submitDraft(async () => undefined));
  expect(
    sessionStorage.getItem("bb.draftSubmission.persisted-retry"),
  ).toBeNull();
});
