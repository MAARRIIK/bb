import { QueryClient, useQueries, useQuery } from "@tanstack/react-query";
import { composerCustomization, CREATE_AUTOMATION_PROMPT } from "./composer";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  definePluginApp,
  experimental_InfoList as InfoList,
  experimental_InfoListRow as InfoListRow,
  experimental_InfoSection as InfoSection,
  experimental_THREAD_INFO_SECTION_GROUPS,
  useBbNavigate,
  useRealtime,
  useRpc,
  useSdk,
  experimental_useInterfaceLanguage,
  experimental_useSidebarThreads,
  type ExperimentalThreadInfoProps,
  type PluginNavPanelProps,
} from "@get-bb/plugin-sdk/app";
import type { automationRpcContract } from "./src/rpc.js";
import { toast } from "sonner";
import type {
  AutomationDetailReadResult,
  AutomationDetailResponse,
  AutomationResponse,
  AgentExecutionUpdate,
  AutomationReadResult,
  AutomationRunListResponse,
  AutomationRunResponse,
  AutomationsOverviewResponse,
  CreateAutomationInput,
} from "./src/rpc-types";
import { WorkspaceAutomationOverview } from "./workspace-overview";
import { AutomationCreateDialog } from "./workspace-create";
import { attachedAutomationTeam } from "./lib/assigned-team";
import { AutomationDetailView, automationIconName } from "./detail-view";
import {
  AutomationOverviewView,
  automationProblemLabel,
  automationProjectLabel,
  type AutomationCollectionMode,
} from "./overview-view";
import {
  formatScheduleStatusLabel,
  PERSONAL_PROJECT_ID,
} from "./lib/format-schedule";
import { Icon } from "@/components/ui/icon";
import { buildAutomationEditThreadPrompt } from "./lib/edit-prompt";
import { Button } from "@/components/ui/button";
import { DelayedLoading } from "@/components/ui/delayed-loading";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ResourceListState } from "@/components/ui/resource-list";
import { cn } from "@/lib/utils";

const PANEL_PATH = "automations";
type OverviewEntry = AutomationsOverviewResponse["automations"][number];

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface DetailRoute {
  projectId: string;
  automationId: string;
}

interface DeleteTarget {
  route: DetailRoute;
  name: string;
}

interface ParsedDetailRoute {
  route: DetailRoute;
  editing: boolean;
}

function parseSubPath(subPath: string): ParsedDetailRoute | null {
  const parts = subPath.split("/").filter((p) => p.length > 0);
  if (parts.length === 2 || (parts.length === 3 && parts[2] === "edit")) {
    return {
      route: { projectId: parts[0], automationId: parts[1] },
      editing: parts[2] === "edit",
    };
  }
  return null;
}

interface AutomationSignal {
  projectId: string;
  kind: "automations-changed" | "automation-runs-changed";
}

function asSignal(payload: unknown): AutomationSignal | null {
  if (payload === null || typeof payload !== "object") return null;
  const record = payload as { projectId?: unknown; kind?: unknown };
  if (
    typeof record.projectId !== "string" ||
    (record.kind !== "automations-changed" &&
      record.kind !== "automation-runs-changed")
  ) {
    return null;
  }
  return { projectId: record.projectId, kind: record.kind };
}

function useOverview(): {
  entries: OverviewEntry[] | null;
  error: string | null;
  refetch: () => void;
} {
  const rpc = useRpc<typeof automationRpcContract>();
  const [state, setState] = useState<{
    entries: OverviewEntry[] | null;
    error: string | null;
  }>({ entries: null, error: null });
  const refetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestInFlightRef = useRef(false);
  const trailingRefetchRef = useRef(false);

  const runRefetch = useCallback(
    function requestOverview(showLoading: boolean) {
      if (requestInFlightRef.current) {
        trailingRefetchRef.current = true;
        return;
      }
      requestInFlightRef.current = true;
      if (showLoading) {
        setState({ entries: null, error: null });
      }
      rpc
        .call("automations_overview")
        .then(
          (result) => {
            const data = result as AutomationsOverviewResponse;
            setState({ entries: data.automations, error: null });
          },
          (error: unknown) =>
            setState((current) =>
              !showLoading && current.entries !== null
                ? current
                : { entries: null, error: errorText(error) },
            ),
        )
        .finally(() => {
          requestInFlightRef.current = false;
          if (trailingRefetchRef.current) {
            trailingRefetchRef.current = false;
            requestOverview(false);
          }
        });
    },
    [rpc],
  );
  const refetch = useCallback(() => runRefetch(true), [runRefetch]);

  useEffect(() => {
    refetch();
  }, [refetch]);
  useEffect(
    () => () => {
      if (refetchTimerRef.current !== null) {
        clearTimeout(refetchTimerRef.current);
      }
    },
    [],
  );
  const scheduleRefetch = useCallback(() => {
    if (requestInFlightRef.current) {
      trailingRefetchRef.current = true;
      return;
    }
    if (refetchTimerRef.current !== null) return;
    refetchTimerRef.current = setTimeout(() => {
      refetchTimerRef.current = null;
      runRefetch(false);
    }, 75);
  }, [runRefetch]);
  useRealtime("automations", (payload) => {
    if (asSignal(payload) !== null) scheduleRefetch();
  });
  return { ...state, refetch };
}

const automationQueryClient = new QueryClient();

function useAutomation(route: DetailRoute | null): {
  automation: AutomationDetailReadResult | null;
  error: string | null;
  refetch: () => void;
} {
  const rpc = useRpc<typeof automationRpcContract>();
  const queryKey = [
    "automation",
    route?.projectId ?? null,
    route?.automationId ?? null,
  ];
  const query = useQuery(
    {
      queryKey,
      queryFn: () => {
        if (!route) throw new Error("Automation route required");
        return rpc.call("automations_get", route);
      },
      enabled: route !== null,
      staleTime: 30_000,
      retry: false,
    },
    automationQueryClient,
  );
  useRealtime("automations", (payload) => {
    const signal = asSignal(payload);
    if (route && signal?.projectId === route.projectId) {
      void automationQueryClient.invalidateQueries(
        { queryKey },
        { cancelRefetch: false },
      );
    }
  });
  return {
    automation: query.data ?? null,
    error: query.error ? errorText(query.error) : null,
    refetch: () => {
      void query.refetch();
    },
  };
}

const THREAD_INFO_AUTOMATION_LIMIT = 3;

function useTargetThreadAutomations(
  threadId: string,
): readonly AutomationReadResult[] {
  const rpc = useRpc<typeof automationRpcContract>();
  const queryKey = ["automations-targeting-thread", threadId];
  const query = useQuery(
    {
      queryKey,
      queryFn: () => rpc.call("automations_list", { targetThreadId: threadId }),
      staleTime: 30_000,
      retry: false,
    },
    automationQueryClient,
  );
  useRealtime("automations", (payload) => {
    if (asSignal(payload)?.kind === "automations-changed") {
      void automationQueryClient.invalidateQueries(
        { queryKey },
        { cancelRefetch: false },
      );
    }
  });
  return query.data ?? [];
}

function AutomationThreadInfoRow({
  automation,
}: {
  automation: AutomationReadResult;
}) {
  const navigate = useBbNavigate();
  const problem = "problem" in automation;
  const repairable = problem && automation.problem === "missing-agent-prompt";
  const status = problem
    ? automationProblemLabel(automation)
    : formatScheduleStatusLabel(automation);
  return (
    <InfoListRow
      leading={
        <Icon
          name={
            problem
              ? repairable
                ? "AlertCircle"
                : "CircleX"
              : automationIconName(automation)
          }
          className="size-3 text-subtle-foreground"
          aria-hidden
        />
      }
      name={automation.name}
      title={automation.name}
      trailing={
        <span className="shrink-0 text-2xs text-subtle-foreground tabular-nums">
          {status}
        </span>
      }
      onSelect={() =>
        navigate.toPluginPanel(PANEL_PATH, {
          subPath: `${automation.projectId}/${automation.id}${
            repairable ? "/edit" : ""
          }`,
        })
      }
    />
  );
}

function AutomationsThreadInfoSection({
  threadId,
}: ExperimentalThreadInfoProps) {
  const automations = useTargetThreadAutomations(threadId);
  if (automations.length === 0) return null;
  return (
    <InfoSection label="Automations" count={automations.length}>
      <InfoList
        items={automations}
        getKey={(automation) => automation.id}
        limit={THREAD_INFO_AUTOMATION_LIMIT}
        renderItem={(automation) => (
          <AutomationThreadInfoRow automation={automation} />
        )}
      />
    </InfoSection>
  );
}

function useAutomationsPageTitle({ subPath }: PluginNavPanelProps) {
  const parsed = parseSubPath(subPath);
  const { automation } = useAutomation(parsed?.route ?? null);
  return parsed
    ? {
        breadcrumbs: [
          { label: "Installed", to: "/plugins/automations/automations" },
          { label: automation?.name ?? parsed.route.automationId },
        ],
      }
    : { title: subPath === "browse" ? "Browse" : "Installed" };
}

interface RunsState {
  runs: AutomationRunResponse[];
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
}

function useRuns(
  route: DetailRoute,
): RunsState & { loadMore: () => void; retry: () => void } {
  const rpc = useRpc<typeof automationRpcContract>();
  const { projectId, automationId } = route;
  const [state, setState] = useState<RunsState>({
    runs: [],
    nextCursor: null,
    loading: true,
    loadingMore: false,
    error: null,
  });
  const requestRef = useRef(0);
  const loadMoreInFlightRef = useRef(false);

  const loadFirstPage = useCallback(() => {
    const requestId = ++requestRef.current;
    setState((prev) => ({ ...prev, loading: true, error: null }));
    rpc.call("automations_runs", { projectId, automationId }).then(
      (result) => {
        if (requestRef.current !== requestId) return;
        const page = result as AutomationRunListResponse;
        setState({
          runs: page.runs,
          nextCursor: page.nextCursor,
          loading: false,
          loadingMore: false,
          error: null,
        });
      },
      (error: unknown) => {
        if (requestRef.current !== requestId) return;
        setState({
          runs: [],
          nextCursor: null,
          loading: false,
          loadingMore: false,
          error: errorText(error),
        });
      },
    );
  }, [rpc, projectId, automationId]);

  const loadMore = useCallback(() => {
    if (
      state.nextCursor === null ||
      state.loadingMore ||
      loadMoreInFlightRef.current
    ) {
      return;
    }
    const cursor = state.nextCursor;
    const requestId = requestRef.current;
    loadMoreInFlightRef.current = true;
    setState((prev) => ({ ...prev, loadingMore: true }));
    rpc
      .call("automations_runs", { projectId, automationId, cursor })
      .then(
        (result) => {
          if (requestRef.current !== requestId) return;
          const page = result as AutomationRunListResponse;
          setState((current) => ({
            ...current,
            runs: [...current.runs, ...page.runs],
            nextCursor: page.nextCursor,
            loadingMore: false,
          }));
        },
        (error: unknown) => {
          if (requestRef.current !== requestId) return;
          toast.error(errorText(error));
          setState((current) => ({ ...current, loadingMore: false }));
        },
      )
      .finally(() => {
        loadMoreInFlightRef.current = false;
      });
  }, [rpc, projectId, automationId, state.nextCursor, state.loadingMore]);

  useEffect(() => {
    loadFirstPage();
  }, [loadFirstPage]);
  useRealtime("automations", (payload) => {
    const signal = asSignal(payload);
    if (
      signal !== null &&
      signal.kind === "automation-runs-changed" &&
      signal.projectId === projectId
    ) {
      loadFirstPage();
    }
  });
  return { ...state, loadMore, retry: loadFirstPage };
}

function useMutations() {
  const rpc = useRpc<typeof automationRpcContract>();
  type MutationMethod =
    | "automations_pause"
    | "automations_resume"
    | "automations_run"
    | "automations_delete";
  const call = useCallback(
    (method: MutationMethod, route: DetailRoute) => rpc.call(method, route),
    [rpc],
  );
  return {
    pause: (route: DetailRoute) => call("automations_pause", route),
    resume: (route: DetailRoute) => call("automations_resume", route),
    run: (route: DetailRoute) => call("automations_run", route),
    delete: (route: DetailRoute) => call("automations_delete", route),
    update: (
      route: DetailRoute,
      agent: AgentExecutionUpdate,
      expectedUpdatedAt: number,
    ) => rpc.call("automations_update", { ...route, agent, expectedUpdatedAt }),
  };
}

function DeleteAutomationDialog({
  open,
  onOpenChange,
  name,
  pending,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ru = experimental_useInterfaceLanguage() === "ru";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {ru ? "Удалить автоматизацию?" : "Delete automation?"}
              </DialogTitle>
              <DialogDescription>
                {ru
                  ? "«" +
                    name +
                    "» и история запусков будут удалены без возможности восстановления."
                  : "“" +
                    name +
                    "” and its run history will be permanently removed."}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={pending}
                onClick={onCancel}
              >
                {ru ? "Отмена" : "Cancel"}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={pending}
                onClick={onConfirm}
              >
                {ru ? "Удалить" : "Delete"}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function OverviewView({
  onOpenDetail,
  activeMode,
  onModeChange,
}: {
  onOpenDetail: (route: DetailRoute, options?: { editing?: boolean }) => void;
  activeMode: AutomationCollectionMode;
  onModeChange: (mode: AutomationCollectionMode) => void;
}) {
  const ru = experimental_useInterfaceLanguage() === "ru";
  const navigate = useBbNavigate();
  const { entries, error, refetch } = useOverview();
  const sdk = useSdk();
  const rpc = useRpc<typeof automationRpcContract>();
  const { projects } = experimental_useSidebarThreads();
  const teamProjects = [
    ...new Set(
      entries?.flatMap(({ automation, project }) =>
        !("problem" in automation) &&
        automation.execution.mode === "agent" &&
        automation.execution.team
          ? [project.id]
          : [],
      ) ?? [],
    ),
  ];
  const teamQueries = useQueries(
    {
      queries: teamProjects.map((projectId) => ({
        queryKey: ["automation-create-teams", projectId],
        queryFn: async ({ signal }: { signal: AbortSignal }) =>
          sdk.experimental_agentTeams.list({
            projectId,
            signal,
            controllerRoute: true,
          }),
        enabled: activeMode === "installed",
        retry: false,
      })),
    },
    automationQueryClient,
  );
  const assignedTeamNames = new Map<string, string>();
  entries?.forEach(({ automation, project }) => {
    if (
      "problem" in automation ||
      automation.execution.mode !== "agent" ||
      !automation.execution.team
    )
      return;
    const assigned = automation.execution.team;
    const query = teamQueries[teamProjects.indexOf(project.id)];
    const team = query?.isSuccess
      ? attachedAutomationTeam(query.data, project.id)
      : undefined;
    if (
      team &&
      team.id === assigned.teamId &&
      team.revision === assigned.revision
    )
      assignedTeamNames.set(automation.id, team.name);
  });
  const [createSession, setCreateSession] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<AutomationResponse>();
  const openCreate = (target?: AutomationResponse) => {
    setEditing(target);
    setCreateSession((value) => value + 1);
    setCreateOpen(true);
  };
  const loadCreateTeams = useCallback(
    async (projectId: string, signal: AbortSignal) =>
      sdk.experimental_agentTeams.list({
        projectId,
        signal,
        controllerRoute: true,
      }),
    [sdk],
  );
  const createAutomation = async (input: CreateAutomationInput) => {
    if (editing) {
      if (
        input.execution.mode !== "agent" ||
        !input.execution.team ||
        editing.execution.mode !== "agent" ||
        !editing.execution.team ||
        editing.projectId !== input.projectId
      )
        throw new Error("Invalid team automation");
      const previous = editing.execution.team;
      const next = input.execution;
      const changed =
        previous.teamId !== input.execution.team.teamId ||
        previous.revision !== input.execution.team.revision;
      const sameSchedule =
        editing.trigger.triggerType === input.trigger.triggerType &&
        (editing.trigger.triggerType === "manual" ||
          (editing.trigger.triggerType === "schedule" &&
            input.trigger.triggerType === "schedule" &&
            editing.trigger.cron === input.trigger.cron &&
            editing.trigger.timezone === input.trigger.timezone));
      await rpc.call("automations_update", {
        projectId: editing.projectId,
        automationId: editing.id,
        expectedUpdatedAt: editing.updatedAt,
        name: input.name,
        ...(sameSchedule ? {} : { trigger: input.trigger }),
        agent: {
          prompt: next.prompt,
          ...(changed
            ? {
                team: next.team,
                providerId: next.providerId,
                model: next.model,
                reasoningLevel: next.reasoningLevel,
                permissionMode: next.permissionMode,
                serviceTier: null,
              }
            : {}),
        },
      });
    } else await rpc.call("automations_create", input);
    refetch();
  };
  const mutations = useMutations();
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleting, setDeleting] = useState(false);

  const changeEnabled = useCallback(
    async (enabled: boolean, route: DetailRoute) => {
      const method = enabled ? "resume" : "pause";
      try {
        await mutations[method](route);
      } catch (rpcError: unknown) {
        toast.error(`Failed to ${method} automation: ${errorText(rpcError)}`);
      }
    },
    [mutations],
  );

  const runNow = useCallback(
    async (route: DetailRoute) => {
      try {
        await mutations.run(route);
        toast.success("Run started");
      } catch (rpcError: unknown) {
        toast.error(`Failed to run automation: ${errorText(rpcError)}`);
      }
    },
    [mutations],
  );

  const requestDelete = useCallback((route: DetailRoute, name: string) => {
    setDeleteTarget({ route, name });
  }, []);

  const closeDelete = useCallback(() => {
    if (!deleting) setDeleteTarget(null);
  }, [deleting]);

  const confirmDelete = useCallback(() => {
    if (deleteTarget === null) return;
    setDeleting(true);
    mutations
      .delete(deleteTarget.route)
      .then(
        () => {
          toast.success("Automation deleted");
          setDeleteTarget(null);
          refetch();
        },
        (rpcError: unknown) =>
          toast.error(`Failed to delete automation: ${errorText(rpcError)}`),
      )
      .finally(() => setDeleting(false));
  }, [deleteTarget, mutations, refetch]);

  const createViaChat = useCallback(
    (prompt?: string) => {
      navigate.toCompose({
        focusPrompt: true,
        initialPrompt: prompt ?? CREATE_AUTOMATION_PROMPT,
      });
    },
    [navigate],
  );

  return (
    <>
      {activeMode === "installed" ? (
        <WorkspaceAutomationOverview
          ru={ru}
          entries={entries}
          error={error}
          onRetry={refetch}
          onOpenDetail={onOpenDetail}
          onEnabledChange={changeEnabled}
          onRunNow={runNow}
          onCreate={() => openCreate()}
          onEditTeam={openCreate}
          assignedTeamNames={assignedTeamNames}
          onModeChange={onModeChange}
        />
      ) : (
        <AutomationOverviewView
          entries={entries}
          error={error}
          onRetry={refetch}
          onOpenDetail={onOpenDetail}
          onEnabledChange={changeEnabled}
          onRunNow={runNow}
          onDelete={requestDelete}
          onCreateViaChat={createViaChat}
          activeMode={activeMode}
          onModeChange={onModeChange}
        />
      )}
      <AutomationCreateDialog
        key={createSession}
        open={createOpen}
        editing={editing}
        onDelete={
          editing
            ? () => {
                setCreateOpen(false);
                requestDelete(
                  { projectId: editing.projectId, automationId: editing.id },
                  editing.name,
                );
              }
            : undefined
        }
        onClose={() => setCreateOpen(false)}
        projects={projects.filter((project) => !project.isPersonal)}
        loadTeams={loadCreateTeams}
        onCreate={createAutomation}
        queryClient={automationQueryClient}
        ru={ru}
      />
      <DeleteAutomationDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) closeDelete();
        }}
        name={deleteTarget?.name ?? ""}
        pending={deleting}
        onConfirm={confirmDelete}
        onCancel={closeDelete}
      />
    </>
  );
}

function DetailView({
  route,
  initialEditing,
  onBack,
}: {
  route: DetailRoute;
  initialEditing: boolean;
  onBack: () => void;
}) {
  const navigate = useBbNavigate();
  const sdk = useSdk();
  const [assignedTeamOption, setAssignedTeamOption] = useState<{
    teamId: string;
    revision: number;
    name: string;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    void sdk.experimental_agentTeams
      .list({ projectId: route.projectId, controllerRoute: true })
      .then((value) => {
        if (!alive) return;
        const team = attachedAutomationTeam(value, route.projectId);
        setAssignedTeamOption(
          team
            ? { teamId: team.id, revision: team.revision, name: team.name }
            : null,
        );
      })
      .catch(() => {
        if (alive) setAssignedTeamOption(null);
      });
    return () => {
      alive = false;
    };
  }, [sdk, route.projectId]);
  const { automation, error, refetch } = useAutomation(route);
  const [editingRequested, setEditingRequested] = useState(initialEditing);
  const overviewState = useOverview();
  const runsState = useRuns(route);
  const mutations = useMutations();
  const [actionPending, setActionPending] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const openThread = useCallback(
    (threadId: string) => navigate.toThread(threadId),
    [navigate],
  );

  const editViaThread = useCallback(
    (target: AutomationResponse) => {
      navigate.toCompose({
        focusPrompt: true,
        initialPrompt: buildAutomationEditThreadPrompt({
          name: target.name,
          projectId: route.projectId,
          automationId: route.automationId,
        }),
      });
    },
    [navigate, route],
  );

  const runAction = useCallback(
    (method: "pause" | "resume" | "run") => {
      setActionPending(true);
      mutations[method](route)
        .then(
          () => {
            if (method === "run") toast.success("Run started");
          },
          (rpcError: unknown) =>
            toast.error(
              `Failed to ${method} automation: ${errorText(rpcError)}`,
            ),
        )
        .finally(() => setActionPending(false));
    },
    [mutations, route],
  );

  const openEdit = useCallback(() => {
    if (automation === null || "problem" in automation) return;
    if (automation.execution.mode === "agent") {
      setEditingRequested(true);
      return;
    }
    editViaThread(automation);
  }, [automation, editViaThread]);

  const updateAgent = useCallback(
    async (agent: AgentExecutionUpdate) => {
      if (!automation || !("updatedAt" in automation)) return;
      setActionPending(true);
      try {
        const updated = await mutations.update(
          route,
          agent,
          automation.updatedAt,
        );
        automationQueryClient.setQueryData(
          ["automation", route.projectId, route.automationId],
          updated,
        );
        toast.success("Automation updated");
        if (agent.prompt !== undefined) setEditingRequested(false);
        refetch();
      } catch (rpcError: unknown) {
        refetch();
        throw rpcError;
      } finally {
        setActionPending(false);
      }
    },
    [automation, mutations, refetch, route],
  );

  const confirmDelete = useCallback(() => {
    setDeleting(true);
    mutations
      .delete(route)
      .then(
        () => {
          toast.success("Automation deleted");
          setDeleteOpen(false);
          onBack();
        },
        (rpcError: unknown) =>
          toast.error(`Failed to delete automation: ${errorText(rpcError)}`),
      )
      .finally(() => setDeleting(false));
  }, [mutations, route, onBack]);

  if (error !== null && automation === null) {
    return (
      <ResourceListState
        state="error"
        message={`Couldn't load automation: ${error}`}
        layout="detail"
        onRetry={refetch}
      />
    );
  }

  if (automation === null) {
    return (
      <DelayedLoading>
        <ResourceListState
          state="loading"
          message="Loading automation"
          layout="detail"
        />
      </DelayedLoading>
    );
  }

  const deleteDialog = (
    <DeleteAutomationDialog
      open={deleteOpen}
      onOpenChange={setDeleteOpen}
      name={automation.name}
      pending={deleting}
      onConfirm={confirmDelete}
      onCancel={() => setDeleteOpen(false)}
    />
  );

  if ("problem" in automation && automation.problem === "invalid-stored-data") {
    return (
      <>
        <div className="mx-auto w-full max-w-3xl space-y-3">
          <ResourceListState
            state="error"
            message="The stored automation configuration cannot be read."
            layout="detail"
            onRetry={refetch}
          />
          <div className="flex justify-center">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={deleting}
              onClick={() => setDeleteOpen(true)}
            >
              Delete automation
            </Button>
          </div>
        </div>
        {deleteDialog}
      </>
    );
  }

  const requiresPrompt =
    automation.execution.mode === "agent" && automation.execution.prompt === "";
  const readableAutomation: AutomationDetailResponse = automation;

  const overviewEntry = overviewState.entries?.find(
    (entry) =>
      entry.automation.projectId === route.projectId &&
      entry.automation.id === route.automationId,
  );
  const projectLabel =
    overviewEntry !== undefined
      ? automationProjectLabel(overviewEntry.project)
      : route.projectId === PERSONAL_PROJECT_ID
        ? "Personal"
        : route.projectId;

  return (
    <AutomationDetailView
      assignedTeamOption={assignedTeamOption}
      automation={readableAutomation}
      projectLabel={projectLabel}
      runsState={runsState}
      actionPending={actionPending}
      editing={requiresPrompt || editingRequested}
      onToggle={(checked) => runAction(checked ? "resume" : "pause")}
      onEdit={openEdit}
      onCancelEdit={requiresPrompt ? onBack : () => setEditingRequested(false)}
      onUpdateAgent={updateAgent}
      onRunNow={() => runAction("run")}
      onDelete={() => setDeleteOpen(true)}
      onOpenThread={openThread}
      footer={
        <>
          {error !== null ? (
            <div role="alert">
              <p>Couldn’t refresh automation. {error}</p>
              <Button variant="outline" onClick={refetch}>
                Retry
              </Button>
            </div>
          ) : null}
          {deleteDialog}
        </>
      }
    />
  );
}

function AutomationsPageFrame({
  fill,
  children,
}: {
  fill: boolean;
  children: ReactNode;
}) {
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div
        className={cn(
          fill
            ? "box-border min-h-full w-full"
            : "mx-auto box-border min-h-full w-full max-w-5xl px-4 pb-4 pt-3 md:px-5 md:pt-4",
          fill && "h-full",
        )}
      >
        {children}
      </div>
    </div>
  );
}

function AutomationsPanel({ subPath }: PluginNavPanelProps) {
  const navigate = useBbNavigate();
  const parsedRoute = useMemo(() => parseSubPath(subPath), [subPath]);
  const collectionMode: AutomationCollectionMode =
    subPath === "browse" ? "browse" : "installed";
  const openDetail = useCallback(
    (next: DetailRoute, options?: { editing?: boolean }) => {
      navigate.toPluginPanel(PANEL_PATH, {
        subPath: `${next.projectId}/${next.automationId}${
          options?.editing ? "/edit" : ""
        }`,
      });
    },
    [navigate],
  );
  const backToList = useCallback(() => {
    navigate.toPluginPanel(PANEL_PATH, { subPath: "" });
  }, [navigate]);
  const changeCollectionMode = useCallback(
    (mode: AutomationCollectionMode) => {
      navigate.toPluginPanel(PANEL_PATH, {
        subPath: mode === "browse" ? "browse" : "",
      });
    },
    [navigate],
  );
  if (parsedRoute !== null) {
    return (
      <AutomationsPageFrame fill={false}>
        <DetailView
          key={subPath}
          route={parsedRoute.route}
          initialEditing={parsedRoute.editing}
          onBack={backToList}
        />
      </AutomationsPageFrame>
    );
  }
  return (
    <AutomationsPageFrame fill>
      <OverviewView
        onOpenDetail={openDetail}
        activeMode={collectionMode}
        onModeChange={changeCollectionMode}
      />
    </AutomationsPageFrame>
  );
}

export default definePluginApp((app) => {
  app.composer.customize(composerCustomization);
  app.slots.navPanel({
    id: "automations",
    title: "Automations",
    icon: "Repeat",
    path: PANEL_PATH,
    component: AutomationsPanel,
    experimental_usePageTitle: useAutomationsPageTitle,
  });
  app.slots.experimental_threadInfoSection({
    id: "automations",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 0,
    component: AutomationsThreadInfoSection,
  });
});
