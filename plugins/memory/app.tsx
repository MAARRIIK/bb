import { useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  useRpc,
  useBbContext,
  useSdk,
  type PluginRpcResult,
} from "@get-bb/plugin-sdk/app";
import type { memoryRpcContract } from "./server.js";
import { isMemoryKind, MEMORY_KINDS } from "./memory-kinds.js";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

type MemoryRecord = PluginRpcResult<
  (typeof memoryRpcContract)["listMemories"]
>["memories"][number];

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function MemoryEditor({
  memory,
  onCancel,
  onSaved,
}: {
  memory: MemoryRecord;
  onCancel: () => void;
  onSaved: (memory: MemoryRecord) => void;
}) {
  const rpc = useRpc<typeof memoryRpcContract>();
  const [draft, setDraft] = useState(memory);
  const [tags, setTags] = useState(memory.tags.join(", "));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="@container/memory-editor space-y-3 rounded-md border border-border bg-muted/20 p-3">
      <div className="grid gap-3 @min-[36rem]/memory-editor:grid-cols-2">
        <label className="space-y-1 text-xs text-muted-foreground">
          Summary
          <Input
            aria-label="Memory summary"
            value={draft.summary}
            maxLength={400}
            onChange={(event) =>
              setDraft({ ...draft, summary: event.target.value })
            }
          />
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Tags
          <Input
            aria-label="Memory tags"
            value={tags}
            placeholder="comma, separated"
            onChange={(event) => setTags(event.target.value)}
          />
        </label>
      </div>
      <label className="block space-y-1 text-xs text-muted-foreground">
        Details
        <Textarea
          aria-label="Memory details"
          value={draft.details}
          maxLength={16_000}
          className="min-h-28 resize-y text-sm"
          onChange={(event) =>
            setDraft({ ...draft, details: event.target.value })
          }
        />
      </label>
      <div className="grid gap-3 @min-[32rem]/memory-editor:grid-cols-3">
        <label className="space-y-1 text-xs text-muted-foreground">
          Kind
          <select
            aria-label="Memory kind"
            value={draft.kind}
            className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
            onChange={(event) => {
              if (isMemoryKind(event.target.value)) {
                setDraft({ ...draft, kind: event.target.value });
              }
            }}
          >
            {MEMORY_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {kind}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs text-muted-foreground">
          Importance
          <Input
            aria-label="Memory importance"
            type="number"
            min={0}
            max={100}
            value={draft.importance}
            onChange={(event) =>
              setDraft({ ...draft, importance: Number(event.target.value) })
            }
          />
        </label>
        <label className="flex items-end gap-2 pb-2 text-sm">
          <Switch
            aria-label="Pinned memory"
            checked={draft.pinned}
            onCheckedChange={(pinned) => setDraft({ ...draft, pinned })}
          />
          Pinned
        </label>
      </div>
      {error ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={saving}
          onClick={() => {
            setSaving(true);
            setError(null);
            void rpc
              .call("updateMemory", {
                id: draft.id,
                expectedVersion: draft.version,
                summary: draft.summary,
                details: draft.details,
                kind: draft.kind,
                tags: tags
                  .split(",")
                  .map((tag) => tag.trim())
                  .filter(Boolean),
                importance: draft.importance,
                pinned: draft.pinned,
              })
              .then((result) => result.memory)
              .then(onSaved)
              .catch((saveError: unknown) => setError(errorMessage(saveError)))
              .finally(() => setSaving(false));
          }}
        >
          {saving ? "Saving…" : "Save"}
        </Button>
      </div>
    </div>
  );
}

function MemorySettings() {
  const context = useBbContext(),
    sdk = useSdk();
  const [scope, setScope] = useState<"project" | "global">("project"),
    [projectId, setProject] = useState(context.projectId ?? ""),
    [projects, setProjects] = useState<{ id: string; name: string }[]>([]),
    [loadError, setLoadError] = useState("");
  useEffect(() => {
    let alive = true;
    void sdk.projects
      .list()
      .then((rows) => {
        if (alive) setProjects(rows);
      })
      .catch((e) => {
        if (alive) setLoadError(errorMessage(e));
      });
    return () => {
      alive = false;
    };
  }, [sdk]);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Team memory links to its project store. It is not copied into team
        rules. Global memory is shown only after explicit selection.
        Provider-native memory is configured separately.
      </p>
      <label className="block text-sm">
        Memory scope
        <select
          aria-label="Memory scope"
          className="ml-2 rounded border bg-background p-2"
          value={scope}
          onChange={(e) =>
            setScope(e.target.value === "global" ? "global" : "project")
          }
        >
          <option value="project">Project</option>
          <option value="global">Global · explicit</option>
        </select>
      </label>
      {scope === "project" && (
        <label className="block text-sm">
          Project
          <select
            aria-label="Memory project"
            className="ml-2 rounded border bg-background p-2"
            value={projectId}
            onChange={(e) => setProject(e.target.value)}
          >
            <option value="">Choose project</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.id}
              </option>
            ))}
            {projectId && !projects.some((p) => p.id === projectId) && (
              <option value={projectId}>{projectId}</option>
            )}
          </select>
        </label>
      )}
      {loadError && <p role="alert">{loadError}</p>}
      {scope === "global" || projectId ? (
        <ScopedMemorySettings
          key={scope + ":" + projectId}
          scope={scope}
          projectId={scope === "global" ? null : projectId}
        />
      ) : (
        <p>
          Choose a project to load memory. Global memory is not loaded
          implicitly.
        </p>
      )}
    </div>
  );
}
function ScopedMemorySettings({
  scope,
  projectId,
}: {
  scope: "project" | "global";
  projectId: string | null;
}) {
  const rpc = useRpc<typeof memoryRpcContract>();
  const [memories, setMemories] = useState<MemoryRecord[]>([]),
    [editingId, setEditingId] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState<string | null>(null),
    [query, setQuery] = useState(""),
    [after, setAfter] = useState<string | null>(null),
    [next, setNext] = useState<string | null>(null),
    [confirm, setConfirm] = useState<string | null>(null),
    [history, setHistory] = useState<{
      id: string;
      rows: PluginRpcResult<
        (typeof memoryRpcContract)["memoryHistory"]
      >["history"];
    } | null>(null);
  const [refresh, setRefresh] = useState(0),
    [deletingId, setDeletingId] = useState<string | null>(null);
  const epoch = useRef(0),
    deleting = useRef(false),
    historyLatest = useRef(0),
    lifetime = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  const reset = () => {
    epoch.current++;
    historyLatest.current++;
    setLoading(true);
    setError(null);
    setMemories([]);
    setNext(null);
    setHistory(null);
    setEditingId(null);
    setConfirm(null);
  };
  useEffect(() => {
    const controller = new AbortController();
    const ticket = ++epoch.current;
    void rpc
      .call("browseMemories", { scope, projectId, query, after, limit: 20 })
      .then((result) => {
        if (!controller.signal.aborted && epoch.current === ticket) {
          setMemories(result.memories);
          setNext(result.nextCursor);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted && epoch.current === ticket) {
          setError(errorMessage(e));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [rpc, scope, projectId, query, after, refresh]);
  const showHistory = async (id: string) => {
    const ticket = epoch.current;
    const request = ++historyLatest.current;
    setError(null);
    setHistory(null);
    try {
      const result = await rpc.call("memoryHistory", {
        scope,
        projectId,
        id,
        limit: 20,
      });
      if (
        !lifetime.current.signal.aborted &&
        ticket === epoch.current &&
        request === historyLatest.current
      )
        setHistory({ id, rows: result.history });
    } catch (e) {
      if (
        !lifetime.current.signal.aborted &&
        ticket === epoch.current &&
        request === historyLatest.current
      )
        setError(errorMessage(e));
    }
  };
  const remove = async (memory: MemoryRecord) => {
    if (deleting.current) return;
    deleting.current = true;
    const ticket = epoch.current;
    setDeletingId(memory.id);
    setError(null);
    try {
      await rpc.call("deleteMemory", {
        id: memory.id,
        expectedVersion: memory.version,
      });
      if (!lifetime.current.signal.aborted && ticket === epoch.current) {
        setConfirm(null);
        reset();
        setDeletingId(null);
        setRefresh((n) => n + 1);
      }
    } catch (e) {
      if (!lifetime.current.signal.aborted && ticket === epoch.current)
        setError(errorMessage(e));
    }
    deleting.current = false;
    if (!lifetime.current.signal.aborted && ticket === epoch.current)
      setDeletingId(null);
  };
  return (
    <div className="space-y-3">
      <Input
        aria-label="Filter memories"
        placeholder="Filter names and summaries"
        value={query}
        onChange={(e) => {
          reset();
          setAfter(null);
          setQuery(e.target.value);
        }}
      />
      <Button
        variant="outline"
        onClick={() => {
          reset();
          setRefresh((n) => n + 1);
        }}
      >
        Refresh memories
      </Button>
      {loading && <p role="status">Loading memories…</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !memories.length && <p>No memories stored yet.</p>}
      {memories.map((memory) => (
        <article
          key={memory.id}
          className="space-y-2 rounded border border-border p-3"
        >
          <h3 className="text-sm font-medium">{memory.name}</h3>
          <p className="text-sm">{memory.summary}</p>
          <p className="text-xs text-muted-foreground">
            {memory.scope} · {memory.projectId ?? "global"} · v{memory.version}{" "}
            · {memory.kind}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setEditingId(editingId === memory.id ? null : memory.id)
              }
            >
              Edit
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void showHistory(memory.id)}
            >
              Version history
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirm(memory.id)}
            >
              Delete
            </Button>
          </div>
          {confirm === memory.id && (
            <div role="group" aria-label="Confirm memory deletion">
              <p>
                Delete memory “{memory.name}”? It will no longer be injected.
              </p>
              <Button
                disabled={deletingId === memory.id}
                onClick={() => void remove(memory)}
              >
                Confirm delete
              </Button>
              <Button variant="outline" onClick={() => setConfirm(null)}>
                Cancel delete
              </Button>
            </div>
          )}
          {editingId === memory.id && (
            <MemoryEditor
              memory={memory}
              onCancel={() => setEditingId(null)}
              onSaved={(updated) => {
                setMemories((rows) =>
                  rows.map((m) => (m.id === updated.id ? updated : m)),
                );
                setEditingId(null);
                historyLatest.current++;
                setHistory(null);
              }}
            />
          )}
          {history?.id === memory.id && (
            <div className="space-y-2">
              {history.rows.length === 0 ? (
                <p>No history available in this scope.</p>
              ) : (
                history.rows.map((h) => (
                  <details key={h.version}>
                    <summary>
                      v{h.version} · {h.action} ·{" "}
                      {new Date(h.created_at).toLocaleString()}
                    </summary>
                    <p>{h.write_reason}</p>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-sm">
                      {h.snapshot_json}
                    </pre>
                  </details>
                ))
              )}
            </div>
          )}
        </article>
      ))}
      {next && (
        <Button
          disabled={loading}
          onClick={() => {
            reset();
            setAfter(next);
          }}
        >
          Next page
        </Button>
      )}
      {after && (
        <Button
          variant="outline"
          onClick={() => {
            reset();
            setAfter(null);
          }}
        >
          First page
        </Button>
      )}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "memory",
    title: "Memory",
    description:
      "Review and manage provider-independent global and project memories.",
    component: MemorySettings,
  });
});
