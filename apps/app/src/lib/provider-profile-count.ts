import type {
  ProviderAccountRegistryResponse,
  SystemProviderState,
} from "@bb/server-contract";
import { withLocalStorage } from "./browser-storage";
import { z } from "zod";

const lastCount = z.object({
  total: z.number().int().nonnegative(),
  native: z.boolean(),
});
const key = (hostId: string) => "bb.codex.profile-count.v1." + hostId;
export function previousCodexCount(hostId: string) {
  return withLocalStorage((storage) => {
    const raw = storage.getItem(key(hostId));
    return raw ? lastCount.parse(JSON.parse(raw)) : null;
  }, null);
}
export function rememberCodexCount(
  hostId: string,
  total: number,
  native: boolean,
) {
  withLocalStorage(
    (storage) =>
      storage.setItem(key(hostId), JSON.stringify({ total, native })),
    undefined,
  );
}

export function hasUnlistedCodexCli(registry: ProviderAccountRegistryResponse) {
  return (
    registry.providerId === "codex" &&
    !registry.entries.some((entry) => entry.profileKind === "current")
  );
}

export function profileCounts(
  registry: ProviderAccountRegistryResponse,
  status?: SystemProviderState["status"],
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
  const unlisted = hasUnlistedCodexCli(registry);
  const checking = unlisted && (status === undefined || status === "unknown");
  const readyCli = unlisted && status === "ready";
  const native = checking
    ? (previousCodexCount(registry.hostId)?.native ?? accounts.length > 0)
    : readyCli;
  return {
    checking,
    native,
    total: accounts.length + Number(native),
    ready:
      accounts.filter((entry) => !entry.requiresSignIn).length +
      Number(readyCli),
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
