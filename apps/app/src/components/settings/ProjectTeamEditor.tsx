import { OptionPicker } from "@/components/pickers/OptionPicker";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AgentTeamDefinition } from "@bb/domain";
import {
  ProjectTeamRoleRouting,
  validateTeamRoleRoutingChange,
  getTeamRoleRoutingErrorMessage,
  type TeamRoleRoutingEditor,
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
  ProjectTeamDraftError,
  projectTeamDraftIssueMessage,
  removeProjectTeamWorker,
  type TeamRoleDraft,
} from "./project-team-draft";
import { usePrefersReducedMotion } from "@bb/shared-ui/hooks/use-media-query";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { Input } from "@bb/shared-ui/input";
import { Textarea } from "@bb/shared-ui/textarea";
import {
  PersistentResponsiveDrawerShell,
  useResponsiveDrawerRealization,
} from "@bb/shared-ui/responsive-overlay";
import { invalidateProjectAgentTeamQueries } from "@/hooks/cache-owners/agent-team-cache-owner";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import { sdk } from "@/lib/sdk";
import { ProjectTeamGraphEditor } from "./ProjectTeamGraphEditor";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@bb/shared-ui/tabs";

function editorTitle(
  roleId: string | undefined,
  createId: string | undefined,
  ru: boolean,
) {
  if (!roleId) return ru ? "Редактировать команду" : "Edit team";
  if (createId === roleId) return ru ? "Добавить роль" : "Add role";
  return ru ? "Настройки роли" : "Role settings";
}

export function ProjectTeamEditor({
  team,
  open,
  session,
  onClose,
  inline = false,
  initialRoleId,
  createRoleId,
}: {
  team: AgentTeamDefinition;
  open: boolean;
  session: number;
  onClose: () => void;
  inline?: boolean;
  initialRoleId?: string;
  createRoleId?: string;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const { isContentRealized } = useResponsiveDrawerRealization({ open });
  const [pending, setPending] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const [closing, setClosing] = useState(false);
  const closeEditor = () => {
    if (initialRoleId && !reducedMotion) setClosing(true);
    else onClose();
  };
  if (inline)
    return open ? (
      <div className="rounded-xl border border-border bg-card p-5">
        <ProjectTeamEditorForm
          key={session}
          team={team}
          initialRoleId={initialRoleId}
          createRoleId={createRoleId}
          onClose={onClose}
          onPendingChange={setPending}
        />
      </div>
    ) : null;
  return (
    <PersistentResponsiveDrawerShell
      desktopCentered
      open={open && !closing}
      motionDurationMs={initialRoleId ? 180 : undefined}
      onContentAnimationEnd={(visible) => {
        if (closing && !visible) onClose();
      }}
      onOpenChange={(next) => {
        if (!next && !pending) closeEditor();
      }}
      srLabel={editorTitle(initialRoleId, createRoleId, ru)}
      contentClassName={
        initialRoleId
          ? "project-team-role-sheet mx-auto max-w-[580px]"
          : "mx-auto max-w-3xl"
      }
    >
      {initialRoleId || isContentRealized ? (
        <ProjectTeamEditorForm
          key={session}
          team={team}
          initialRoleId={initialRoleId}
          createRoleId={createRoleId}
          onClose={closeEditor}
          onPendingChange={setPending}
        />
      ) : null}
    </PersistentResponsiveDrawerShell>
  );
}

function ProjectTeamEditorForm({
  team,
  initialRoleId,
  createRoleId,
  onClose,
  onPendingChange,
}: {
  team: AgentTeamDefinition;
  initialRoleId?: string;
  createRoleId?: string;
  onClose: () => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(() =>
    createRoleId
      ? addProjectTeamWorker(team, createProjectTeamDraft(team), createRoleId)
      : createProjectTeamDraft(team),
  );
  const [roleTab, setRoleTab] = useState("settings");
  const [editingRouting, setEditingRouting] = useState<string | null>(null);
  const [routingPending, setRoutingPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const focusAddAfterRemoval = useRef(false);
  const formRoot = useRef<HTMLDivElement>(null);
  const roleRoutingEditor = useRef<TeamRoleRoutingEditor>(null);
  const [roleActionsTarget, setRoleActionsTarget] =
    useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!initialRoleId) return;
    const role = Array.from(
      formRoot.current?.querySelectorAll<HTMLElement>("[data-team-role]") ?? [],
    ).find((element) => element.dataset.teamRole === initialRoleId);
    role
      ?.querySelector<HTMLInputElement>("input")
      ?.focus({ preventScroll: true });
  }, [initialRoleId]);
  const roles = draft.roleOrder.flatMap((id) =>
    draft.roles[id] ? [draft.roles[id]!] : [],
  );
  const issues = getProjectTeamDraftIssues(team, draft);
  const formIssues = createRoleId
    ? issues.filter((issue) => issue.code !== "routing")
    : issues;
  const [nameTouched, setNameTouched] = useState(false);
  const visibleIssues =
    createRoleId && !nameTouched
      ? formIssues.filter(
          (issue) => issue.code !== "name" || issue.roleName !== createRoleId,
        )
      : formIssues;
  const issueMessage = (issue: (typeof issues)[number]) =>
    projectTeamDraftIssueMessage(
      {
        ...issue,
        roleName:
          issue.roleName === createRoleId
            ? ru
              ? "Новая роль"
              : "New role"
            : issue.roleName,
      },
      ru,
    );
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
      if (editingRouting !== null && initialRoleId === undefined)
        throw new Error("Apply or cancel the role changes before saving.");
      if (
        initialRoleId &&
        draft.roles[initialRoleId] &&
        !roleRoutingEditor.current
      )
        throw new Error("Review the role settings.");
      const change = roleRoutingEditor.current?.getChange() ?? null;
      const savingDraft =
        change && draft.roles[change.roleId]
          ? {
              ...draft,
              roles: {
                ...draft.roles,
                [change.roleId]: {
                  ...draft.roles[change.roleId]!,
                  routing: change.routing,
                  routingChange: change,
                },
              },
            }
          : draft;
      const definition = buildProjectTeamDefinition(team, savingDraft);
      const changes = await Promise.all(
        savingDraft.roleOrder
          .flatMap((id) =>
            savingDraft.roles[id] ? [savingDraft.roles[id]!] : [],
          )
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
          ? failure.issues.map(issueMessage).join("\n")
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
  const policyBusy = busy || editingRouting !== null;
  const missingRole =
    initialRoleId !== undefined &&
    !roles.some((role) => role.id === initialRoleId) &&
    !team.roles.some((role) => role.id === initialRoleId) &&
    createRoleId !== initialRoleId;
  const removing =
    initialRoleId !== undefined &&
    !missingRole &&
    !roles.some((role) => role.id === initialRoleId);
  return (
    <Tabs
      ref={formRoot}
      value={roleTab}
      onValueChange={setRoleTab}
      className="flex min-h-0 flex-col"
      data-team-role-dialog={initialRoleId ? "" : undefined}
      data-confirm-removal={removing || undefined}
    >
      <div className="min-h-0 space-y-4 overflow-y-auto p-6">
        <div className="project-team-editor-heading">
          <h2 className="text-lg font-semibold">
            {removing
              ? ru
                ? "Удалить роль?"
                : "Remove role?"
              : editorTitle(initialRoleId, createRoleId, ru)}
          </h2>
          <button
            type="button"
            className="workspace-dialog-close"
            aria-label={ru ? "Закрыть" : "Close"}
            disabled={busy}
            onClick={onClose}
          >
            <Icon name="X" className="size-4" />
          </button>
        </div>
        <p
          className={
            initialRoleId ? "sr-only" : "text-sm text-muted-foreground"
          }
        >
          {initialRoleId
            ? ru
              ? "Изменения применятся к новым задачам этой роли."
              : "Changes apply to new tasks for this role."
            : ru
              ? "Сохранение меняет настройки команды, но не привязывает её к проекту. Уже принятые задания сохраняют прежние роли, инструкции и лимиты."
              : "Saving updates the team but does not attach it to the project. Already accepted work keeps its original roles, instructions and limits."}
        </p>
        {initialRoleId && !removing ? (
          <TabsList aria-label={ru ? "Настройки роли" : "Role settings"}>
            <TabsTrigger value="settings">
              {ru ? "Основное" : "Settings"}
            </TabsTrigger>
            <TabsTrigger value="instructions">
              {ru ? "Инструкции" : "Instructions"}
            </TabsTrigger>
          </TabsList>
        ) : null}
        {removing ? (
          <p role="status" className="text-sm text-muted-foreground">
            {ru
              ? "Роль исчезнет из состава команды. История уже принятых задач сохранится."
              : "This role will leave the team. Previously accepted tasks keep their history."}
          </p>
        ) : null}
        {missingRole ? (
          <p role="alert">
            {ru
              ? "Эта роль больше недоступна. Закройте окно и обновите команду."
              : "This role is no longer available. Close this dialog and refresh the team."}
          </p>
        ) : null}
        <RoleEditorPanel
          singleRole={initialRoleId !== undefined}
          value={roleTab}
        >
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            {initialRoleId === undefined ? (
              <>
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
                {team.edges.length > 0 ? (
                  <p role="status" className="text-sm text-muted-foreground">
                    {ru
                      ? "Стрелки сохранятся при редактировании ролей. Перед удалением роли уберите её стрелки в конструкторе."
                      : "Editing roles keeps arrows intact. Remove connected arrows in the builder before deleting a role."}
                  </p>
                ) : null}
                <ProjectTeamLimitsEditor
                  limits={draft.limits}
                  disabled={policyBusy}
                  onChange={(limits) =>
                    setDraft((current) => ({ ...current, limits }))
                  }
                />
                {team.edges.length === 0 ? (
                  <ProjectTeamGraphEditor
                    team={team}
                    roles={roles}
                    execution={draft.execution}
                    disabled={busy || editingRouting !== null}
                    onChange={(execution) =>
                      setDraft((current) => ({ ...current, execution }))
                    }
                  />
                ) : null}
                {roles.some((role) => role.delegation.enabled) &&
                (Number(draft.limits.maxTasks) < 2 ||
                  Number(draft.limits.maxDepth) < 1) ? (
                  <p role="status" className="text-sm text-warning-text">
                    {ru
                      ? "С этими лимитами дочерние задачи не смогут запускаться: нужны хотя бы 2 задачи на запрос и глубина 1. Лимиты автоматически не повышаются."
                      : "These limits prevent child tasks: at least 2 tasks per request and depth 1 are needed. Limits are not raised automatically."}
                  </p>
                ) : null}
              </>
            ) : null}
            {roles
              .filter(
                (role) =>
                  initialRoleId === undefined || role.id === initialRoleId,
              )
              .map((role) => {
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
                  <fieldset
                    key={role.id}
                    data-team-role={role.id}
                    className="min-w-0 space-y-3"
                  >
                    <legend
                      className={
                        initialRoleId ? "sr-only" : "text-sm font-medium"
                      }
                    >
                      {name}
                    </legend>
                    <div
                      className="space-y-3"
                      hidden={
                        initialRoleId !== undefined && roleTab !== "settings"
                      }
                    >
                      <label className="block space-y-1 text-sm">
                        <span>{ru ? "Название роли" : "Role name"}</span>
                        <Input
                          aria-label={`${ru ? "Название роли" : "Role name"}: ${name}`}
                          autoFocus={role.baseline === null}
                          maxLength={200}
                          value={role.name}
                          onChange={(event) => {
                            if (role.id === createRoleId) setNameTouched(true);
                            const nextName = event.target.value;
                            updateRole(role.id, (current) => ({
                              ...current,
                              name: nextName,
                            }));
                          }}
                        />
                      </label>
                      {initialRoleId ? (
                        <div className="team-role-routing-field">
                          <span>{ru ? "Назначение" : "Role kind"}</span>
                          <OptionPicker
                            label={ru ? "Назначение" : "Role kind"}
                            value={role.specialty ?? role.kind}
                            options={
                              [
                                {
                                  value: "orchestrator",
                                  label: ru ? "Оркестратор" : "Orchestrator",
                                  disabled: role.kind !== "orchestrator",
                                },
                                {
                                  value: "worker",
                                  label: ru ? "Исполнитель" : "Worker",
                                  disabled: role.kind === "orchestrator",
                                },
                                {
                                  value: "researcher",
                                  label: ru ? "Исследователь" : "Researcher",
                                  disabled: role.kind === "orchestrator",
                                },
                                {
                                  value: "tester",
                                  label: ru ? "Тестировщик" : "Tester",
                                  disabled: role.kind === "orchestrator",
                                },
                                {
                                  value: "reviewer",
                                  label: ru ? "Ревьюер" : "Reviewer",
                                  disabled: role.kind === "orchestrator",
                                },
                              ] as const
                            }
                            disabled={busy}
                            notice={
                              role.kind === "orchestrator"
                                ? ru
                                  ? "Входная роль закреплена за оркестратором."
                                  : "The orchestrator is the entry role."
                                : ru
                                  ? "Специализация не меняет права и инструкции."
                                  : "Specialty does not change permissions or instructions."
                            }
                            onChange={(value) => {
                              if (
                                value === "orchestrator" ||
                                role.kind !== "worker"
                              )
                                return;
                              updateRole(role.id, (current) => ({
                                ...current,
                                specialty:
                                  value === "worker" ? undefined : value,
                              }));
                            }}
                          />
                        </div>
                      ) : null}
                      {!initialRoleId && role.kind === "orchestrator" ? (
                        <p className="text-sm text-muted-foreground">
                          {ru
                            ? "Входная роль команды. Её ID и тип сохраняются."
                            : "The team's entry role. Its ID and kind are preserved."}
                        </p>
                      ) : null}
                      {initialRoleId === undefined ? (
                        <p className="break-words text-sm text-muted-foreground">
                          {role.routing
                            ? `${role.routing.providerId} · ${role.routing.model} · ${role.routing.accountBindingId ?? (ru ? "Без привязки аккаунта" : "No account binding")}`
                            : ru
                              ? "Исполнитель ещё не выбран."
                              : "Role routing is not configured."}
                        </p>
                      ) : null}
                      {initialRoleId !== undefined ||
                      editingRouting === role.id ? (
                        <ProjectTeamRoleRouting
                          dialog={initialRoleId !== undefined}
                          routingRef={
                            initialRoleId !== undefined
                              ? roleRoutingEditor
                              : undefined
                          }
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
                              other.routingChange?.routing.accountBindingId !=
                                null
                                ? [other.routingChange.hostId]
                                : [],
                            );
                            if (
                              change.routing.accountBindingId !== null &&
                              otherHosts.some(
                                (hostId) => hostId !== change.hostId,
                              )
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
                    </div>
                    <div
                      className="team-role-instructions space-y-3"
                      hidden={
                        initialRoleId !== undefined &&
                        roleTab !== "instructions"
                      }
                    >
                      <label className="block space-y-1 text-sm">
                        <span>
                          {ru ? "Системный промпт роли" : "System prompt"}
                        </span>
                        <Textarea
                          rows={initialRoleId ? 4 : undefined}
                          aria-label={
                            ru ? "Системный промпт роли" : "System prompt"
                          }
                          value={role.systemPrompt}
                          onChange={(event) =>
                            updateRole(role.id, (current) => ({
                              ...current,
                              systemPrompt: event.target.value,
                            }))
                          }
                          maxLength={20000}
                        />
                        {initialRoleId ? (
                          <small className="text-xs text-muted-foreground">
                            {ru
                              ? "Не больше 20000 символов · обычный текст"
                              : "Up to 20000 characters · plain text"}
                          </small>
                        ) : null}
                      </label>
                      <label className="block space-y-1 text-sm">
                        <span>{ru ? "Правила роли" : "Role rules"}</span>
                        <Textarea
                          rows={initialRoleId ? 4 : undefined}
                          aria-label={ru ? "Правила роли" : "Role rules"}
                          value={role.rules}
                          onChange={(event) =>
                            updateRole(role.id, (current) => ({
                              ...current,
                              rules: event.target.value,
                            }))
                          }
                          maxLength={10000}
                        />
                        {initialRoleId ? (
                          <small className="text-xs text-muted-foreground">
                            {ru
                              ? "Не больше 10000 символов · обычный текст"
                              : "Up to 10000 characters · plain text"}
                          </small>
                        ) : null}
                      </label>
                      {initialRoleId !== undefined ? (
                        <>
                          <details>
                            <summary className="cursor-pointer text-sm">
                              {ru
                                ? "Общие правила команды · только чтение"
                                : "Team rules · read only"}
                            </summary>
                            <pre className="whitespace-pre-wrap rounded border border-border p-3 text-xs">
                              {draft.rules || (ru ? "Не заданы" : "Not set")}
                            </pre>
                          </details>
                          <details>
                            <summary className="cursor-pointer text-sm">
                              {ru ? "Предпросмотр черновика" : "Draft preview"}
                            </summary>
                            <pre className="whitespace-pre-wrap rounded border border-border p-3 text-xs">
                              {[
                                [
                                  ru
                                    ? "Системный промпт роли"
                                    : "Role system prompt",
                                  role.systemPrompt,
                                ],
                                [
                                  ru ? "Общие правила команды" : "Team rules",
                                  draft.rules,
                                ],
                                [
                                  ru ? "Правила роли" : "Role rules",
                                  role.rules,
                                ],
                              ]
                                .map(
                                  ([label, text]) =>
                                    `${label}\n${text || (ru ? "Не заданы" : "Not set")}`,
                                )
                                .join("\n\n")}
                            </pre>
                          </details>
                          <p className="text-xs text-muted-foreground">
                            {ru
                              ? "Инструкции задают контекст роли. Права, инструменты и условия передачи определяются настройками и связями графа."
                              : "Instructions provide role context. Permissions, tools and handoffs are defined by settings and graph links."}
                          </p>
                        </>
                      ) : null}
                    </div>
                    <div
                      className="space-y-3"
                      hidden={
                        initialRoleId !== undefined && roleTab !== "settings"
                      }
                    >
                      <RolePolicyPanel
                        compact={initialRoleId !== undefined}
                        ru={ru}
                      >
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
                      </RolePolicyPanel>
                      {role.kind === "worker" && role.id !== createRoleId ? (
                        <>
                          {blockers.length > 0 ? (
                            <p className="text-sm text-muted-foreground">
                              {ru
                                ? "Перед удалением явно очистите ссылки и делегирование"
                                : "Explicitly clear references and delegation before removal"}
                              : {blockers.join(", ")}
                            </p>
                          ) : null}
                          <RoleRemoveAction
                            dialog={initialRoleId !== undefined}
                            target={roleActionsTarget}
                          >
                            <Button
                              variant="outline"
                              aria-label={
                                initialRoleId
                                  ? `${ru ? "Удалить роль" : "Remove role"}: ${name}`
                                  : ru
                                    ? `Удалить работника: ${name}`
                                    : `Remove worker: ${name}`
                              }
                              disabled={policyBusy || blockers.length > 0}
                              onClick={() => {
                                focusAddAfterRemoval.current = true;
                                setDraft((current) =>
                                  removeProjectTeamWorker(
                                    team,
                                    current,
                                    role.id,
                                  ),
                                );
                              }}
                            >
                              {initialRoleId
                                ? ru
                                  ? "Удалить роль"
                                  : "Remove role"
                                : ru
                                  ? `Удалить работника: ${name}`
                                  : `Remove worker: ${name}`}
                            </Button>
                          </RoleRemoveAction>
                        </>
                      ) : null}
                    </div>
                  </fieldset>
                );
              })}
            {initialRoleId === undefined ? (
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
                disabled={
                  policyBusy || roles.length >= 64 || "workspacePolicy" in team
                }
                onClick={() =>
                  setDraft((current) =>
                    addProjectTeamWorker(team, current, crypto.randomUUID()),
                  )
                }
              >
                {ru ? "Добавить работника" : "Add worker"}
              </Button>
            ) : null}
          </fieldset>
        </RoleEditorPanel>
        {visibleIssues.length > 0 ? (
          <div role="alert" className="space-y-1 text-sm text-destructive">
            {visibleIssues.map((issue, index) => (
              <p key={`${issue.code}-${issue.roleName ?? "team"}-${index}`}>
                {issueMessage(issue)}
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
      <div className="project-team-editor-actions flex shrink-0 gap-2 border-t border-border px-6 py-4">
        <Button
          disabled={
            busy ||
            missingRole ||
            (editingRouting !== null && initialRoleId === undefined) ||
            formIssues.length > 0 ||
            !draft.name.trim()
          }
          onClick={() => {
            setError(null);
            save.mutate();
          }}
        >
          {removing
            ? ru
              ? "Подтвердить"
              : "Confirm"
            : ru
              ? "Сохранить"
              : "Save"}
        </Button>
        <Button variant="outline" disabled={busy} onClick={onClose}>
          {ru ? "Отмена" : "Cancel"}
        </Button>
        {initialRoleId ? (
          <div
            className="project-team-role-remove"
            ref={setRoleActionsTarget}
          />
        ) : null}
      </div>
    </Tabs>
  );
}

function RoleRemoveAction({
  dialog,
  target,
  children,
}: {
  dialog: boolean;
  target: HTMLElement | null;
  children: ReactNode;
}) {
  return dialog ? (target ? createPortal(children, target) : null) : children;
}

function RolePolicyPanel({
  compact,
  ru,
  children,
}: {
  compact: boolean;
  ru: boolean;
  children: ReactNode;
}) {
  return compact ? (
    <details>
      <summary className="cursor-pointer text-sm">
        {ru ? "Делегирование" : "Delegation"}
      </summary>
      {children}
    </details>
  ) : (
    children
  );
}

function RoleEditorPanel({
  singleRole,
  value,
  children,
}: {
  singleRole: boolean;
  value: string;
  children: ReactNode;
}) {
  return singleRole ? (
    <TabsContent value={value}>{children}</TabsContent>
  ) : (
    <>{children}</>
  );
}
