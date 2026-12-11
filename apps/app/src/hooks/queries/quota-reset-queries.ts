import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import type { QuotaResetTarget } from "@bb/domain";
import { sdk } from "@/lib/sdk";
const root = ["quota-reset"] as const;
const selectedKey = [...root, "selected"];
export const quotaResetStateKey = (target: QuotaResetTarget | null) => [
  ...root,
  "state",
  target?.threadId ?? null,
  target?.accountRef ?? null,
];
const actionKey = (target: QuotaResetTarget | null, kind: string) => [
  ...root,
  kind,
  target?.threadId ?? null,
  target?.accountRef ?? null,
];
async function performAction(
  client: QueryClient,
  target: QuotaResetTarget,
  work: () => Promise<unknown>,
) {
  const busyKey = actionKey(target, "busy"),
    errorKey = actionKey(target, "error");
  if (client.getQueryData(busyKey) === true) return;
  client.setQueryData(busyKey, true);
  client.setQueryData(errorKey, null);
  try {
    await work();
  } catch (error) {
    client.setQueryData(
      errorKey,
      error instanceof Error ? error.message : "Операция недоступна",
    );
  }
  try {
    await client.fetchQuery({
      queryKey: quotaResetStateKey(target),
      queryFn: () => sdk.experimental_quota.resetState(target),
      staleTime: 0,
      retry: false,
    });
  } catch {
    client.setQueryData(
      errorKey,
      "Не удалось обновить состояние. Показаны последние данные; повторите чтение.",
    );
  }
  client.setQueryData(busyKey, false);
}
export function useQuotaResetControls() {
  const client = useQueryClient();
  const targets = useQuery({
    queryKey: [...root, "targets"],
    queryFn: () => sdk.experimental_quota.resetTargets(),
    staleTime: 30_000,
    retry: false,
  });
  const selected = useQuery<string | null>({
    queryKey: selectedKey,
    initialData: null,
    enabled: false,
  });
  const choice = targets.data?.targets.find(
    (t) => t.threadId === selected.data,
  );
  const target: QuotaResetTarget | null = choice
    ? { threadId: choice.threadId, accountRef: choice.accountRef }
    : null;
  const state = useQuery({
    queryKey: quotaResetStateKey(target),
    queryFn: () => {
      if (!target) throw new Error("Выберите сеанс");
      return sdk.experimental_quota.resetState(target);
    },
    enabled: false,
    retry: false,
  });
  const busy = useQuery<boolean>({
    queryKey: actionKey(target, "busy"),
    initialData: false,
    enabled: false,
  });
  const error = useQuery<string | null>({
    queryKey: actionKey(target, "error"),
    initialData: null,
    enabled: false,
  });
  return {
    targets,
    selected: selected.data,
    target,
    state: state.data,
    busy: busy.data,
    error: error.data,
    select: (id: string) => client.setQueryData(selectedKey, id || null),
    run: (work: (target: QuotaResetTarget) => Promise<unknown>) =>
      target
        ? performAction(client, target, () => work(target))
        : Promise.resolve(),
  };
}
