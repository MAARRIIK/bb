import type { ProviderAccountRegistryResponse } from "@bb/server-contract";

export function hasUnlistedCodexCli(registry: ProviderAccountRegistryResponse) {
  return (
    registry.providerId === "codex" &&
    !registry.entries.some((entry) => entry.profileKind === "current")
  );
}

export function profileCounts(
  registry: ProviderAccountRegistryResponse,
  currentReady = false,
) {
  const accounts = registry.entries.filter(
    (entry) =>
      entry.removedAt === null &&
      entry.revokedAt === null &&
      !(
        registry.providerId === "codex" &&
        entry.profileKind === "registered" &&
        entry.requiresSignIn
      ),
  );
  const native = Number(currentReady && hasUnlistedCodexCli(registry));
  return {
    total: accounts.length + native,
    ready: accounts.filter((entry) => !entry.requiresSignIn).length + native,
  };
}

export function profileCountLabel(count: number, ru: boolean) {
  if (!ru) return count === 1 ? "1 profile" : count + " profiles";
  const form = new Intl.PluralRules("ru").select(count);
  return (
    count +
    " " +
    (form === "one" ? "профиль" : form === "few" ? "профиля" : "профилей")
  );
}
