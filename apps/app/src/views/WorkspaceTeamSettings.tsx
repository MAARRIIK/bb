import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  supportsTeamChatDefinition,
  type AgentTeamDefinition,
} from "@bb/domain";
import { Icon } from "@bb/shared-ui/icon";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import { useProjectAgentTeams } from "@/hooks/queries/agent-team-queries";
import { invalidateProjectAgentTeamQueries } from "@/hooks/cache-owners/agent-team-cache-owner";
import { sdk } from "@/lib/sdk";
import { getMutationErrorMessage } from "@/lib/mutation-errors";

export function WorkspaceTeamSettings({
  team,
  projectName,
  ru,
  close,
  advanced,
}: {
  team: AgentTeamDefinition;
  projectName: string;
  ru: boolean;
  close: (archived: boolean) => void;
  advanced: () => void;
}) {
  const client = useQueryClient();
  const query = useProjectAgentTeams(team.projectId, true);
  const [name, setName] = useState(team.name);
  const [rules, setRules] = useState(team.instructions.rules);
  const [choice, setChoice] = useState<{
    attached: boolean;
    revision: number | null;
  } | null>(null);
  const [archive, setArchive] = useState(false);
  const binding = query.data?.binding;
  const attached = binding?.teamId === team.id;
  const selected = choice?.attached ?? attached;
  const other = query.data?.teams.find(
    (t) => t.id === binding?.teamId && t.id !== team.id,
  );
  const eligible = supportsTeamChatDefinition(team);
  const stale =
    query.isError ||
    (query.data &&
      query.data.teams.find((t) => t.id === team.id)?.revision !==
        team.revision) ||
    (choice && choice.revision !== (binding?.revision ?? null));
  const dirty = name.trim() !== team.name || rules !== team.instructions.rules;
  const action = useMutation({
    mutationFn: async () => {
      if (!query.data || stale)
        throw new Error(ru ? "Откройте настройки заново." : "Reopen settings.");
      const projectId = team.projectId;
      if (archive) {
        if (attached)
          throw new Error(
            ru ? "Сначала снимите назначение." : "Detach this team first.",
          );
        await sdk.experimental_agentTeams.archive({
          projectId,
          teamId: team.id,
          expectedRevision: team.revision,
        });
      } else if (dirty) {
        await sdk.experimental_agentTeams.save({
          projectId,
          expectedRevision: team.revision,
          definition: {
            ...team,
            name: name.trim(),
            revision: team.revision + 1,
            instructions: {
              ...team.instructions,
              rules,
              revision:
                team.instructions.revision +
                Number(rules !== team.instructions.rules),
            },
          },
          ...(selected !== attached
            ? {
                assignment: {
                  attached: selected,
                  expectedRevision: binding?.revision ?? null,
                },
              }
            : {}),
        });
      } else if (selected !== attached) {
        await sdk.experimental_agentTeams.bind({
          projectId,
          teamId: selected ? team.id : null,
          expectedRevision: binding?.revision ?? null,
          expectedTeamRevision: selected ? team.revision : null,
        });
      }
    },
    onSuccess: async () => {
      await invalidateProjectAgentTeamQueries(client, team.projectId);
      close(archive);
    },
    onError: () => void query.refetch(),
    meta: { showErrorToast: false },
  });
  const pending = action.isPending;
  const title = archive
    ? ru
      ? "Архивировать команду?"
      : "Archive team?"
    : ru
      ? "Настройки команды"
      : "Team settings";
  const cancel = () => {
    if (pending) return;
    if (archive) {
      setArchive(false);
      action.reset();
    } else close(false);
  };
  return (
    <PersistentResponsiveDrawerShell
      desktopCentered
      open
      srLabel={title}
      onOpenChange={(visible) => {
        if (!visible) cancel();
      }}
      contentClassName="workspace-team-settings mx-auto"
    >
      <fieldset disabled={pending} data-archive={archive || undefined}>
        <div className="project-team-editor-heading">
          <h2>{title}</h2>
          <button
            type="button"
            className="workspace-dialog-close"
            aria-label={ru ? "Закрыть" : "Close"}
            onClick={cancel}
          >
            <Icon name="X" className="size-4" />
          </button>
        </div>
        {archive ? (
          <p>
            {ru
              ? "Команда исчезнет из списка. История задач сохранится."
              : "The team will leave the list. Task history is preserved."}
          </p>
        ) : (
          <>
            <label>
              {ru ? "Название" : "Name"}
              <input
                autoFocus
                maxLength={200}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              {ru ? "Проект" : "Project"}
              <input readOnly value={projectName} />
            </label>
            <label className="assignment">
              <input
                type="checkbox"
                checked={selected}
                disabled={!query.data || !!stale || (!eligible && !attached)}
                onChange={(e) =>
                  setChoice({
                    attached: e.target.checked,
                    revision: binding?.revision ?? null,
                  })
                }
              />
              {ru
                ? "Исполнитель диалогов проекта"
                : "Handle project conversations"}
            </label>
            <p>
              {!eligible && !attached
                ? ru
                  ? "Для назначения нужна поддерживаемая схема с настроенными ролями."
                  : "Configure supported team routing before assigning this team."
                : other
                  ? (ru
                      ? "Сейчас назначена другая команда — "
                      : "Currently assigned to ") + other.name
                  : ru
                    ? "Одна команда назначается явно. Роли и модели задаются в конструкторе."
                    : "Assign one team. Manage roles and models in the builder."}
            </p>
            <label>
              {ru ? "Общие правила команды" : "Team rules"}
              <textarea
                value={rules}
                maxLength={10000}
                onChange={(e) => setRules(e.target.value)}
              />
            </label>
            <div className="settings-note">
              <small>{rules.length} / 10 000</small>
              <button
                type="button"
                disabled={dirty || selected !== attached || !!stale}
                onClick={advanced}
              >
                {ru ? "Расширенные настройки" : "Advanced settings"}
              </button>
            </div>
          </>
        )}
        {stale ? (
          <p role="alert">
            {ru
              ? "Данные изменились или недоступны. Откройте настройки заново."
              : "Data changed or unavailable. Reopen settings."}
          </p>
        ) : action.isError ? (
          <p role="alert">
            {getMutationErrorMessage({
              error: action.error,
              fallbackMessage: ru ? "Не удалось сохранить." : "Save failed.",
            })}
          </p>
        ) : null}
        <footer>
          {!archive ? (
            <button
              type="button"
              className="workspace-outline"
              disabled={attached || !query.data || !!stale}
              title={
                attached
                  ? ru
                    ? "Сначала снимите назначение"
                    : "Detach this team first"
                  : undefined
              }
              onClick={() => {
                action.reset();
                setArchive(true);
              }}
            >
              {ru ? "В архив" : "Archive"}
            </button>
          ) : null}
          <button type="button" className="workspace-outline" onClick={cancel}>
            {ru ? "Отмена" : "Cancel"}
          </button>
          <button
            type="button"
            className="workspace-primary"
            disabled={!!stale || !query.data || (!archive && !name.trim())}
            onClick={() => action.mutate()}
          >
            {archive
              ? ru
                ? "Подтвердить"
                : "Confirm"
              : ru
                ? "Сохранить"
                : "Save"}
          </button>
        </footer>
      </fieldset>
    </PersistentResponsiveDrawerShell>
  );
}
