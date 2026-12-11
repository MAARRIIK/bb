import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

type Sdk = BbPluginApi["sdk"];
const failure = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("not_applicable"), message: z.string() }),
  z.object({ outcome: z.literal("unavailable"), failure: z.object({ code: z.string(), message: z.string(), workspacePath: z.string() }) }),
]);
const checkout = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("branch"), branchName: z.string(), headSha: z.string().nullable() }),
  z.object({ kind: z.literal("detached"), headSha: z.string().nullable() }),
  z.object({ kind: z.literal("unborn"), branchName: z.string().nullable() }),
  z.object({ kind: z.literal("unknown"), reason: z.string() }),
]);
const statusSchema = z.union([
  z.object({ outcome: z.literal("available"), workspace: z.object({
    checkout,
    branch: z.object({ defaultBranch: z.string().min(1) }),
    workingTree: z.object({ files: z.array(z.unknown()), insertions: z.number(), deletions: z.number(), lineStatsComplete: z.boolean() }),
    mergeBase: z.object({ aheadCount: z.number(), behindCount: z.number(), commits: z.array(z.object({ sha: z.string(), shortSha: z.string(), subject: z.string(), authorName: z.string(), authoredAt: z.number() })) }).nullable(),
  }) }),
  failure,
]);
const patchSchema = z.object({ path: z.string(), patch: z.string(), truncated: z.boolean() });
const fileSchema = z.object({
  path: z.string(), previousPath: z.string().nullable(),
  changeKind: z.enum(["added", "modified", "deleted", "renamed", "copied", "type_changed"]),
  additions: z.number(), deletions: z.number(), binary: z.boolean(),
  origin: z.enum(["tracked", "untracked"]), loadMode: z.enum(["auto", "on_demand", "too_large"]),
});
const filesSchema = z.union([
  z.object({ outcome: z.literal("available"), files: z.array(fileSchema), initialPatches: z.array(patchSchema), truncated: z.boolean() }),
  failure,
]);
const patchResultSchema = z.union([z.object({ outcome: z.literal("available"), patch: patchSchema }), failure]);
const pullSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("available"), pullRequest: z.object({
    number: z.number(), title: z.string(), url: z.string(), state: z.enum(["draft", "open", "merged", "closed"]),
    baseRefName: z.string(), headRefName: z.string(), updatedAt: z.string(), autoMerge: z.boolean(), inMergeQueue: z.boolean().nullable(),
    checks: z.object({ state: z.enum(["passing", "failing", "pending", "no_checks", "unknown"]), totalCount: z.number(), passedCount: z.number(), failedCount: z.number(), pendingCount: z.number() }),
    review: z.object({ state: z.enum(["approved", "changes_requested", "review_required", "review_requested", "none"]), reviewRequestCount: z.number() }),
    mergeability: z.object({ state: z.enum(["mergeable", "conflicts", "blocked", "draft", "unknown"]) }),
    attention: z.enum(["checks_failed", "checks_pending", "changes_requested", "review_requested", "conflicts", "blocked", "draft", "queued", "ready_to_merge", "merged", "closed", "none"]),
  }) }),
  z.object({ outcome: z.literal("absent") }),
  z.object({ outcome: z.literal("unavailable"), message: z.string() }),
]);
type Target = { type: "uncommitted" } | { type: "all" | "branch_committed"; mergeBaseBranch: string } | { type: "commit"; sha: string };
export function readWorkspaceStatus(sdk: Sdk, input: { environmentId: string; mergeBaseBranch?: string }) {
  return sdk.plugins.callRpc({ pluginId: "bb--git", method: "workspaceStatus", input, outputSchema: statusSchema });
}
export function readFiles(sdk: Sdk, input: { environmentId: string; target: Target }) {
  return sdk.plugins.callRpc({ pluginId: "bb--git", method: "files", input: { ...input, ignoreWhitespace: false }, outputSchema: filesSchema });
}
export async function readPatches(sdk: Sdk, input: { environmentId: string; target: Target; paths: string[] }) {
  const keys = input.paths.map(path => JSON.stringify([input.environmentId, input.target, false, path, "current"]));
  const rows = await sdk.plugins.callRpc({ pluginId: "bb--git", method: "patches", input: { keys }, outputSchema: z.record(z.string(), patchResultSchema) });
  const patches = [];
  for (const [index, key] of keys.entries()) {
    const row = rows[key];
    if (!row) throw new Error("Git returned no result for a requested patch");
    if (row.outcome !== "available") return row;
    if (row.patch.path !== input.paths[index]) throw new Error("Git returned a patch for another path");
    patches.push(row.patch);
  }
  return { outcome: "available" as const, patches };
}
export async function readPullRequest(sdk: Sdk, environmentId: string) {
  const rows = await sdk.plugins.callRpc({ pluginId: "bb--github-pr-status", method: "pullRequests", input: { keys: [environmentId] }, outputSchema: z.record(z.string(), pullSchema) });
  const row = rows[environmentId];
  if (!row) throw new Error("Pull request lookup returned no result for the environment");
  return row;
}

