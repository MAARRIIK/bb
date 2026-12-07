import { Button } from "@bb/shared-ui/button";
import { Checkbox } from "@bb/shared-ui/checkbox";
import { Input } from "@bb/shared-ui/input";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import type {
  RolePolicyDraft,
  TeamLimitsDraft,
  TeamRoleDraft,
} from "./project-team-draft";

export function ProjectTeamLimitsEditor({
  limits,
  disabled,
  onChange,
}: {
  limits: TeamLimitsDraft;
  disabled: boolean;
  onChange: (limits: TeamLimitsDraft) => void;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  return (
    <fieldset disabled={disabled} className="space-y-3">
      <legend className="text-sm font-medium">
        {ru ? "Лимиты команды" : "Team limits"}
      </legend>
      <p className="text-sm text-muted-foreground">
        {ru
          ? "Задачи и глубина фиксируются для каждого принятого запроса. Координатор занимает одну задачу. Одновременные исполнения также ограничены прежними активными запросами. Правки не меняют уже принятую работу."
          : "Task and depth limits are frozen for each accepted request. The orchestrator uses one task. Older active requests also constrain concurrent executions. Edits do not change already accepted work."}
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block space-y-1 text-sm">
          <span>{ru ? "Задачи на запрос" : "Max tasks per request"}</span>
          <Input
            inputMode="numeric"
            value={limits.maxTasks}
            onChange={(event) =>
              onChange({ ...limits, maxTasks: event.target.value })
            }
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span>{ru ? "Глубина делегирования" : "Max delegation depth"}</span>
          <Input
            inputMode="numeric"
            value={limits.maxDepth}
            onChange={(event) =>
              onChange({ ...limits, maxDepth: event.target.value })
            }
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span>
            {ru ? "Одновременные исполнения" : "Max concurrent executions"}
          </span>
          <Input
            inputMode="numeric"
            value={limits.maxConcurrentExecutions}
            onChange={(event) =>
              onChange({
                ...limits,
                maxConcurrentExecutions: event.target.value,
              })
            }
          />
        </label>
      </div>
    </fieldset>
  );
}

export function ProjectTeamRolePolicy({
  role,
  roles,
  entryRoleId,
  disabled,
  onChange,
}: {
  role: TeamRoleDraft;
  roles: readonly TeamRoleDraft[];
  entryRoleId: string;
  disabled: boolean;
  onChange: (policy: RolePolicyDraft) => void;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  const baseName = role.name || (ru ? "Новый работник" : "New worker");
  const name =
    roles.filter((other) => other.name === role.name).length > 1
      ? `${baseName} · ${role.id}`
      : baseName;
  const targets = roles.filter(
    (target) =>
      target.id !== role.id &&
      !(role.kind === "worker" && target.id === entryRoleId),
  );
  return (
    <fieldset
      disabled={disabled}
      className="space-y-3 rounded-md border border-border p-3"
    >
      <legend className="text-sm font-medium">
        {ru ? "Делегирование" : "Delegation"}
      </legend>
      <p className="text-sm text-muted-foreground">
        {ru
          ? "Цели разрешают делегирование, но не запускают работников автоматически. Разрешения родителя и запроса ограничивают дочерние задачи."
          : "Targets allow delegation; they do not start workers automatically. Parent and request permissions constrain child tasks."}
      </p>
      {role.delegation.enabled ? (
        <>
          <div className="space-y-2">
            {targets.map((target) => (
              <label
                key={target.id}
                className="flex items-center gap-2 text-sm"
              >
                <Checkbox
                  checked={role.delegation.allowedRoleIds.includes(target.id)}
                  aria-label={
                    ru
                      ? `Разрешить делегирование: ${target.name || target.id}${roles.filter((item) => item.name === target.name).length > 1 ? ` · ${target.id}` : ""}`
                      : `Allow delegation to ${target.name || target.id}${roles.filter((item) => item.name === target.name).length > 1 ? ` · ${target.id}` : ""}`
                  }
                  onCheckedChange={(checked) =>
                    onChange({
                      ...role.delegation,
                      allowedRoleIds:
                        checked === true
                          ? [
                              ...new Set([
                                ...role.delegation.allowedRoleIds,
                                target.id,
                              ]),
                            ]
                          : role.delegation.allowedRoleIds.filter(
                              (id) => id !== target.id,
                            ),
                    })
                  }
                />
                <span>
                  {target.name || (ru ? "Без названия" : "Unnamed worker")}
                  {roles.filter((item) => item.name === target.name).length > 1
                    ? ` · ${target.id}`
                    : ""}
                </span>
              </label>
            ))}
            {targets.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {ru
                  ? "Нет доступных ролей для делегирования."
                  : "No available delegation targets."}
              </p>
            ) : null}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-sm">
              <span>{ru ? "Всего дочерних задач" : "Total child tasks"}</span>
              <Input
                inputMode="numeric"
                aria-label={`${ru ? "Всего дочерних задач" : "Total child tasks"}: ${name}`}
                value={role.delegation.maxChildren}
                onChange={(event) =>
                  onChange({
                    ...role.delegation,
                    maxChildren: event.target.value,
                  })
                }
              />
            </label>
            <label className="block space-y-1 text-sm">
              <span>
                {ru
                  ? "Одновременные дочерние исполнения"
                  : "Concurrent child executions"}
              </span>
              <Input
                inputMode="numeric"
                aria-label={`${ru ? "Одновременные дочерние исполнения" : "Concurrent child executions"}: ${name}`}
                value={role.delegation.maxConcurrentChildren}
                onChange={(event) =>
                  onChange({
                    ...role.delegation,
                    maxConcurrentChildren: event.target.value,
                  })
                }
              />
            </label>
          </div>
          <Button
            variant="outline"
            aria-label={`${ru ? "Отключить и очистить делегирование" : "Disable and clear delegation"}: ${name}`}
            onClick={() =>
              onChange({
                enabled: false,
                allowedRoleIds: [],
                maxChildren: "0",
                maxConcurrentChildren: "0",
              })
            }
          >
            {ru
              ? "Отключить и очистить цели и лимиты"
              : "Disable and clear targets and child limits"}
          </Button>
        </>
      ) : (
        <Button
          variant="outline"
          aria-label={`${ru ? "Настроить делегирование" : "Configure delegation"}: ${name}`}
          onClick={() => onChange({ ...role.delegation, enabled: true })}
        >
          {ru ? "Настроить делегирование" : "Configure delegation"}
        </Button>
      )}
    </fieldset>
  );
}
