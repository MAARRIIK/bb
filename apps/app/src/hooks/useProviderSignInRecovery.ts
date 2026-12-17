import { useEffect, useState } from "react";
import { z } from "zod";
import { providerAccountProfileIdSchema } from "@bb/domain";
import type { ProviderProfileSignInResponse } from "@bb/server-contract";
import type { ProviderAccountScope } from "@/hooks/queries/provider-account-queries";

const token = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/u);
const referenceSchema = z.strictObject({
  operation: z.literal("logout").optional(),
  profileId: providerAccountProfileIdSchema,
  clientRequestId: token,
  runId: token.optional(),
  displayName: z.string().trim().min(1).max(100).optional(),
});
type Reference = z.infer<typeof referenceSchema>;

function read(key: string): Reference | null {
  try {
    const value = sessionStorage.getItem(key);
    if (value === null) return null;
    const parsed = referenceSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function useProviderSignInRecovery(
  scope: ProviderAccountScope,
  profiles?: import("@bb/server-contract").ProviderAccountProfilesListResponse,
) {
  const key = "bb.account.signIn." + JSON.stringify(scope);
  const [reference, setReference] = useState(() => read(key));
  const [run, setRun] = useState<ProviderProfileSignInResponse | null>(null);
  const remember = (next: Reference | null) => {
    setReference(next);
    try {
      if (next === null) sessionStorage.removeItem(key);
      else sessionStorage.setItem(key, JSON.stringify(next));
    } catch {}
  };
  useEffect(() => {
    if (
      scope.providerId !== "codex" ||
      profiles?.hostId !== scope.expectedHostId ||
      profiles?.providerId !== scope.providerId
    )
      return;
    const revoked = (id: string) =>
      profiles.profiles.some(
        (row) => row.profileId === id && row.state === "revoked",
      );
    if (reference && revoked(reference.profileId)) remember(null);
    if (run && revoked(run.profileId)) setRun(null);
  }, [profiles, scope, reference, run]);
  const observe = (
    next: ProviderProfileSignInResponse,
    selected: Reference | null = reference,
  ) => {
    if (
      selected === null ||
      next.hostId !== scope.expectedHostId ||
      next.providerId !== scope.providerId ||
      next.profileId !== selected.profileId ||
      next.operation !== selected.operation ||
      (selected.runId !== undefined && next.runId !== selected.runId)
    )
      throw new Error(
        "The sign-in operation does not match the selected profile",
      );
    if (
      ["captured", "logged_out", "cancelled", "expired", "failed"].includes(
        next.state,
      )
    )
      remember(null);
    else remember({ ...selected, runId: next.runId });
    setRun(
      Date.now() >= next.deadlineAt ? { ...next, prompt: undefined } : next,
    );
  };
  useEffect(() => {
    if (!run?.prompt) return;
    const timer = setTimeout(
      () =>
        setRun((current) =>
          current?.runId === run.runId
            ? { ...current, prompt: undefined }
            : current,
        ),
      Math.max(0, run.deadlineAt - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [run]);
  return { reference, remember, run, observe };
}
