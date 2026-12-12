import { useId, useState } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { PluginBrowserBbSdk } from "@get-bb/plugin-sdk/app";
import type {
  AutomationResponse,
  CreateAutomationInput,
} from "./src/rpc-types";
import {
  attachedAutomationTeam,
  hasAutomationRoute,
} from "./lib/assigned-team";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  PersistentResponsiveDrawerShell,
  useResponsiveDrawerRealization,
} from "@/components/ui/responsive-overlay";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import { Icon } from "@/components/ui/icon";
type TeamInventory = Awaited<
  ReturnType<PluginBrowserBbSdk["experimental_agentTeams"]["list"]>
>;

function AutomationChoice({
  label,
  value,
  placeholder,
  items,
  disabled,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  items: readonly { id: string; name: string; reason?: string | null }[];
  disabled?: boolean;
  onChange: (id: string) => void;
}) {
  return (
    <div className="automation-create-field">
      <span>{label}</span>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger aria-label={label}>
          <SelectValue placeholder={placeholder}>
            {items.find((item) => item.id === value)?.name}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem
              key={item.id}
              value={item.id}
              disabled={!!item.reason}
              title={item.reason ?? undefined}
            >
              {item.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function AutomationCreateDialog({
  open,
  editing,
  onDelete,
  onClose,
  projects,
  loadTeams,
  onCreate,
  queryClient,
  ru,
}: {
  open: boolean;
  editing?: AutomationResponse;
  onDelete?: () => void;
  onClose: () => void;
  projects: readonly { id: string; name: string }[];
  loadTeams: (projectId: string, signal: AbortSignal) => Promise<TeamInventory>;
  onCreate: (input: CreateAutomationInput) => Promise<void>;
  queryClient: QueryClient;
  ru: boolean;
}) {
  const titleId = useId();
  const { isContentRealized } = useResponsiveDrawerRealization({ open });
  const saved =
    editing?.execution.mode === "agent" ? editing.execution : undefined;
  const schedule =
    editing?.trigger.triggerType === "schedule" ? editing.trigger : undefined;
  const [name, setName] = useState(editing?.name ?? "");
  const [selectedProjectId, setProjectId] = useState("");
  const projectId =
    editing?.projectId ||
    selectedProjectId ||
    (projects.length === 1 ? projects[0]!.id : "");
  const [selectedTeam, setTeam] = useState<{
    id: string;
    revision: number;
  } | null>(
    saved?.team
      ? { id: saved.team.teamId, revision: saved.team.revision }
      : null,
  );
  const [cron, setCron] = useState(schedule?.cron ?? "manual");
  const [prompt, setPrompt] = useState(saved?.prompt ?? "");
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
    if (!hasAutomationRoute(row, teams.data?.controllerRoute))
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
  const attached = teams.data && attachedAutomationTeam(teams.data, projectId);
  const team =
    teams.isSuccess &&
    !teams.isFetching &&
    attached &&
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
              {editing
                ? ru
                  ? "Автоматизация"
                  : "Automation"
                : ru
                  ? "Новая автоматизация"
                  : "New automation"}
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
                  trigger:
                    cron === "manual"
                      ? { triggerType: "manual" }
                      : {
                          triggerType: "schedule",
                          cron,
                          timezone:
                            schedule?.timezone ||
                            Intl.DateTimeFormat().resolvedOptions().timeZone ||
                            "UTC",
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
                void teams.refetch();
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
              <div className="automation-create-name">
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
              </div>
              {!editing && projects.length > 1 ? (
                <AutomationChoice
                  label={ru ? "Проект" : "Project"}
                  value={projectId}
                  items={projects}
                  placeholder={ru ? "Выберите проект" : "Select project"}
                  onChange={(id) => {
                    setProjectId(id);
                    setTeam(null);
                  }}
                />
              ) : null}
              <AutomationChoice
                label={ru ? "Команда" : "Team"}
                value={team?.id ?? ""}
                items={(teams.data?.teams ?? []).map((row) => ({
                  id: row.id,
                  name: row.name,
                  reason: reason(row),
                }))}
                placeholder={ru ? "Выберите команду" : "Select team"}
                disabled={
                  !project ||
                  teams.isPending ||
                  teams.isError ||
                  teams.isFetching
                }
                onChange={(id) => {
                  const row = teams.data?.teams.find(
                    (item) => item.id === id && reason(item) === null,
                  );
                  setTeam(row ? { id: row.id, revision: row.revision } : null);
                }}
              />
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
                      ? "Прикрепите к проекту граф с оркестратором и аккаунтами у всех ролей или команду без стрелок."
                      : "Attach a supported controller graph with bound accounts for every role or a manual team without arrows."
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
              <AutomationChoice
                label={ru ? "Расписание" : "Schedule"}
                value={cron}
                onChange={setCron}
                items={[
                  ...(schedule &&
                  !["0 10 * * 1-5", "0 18 * * *"].includes(schedule.cron)
                    ? [
                        {
                          id: schedule.cron,
                          name: schedule.cron + " · " + schedule.timezone,
                        },
                      ]
                    : []),
                  {
                    id: "0 10 * * 1-5",
                    name: ru
                      ? "Каждый будний день · 10:00"
                      : "Weekdays · 10:00",
                  },
                  {
                    id: "0 18 * * *",
                    name: ru ? "Каждый день · 18:00" : "Every day · 18:00",
                  },
                  { id: "manual", name: ru ? "Только вручную" : "Manual only" },
                ]}
              />

              <p className="text-xs text-muted-foreground">
                {editing?.enabled
                  ? ru
                    ? "Изменения вступят в силу сразу после сохранения."
                    : "Changes apply immediately after saving."
                  : cron === "manual"
                    ? ru
                      ? "Запускается только кнопкой «Запустить»."
                      : "Runs only on request."
                    : ru
                      ? "Сохранится на паузе. Включите после проверки задания."
                      : "Saved paused. Check the task before enabling."}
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
                {editing && onDelete ? (
                  <Button
                    type="button"
                    className="mr-auto text-destructive"
                    variant="outline"
                    onClick={onDelete}
                  >
                    {ru ? "Удалить" : "Delete"}
                  </Button>
                ) : null}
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
