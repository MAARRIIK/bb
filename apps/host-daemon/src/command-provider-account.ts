import { isDeepStrictEqual } from "node:util";
import { resolveProviderAccountProfileSelector } from "@bb/provider-bridge-protocol";
import type {
  HostDaemonCommand,
  HostDaemonOnlineRpcCommand,
} from "@bb/host-daemon-contract";
import {
  ExpectedCommandDispatchError,
  type CommandDispatchOptions,
} from "./command-dispatch-support.js";

export function requireCommandAccountBinding(
  command: HostDaemonCommand | HostDaemonOnlineRpcCommand,
  options: Pick<CommandDispatchOptions, "hostId">,
): void {
  const binding =
    "accountBinding" in command ? (command.accountBinding ?? null) : null;
  const context = "resumeContext" in command ? command.resumeContext : null;
  const contextBinding = context?.accountBinding ?? null;
  const providerId =
    "providerId" in command
      ? command.providerId
      : (context?.providerId ??
        ("source" in command ? command.source?.providerId : undefined));
  for (const candidate of [binding, contextBinding]) {
    if (
      candidate !== null &&
      (options.hostId === undefined ||
        candidate.hostId !== options.hostId ||
        candidate.providerId !== providerId)
    )
      throw new ExpectedCommandDispatchError(
        "provider_account_binding_target_mismatch",
        "Account binding belongs to another host or provider",
      );
  }
  try {
    resolveProviderAccountProfileSelector({
      accountBinding: binding ?? contextBinding,
      accountProfile:
        "accountProfile" in command ? command.accountProfile : undefined,
    });
  } catch {
    throw new ExpectedCommandDispatchError(
      "provider_account_profile_mismatch",
      "Provider account profile does not match the accepted binding",
    );
  }
  if (
    command.type === "turn.submit" &&
    !isDeepStrictEqual(binding, contextBinding)
  )
    throw new ExpectedCommandDispatchError(
      "provider_account_binding_mismatch",
      "Turn and resume context must use the same account binding",
    );
}
