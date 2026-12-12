import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { autoStrategies, type AutoStrategy } from "@bb/domain";
export const autoAction = "bb:codex-auto-action";
// Pause the UI rollout without erasing saved choices or changing the CLI.
export const codexAutoUiEnabled = false;
const event = "bb:codex-auto";
function subscribe(notify: () => void) {
  window.addEventListener(event, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(event, notify);
    window.removeEventListener("storage", notify);
  };
}
function read(key: string) {
  const value = localStorage.getItem(key);
  return autoStrategies.find((s) => s === value);
}
export function saveChatAuto(
  threadId: string,
  strategy: AutoStrategy | undefined,
) {
  const key = "bb.auto.v1.chat." + threadId;
  if (strategy) localStorage.setItem(key, strategy);
  else localStorage.removeItem(key);
  window.dispatchEvent(new Event(event));
}
export function useCodexAuto(
  projectId: string,
  threadId: string | undefined,
  enabled: boolean,
) {
  const projectKey = "bb.auto.v1.project." + projectId;
  const project = useSyncExternalStore(
    subscribe,
    () => read(projectKey),
    () => undefined,
  );
  const chat = useSyncExternalStore(
    subscribe,
    () => (threadId ? read("bb.auto.v1.chat." + threadId) : undefined),
    () => undefined,
  );
  const [draft, setDraft] = useState<{
    projectId: string;
    strategy: AutoStrategy | null;
  } | null>(null);
  const strategy = threadId
    ? chat
    : draft?.projectId === projectId
      ? (draft.strategy ?? undefined)
      : project;
  const choose = useCallback(
    (value?: AutoStrategy) => {
      if (threadId) saveChatAuto(threadId, value);
      else setDraft({ projectId, strategy: value ?? null });
    },
    [threadId, projectId],
  );
  return useMemo(
    () =>
      enabled
        ? {
            strategy,
            choose,
            project,
            resetDraft: () => setDraft(null),
            setProject(value?: AutoStrategy) {
              if (value) localStorage.setItem(projectKey, value);
              else localStorage.removeItem(projectKey);
              window.dispatchEvent(new Event(event));
            },
          }
        : undefined,
    [enabled, strategy, choose, project, projectKey],
  );
}
export type CodexAutoControl = NonNullable<ReturnType<typeof useCodexAuto>>;
