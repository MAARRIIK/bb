import type { BbSdk } from "@bb/sdk/node";
export async function resolveCodexChoice(
  sdk: BbSdk,
  threadId: string,
  ref: string,
  providerId: string | undefined,
) {
  if (providerId !== "codex")
    throw Error("--codex-account requires --provider codex");
  const thread = await sdk.threads.get({ threadId, include: "environment" });
  if (
    thread.providerId !== "codex" ||
    !("environment" in thread) ||
    !thread.environment ||
    !thread.environmentId ||
    thread.codexBindingRef === undefined
  )
    throw Error("A Codex conversation with a workspace is required");
  const hostId = thread.environment.hostId,
    environmentId = thread.environmentId;
  const registry = await sdk.providers.experimental_accountRegistry.list({
    providerId,
    environmentId,
    expectedHostId: hostId,
  });
  if (registry.hostId !== hostId || registry.providerId !== providerId)
    throw Error("Account workspace changed");
  const entry = registry.entries.find(
    (row) =>
      row.accountRef === ref &&
      row.profileKind === "registered" &&
      !row.requiresSignIn &&
      row.removedAt === null &&
      row.revokedAt === null,
  );
  if (ref !== "current" && !entry)
    throw Error("Choose a registered account reference or current");
  const target = {
    to: entry?.accountRef ?? null,
    revision: entry?.revision ?? null,
  };
  return {
    codexQueue: { hostId, environmentId, ...target },
    codexAccount: { from: thread.codexBindingRef, ...target },
  };
}
