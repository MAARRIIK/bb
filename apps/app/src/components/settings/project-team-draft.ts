import {
  agentTeamDefinitionSchema,
  agentTeamGraphExecutionSchema,
  agentTeamControllerGraphExecutionSchema,
  isAgentTeamGraphDefinition,
  permissionModeRank,
  type AgentTeamDefinition,
  type AgentTeamRole,
} from "@bb/domain";
import type { TeamRoleRoutingChange } from "./ProjectTeamRoleRouting";
import type { TeamGraphExecution } from "./project-team-graph-draft";
export type RolePolicyDraft = {
  enabled: boolean;
  allowedRoleIds: string[];
  maxChildren: string;
  maxConcurrentChildren: string;
};
export type TeamRoleDraft = {
  id: string;
  kind: AgentTeamRole["kind"];
  specialty?: AgentTeamRole["specialty"];
  name: string;
  systemPrompt: string;
  rules: string;
  routing: TeamRoleRoutingChange["routing"] | null;
  routingChange: TeamRoleRoutingChange | null;
  delegation: RolePolicyDraft;
  baseline: AgentTeamRole | null;
};
export type TeamLimitsDraft = {
  maxTasks: string;
  maxDepth: string;
  maxConcurrentExecutions: string;
};
export type ProjectTeamDraft = {
  execution: TeamGraphExecution | null;
  name: string;
  rules: string;
  roleOrder: string[];
  roles: Record<string, TeamRoleDraft>;
  limits: TeamLimitsDraft;
};
export type TeamDraftIssue = {
  code:
    | "count"
    | "chief"
    | "name"
    | "routing"
    | "integer"
    | "concurrency"
    | "targets"
    | "disabled"
    | "enabled"
    | "capacity"
    | "permission"
    | "prompt"
    | "graph"
    | "schema";
  roleName?: string;
  field?: keyof TeamLimitsDraft | "maxChildren" | "maxConcurrentChildren";
  min?: number;
  max?: number;
  detail?: string;
};
const policyDraft = (role: AgentTeamRole): RolePolicyDraft => ({
  enabled: role.delegation.enabled,
  allowedRoleIds: [...role.delegation.allowedRoleIds],
  maxChildren: String(role.delegation.maxChildren),
  maxConcurrentChildren: String(role.delegation.maxConcurrentChildren),
});
export function createProjectTeamDraft(
  team: AgentTeamDefinition,
): ProjectTeamDraft {
  return {
    execution: isAgentTeamGraphDefinition(team) ? team.execution : null,
    name: team.name,
    rules: team.instructions.rules,
    roleOrder: team.roles.map((role) => role.id),
    roles: Object.fromEntries(
      team.roles.map((role): [string, TeamRoleDraft] => [
        role.id,
        {
          id: role.id,
          kind: role.kind,
          specialty: role.specialty,
          name: role.name,
          systemPrompt: role.instructions.systemPrompt,
          rules: role.instructions.rules,
          routing: {
            providerId: role.providerId,
            model: role.model,
            reasoningLevel: role.reasoningLevel,
            permissionMode: role.permissionMode,
            accountBindingId: role.accountBindingId,
          },
          routingChange: null,
          delegation: policyDraft(role),
          baseline: role,
        },
      ]),
    ),
    limits: {
      maxTasks: String(team.limits.maxTasks),
      maxDepth: String(team.limits.maxDepth),
      maxConcurrentExecutions: String(team.limits.maxConcurrentExecutions),
    },
  };
}
export function addProjectTeamWorker(
  team: AgentTeamDefinition,
  draft: ProjectTeamDraft,
  id: string,
): ProjectTeamDraft {
  if (
    "workspacePolicy" in team ||
    draft.roleOrder.length >= 64 ||
    draft.roles[id] ||
    !id.trim() ||
    id !== id.trim() ||
    id.length > 128
  )
    throw new Error("Cannot add this worker to the team draft.");
  return {
    ...draft,
    roleOrder: [...draft.roleOrder, id],
    roles: {
      ...draft.roles,
      [id]: {
        id,
        kind: "worker",
        name: "",
        systemPrompt: "",
        rules: "",
        routing: null,
        routingChange: null,
        delegation: {
          enabled: false,
          allowedRoleIds: [],
          maxChildren: "0",
          maxConcurrentChildren: "0",
        },
        baseline: null,
      },
    },
  };
}
export function getProjectTeamRemovalBlockers(
  team: AgentTeamDefinition,
  draft: ProjectTeamDraft,
  id: string,
): string[] {
  const role = draft.roles[id];
  if (!role) return ["missing"];
  if (role.kind !== "worker" || id === team.entryRoleId) return ["chief"];
  const references = draft.roleOrder
    .filter(
      (otherId) =>
        otherId !== id &&
        draft.roles[otherId]?.delegation.allowedRoleIds.includes(id),
    )
    .map((otherId) => draft.roles[otherId]!.name || otherId);
  for (const edge of team.edges) {
    if (edge.fromRoleId !== id && edge.toRoleId !== id) continue;
    const from = draft.roles[edge.fromRoleId]?.name || edge.fromRoleId;
    const to = draft.roles[edge.toRoleId]?.name || edge.toRoleId;
    references.push(from + " → " + to);
  }
  if (draft.execution?.graph.nodes.some((node) => node.roleId === id))
    references.push("graph nodes");
  if ("workspacePolicy" in team) references.push("workspace policy");
  if (
    role.delegation.enabled ||
    role.delegation.allowedRoleIds.length ||
    role.delegation.maxChildren !== "0" ||
    role.delegation.maxConcurrentChildren !== "0"
  )
    references.push(role.name || id);
  return references;
}
export function removeProjectTeamWorker(
  team: AgentTeamDefinition,
  draft: ProjectTeamDraft,
  id: string,
): ProjectTeamDraft {
  if (getProjectTeamRemovalBlockers(team, draft, id).length)
    throw new Error(
      "Remove delegation references explicitly before deleting the worker.",
    );
  const roles = { ...draft.roles };
  delete roles[id];
  return {
    ...draft,
    roleOrder: draft.roleOrder.filter((roleId) => roleId !== id),
    roles,
  };
}
const integer = (value: string, min: number, max: number): number | null =>
  /^\d+$/.test(value) &&
  Number.isSafeInteger(Number(value)) &&
  Number(value) >= min &&
  Number(value) <= max
    ? Number(value)
    : null;
export function getProjectTeamDraftIssues(
  team: AgentTeamDefinition,
  draft: ProjectTeamDraft,
): TeamDraftIssue[] {
  const issues: TeamDraftIssue[] = [];
  const roles = draft.roleOrder.flatMap((id) =>
    draft.roles[id] ? [draft.roles[id]!] : [],
  );
  if (
    roles.length < 1 ||
    roles.length > 64 ||
    roles.length !== draft.roleOrder.length ||
    new Set(draft.roleOrder).size !== roles.length ||
    draft.roleOrder.some(
      (id) =>
        draft.roles[id]?.id !== id ||
        (draft.roles[id]?.baseline !== null &&
          draft.roles[id]?.baseline?.id !== id),
    )
  )
    issues.push({ code: "count" });
  if (
    roles.filter((role) => role.kind === "orchestrator").length !== 1 ||
    draft.roles[team.entryRoleId]?.kind !== "orchestrator"
  )
    issues.push({ code: "chief" });
  const tasks = integer(draft.limits.maxTasks, 1, 1000),
    depth = integer(draft.limits.maxDepth, 0, 3),
    concurrency = integer(draft.limits.maxConcurrentExecutions, 1, 64);
  for (const [field, value, min, max] of [
    ["maxTasks", tasks, 1, 1000],
    ["maxDepth", depth, 0, 3],
    ["maxConcurrentExecutions", concurrency, 1, 64],
  ] as const)
    if (value === null) issues.push({ code: "integer", field, min, max });
  if (tasks !== null && concurrency !== null && concurrency > tasks)
    issues.push({ code: "concurrency" });
  if (
    team.edges.some(
      (edge) =>
        !draft.roleOrder.includes(edge.fromRoleId) ||
        !draft.roleOrder.includes(edge.toRoleId),
    )
  )
    issues.push({ code: "graph" });
  if (draft.execution !== null) {
    if (
      draft.execution.graph.version === 2 &&
      draft.execution.graph.nodes.some((node) =>
        node.kind === "controller"
          ? node.roleId !== team.entryRoleId
          : draft.roles[node.roleId]?.kind !== "worker",
      )
    )
      issues.push({ code: "chief" });
    const parsed = (
      draft.execution.graph.version === 1
        ? agentTeamGraphExecutionSchema
        : agentTeamControllerGraphExecutionSchema
    ).safeParse(draft.execution);
    if (!parsed.success)
      for (const issue of parsed.error.issues)
        issues.push({
          code: "schema",
          detail: issue.path.join(".") + ": " + issue.message,
        });
    if (draft.execution.graph.nodes.some((node) => !draft.roles[node.roleId]))
      issues.push({
        code: "schema",
        detail: "Graph nodes must reference existing roles.",
      });
    if (
      (tasks !== null && tasks < 2) ||
      (depth !== null && depth < 1) ||
      (concurrency !== null &&
        draft.execution.graph.limits.maxConcurrentStages > concurrency)
    )
      issues.push({
        code: "schema",
        detail:
          "Graph needs at least 2 tasks, depth 1 and stage concurrency within the team limit.",
      });
  }
  for (const role of roles) {
    const roleName = role.name
      ? `${role.name}${roles.filter((other) => other.name === role.name).length > 1 ? ` · ${role.id}` : ""}`
      : role.id;
    if (!role.name.trim() || role.name.trim().length > 200)
      issues.push({ code: "name", roleName });
    if (
      !role.routing ||
      (role.baseline === null && role.routingChange === null)
    )
      issues.push({ code: "routing", roleName });
    if (
      [draft.rules, role.systemPrompt, role.rules]
        .filter((part) => part.length)
        .join("\n\n").length > 32768
    )
      issues.push({ code: "prompt", roleName });
    const children = integer(role.delegation.maxChildren, 0, 1000),
      activeChildren = integer(role.delegation.maxConcurrentChildren, 0, 64);
    if (children === null)
      issues.push({
        code: "integer",
        field: "maxChildren",
        min: 0,
        max: 1000,
        roleName,
      });
    if (activeChildren === null)
      issues.push({
        code: "integer",
        field: "maxConcurrentChildren",
        min: 0,
        max: 64,
        roleName,
      });
    const targets = role.delegation.allowedRoleIds;
    if (
      new Set(targets).size !== targets.length ||
      targets.length > 64 ||
      targets.some(
        (id) =>
          !draft.roles[id] ||
          id === role.id ||
          (role.kind === "worker" && id === team.entryRoleId),
      )
    )
      issues.push({ code: "targets", roleName });
    if (
      !role.delegation.enabled &&
      (targets.length > 0 || children !== 0 || activeChildren !== 0)
    )
      issues.push({ code: "disabled", roleName });
    if (
      role.delegation.enabled &&
      (targets.length === 0 || children === 0 || activeChildren === 0)
    )
      issues.push({ code: "enabled", roleName });
    if (
      children !== null &&
      activeChildren !== null &&
      ((tasks !== null && children > tasks) ||
        activeChildren > children ||
        (concurrency !== null && activeChildren > concurrency))
    )
      issues.push({ code: "capacity", roleName });
    const policyChanged =
      role.baseline === null ||
      JSON.stringify(role.delegation) !==
        JSON.stringify(policyDraft(role.baseline));
    for (const id of targets) {
      const target = draft.roles[id];
      if (
        (policyChanged || role.routingChange || target?.routingChange) &&
        role.routing &&
        target?.routing &&
        permissionModeRank(target.routing.permissionMode) >
          permissionModeRank(role.routing.permissionMode)
      )
        issues.push({
          code: "permission",
          roleName,
          detail: target.name || id,
        });
    }
  }
  return issues;
}
export function projectTeamDraftIssueMessage(
  issue: TeamDraftIssue,
  ru: boolean,
): string {
  const labels = {
    maxTasks: ru ? "Задачи на запрос" : "Max tasks per request",
    maxDepth: ru ? "Глубина делегирования" : "Max delegation depth",
    maxConcurrentExecutions: ru
      ? "Одновременные исполнения"
      : "Max concurrent executions",
    maxChildren: ru ? "Дочерние задачи" : "Total child tasks",
    maxConcurrentChildren: ru
      ? "Одновременные дочерние исполнения"
      : "Concurrent child executions",
  };
  const prefix = issue.roleName ? `${issue.roleName}: ` : "";
  const messages = {
    count: ru
      ? "В команде должно быть от 1 до 64 ролей с уникальными ID."
      : "The team needs 1 to 64 roles with unique IDs.",
    chief: ru
      ? "Единственный координатор должен оставаться входной ролью."
      : "The only orchestrator must remain the entry role.",
    name: ru
      ? "Название роли должно содержать от 1 до 200 символов."
      : "Role name must contain 1 to 200 characters.",
    routing: ru
      ? "Явно выберите исполнителя роли."
      : "Explicitly configure the role routing.",
    integer: ru
      ? `${issue.field ? labels[issue.field] : "Значение"} — целое число от ${issue.min} до ${issue.max}.`
      : `${issue.field ? labels[issue.field] : "Value"} must be an integer from ${issue.min} to ${issue.max}.`,
    concurrency: ru
      ? "Число одновременных исполнений не может превышать число задач."
      : "Concurrent executions cannot exceed the task limit.",
    targets: ru
      ? "Выберите уникальные существующие цели. Нельзя делегировать себе или работнику — координатору."
      : "Choose unique existing targets. Self-delegation and worker-to-orchestrator delegation are not allowed.",
    disabled: ru
      ? "У выключенного делегирования не должно быть целей и дочерней ёмкости."
      : "Disabled delegation must have no targets or child capacity.",
    enabled: ru
      ? "Для делегирования нужны цели и положительные лимиты дочерних задач."
      : "Enabled delegation requires targets and positive child limits.",
    capacity: ru
      ? "Лимиты дочерних задач не могут превышать общие лимиты команды."
      : "Child task capacity cannot exceed the team limits.",
    permission: ru
      ? `Разрешения роли ${issue.detail} шире разрешений родителя. Измените их явно.`
      : `${issue.detail} has wider permissions than its parent. Change them explicitly.`,
    prompt: ru
      ? "Инструкции роли превышают общий лимит 32768 символов UTF-16."
      : "Role instructions exceed the combined 32768 UTF-16 limit.",
    graph: ru
      ? "Сначала удалите стрелки, связанные с этой ролью."
      : "Remove the arrows connected to this role first.",
    schema: ru
      ? `Определение команды не прошло проверку: ${issue.detail ?? "Проверьте настройки."}`
      : `The team definition is invalid: ${issue.detail ?? "Review the settings."}`,
  };
  return prefix + messages[issue.code];
}
export class ProjectTeamDraftError extends Error {
  constructor(readonly issues: TeamDraftIssue[]) {
    super(
      issues
        .map((issue) => projectTeamDraftIssueMessage(issue, false))
        .join("\n"),
    );
  }
}
export function buildProjectTeamDefinition(
  team: AgentTeamDefinition,
  draft: ProjectTeamDraft,
): AgentTeamDefinition {
  const issues = getProjectTeamDraftIssues(team, draft);
  if (issues.length) throw new ProjectTeamDraftError(issues);
  const roles = draft.roleOrder.map((id) => {
    const role = draft.roles[id];
    if (!role?.routing)
      throw new ProjectTeamDraftError([
        { code: "routing", roleName: role?.name ?? id },
      ]);
    return {
      id: role.id,
      name: role.name.trim(),
      kind: role.kind,
      ...(role.specialty ? { specialty: role.specialty } : {}),
      ...role.routing,
      instructions: {
        systemPrompt: role.systemPrompt,
        rules: role.rules,
        revision: role.baseline
          ? role.baseline.instructions.revision +
            Number(
              role.systemPrompt !== role.baseline.instructions.systemPrompt ||
                role.rules !== role.baseline.instructions.rules,
            )
          : 0,
      },
      delegation: {
        enabled: role.delegation.enabled,
        allowedRoleIds: [...role.delegation.allowedRoleIds],
        maxChildren: Number(role.delegation.maxChildren),
        maxConcurrentChildren: Number(role.delegation.maxConcurrentChildren),
      },
    };
  });
  const { execution: _previousExecution, ...baseline } = {
    ...team,
    execution: draft.execution,
  };
  const result = agentTeamDefinitionSchema.safeParse({
    ...baseline,
    ...(draft.execution === null ? {} : { execution: draft.execution }),
    name: draft.name.trim(),
    revision: team.revision + 1,
    instructions: {
      ...team.instructions,
      rules: draft.rules,
      revision:
        team.instructions.revision +
        Number(draft.rules !== team.instructions.rules),
    },
    limits: {
      maxTasks: Number(draft.limits.maxTasks),
      maxDepth: Number(draft.limits.maxDepth),
      maxConcurrentExecutions: Number(draft.limits.maxConcurrentExecutions),
    },
    roles,
  });
  if (!result.success)
    throw new ProjectTeamDraftError(
      result.error.issues.map((issue) => ({
        code: "schema",
        detail: issue.message,
      })),
    );
  return result.data;
}
