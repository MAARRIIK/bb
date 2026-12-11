import { useRef, useState } from "react";
import {
  useConfigureProjectAgentTeam,
  useProjectAgentTeams,
} from "@/hooks/queries/agent-team-queries";
import {
  supportsTeamChatDefinition,
  type AgentTeamDefinition,
} from "@bb/domain";
import { emptyPromptDraftState, isPromptDraftEmpty } from "@bb/client-core";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import { Icon } from "@bb/shared-ui/icon";
import {
  usePromptDraftController,
  usePromptDraftSnapshot,
} from "@/hooks/usePromptDraftStorage";
import { useNavigate } from "react-router-dom";
import { useSetRootComposeProjectId } from "@/lib/root-compose-selection";
import { getRootComposeRoutePath } from "@/lib/route-paths";

type TaskProps = {
  team: AgentTeamDefinition;
  ru: boolean;
  onClose: () => void;
};

export function WorkspaceTeamTaskDraft(props: TaskProps) {
  return supportsTeamChatDefinition(props.team) ? (
    <BoundTeamTask {...props} />
  ) : (
    <TaskDraftForm {...props} ready destination={null} />
  );
}

function BoundTeamTask(props: TaskProps) {
  const { team, ru } = props;
  const query = useProjectAgentTeams(team.projectId);
  const bind = useConfigureProjectAgentTeam(team.projectId);
  const data = query.data;
  const current = data?.teams.find(
    (item) =>
      item.id === team.id &&
      item.projectId === team.projectId &&
      item.revision === team.revision &&
      supportsTeamChatDefinition(item),
  );
  const ready =
    !!current &&
    !query.isError &&
    !query.isFetching &&
    !bind.isPending &&
    data?.binding?.teamId === team.id &&
    data.binding.projectId === team.projectId;
  const destination = () => {
    if (query.isPending)
      return (
        <p role="status">
          {ru ? "Проверяем команду проекта…" : "Checking project team…"}
        </p>
      );
    if (
      query.isError ||
      !current ||
      (data?.binding && data.binding.projectId !== team.projectId)
    )
      return (
        <p role="alert">
          {ru
            ? "Команда изменилась или недоступна. Откройте конструктор заново."
            : "Team changed or unavailable. Reopen the builder."}
        </p>
      );
    if (data?.binding?.teamId === team.id)
      return (
        <p role="status">
          {ru ? "Команда проекта" : "Project team"} · {team.name}
        </p>
      );
    const previous = data?.teams.find(
      (item) => item.id === data.binding?.teamId,
    );
    return (
      <div className="space-y-2">
        <p>
          {ru ? "Сейчас в проекте" : "Currently in this project"} ·{" "}
          {previous?.name ??
            (data?.binding?.teamId
              ? ru
                ? "Другая команда"
                : "Another team"
              : ru
                ? "Один агент"
                : "Single agent")}
        </p>
        <button
          type="button"
          className="workspace-outline"
          disabled={bind.isPending || query.isFetching}
          onClick={() =>
            bind.mutate({
              teamId: team.id,
              expectedRevision: data?.binding?.revision ?? null,
              expectedTeamRevision: current.revision,
            })
          }
        >
          {ru ? "Выбрать для всего проекта" : "Set for the whole project"} ·{" "}
          {team.name}
        </button>
        {bind.isError ? (
          <p role="alert">
            {ru
              ? "Не удалось выбрать команду. Откройте конструктор заново."
              : "Could not select the team. Reopen the builder."}
          </p>
        ) : null}
      </div>
    );
  };
  return <TaskDraftForm {...props} ready={ready} destination={destination()} />;
}
function TaskDraftForm({
  team,
  ru,
  onClose,
  ready,
  destination,
}: TaskProps & { ready: boolean; destination: React.ReactNode }) {
  const bound = destination !== null;
  const navigate = useNavigate();
  const selectProject = useSetRootComposeProjectId();
  const draft = usePromptDraftController({ kind: "new-thread" });
  const snapshot = usePromptDraftSnapshot(draft);
  const hasDraft = !isPromptDraftEmpty(snapshot);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [roleId, setRoleId] = useState(team.entryRoleId);
  const [merge, setMerge] = useState(false);
  const submitted = useRef(false);
  return (
    <PersistentResponsiveDrawerShell
      desktopCentered
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      srLabel={ru ? "Новая задача" : "New task"}
      contentClassName="mx-auto workspace-account-dialog-shell"
    >
      <form
        className="workspace-account-dialog workspace-team-link-dialog"
        onSubmit={(event) => {
          event.preventDefault();
          if (
            !ready ||
            submitted.current ||
            !title.trim() ||
            (!isPromptDraftEmpty(draft.getCurrent()) && !merge)
          )
            return;
          submitted.current = true;
          const role = team.roles.find((item) => item.id === roleId);
          const text =
            (ru ? "Команда: " : "Team: ") +
            team.name +
            "\n" +
            (ru ? "Исполнитель: " : "Assignee: ") +
            (role?.name ?? roleId) +
            "\n\n" +
            title.trim() +
            (details.trim() ? "\n\n" + details.trim() : "");
          draft.restoreUnsent({ ...emptyPromptDraftState(), text });
          onClose();
          selectProject(team.projectId);
          void navigate(getRootComposeRoutePath(), {
            state: { focusPrompt: true },
          });
        }}
      >
        <button
          type="button"
          className="workspace-dialog-close"
          aria-label={ru ? "Закрыть" : "Close"}
          onClick={onClose}
        >
          <Icon name="X" className="size-4" />
        </button>
        <h2>{ru ? "Новая задача" : "New task"}</h2>
        <label>
          {ru ? "Название задачи" : "Task title"}
          <input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            required
            maxLength={200}
          />
        </label>
        <label>
          {ru ? "Исполнитель" : "Assignee"}
          <select
            value={roleId}
            onChange={(event) => setRoleId(event.target.value)}
          >
            {team.roles.map((role) => (
              <option key={role.id} value={role.id}>
                {role.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {ru ? "Описание" : "Description"}
          <textarea
            rows={4}
            maxLength={16000}
            value={details}
            onChange={(event) => setDetails(event.target.value)}
          />
        </label>
        {destination}
        <p>
          {bound
            ? ru
              ? "Перед отправкой проверьте команду в черновике. Первой задачу получит входная роль. Дальнейшую передачу определяют настройки команды."
              : "Check the team in the draft before sending. The entry role receives the task first. Team settings determine subsequent handoffs."
            : ru
              ? "Этот граф пока нельзя запустить. В черновик скопируется только текст. Перед отправкой проверьте получателя."
              : "This graph cannot run yet. Only text will be copied to the draft. Check the recipient before sending."}
        </p>
        {hasDraft ? (
          <label className="workspace-task-merge">
            <input
              type="checkbox"
              checked={merge}
              onChange={(event) => setMerge(event.target.checked)}
            />
            {ru
              ? "Добавить к существующему черновику и выбрать проект этой команды"
              : "Merge with the existing draft and select this team's project"}
          </label>
        ) : null}
        <div className="workspace-dialog-actions">
          <button type="button" className="workspace-outline" onClick={onClose}>
            {ru ? "Отмена" : "Cancel"}
          </button>
          <button
            type="submit"
            className="workspace-primary"
            disabled={!ready || !title.trim() || (hasDraft && !merge)}
          >
            {ru ? "Открыть черновик" : "Open draft"}
          </button>
        </div>
      </form>
    </PersistentResponsiveDrawerShell>
  );
}
