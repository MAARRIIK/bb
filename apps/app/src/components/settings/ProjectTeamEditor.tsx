import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AgentTeamDefinition } from "@bb/domain";
import {
  ProjectTeamRoleRouting,
  validateTeamRoleRoutingChange,
  getTeamRoleRoutingErrorMessage,
} from "./ProjectTeamRoleRouting";
import {
  ProjectTeamLimitsEditor,
  ProjectTeamRolePolicy,
} from "./ProjectTeamRolePolicy";
import {
  addProjectTeamWorker,
  buildProjectTeamDefinition,
  createProjectTeamDraft,
  getProjectTeamDraftIssues,
  getProjectTeamRemovalBlockers,
  isProjectTeamPolicyEditable,
  ProjectTeamDraftError,
  projectTeamDraftIssueMessage,
  removeProjectTeamWorker,
  type TeamRoleDraft,
} from "./project-team-draft";
import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import { Textarea } from "@bb/shared-ui/textarea";
import {
  PersistentResponsiveDrawerShell,
  useResponsiveDrawerRealization,
} from "@bb/shared-ui/responsive-overlay";
import { invalidateProjectAgentTeamQueries } from "@/hooks/cache-owners/agent-team-cache-owner";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import { sdk } from "@/lib/sdk";

export function ProjectTeamEditor({
  team,
  open,
  session,
  onClose,
}: {
  team: AgentTeamDefinition;
  open: boolean;
  session: number;
  onClose: () => void;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const { isContentRealized } = useResponsiveDrawerRealization({ open });
  const [pending, setPending] = useState(false);
  return (
    <PersistentResponsiveDrawerShell
      desktopCentered
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      srLabel={ru ? "Редактировать команду" : "Edit team"}
      contentClassName="mx-auto max-w-3xl"
    >
      {isContentRealized ? (
        <ProjectTeamEditorForm
          key={session}
          team={team}
          onClose={onClose}
          onPendingChange={setPending}
        />
      ) : null}
    </PersistentResponsiveDrawerShell>
  );
}

function ProjectTeamEditorForm({
  team,
  onClose,
  onPendingChange,
}: {
  team: AgentTeamDefinition;
  onClose: () => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(() => createProjectTeamDraft(team));
  const [editingRouting, setEditingRouting] = useState<string | null>(null);
  const [routingPending, setRoutingPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const focusAddAfterRemoval = useRef(false);
  const roles = draft.roleOrder.flatMap((id) =>
    draft.roles[id] ? [draft.roles[id]!] : [],
  );
  const issues = getProjectTeamDraftIssues(team, draft);
  const policyEditable = isProjectTeamPolicyEditable(team);
  const updateRole = (
    id: string,
    update: (role: TeamRoleDraft) => TeamRoleDraft,
  ) =>
    setDraft((current) => {
      const role = current.roles[id];
      return role
        ? { ...current, roles: { ...current.roles, [id]: update(role) } }
        : current;
    });
  const save = useMutation({
    onMutate: () => onPendingChange(true),
    onSettled: () => onPendingChange(false),
    mutationFn: async () => {
      if (editingRouting !== null)
        throw new Error("Apply or cancel the role changes before saving.");
      const definition = buildProjectTeamDefinition(team, draft);
      const changes = await Promise.all(
        roles
          .flatMap((role) => (role.routingChange ? [role.routingChange] : []))
          .map(validateTeamRoleRoutingChange),
      );
      if (
        new Set(
          changes
            .filter((change) => change.routing.accountBindingId !== null)
            .map((change) => change.hostId),
        ).size > 1
      )
        throw new Error("All bound roles must use the same machine.");
      return sdk.experimental_agentTeams.save({
        projectId: team.projectId,
        definition,
        expectedRevision: team.revision,
      });
    },
    onSuccess: async () => {
      await invalidateProjectAgentTeamQueries(queryClient, team.projectId);
      onClose();
    },
    onError: (failure) => {
      setError(
        failure instanceof ProjectTeamDraftError
          ? failure.issues
              .map((issue) => projectTeamDraftIssueMessage(issue, ru))
              .join("\n")
          : getTeamRoleRoutingErrorMessage(
              failure,
              ru,
              ru ? "Не удалось сохранить команду." : "Could not save the team.",
            ),
      );
      void invalidateProjectAgentTeamQueries(queryClient, team.projectId);
    },
    meta: { showErrorToast: false },
  });
  const busy = save.isPending || routingPending;
  const policyBusy = busy || editingRouting !== null || !policyEditable;
  return (
    <div className="flex min-h-0 flex-col">
      <div className="min-h-0 space-y-4 overflow-y-auto p-6">
        <h2 className="text-lg font-semibold">
          {ru ? "Редактировать команду" : "Edit team"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {ru
            ? "Сохранение меняет настройки команды, но не привязывает её к проекту. Уже принятые задания сохраняют прежние роли, инструкции и лимиты."
            : "Saving updates the team but does not attach it to the project. Already accepted work keeps its original roles, instructions and limits."}
        </p>
        <fieldset disabled={busy} className="space-y-4">
          <label className="block space-y-1 text-sm">
            <span>{ru ? "Название" : "Name"}</span>
            <Input
              value={draft.name}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  name: event.target.value,
                }))
              }
              maxLength={200}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>{ru ? "Правила команды" : "Team rules"}</span>
            <Textarea
              value={draft.rules}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  rules: event.target.value,
                }))
              }
              maxLength={10000}
            />
          </label>
          {!policyEditable ? (
            <p role="status" className="text-sm text-muted-foreground">
              {ru
                ? "Состав ролей и политики графового черновика здесь не меняются. Публичный запуск графов пока недоступен. Инструкции и настройки исполнителей сохраняются без изменения графа."
                : "Role structure and policies of graph drafts cannot be changed here. Public graph execution is unavailable. Instructions and routing can be saved without changing the graph."}
            </p>
          ) : null}
          <ProjectTeamLimitsEditor
            limits={draft.limits}
            disabled={policyBusy}
            onChange={(limits) =>
              setDraft((current) => ({ ...current, limits }))
            }
          />
          {policyEditable &&
          roles.some((role) => role.delegation.enabled) &&
          (Number(draft.limits.maxTasks) < 2 ||
            Number(draft.limits.maxDepth) < 1) ? (
            <p role="status" className="text-sm text-warning-text">
              {ru
                ? "С этими лимитами дочерние задачи не смогут запускаться: нужны хотя бы 2 задачи на запрос и глубина 1. Лимиты автоматически не повышаются."
                : "These limits prevent child tasks: at least 2 tasks per request and depth 1 are needed. Limits are not raised automatically."}
            </p>
          ) : null}
          {roles.map((role) => {
            const baseName =
              role.name || (ru ? "Новый работник" : "New worker");
            const name =
              roles.filter((other) => other.name === role.name).length > 1
                ? `${baseName} · ${role.id}`
                : baseName;
            const blockers = getProjectTeamRemovalBlockers(
              team,
              draft,
              role.id,
            );
            return (
              <fieldset key={role.id} className="space-y-3">
                <legend className="text-sm font-medium">{name}</legend>
                <label className="block space-y-1 text-sm">
                  <span>{ru ? "Название роли" : "Role name"}</span>
                  <Input
                    aria-label={`${ru ? "Название роли" : "Role name"}: ${name}`}
                    autoFocus={role.baseline === null}
                    disabled={!policyEditable}
                    maxLength={200}
                    value={role.name}
                    onChange={(event) =>
                      updateRole(role.id, (current) => ({
                        ...current,
                        name: event.target.value,
                      }))
                    }
                  />
                </label>
                {role.kind === "orchestrator" ? (
                  <p className="text-sm text-muted-foreground">
                    {ru
                      ? "Входная роль команды. Её ID и тип сохраняются."
                      : "The team's entry role. Its ID and kind are preserved."}
                  </p>
                ) : null}
                <p className="break-words text-sm text-muted-foreground">
                  {role.routing
                    ? `${role.routing.providerId} · ${role.routing.model} · ${role.routing.accountBindingId ?? (ru ? "Без привязки аккаунта" : "No account binding")}`
                    : ru
                      ? "Исполнитель ещё не выбран."
                      : "Role routing is not configured."}
                </p>
                {editingRouting === role.id ? (
                  <ProjectTeamRoleRouting
                    projectId={team.projectId}
                    roleId={role.id}
                    initialRouting={role.routing}
                    disabled={busy}
                    onPendingChange={(pending) => {
                      setRoutingPending(pending);
                      onPendingChange(pending);
                    }}
                    onCancel={() => setEditingRouting(null)}
                    onApply={(change) => {
                      const otherHosts = roles.flatMap((other) =>
                        other.id !== role.id &&
                        other.routingChange?.routing.accountBindingId != null
                          ? [other.routingChange.hostId]
                          : [],
                      );
                      if (
                        change.routing.accountBindingId !== null &&
                        otherHosts.some((hostId) => hostId !== change.hostId)
                      )
                        throw new Error(
                          "All bound roles must use the same machine.",
                        );
                      updateRole(role.id, (current) => ({
                        ...current,
                        routing: change.routing,
                        routingChange: change,
                      }));
                      setEditingRouting(null);
                    }}
                  />
                ) : (
                  <Button
                    variant="outline"
                    disabled={busy || editingRouting !== null}
                    onClick={() => setEditingRouting(role.id)}
                  >
                    {ru
                      ? `Изменить исполнителя: ${name}`
                      : `Edit role routing: ${name}`}
                  </Button>
                )}
                <label className="block space-y-1 text-sm">
                  <span>{ru ? "Системная инструкция" : "System prompt"}</span>
                  <Textarea
                    value={role.systemPrompt}
                    onChange={(event) =>
                      updateRole(role.id, (current) => ({
                        ...current,
                        systemPrompt: event.target.value,
                      }))
                    }
                    maxLength={20000}
                  />
                </label>
                <label className="block space-y-1 text-sm">
                  <span>{ru ? "Правила роли" : "Role rules"}</span>
                  <Textarea
                    value={role.rules}
                    onChange={(event) =>
                      updateRole(role.id, (current) => ({
                        ...current,
                        rules: event.target.value,
                      }))
                    }
                    maxLength={10000}
                  />
                </label>
                <ProjectTeamRolePolicy
                  role={role}
                  roles={roles}
                  entryRoleId={team.entryRoleId}
                  disabled={policyBusy}
                  onChange={(delegation) =>
                    updateRole(role.id, (current) => ({
                      ...current,
                      delegation,
                    }))
                  }
                />
                {role.kind === "worker" ? (
                  <>
                    {policyEditable && blockers.length > 0 ? (
                      <p className="text-sm text-muted-foreground">
                        {ru
                          ? "Перед удалением явно очистите ссылки и делегирование"
                          : "Explicitly clear references and delegation before removal"}
                        : {blockers.join(", ")}
                      </p>
                    ) : null}
                    <Button
                      variant="outline"
                      disabled={policyBusy || blockers.length > 0}
                      onClick={() => {
                        focusAddAfterRemoval.current = true;
                        setDraft((current) =>
                          removeProjectTeamWorker(team, current, role.id),
                        );
                      }}
                    >
                      {ru
                        ? `Удалить работника: ${name}`
                        : `Remove worker: ${name}`}
                    </Button>
                  </>
                ) : null}
              </fieldset>
            );
          })}
          <Button
            ref={(element) => {
              if (
                element &&
                focusAddAfterRemoval.current &&
                roles.length < 64
              ) {
                element.focus();
                focusAddAfterRemoval.current = false;
              }
            }}
            variant="outline"
            disabled={policyBusy || roles.length >= 64}
            onClick={() =>
              setDraft((current) =>
                addProjectTeamWorker(team, current, crypto.randomUUID()),
              )
            }
          >
            {ru ? "Добавить работника" : "Add worker"}
          </Button>
        </fieldset>
        {issues.length > 0 ? (
          <div role="alert" className="space-y-1 text-sm text-destructive">
            {issues.map((issue, index) => (
              <p key={`${issue.code}-${issue.roleName ?? "team"}-${index}`}>
                {projectTeamDraftIssueMessage(issue, ru)}
              </p>
            ))}
          </div>
        ) : null}
        {error === null ? null : (
          <p
            role="alert"
            className="whitespace-pre-wrap text-sm text-destructive"
          >
            {error}
          </p>
        )}
      </div>
      <div className="flex shrink-0 gap-2 border-t border-border px-6 py-4">
        <Button
          disabled={
            busy ||
            editingRouting !== null ||
            issues.length > 0 ||
            !draft.name.trim()
          }
          onClick={() => {
            setError(null);
            save.mutate();
          }}
        >
          {ru ? "Сохранить" : "Save"}
        </Button>
        <Button variant="outline" disabled={busy} onClick={onClose}>
          {ru ? "Отмена" : "Cancel"}
        </Button>
      </div>
    </div>
  );
}
