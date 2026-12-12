import { WorkspaceTeamSettings } from "./WorkspaceTeamSettings";
import {
  statusLabel,
  type TeamRequestSelection,
} from "./WorkspaceTeamRequests";
import { Activity, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AgentTeamDefinition, Project } from "@bb/domain";
import { Icon } from "@bb/shared-ui/icon";
import { Button } from "@bb/shared-ui/button";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import { WorkspaceProviderIcon as ProviderIcon } from "./WorkspaceProviderIcon";
import { ProjectTeamCreator } from "@/components/settings/ProjectTeamCreator";
import { ProjectTeamEditor } from "@/components/settings/ProjectTeamEditor";
import { useProjectAgentTeams } from "@/hooks/queries/agent-team-queries";
import { invalidateProjectAgentTeamQueries } from "@/hooks/cache-owners/agent-team-cache-owner";
import { useSystemProviders } from "@/hooks/queries/system-queries";
import { sdk } from "@/lib/sdk";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import { WorkspaceTeamBuilder } from "./WorkspaceTeamBuilder";

export function WorkspaceTeams({
  projects,
  ru,
}: {
  projects: readonly Pick<Project, "id" | "name">[];
  ru: boolean;
}) {
  const [creating, setCreating] = useState<string | null>(null);
  const [chooseProject, setChooseProject] = useState(false);
  const [session, setSession] = useState(0);
  const [advanced, setAdvanced] = useState(false);
  const [settingsRole, setSettingsRole] = useState<string | undefined>();
  const [createRoleId, setCreateRoleId] = useState<string | undefined>();
  const [settingsTeam, setSettingsTeam] = useState<AgentTeamDefinition | null>(
    null,
  );
  const [editing, setEditing] = useState<{
    team: AgentTeamDefinition;
    inline: boolean;
    latest?: TeamRequestSelection;
  } | null>(null);
  const activeTeamQuery = useProjectAgentTeams(editing?.team.projectId);
  const activeTeam = activeTeamQuery.data
    ? activeTeamQuery.data.teams.find((team) => team.id === editing?.team.id)
    : editing?.team;
  const create = () => {
    setSession((value) => value + 1);
    if (projects.length === 1) setCreating(projects[0]!.id);
    else setChooseProject(true);
  };
  return (
    <section className="workspace-teams">
      {editing?.inline ? null : (
        <header className="workspace-page-heading">
          <div>
            <h1 className="text-2xl">{ru ? "Команды" : "Teams"}</h1>
            <p>
              {ru
                ? "Разные составы для разработки, исследования и выпуска."
                : "Different teams for development, research and delivery."}
            </p>
          </div>
          <button
            type="button"
            className="workspace-primary"
            onClick={create}
            disabled={projects.length === 0}
          >
            {ru ? "＋ Создать команду" : "+ Create team"}
          </button>
        </header>
      )}
      {editing?.inline ? (
        <>
          {activeTeam ? (
            <Activity mode={activeTeamQuery.isError ? "hidden" : "visible"}>
              <WorkspaceTeamBuilder
                key={activeTeam.id}
                team={activeTeam}
                initialRequest={editing.latest}
                projectName={
                  projects.find(
                    (project) => project.id === activeTeam.projectId,
                  )?.name ?? ""
                }
                ru={ru}
                onBack={() => setEditing(null)}
                onEdit={(roleId, createRole, full) => {
                  setAdvanced(!!full);
                  const nextRoleId = createRole
                    ? crypto.randomUUID()
                    : undefined;
                  setSession((value) => value + 1);
                  setSettingsRole(nextRoleId ?? roleId);
                  setCreateRoleId(nextRoleId);
                  setSettingsTeam(activeTeam);
                }}
              />
            </Activity>
          ) : null}
          {!activeTeam || activeTeamQuery.isError ? (
            <div role="alert" className="space-y-3">
              <p>
                {ru
                  ? "Команда недоступна. Обновите список перед изменением."
                  : "Team unavailable. Refresh the list before editing."}
              </p>
              {activeTeam ? (
                <Button
                  disabled={activeTeamQuery.isFetching}
                  onClick={() => void activeTeamQuery.refetch()}
                >
                  {ru ? "Повторить" : "Retry"}
                </Button>
              ) : null}
              <Button
                variant="outline"
                onClick={() => {
                  setEditing(null);
                  void activeTeamQuery.refetch();
                }}
              >
                {ru ? "К списку команд" : "Back to teams"}
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <div className="workspace-team-grid">
          {projects.map((project) => (
            <ProjectCards
              key={project.id}
              project={project}
              ru={ru}
              onOpen={(team, inline, latest) => {
                setSession((value) => value + 1);
                if (inline) setEditing({ team, inline, latest });
                else {
                  setAdvanced(false);
                  setSettingsRole(undefined);
                  setCreateRoleId(undefined);
                  setSettingsTeam(team);
                }
              }}
            />
          ))}
          <button
            type="button"
            className="workspace-create-tile"
            onClick={create}
            disabled={projects.length === 0}
          >
            <Icon name="Plus" className="size-6" />
            <span>{ru ? "Новая команда" : "New team"}</span>
            <small>
              {ru
                ? "Свой состав, модели и аккаунты"
                : "Your own roles, models and accounts"}
            </small>
          </button>
        </div>
      )}
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={chooseProject}
        onOpenChange={setChooseProject}
        srLabel={ru ? "Проект новой команды" : "Project for new team"}
        contentClassName="mx-auto max-w-md"
      >
        <div className="space-y-3 p-6">
          <h2 className="text-lg font-semibold">
            {ru ? "Проект новой команды" : "Project for new team"}
          </h2>
          {projects.map((project) => (
            <Button
              key={project.id}
              variant="outline"
              className="w-full justify-start"
              onClick={() => {
                setChooseProject(false);
                setCreating(project.id);
              }}
            >
              {project.name}
            </Button>
          ))}
          {projects.length === 0 ? (
            <p>{ru ? "Сначала создайте проект." : "Create a project first."}</p>
          ) : null}
        </div>
      </PersistentResponsiveDrawerShell>
      {creating ? (
        <ProjectTeamCreator
          key={session}
          projectId={creating}
          projectName={
            projects.find((project) => project.id === creating)?.name
          }
          onCreated={(team: AgentTeamDefinition) => {
            setCreating(null);
            setEditing({ team, inline: true });
          }}
          open
          session={session}
          onClose={() => setCreating(null)}
        />
      ) : null}
      {settingsTeam && !settingsRole && !advanced ? (
        <WorkspaceTeamSettings
          key={session}
          team={settingsTeam}
          ru={ru}
          projectName={
            projects.find((p) => p.id === settingsTeam.projectId)?.name ?? ""
          }
          advanced={() => setAdvanced(true)}
          close={(archived) => {
            setSettingsTeam(null);
            if (archived) setEditing(null);
          }}
        />
      ) : settingsTeam ? (
        <ProjectTeamEditor
          key={session}
          team={settingsTeam}
          initialRoleId={settingsRole}
          createRoleId={createRoleId}
          open
          session={session}
          onClose={() => setSettingsTeam(null)}
        />
      ) : null}
    </section>
  );
}

function ProjectCards({
  project,
  ru,
  onOpen,
}: {
  project: Pick<Project, "id" | "name">;
  ru: boolean;
  onOpen: (
    team: AgentTeamDefinition,
    inline: boolean,
    latest?: TeamRequestSelection,
  ) => void;
}) {
  const query = useProjectAgentTeams(project.id, true);
  const providers = useSystemProviders();
  const client = useQueryClient();
  const duplicate = useMutation({
    mutationFn: (team: AgentTeamDefinition) =>
      sdk.experimental_agentTeams.save({
        projectId: project.id,
        expectedRevision: null,
        definition: {
          ...team,
          id: crypto.randomUUID(),
          revision: 1,
          name: copyName(team.name, query.data?.teams ?? [], ru),
        },
      }),
    onSuccess: () => invalidateProjectAgentTeamQueries(client, project.id),
    meta: { showErrorToast: false },
  });
  if (query.isPending)
    return <p role="status">{ru ? "Загрузка команд…" : "Loading teams…"}</p>;
  if (query.isError)
    return (
      <div role="alert">
        <p>
          {project.name}:{" "}
          {ru ? "Не удалось загрузить команды." : "Could not load teams."}
        </p>
        <Button variant="outline" onClick={() => void query.refetch()}>
          {ru ? "Повторить" : "Retry"}
        </Button>
      </div>
    );
  const summaries =
    query.data.summaries && !query.isError
      ? new Map(query.data.summaries.map((row) => [row.teamId, row]))
      : null;
  return (
    <>
      {duplicate.isError ? (
        <p role="alert">
          {getMutationErrorMessage({
            error: duplicate.error,
            fallbackMessage: ru
              ? "Не удалось скопировать команду."
              : "Could not copy team.",
          })}
        </p>
      ) : null}
      {query.data.teams.map((team) => {
        const summary = summaries?.get(team.id);
        const status = summary
          ? statusLabel(summary.status, ru)
          : summaries
            ? ru
              ? "не запущена"
              : "not started"
            : ru
              ? "нет данных"
              : "unavailable";
        const fallback = summaries ? 0 : "—";
        return (
          <article key={team.id} className="workspace-team-summary">
            <button
              type="button"
              className="workspace-team-open"
              aria-label={(ru ? "Открыть команду " : "Open team ") + team.name}
              onClick={() => onOpen(team, true, summary?.latest)}
            />
            <div className="workspace-team-meta">
              <span>{project.name}</span>
              <span
                title={
                  ru
                    ? "Последний запрос в видимых диалогах проекта вне архива"
                    : "Latest request in visible, non-archived project conversations"
                }
              >
                <i data-status={summary?.status} />
                {status}
              </span>
            </div>
            <h2 className="text-xl">{team.name}</h2>
            <p className="workspace-team-sub">
              {team.roles.length} {ru ? "ролей" : "roles"} ·{" "}
              {new Set(team.roles.map((role) => role.providerId)).size}{" "}
              {ru ? "провайдера" : "providers"}
            </p>
            <div className="workspace-role-avatars">
              {team.roles.map((role) => (
                <span key={role.id} title={role.name + " · " + role.providerId}>
                  <ProviderIcon
                    providerKind="agent"
                    provider={
                      providers.data?.find(
                        (provider) => provider.id === role.providerId,
                      ) ?? { id: role.providerId, icon: "Code", logoUrl: null }
                    }
                    className="size-[18px]"
                  />
                </span>
              ))}
            </div>
            <div className="workspace-team-stat">
              <span>
                {ru ? "Задач: " : "Tasks: "}
                {summary?.total ?? fallback}
              </span>
              <span>
                {ru ? "Готово: " : "Done: "}
                {summary?.completed ?? fallback}
              </span>
            </div>
            <div className="workspace-team-actions">
              <button
                type="button"
                className="workspace-primary"
                onClick={() => onOpen(team, true, summary?.latest)}
              >
                {ru ? "Открыть конструктор →" : "Open builder →"}
              </button>
              <button
                type="button"
                className="workspace-primary workspace-icon-action"
                aria-label={ru ? "Дублировать команду" : "Duplicate team"}
                disabled={duplicate.isPending}
                onClick={() => duplicate.mutate(team)}
              >
                <Icon name="Copy" className="size-5" />
              </button>
              <button
                type="button"
                className="workspace-primary workspace-icon-action"
                aria-label={ru ? "Настройки команды" : "Team settings"}
                onClick={() => onOpen(team, false)}
              >
                <Icon name="Settings" className="size-5" />
              </button>
            </div>
          </article>
        );
      })}
    </>
  );
}

function copyName(
  name: string,
  teams: readonly AgentTeamDefinition[],
  ru: boolean,
) {
  const names = new Set(teams.map((t) => t.name));
  for (let n = 1; ; n++) {
    const suffix = (ru ? " · копия" : " · copy") + (n > 1 ? " " + n : "");
    const prefix = name
      .slice(0, 200 - suffix.length)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd();
    if (!names.has(prefix + suffix)) return prefix + suffix;
  }
}
