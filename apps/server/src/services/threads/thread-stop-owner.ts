import type { ThreadStopOwner } from "@bb/db";

export function sameThreadStopOwner(left: ThreadStopOwner | null, right: ThreadStopOwner | null): boolean {
  if (left === null || right === null) return left === right;
  if (left.version !== right.version || left.operationId !== right.operationId || left.purpose !== right.purpose)
    return false;
  return left.purpose === "ordinary" ||
    right.purpose === "graph-branch-review" && left.branchOwnerHash === right.branchOwnerHash;
}
