import { useId, useState } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import type { CreateAutomationInput } from "./src/rpc-types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  PersistentResponsiveDrawerShell,
  useResponsiveDrawerRealization,
} from "@/components/ui/responsive-overlay";
import { Icon } from "@/components/ui/icon";
type TeamInventory = Awaited<
  ReturnType<PluginBrowserBbSdk["experimental_agentTeams"]["list"]>
>;

export function AutomationCreateDialog({
  open,
  onClose,
  projects,
  loadTeams,
  onCreate,
  queryClient,
  ru,
}: {
  open: boolean;
  onClose: () => void;
  projects: readonly { id: string; name: string }[];
  loadTeams: (projectId: string, signal: AbortSignal) => Promise<TeamInventory>;
  onCreate: (input: CreateAutomationInput) => Promise<void>;
  queryClient: QueryClient;
  ru: boolean;
}) {
  const titleId = useId();
  const { isContentRealized } = useResponsiveDrawerRealization({ open });
  const [name, setName] = useState("");
  const [selectedProjectId, setProjectId] = useState("");
  const projectId =
    selectedProjectId || (projects.length === 1 ? projects[0]!.id : "");
  const [selectedTeam, setTeam] = useState<{
    id: string;
    revision: number;
  } | null>(null);
  const [cron, setCron] = useState("0 10 * * 1-5");
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const project = projects.find((row) => row.id === projectId);
  const teams = useQuery(
    {
      queryKey: ["automation-create-teams", projectId],
      queryFn: ({ signal }) => loadTeams(projectId, signal),
      enabled: open && project !== undefined,
      retry: false,
      staleTime: 0,
    },
    queryClient,
  );
  const reason = (row: TeamInventory["teams"][number]) => {
    if (row.projectId !== projectId)
      return ru ? "Другой проект" : "Different project";
    if (row.edges.length || "execution" in row)
      return ru
        ? "Запуск графа пока недоступен"
        : "Graph execution unavailable";
    if (
      teams.data?.binding?.projectId !== projectId ||
      teams.data.binding.teamId !== row.id
    )
      return ru
        ? "Команда не прикреплена к проекту"
        : "Team not attached to project";
    return null;
  };
  const attached = teams.data?.teams.find(
    (row) =>
      row.id === teams.data?.binding?.teamId && row.projectId === projectId,
  );
  const team =
    teams.isSuccess &&
    !teams.isFetching &&
    attached &&
    !reason(attached) &&
    attached.id === selectedTeam?.id &&
    attached.revision === selectedTeam.revision
      ? attached
      : undefined;
  const entry = team?.roles.find((role) => role.id === team.entryRoleId);
  const valid = project && team && entry && name.trim();
  return (
    <PersistentResponsiveDrawerShell
      desktopCentered
      open={open}
      labelledBy={titleId}
      contentClassName="automation-create-dialog mx-auto"
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
    >
      {isContentRealized ? (
        <div className="automation-create-body">
          <header className="automation-create-heading">
            <h2 id={titleId}>
              {ru ? "Новая автоматизация" : "New automation"}
            </h2>
            <button
              type="button"
              disabled={pending}
              aria-label={ru ? "Закрыть" : "Close"}
              onClick={onClose}
            >
              <Icon name="X" className="size-5" />
            </button>
          </header>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              if (!valid || !team || !entry || pending) return;
              setPending(true);
              setError(null);
              try {
                await onCreate({
                  projectId,
                  name: name.trim(),
                  enabled: false,
                  origin: "app",
                  trigger: {
                    triggerType: "schedule",
                    cron,
                    timezone:
                      Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
                  },
                  execution: {
                    mode: "agent",
                    team: { teamId: team.id, revision: team.revision },
                    prompt: prompt.trim() || name.trim(),
                    providerId: entry.providerId,
                    model: entry.model,
                    reasoningLevel: entry.reasoningLevel,
                    permissionMode: entry.permissionMode,
                    environment: { type: "project-default" },
                  },
                });
                onClose();
              } catch (failure) {
                setError(
                  failure instanceof Error
                    ? failure.message
                    : ru
                      ? "Не удалось сохранить автоматизацию."
                      : "Could not save automation.",
                );
              } finally {
                setPending(false);
              }
            }}
          >
            <fieldset disabled={pending} className="space-y-4">
              <label className="automation-create-field">
                <span>{ru ? "Название" : "Name"}</span>
                <Input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={200}
                  required
                  autoFocus
                />
              </label>
              {projects.length > 1 ? (
                <label className="automation-create-field">
                  <span>{ru ? "Проект" : "Project"}</span>
                  <select
                    value={projectId}
                    onChange={(event) => {
                      setProjectId(event.target.value);
                      setTeam(null);
                    }}
                  >
                    <option value="">
                      {ru ? "Выберите проект" : "Select project"}
                    </option>
                    {projects.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label className="automation-create-field">
                <span>{ru ? "Команда" : "Team"}</span>
                <select
                  value={team?.id ?? ""}
                  disabled={!project || teams.isPending || teams.isError}
                  onChange={(event) => {
                    const row = teams.data?.teams.find(
                      (item) =>
                        item.id === event.target.value && reason(item) === null,
                    );
                    setTeam(
                      row ? { id: row.id, revision: row.revision } : null,
                    );
                  }}
                >
                  <option value="">
                    {ru ? "Выберите команду" : "Select team"}
                  </option>
                  {(teams.data?.teams ?? []).map((row) => (
                    <option
                      key={row.id}
                      value={row.id}
                      disabled={reason(row) !== null}
                      title={reason(row) ?? undefined}
                    >
                      {row.name}
                    </option>
                  ))}
                </select>
              </label>
              {projects.length === 0 ? (
                <p role="status">
                  {ru ? "Сначала создайте проект." : "Create a project first."}
                </p>
              ) : null}
              {project &&
              teams.isSuccess &&
              !teams.isFetching &&
              !teams.data.teams.some((row) => reason(row) === null) ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {teams.data.teams.some(
                    (row) =>
                      row.projectId === projectId &&
                      (row.edges.length || "execution" in row),
                  )
                    ? ru
                      ? "Команды со стрелками пока нельзя запускать по расписанию. Прикрепите к проекту команду с ручным делегированием без стрелок."
                      : "Graph teams cannot run on a schedule yet. Attach a manual team without arrows to this project."
                    : ru
                      ? "Сначала прикрепите команду в настройках проекта."
                      : "Attach a team in project settings first."}
                </p>
              ) : null}
              {selectedTeam && teams.isSuccess && !teams.isFetching && !team ? (
                <p role="alert">
                  {ru
                    ? "Команда изменилась или недоступна. Выберите её заново."
                    : "The team changed or is unavailable. Select it again."}
                </p>
              ) : null}
              <label className="automation-create-field">
                <span>{ru ? "Расписание" : "Schedule"}</span>
                <select
                  value={cron}
                  onChange={(event) => setCron(event.target.value)}
                >
                  <option value="0 10 * * 1-5">
                    {ru ? "Каждый будний день · 10:00" : "Weekdays · 10:00"}
                  </option>
                  <option value="0 18 * * *">
                    {ru ? "Каждый день · 18:00" : "Every day · 18:00"}
                  </option>
                </select>
              </label>
              <details>
                <summary>{ru ? "Текст задания" : "Task text"}</summary>
                <Textarea
                  aria-label={ru ? "Текст задания" : "Task text"}
                  value={prompt}
                  placeholder={name}
                  onChange={(event) => setPrompt(event.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  {ru
                    ? "Если текст не задан, задачей будет название автоматизации."
                    : "The automation name is used as the task when this is empty."}
                </p>
              </details>
              <p className="text-xs text-muted-foreground">
                {ru
                  ? "Новая автоматизация сохранится на паузе. Перед включением проверьте задание и расписание."
                  : "New automations are saved paused. Review the task and schedule before enabling."}
              </p>
              {teams.isError ? (
                <p role="alert">
                  {ru
                    ? "Не удалось загрузить команды."
                    : "Could not load teams."}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={teams.isFetching}
                    onClick={() => void teams.refetch()}
                  >
                    {ru ? "Повторить" : "Retry"}
                  </Button>
                </p>
              ) : null}
              {error ? <p role="alert">{error}</p> : null}
              <div className="automation-create-footer">
                <Button type="button" variant="outline" onClick={onClose}>
                  {ru ? "Отмена" : "Cancel"}
                </Button>
                <Button type="submit" disabled={!valid || pending}>
                  {ru ? "Сохранить" : "Save"}
                </Button>
              </div>
            </fieldset>
          </form>
        </div>
      ) : null}
    </PersistentResponsiveDrawerShell>
  );
}
