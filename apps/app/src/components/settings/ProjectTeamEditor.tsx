import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  agentTeamDefinitionSchema,
  type AgentTeamDefinition,
} from "@bb/domain";
import {
  ProjectTeamRoleRouting,
  validateTeamRoleRoutingChange,
  getTeamRoleRoutingErrorMessage,
  type TeamRoleRoutingChange,
} from "./ProjectTeamRoleRouting";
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
  const title = ru ? "Редактировать команду" : "Edit team";
  return (
    <PersistentResponsiveDrawerShell
      desktopCentered
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      srLabel={title}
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
  const [name, setName] = useState(team.name);
  const [rules, setRules] = useState(team.instructions.rules);
  const [roles, setRoles] = useState(() =>
    team.roles.map((role) => ({
      id: role.id,
      systemPrompt: role.instructions.systemPrompt,
      rules: role.instructions.rules,
    })),
  );
  const [routingChanges, setRoutingChanges] = useState<
    Record<string, TeamRoleRoutingChange>
  >({});
  const [editingRouting, setEditingRouting] = useState<string | null>(null);
  const [routingPending, setRoutingPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    onMutate: () => onPendingChange(true),
    onSettled: () => onPendingChange(false),
    mutationFn: async () => {
      if (editingRouting !== null)
        throw new Error("Apply or cancel the role changes before saving.");
      const changes = await Promise.all(
        Object.values(routingChanges).map(validateTeamRoleRoutingChange),
      );
      if (
        new Set(
          changes
            .filter((change) => change.routing.accountBindingId !== null)
            .map((change) => change.hostId),
        ).size > 1
      )
        throw new Error("All bound roles must use the same machine.");
      const definition: AgentTeamDefinition = {
        ...team,
        name: name.trim(),
        revision: team.revision + 1,
        instructions: {
          ...team.instructions,
          rules,
          revision:
            team.instructions.revision +
            Number(rules !== team.instructions.rules),
        },
        roles: team.roles.map((role) => {
          const draft = roles.find((item) => item.id === role.id);
          if (!draft) throw new Error("Missing role draft");
          const changed =
            draft.systemPrompt !== role.instructions.systemPrompt ||
            draft.rules !== role.instructions.rules;
          return {
            ...role,
            ...routingChanges[role.id]?.routing,
            instructions: {
              ...role.instructions,
              systemPrompt: draft.systemPrompt,
              rules: draft.rules,
              revision: role.instructions.revision + Number(changed),
            },
          };
        }),
      };
      return sdk.experimental_agentTeams.save({
        projectId: team.projectId,
        definition: agentTeamDefinitionSchema.parse(definition),
        expectedRevision: team.revision,
      });
    },
    onSuccess: async () => {
      await invalidateProjectAgentTeamQueries(queryClient, team.projectId);
      onClose();
    },
    onError: (failure) => {
      setError(
        getTeamRoleRoutingErrorMessage(
          failure,
          ru,
          ru ? "Не удалось сохранить команду." : "Could not save the team.",
        ),
      );
      void invalidateProjectAgentTeamQueries(queryClient, team.projectId);
    },
    meta: { showErrorToast: false },
  });
  const updateRole = (
    id: string,
    field: "systemPrompt" | "rules",
    value: string,
  ) =>
    setRoles((current) =>
      current.map((role) =>
        role.id === id ? { ...role, [field]: value } : role,
      ),
    );
  const title = ru ? "Редактировать команду" : "Edit team";
  return (
    <div className="flex min-h-0 flex-col">
      <div className="min-h-0 space-y-4 overflow-y-auto p-6">
        <h2 className="text-lg font-semibold">{title}</h2>
        <p className="text-sm text-muted-foreground">
          {ru
            ? "Сохранение меняет настройки команды, но не привязывает её к проекту. Уже принятые задания сохраняют прежние инструкции."
            : "Saving updates the team but does not attach it to the project. Already accepted work keeps its original instructions."}
        </p>
        <fieldset
          disabled={save.isPending || routingPending}
          className="space-y-4"
        >
          <label className="block space-y-1 text-sm">
            <span>{ru ? "Название" : "Name"}</span>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={200}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>{ru ? "Правила команды" : "Team rules"}</span>
            <Textarea
              value={rules}
              onChange={(event) => setRules(event.target.value)}
              maxLength={10000}
            />
          </label>
          {team.roles.map((role, index) => (
            <fieldset key={role.id} className="space-y-3">
              <legend className="text-sm font-medium">{role.name}</legend>
              <p className="break-words text-sm text-muted-foreground">
                {(routingChanges[role.id]?.routing ?? role).providerId} ·{" "}
                {(routingChanges[role.id]?.routing ?? role).model}
                {" · "}
                {(routingChanges[role.id]?.routing ?? role).accountBindingId ??
                  (ru ? "Без привязки аккаунта" : "No account binding")}
              </p>
              {editingRouting === role.id ? (
                <ProjectTeamRoleRouting
                  projectId={team.projectId}
                  role={{ ...role, ...routingChanges[role.id]?.routing }}
                  disabled={save.isPending}
                  onPendingChange={(pending) => {
                    setRoutingPending(pending);
                    onPendingChange(pending);
                  }}
                  onCancel={() => setEditingRouting(null)}
                  onApply={(change) => {
                    const otherHosts = Object.values(routingChanges)
                      .filter(
                        (other) =>
                          other.roleId !== role.id &&
                          other.routing.accountBindingId !== null,
                      )
                      .map((other) => other.hostId);
                    if (
                      change.routing.accountBindingId !== null &&
                      otherHosts.some((hostId) => hostId !== change.hostId)
                    )
                      throw new Error(
                        "All bound roles must use the same machine.",
                      );
                    setRoutingChanges((current) => ({
                      ...current,
                      [role.id]: change,
                    }));
                    setEditingRouting(null);
                  }}
                />
              ) : (
                <Button
                  variant="outline"
                  disabled={
                    save.isPending || routingPending || editingRouting !== null
                  }
                  onClick={() => setEditingRouting(role.id)}
                >
                  {ru
                    ? `Изменить исполнителя: ${role.name}`
                    : `Edit role routing: ${role.name}`}
                </Button>
              )}
              <label className="block space-y-1 text-sm">
                <span>{ru ? "Системная инструкция" : "System prompt"}</span>
                <Textarea
                  value={roles[index]?.systemPrompt ?? ""}
                  onChange={(event) =>
                    updateRole(role.id, "systemPrompt", event.target.value)
                  }
                  maxLength={20000}
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span>{ru ? "Правила роли" : "Role rules"}</span>
                <Textarea
                  value={roles[index]?.rules ?? ""}
                  onChange={(event) =>
                    updateRole(role.id, "rules", event.target.value)
                  }
                  maxLength={10000}
                />
              </label>
            </fieldset>
          ))}
        </fieldset>
        {error === null ? null : (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex shrink-0 gap-2 border-t border-border px-6 py-4">
        <Button
          disabled={
            save.isPending ||
            routingPending ||
            editingRouting !== null ||
            !name.trim()
          }
          onClick={() => {
            setError(null);
            save.mutate();
          }}
        >
          {ru ? "Сохранить" : "Save"}
        </Button>
        <Button
          variant="outline"
          disabled={save.isPending || routingPending}
          onClick={onClose}
        >
          {ru ? "Отмена" : "Cancel"}
        </Button>
      </div>
    </div>
  );
}
