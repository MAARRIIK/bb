import { useId, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  agentTeamDefinitionSchema,
  compileAgentTeamControllerRegions,
  type AgentTeamDefinition,
  type AgentTeamRole,
} from "@bb/domain";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import { invalidateProjectAgentTeamQueries } from "@/hooks/cache-owners/agent-team-cache-owner";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import { sdk } from "@/lib/sdk";
import { createControllerTeamGraph } from "./project-team-graph-draft";
import {
  getTeamRoleRoutingErrorMessage,
  ProjectTeamRoleRouting,
  validateTeamRoleRoutingChange,
  type TeamRoleRoutingEditor,
} from "./ProjectTeamRoleRouting";

type Template = "compact" | "development";

function starterRoles(template: Template, ru: boolean) {
  return [
    { id: "orchestrator", name: ru ? "Оркестратор" : "Orchestrator" },
    { id: "developer", name: ru ? "Разработчик" : "Developer" },
    ...(template === "development"
      ? [
          { id: "researcher", name: ru ? "Исследователь" : "Researcher" },
          { id: "tester", name: ru ? "Тестировщик" : "Tester" },
          { id: "devops", name: "DevOps" },
        ]
      : []),
    { id: "reviewer", name: ru ? "Ревьюер" : "Reviewer" },
  ];
}

const field = "my-4 flex min-w-0 flex-col gap-[7px] text-sm leading-4";
const control =
  "h-[39px] w-full rounded-lg border border-input bg-sidebar px-2.5 py-2 text-sm font-normal text-foreground";

export function ProjectTeamCreatorTemplate({
  projectId,
  projectName,
  onCreated,
  onClose,
  onPendingChange,
}: {
  projectId: string;
  projectName: string;
  onCreated?: (team: AgentTeamDefinition) => void;
  onClose: () => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const queryClient = useQueryClient();
  const [id] = useState(() => crypto.randomUUID());
  const [name, setName] = useState("");
  const [rules, setRules] = useState("");
  const [template, setTemplate] = useState<Template>("compact");
  const [step, setStep] = useState<"details" | "routing">("details");
  const routing = useRef<TeamRoleRoutingEditor>(null);
  const hint = useId();
  const roster = starterRoles(template, ru);
  const save = useMutation({
    onMutate: () => onPendingChange(true),
    onSettled: () => onPendingChange(false),
    mutationFn: async () => {
      const change = routing.current?.getChange();
      if (!change) throw new Error("Review the role settings.");
      const { routing: selected } = await validateTeamRoleRoutingChange(change);
      const entryRoleId = "orchestrator";
      const roles: AgentTeamRole[] = roster.map((role) => ({
        ...role,
        ...selected,
        ...(["tester", "researcher", "reviewer"].includes(role.id)
          ? { specialty: role.id as AgentTeamRole["specialty"] }
          : {}),
        kind: role.id === entryRoleId ? "orchestrator" : "worker",
        instructions: { systemPrompt: "", rules: "", revision: 0 },
        delegation: {
          enabled: false,
          allowedRoleIds: [],
          maxChildren: 0,
          maxConcurrentChildren: 0,
        },
      }));
      const definition = agentTeamDefinitionSchema.parse({
        id,
        projectId,
        name: name.trim(),
        revision: 1,
        entryRoleId,
        instructions: { rules, revision: 0 },
        limits: {
          maxConcurrentExecutions: 1,
          maxTasks: roles.length,
          maxDepth: 1,
        },
        roles,
        edges: [],
        execution: createControllerTeamGraph({ entryRoleId, roles }),
      });
      compileAgentTeamControllerRegions({
        definition,
        requestPermissionCeiling: selected.permissionMode,
      });
      return sdk.experimental_agentTeams.save({
        projectId,
        definition,
        expectedRevision: null,
      });
    },
    onSuccess: async (created) => {
      await invalidateProjectAgentTeamQueries(queryClient, projectId);
      onClose();
      onCreated?.(created);
    },
    meta: { showErrorToast: false },
  });
  const details = step === "details";
  const createLabel = ru ? "Создать команду" : "Create team";
  return (
    <div className="min-h-0 overflow-y-auto p-6">
      <div className="mb-[18px] flex min-h-[30px] items-center justify-between gap-3">
        <h2 className="text-xl font-[550] leading-[1.3] tracking-tight">
          {details
            ? ru
              ? "Новая команда"
              : "New team"
            : ru
              ? "Настройки всех ролей"
              : "Settings for all roles"}
        </h2>
        <button
          type="button"
          className="size-[30px] shrink-0 rounded-full text-xl hover:bg-muted"
          aria-label={ru ? "Закрыть" : "Close"}
          disabled={save.isPending}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      {details ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim()) setStep("routing");
          }}
        >
          <label className={field}>
            {ru ? "Название" : "Name"}
            <input
              autoFocus
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={200}
              className={control}
            />
          </label>
          <label className={field}>
            {ru ? "Проект" : "Project"}
            <input className={control} readOnly value={projectName} />
          </label>
          <label className="flex items-center gap-2 text-sm leading-5">
            <input type="checkbox" className="size-4" disabled />
            {ru ? "Исполнитель диалогов проекта" : "Handle project chats"}
          </label>
          <p className="mt-3 text-sm leading-[1.65] text-muted-foreground">
            {ru
              ? "Назначьте команду в настройках проекта после создания. Роли и модели можно изменить в конструкторе."
              : "Assign the team in project settings after creation. You can edit roles and models in the builder."}
          </p>
          <div className={field}>
            <span>{ru ? "Начальный состав" : "Starting team"}</span>
            <OptionPicker<Template>
              label={ru ? "Начальный состав" : "Starting team"}
              className="h-[39px] w-full justify-between rounded-lg border border-input px-2.5 text-sm font-normal"
              value={template}
              options={[
                {
                  value: "development",
                  label: ru ? "Разработка · 6 ролей" : "Development · 6 roles",
                },
                {
                  value: "compact",
                  label: ru ? "Компактная · 3 роли" : "Compact · 3 roles",
                },
              ]}
              onChange={setTemplate}
            />
          </div>
          <div className={field}>
            <label htmlFor={id}>
              {ru ? "Общие правила команды" : "Shared team rules"}
            </label>
            <textarea
              id={id}
              rows={4}
              value={rules}
              aria-describedby={hint}
              maxLength={10000}
              onChange={(event) => setRules(event.target.value)}
              className="w-full resize-y rounded-lg border border-input bg-sidebar px-2.5 py-2 text-sm leading-[1.55]"
            />
            <small
              id={hint}
              className="mt-[5px] text-xs leading-[1.6] text-muted-foreground"
            >
              {ru
                ? "Не больше 10000 символов · обычный текст"
                : "Up to 10000 characters · plain text"}
            </small>
          </div>
          <div className="workspace-dialog-actions">
            <button
              type="button"
              className="border border-border hover:bg-muted"
              onClick={onClose}
            >
              {ru ? "Отмена" : "Cancel"}
            </button>
            <button
              className="workspace-primary"
              type="submit"
              disabled={!name.trim()}
            >
              {createLabel}
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="mb-2 text-sm">
            {roster.map((role) => role.name).join(" → ")}
          </p>
          <p className="mb-4 text-sm text-muted-foreground">
            {ru
              ? "Эти настройки применятся ко всем ролям. Если сохраните команду без аккаунта, перед запуском привяжите его к каждой роли в конструкторе."
              : "These settings apply to all roles. If you save without an account, bind one to each role in the builder before running the team."}
          </p>
          <ProjectTeamRoleRouting
            dialog
            projectId={projectId}
            roleId="orchestrator"
            initialRouting={null}
            routingRef={routing}
            disabled={save.isPending}
            onApply={() => save.mutate()}
            onCancel={() => setStep("details")}
            onPendingChange={onPendingChange}
          />
          {save.isError ? (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {getTeamRoleRoutingErrorMessage(
                save.error,
                ru,
                ru
                  ? "Не удалось создать команду."
                  : "Could not create the team.",
              )}
            </p>
          ) : null}
          <div className="workspace-dialog-actions">
            <button
              type="button"
              className="border border-border hover:bg-muted"
              disabled={save.isPending}
              onClick={() => {
                save.reset();
                setStep("details");
              }}
            >
              {ru ? "Назад" : "Back"}
            </button>
            <button
              className="workspace-primary"
              type="button"
              disabled={save.isPending}
              onClick={() => save.mutate()}
            >
              {createLabel}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
