import { useMemo, useSyncExternalStore } from "react";
import { withThreadMessageIdentity } from "@bb/sdk/browser";

type Submission = {
  pending: boolean;
  listeners: Set<() => void>;
  request: {
    payload: string;
    clientMutationId: string;
    clientMessageId: string;
  } | null;
};

const submissions = new Map<string, Submission>();
const receiptKey = (key: string) => "bb.draftSubmission." + key;
async function fingerprint(payload: string): Promise<string | null> {
  try {
    if (!globalThis.crypto?.subtle) return null;
    const bytes = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(payload),
    );
    return Array.from(new Uint8Array(bytes), (value) =>
      value.toString(16).padStart(2, "0"),
    ).join("");
  } catch {
    return null;
  }
}
function readReceipt(key: string, digest: string) {
  try {
    const value = JSON.parse(sessionStorage.getItem(receiptKey(key)) ?? "null");
    if (
      value !== null &&
      typeof value === "object" &&
      value.fingerprint === digest &&
      typeof value.clientMutationId === "string" &&
      /^[A-Za-z0-9_-]{1,256}$/u.test(value.clientMutationId) &&
      typeof value.clientMessageId === "string" &&
      /^[A-Za-z0-9_-]{1,256}$/u.test(value.clientMessageId)
    )
      return {
        clientMutationId: value.clientMutationId as string,
        clientMessageId: value.clientMessageId as string,
      };
  } catch {}
  return null;
}
function removeReceipt(key: string) {
  try {
    sessionStorage.removeItem(receiptKey(key));
  } catch {}
}

function getSubmission(key: string): Submission {
  let submission = submissions.get(key);
  if (!submission) {
    submission = { pending: false, listeners: new Set(), request: null };
    submissions.set(key, submission);
    for (const [oldKey, old] of submissions) {
      if (submissions.size <= 256) break;
      if (oldKey !== key && !old.pending && old.listeners.size === 0)
        submissions.delete(oldKey);
    }
  }
  return submission;
}

function discardUnusedSubmission(key: string, submission: Submission) {
  if (
    !submission.pending &&
    submission.request === null &&
    submission.listeners.size === 0 &&
    submissions.get(key) === submission
  ) {
    submissions.delete(key);
  }
}

function notify(submission: Submission) {
  for (const listener of submission.listeners) listener();
}

async function submitDraftForKey(
  storageKey: string,
  action: () => Promise<void>,
): Promise<void> {
  const submission = getSubmission(storageKey);
  if (submission.pending) {
    throw new Error("A message is already being submitted.");
  }
  submission.pending = true;
  try {
    notify(submission);
    await action();
    submission.request = null;
    removeReceipt(storageKey);
  } finally {
    submission.pending = false;
    notify(submission);
    discardUnusedSubmission(storageKey, submission);
  }
}

export function useDraftSubmission(storageKey: string) {
  const store = useMemo(
    () => ({
      getSnapshot: () => submissions.get(storageKey)?.pending ?? false,
      subscribe: (listener: () => void) => {
        const submission = getSubmission(storageKey);
        submission.listeners.add(listener);
        return () => {
          submission.listeners.delete(listener);
          discardUnusedSubmission(storageKey, submission);
        };
      },
      identifyRequest: async <T extends object>(request: T) => {
        const submission = getSubmission(storageKey);
        const payload = JSON.stringify(request, (_key, value) =>
          value !== null && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(
                Object.entries(value).sort(([left], [right]) =>
                  left < right ? -1 : left > right ? 1 : 0,
                ),
              )
            : value,
        );
        if (submission.request?.payload !== payload) {
          const digest = await fingerprint(payload);
          const identity =
            digest === null ? null : readReceipt(storageKey, digest);
          submission.request = {
            payload,
            ...(identity ?? withThreadMessageIdentity({})),
          };
          if (digest !== null) {
            try {
              sessionStorage.setItem(
                receiptKey(storageKey),
                JSON.stringify({
                  fingerprint: digest,
                  clientMutationId: submission.request.clientMutationId,
                  clientMessageId: submission.request.clientMessageId,
                }),
              );
            } catch {}
          } else removeReceipt(storageKey);
        }
        return {
          ...request,
          clientMutationId: submission.request.clientMutationId,
          clientMessageId: submission.request.clientMessageId,
        };
      },
      submitDraft: (action: () => Promise<void>) =>
        submitDraftForKey(storageKey, action),
    }),
    [storageKey],
  );

  return {
    isSubmitting: useSyncExternalStore(
      store.subscribe,
      store.getSnapshot,
      () => false,
    ),
    submitDraft: store.submitDraft,
    identifyRequest: store.identifyRequest,
  };
}
