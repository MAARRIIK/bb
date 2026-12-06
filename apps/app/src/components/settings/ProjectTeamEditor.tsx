import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { AgentTeamDefinition } from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import { Textarea } from "@bb/shared-ui/textarea";
import {
  PersistentResponsiveDrawerShell,
  useResponsiveDrawerRealization,
} from "@bb/shared-ui/responsive-overlay";
import { invalidateProjectAgentTeamQueries } from "@/hooks/cache-owners/agent-team-cache-owner";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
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
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    onMutate: () => onPendingChange(true),
    onSettled: () => onPendingChange(false),
    mutationFn: async () => {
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
        getMutationErrorMessage({
          error: failure,
          fallbackMessage: ru
            ? "Не удалось сохранить команду."
            : "Could not save the team.",
        }),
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
        <fieldset disabled={save.isPending} className="space-y-4">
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
          disabled={save.isPending || !name.trim()}
          onClick={() => {
            setError(null);
            save.mutate();
          }}
        >
          {ru ? "Сохранить" : "Save"}
        </Button>
        <Button variant="outline" disabled={save.isPending} onClick={onClose}>
          {ru ? "Отмена" : "Cancel"}
        </Button>
      </div>
    </div>
  );
}
