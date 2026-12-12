import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AgentTeamDefinition } from "@bb/domain";
import { sdk } from "@/lib/sdk";
import {
  teamMemoryResponseSchema,
  type TeamMemoryResponse,
  type TeamMemorySave,
} from "../../../../plugins/memory/team-context";

type Props = {
  team: Pick<AgentTeamDefinition, "id" | "projectId">;
  projectName: string;
  ru: boolean;
  enabled: boolean;
};
type Draft = { details: string; version: number | null; id: string | null };

export function WorkspaceTeamMemory(props: Props) {
  return (
    <ScopedTeamMemory
      key={JSON.stringify([props.team.projectId, props.team.id])}
      {...props}
    />
  );
}

function ScopedTeamMemory({ team, projectName, ru, enabled }: Props) {
  const client = useQueryClient();
  const key = ["workspace-team-memory", team.projectId, team.id];
  const target = { projectId: team.projectId, teamId: team.id };
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState(false);
  const pending = useRef(false);
  const writeController = useRef<AbortController | null>(null);
  useEffect(() => () => writeController.current?.abort(), []);
  const validate = (result: TeamMemoryResponse) => {
    if (result.projectId !== team.projectId || result.teamId !== team.id)
      throw new Error(
        ru
          ? "Память относится к другой команде."
          : "Memory belongs to another team.",
      );
    return result;
  };
  const query = useQuery({
    queryKey: key,
    enabled,
    retry: false,
    queryFn: async ({ signal }) =>
      validate(
        await sdk.plugins.callRpc({
          pluginId: "memory",
          method: "experimental_teamMemoryGet",
          input: target,
          outputSchema: teamMemoryResponseSchema,
          signal,
        }),
      ),
  });
  const mutation = useMutation({
    mutationFn: async (input: TeamMemorySave) => {
      const controller = new AbortController();
      writeController.current = controller;
      return validate(
        await sdk.plugins.callRpc({
          pluginId: "memory",
          method: "experimental_teamMemorySave",
          input,
          outputSchema: teamMemoryResponseSchema,
          signal: controller.signal,
        }),
      );
    },
    onSuccess(result) {
      client.setQueryData(key, result);
      setDraft(null);
      setSaved(true);
    },
    onSettled() {
      pending.current = false;
    },
  });
  const current: Draft = draft ?? {
    id: query.data?.memory?.id ?? null,
    details: query.data?.memory?.details ?? "",
    version: query.data?.memory?.version ?? null,
  };
  const unavailable = !query.isSuccess || query.isError;
  return (
    <section className="workspace-team-memory workspace-accounts-box">
      <header className="workspace-box-head">
        <h2 className="text-base">{ru ? "Память команды" : "Team memory"}</h2>
        {draft || query.isError ? (
          <button
            className="workspace-outline"
            type="button"
            disabled={query.isFetching || mutation.isPending}
            onClick={async () => {
              const result = await query.refetch();
              if (!result.isSuccess) return;
              setDraft((currentDraft) =>
                currentDraft === draft ? null : currentDraft,
              );
              setSaved(false);
              mutation.reset();
            }}
          >
            {ru ? "Загрузить сохранённую версию" : "Reload saved version"}
          </button>
        ) : null}
      </header>
      {query.isFetching && !query.data ? (
        <p role="status">{ru ? "Загрузка памяти…" : "Loading memory…"}</p>
      ) : null}
      {query.isError ? (
        <p role="alert">
          {ru ? "Не удалось загрузить память: " : "Could not load memory: "}
          {query.error.message}
        </p>
      ) : null}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!draft || unavailable || pending.current) return;
          pending.current = true;
          setSaved(false);
          mutation.mutate({
            ...target,
            expectedVersion: draft.version,
            expectedMemoryId: draft.id,
            details: draft.details,
            reason: ru
              ? "Сохранение проверенного контекста в редакторе памяти команды"
              : "Saved verified context in the team memory editor",
          });
        }}
      >
        <label>
          {ru
            ? "Проверенные выводы и контекст команды"
            : "Verified team findings and context"}
          <textarea
            rows={9}
            maxLength={16_000}
            value={current.details}
            disabled={unavailable || mutation.isPending}
            onChange={(event) => {
              setDraft({ ...current, details: event.target.value });
              setSaved(false);
            }}
          />
        </label>
        <small>
          {ru
            ? `Память проекта «${projectName}». Правила команды и инструкции ролей действуют отдельно.`
            : `Stored in project memory for ${projectName}. Team rules and role instructions still apply.`}
        </small>
        {mutation.isError ? <p role="alert">{mutation.error.message}</p> : null}
        {saved ? <p role="status">{ru ? "Сохранено" : "Saved"}</p> : null}
        <button
          type="submit"
          className="workspace-primary"
          disabled={unavailable || !draft || mutation.isPending}
        >
          {mutation.isPending
            ? ru
              ? "Сохранение…"
              : "Saving…"
            : ru
              ? "Сохранить"
              : "Save"}
        </button>
      </form>
    </section>
  );
}
