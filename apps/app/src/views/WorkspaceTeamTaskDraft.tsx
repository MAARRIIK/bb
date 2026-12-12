import { OptionPicker } from "@/components/pickers/OptionPicker";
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
  retryDraft?: { title: string; roleId: string } | undefined;
  mode?: "task" | "message";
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
  mode = "task",
  retryDraft,
  team,
  ru,
  onClose,
  ready,
  destination,
}: TaskProps & { ready: boolean; destination: React.ReactNode }) {
  const message = mode === "message";
  const heading = message
    ? ru
      ? "Сообщение роли"
      : "Message a role"
    : ru
      ? "Новая задача"
      : "New task";
  const recipient = message
    ? ru
      ? "Кому"
      : "To"
    : ru
      ? "Исполнитель"
      : "Assignee";
  const bound = destination !== null;
  const navigate = useNavigate();
  const selectProject = useSetRootComposeProjectId();
  const draft = usePromptDraftController({ kind: "new-thread" });
  const snapshot = usePromptDraftSnapshot(draft);
  const hasDraft = !isPromptDraftEmpty(snapshot);
  const [title, setTitle] = useState(retryDraft?.title ?? "");
  const [details, setDetails] = useState("");
  const [roleId, setRoleId] = useState(retryDraft?.roleId ?? team.entryRoleId);
  const [merge, setMerge] = useState(false);
  const submitted = useRef(false);
  const role = team.roles.find((item) => item.id === roleId);
  const subject = message ? details.trim() : title.trim();
  const canOpen = ready && !!role && !!subject && (!hasDraft || merge);
  return (
    <PersistentResponsiveDrawerShell
      desktopCentered
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      srLabel={heading}
      contentClassName="mx-auto workspace-account-dialog-shell"
    >
      <form
        className="workspace-account-dialog workspace-team-link-dialog workspace-team-draft"
        onSubmit={(event) => {
          event.preventDefault();
          if (
            !canOpen ||
            !role ||
            submitted.current ||
            (!isPromptDraftEmpty(draft.getCurrent()) && !merge)
          )
            return;
          submitted.current = true;
          const teamLabel = ru ? "Команда" : "Team";
          const text = [
            subject,
            `${teamLabel}: ${team.name}\n${recipient}: ${role.name}`,
            !message && details.trim(),
          ]
            .filter(Boolean)
            .join("\n\n");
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
        <h2>{heading}</h2>
        {retryDraft && (
          <p>
            {ru
              ? "Из прошлой задачи перенесены только название и роль. Добавьте детали перед отправкой."
              : "Only the previous title and role were copied. Add details before sending."}
          </p>
        )}
        {!message ? (
          <label>
            {ru ? "Название задачи" : "Task title"}
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              required
              maxLength={retryDraft ? 400 : 200}
            />
          </label>
        ) : null}
        <div className="team-role-routing-field">
          <span>{recipient}</span>
          <OptionPicker
            label={recipient}
            value={roleId}
            onChange={setRoleId}
            options={team.roles.map((item) => ({
              value: item.id,
              label: item.name,
            }))}
            displayOverride={
              role
                ? undefined
                : { label: ru ? "Роль недоступна" : "Role unavailable" }
            }
          />
        </div>
        <label>
          {message
            ? ru
              ? "Сообщение"
              : "Message"
            : ru
              ? "Описание"
              : "Description"}
          <textarea
            required={message}
            rows={4}
            maxLength={16000}
            value={details}
            onChange={(event) => setDetails(event.target.value)}
          />
        </label>
        {destination}
        <p>
          {message && bound
            ? ru
              ? "Первым сообщение получит оркестратор. Адресат указан в тексте."
              : "The recipient is named in the text. After sending, the team’s entry role receives the message first."
            : bound
              ? ru
                ? "Проверьте команду в черновике. Задачу первым получит оркестратор."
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
            disabled={!canOpen}
          >
            {ru ? "Открыть черновик" : "Open draft"}
          </button>
        </div>
      </form>
    </PersistentResponsiveDrawerShell>
  );
}
