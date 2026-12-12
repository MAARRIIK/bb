import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  agentTeamDefinitionSchema,
  type AgentTeamDefinition,
} from "@bb/domain";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import { invalidateProjectAgentTeamQueries } from "@/hooks/cache-owners/agent-team-cache-owner";
import { sdk } from "@/lib/sdk";

export function WorkspaceTeamConcurrency({
  team,
  ru,
  disabled,
}: {
  team: AgentTeamDefinition;
  ru: boolean;
  disabled: boolean;
}) {
  const [base, setBase] = useState<AgentTeamDefinition | null>(null);
  const client = useQueryClient();
  const title = ru ? "Параллельные исполнители" : "Parallel workers";
  const save = useMutation({
    mutationFn: (definition: AgentTeamDefinition) =>
      sdk.experimental_agentTeams.save({
        projectId: definition.projectId,
        expectedRevision: definition.revision - 1,
        definition,
      }),
    onSuccess: () => setBase(null),
    onSettled: (_, __, definition) =>
      invalidateProjectAgentTeamQueries(client, definition.projectId),
    retry: false,
    meta: { showErrorToast: false },
  });
  const current = team.limits.maxConcurrentExecutions;
  const stale =
    base !== null &&
    (base.id !== team.id ||
      base.projectId !== team.projectId ||
      base.revision !== team.revision);
  const values = [
    ...new Set([
      1,
      2,
      3,
      4,
      6,
      base?.limits.maxConcurrentExecutions ?? current,
    ]),
  ].sort((a, b) => a - b);
  const close = () => {
    if (!save.isPending) setBase(null);
  };
  return (
    <>
      <button
        type="button"
        className="workspace-outline workspace-concurrency-open"
        disabled={disabled || save.isPending}
        onClick={() => {
          save.reset();
          setBase(team);
        }}
      >
        {ru ? "Параллельно до " : "Parallel up to "}
        {current}
      </button>
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={base !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        srLabel={title}
        contentClassName="mx-auto workspace-concurrency-shell"
      >
        <section className="workspace-concurrency">
          <header>
            <h2>{title}</h2>
            <button
              type="button"
              disabled={save.isPending}
              aria-label={ru ? "Закрыть" : "Close"}
              onClick={close}
            >
              ×
            </button>
          </header>
          {base &&
            values.map((value) => {
              const selected = value === base.limits.maxConcurrentExecutions;
              const parsed = agentTeamDefinitionSchema.safeParse({
                ...base,
                revision: base.revision + 1,
                limits: { ...base.limits, maxConcurrentExecutions: value },
              });
              const reason =
                value > base.limits.maxTasks
                  ? ru
                    ? "Выше лимита задач"
                    : "Above the task limit"
                  : ru
                    ? "Проверьте лимиты графа и делегирования"
                    : "Check graph and delegation limits";
              return (
                <button
                  key={value}
                  type="button"
                  aria-pressed={selected}
                  disabled={
                    disabled || save.isPending || stale || !parsed.success
                  }
                  onClick={() => {
                    if (selected) close();
                    else if (parsed.success) save.mutate(parsed.data);
                  }}
                >
                  <span>
                    {ru
                      ? "До " + value + " " + (value === 1 ? "роли" : "ролей")
                      : "Up to " + value + (value === 1 ? " role" : " roles")}
                  </span>
                  {!parsed.success && <small>{reason}</small>}
                </button>
              );
            })}
          {(save.isError || stale) && (
            <p role="alert">
              {stale
                ? ru
                  ? "Команда изменилась. Откройте выбор заново."
                  : "Team changed. Reopen this dialog."
                : ru
                  ? "Не удалось сохранить лимит. Повторите попытку."
                  : "Could not save this limit. Try again."}
            </p>
          )}
        </section>
      </PersistentResponsiveDrawerShell>
    </>
  );
}
