import type { ProviderProfileSignInResponse } from "@bb/server-contract";
import { registerProviderAccountRegistryCommands } from "./provider-account-registry.js";
import { providerAccountProfileIdSchema } from "@bb/domain";
import type { Command } from "commander";
import { action } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { outputJson, reportCommandResult } from "../command-result.js";
import { columnWidths, printBorderlessTable } from "../table.js";

interface AccountOptions {
  name?: string;
  environment: string;
  json?: boolean;
  profile?: string;
  expectedHost?: string;
}

export function registerProviderAccountCommands(
  provider: Command,
  getUrl: () => string,
): void {
  const account = provider
    .command("account")
    .description("Inspect and explicitly capture provider account bindings");
  account
    .command("list <providerId>")
    .description(
      "List up to 200 active account bindings for the environment's machine",
    )
    .requiredOption("--environment <id>", "Exact environment ID")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (providerId: string, opts: AccountOptions) => {
        const bindings = await createCliBbSdk(
          getUrl(),
        ).providers.accountBindings({
          providerId,
          environmentId: opts.environment,
        });
        if (outputJson(opts, bindings)) return;
        if (bindings.length === 0) {
          console.log("No account bindings");
          return;
        }
        const rows = bindings.map((binding) => [
          binding.bindingId,
          binding.hostId,
          binding.profileId ?? binding.profileKind,
          String(binding.revision),
        ]);
        printBorderlessTable(
          {
            head: ["Binding", "Machine", "Profile", "Revision"],
            colWidths: columnWidths(rows, [7, 7, 7, 8]),
          },
          rows,
        );
      }),
    );
  account
    .command("capture <providerId>")
    .description(
      "Confirm and capture the current or explicitly selected registered account profile",
    )
    .requiredOption(
      "--environment <id>",
      "Exact ready environment ID on a connected updated machine",
    )
    .option(
      "--profile <id>",
      "Registered opaque profile ID; omission selects current",
    )
    .option(
      "--expected-host <id>",
      "Original host ID for exact registered-profile retry",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (providerId: string, opts: AccountOptions) => {
        const sdk = createCliBbSdk(getUrl());
        if (opts.profile === undefined && opts.expectedHost !== undefined)
          throw new Error("--expected-host requires --profile.");
        const profileId =
          opts.profile === undefined
            ? undefined
            : providerAccountProfileIdSchema.parse(opts.profile);
        const result = await (async () => {
          if (profileId === undefined)
            return sdk.providers.captureCurrentAccount({
              providerId,
              environmentId: opts.environment,
            });
          const expectedHostId =
            opts.expectedHost ??
            (
              await sdk.providers.experimental_accountProfiles.list({
                providerId,
                environmentId: opts.environment,
              })
            ).hostId;
          return sdk.providers.captureCurrentAccount({
            providerId,
            environmentId: opts.environment,
            accountProfile: { kind: "registered", profileId },
            expectedHostId,
          });
        })();
        if (outputJson(opts, result)) return;
        console.log(
          `Account binding ${result.created ? "captured" : "confirmed"}: ${result.binding.bindingId}`,
        );
      }),
    );
  registerProviderAccountRegistryCommands(account, getUrl);
  const profile = account
    .command("profile")
    .description("Manage isolated registered account profiles");
  profile
    .command("list <providerId>")
    .description("List profile IDs and states on the environment's host")
    .requiredOption("--environment <id>", "Exact ready environment ID")
    .option(
      "--expected-host <id>",
      "Refuse a workspace that moved to another machine",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (providerId: string, opts: AccountOptions) => {
        const result = await createCliBbSdk(
          getUrl(),
        ).providers.experimental_accountProfiles.list({
          ...(opts.expectedHost === undefined
            ? {}
            : { expectedHostId: opts.expectedHost }),
          providerId,
          environmentId: opts.environment,
        });
        if (outputJson(opts, result)) return;
        if (result.profiles.length === 0) {
          console.log("No registered account profiles");
          return;
        }
        const rows = result.profiles.map((item) => [
          item.profileId,
          item.state,
          result.hostId,
        ]);
        printBorderlessTable(
          {
            head: ["Profile", "State", "Machine"],
            colWidths: columnWidths(rows, [7, 5, 7]),
          },
          rows,
        );
      }),
    );
  profile
    .command("create <providerId>")
    .option(
      "--name <name>",
      "Save the Codex profile name before browser sign-in",
    )
    .description(
      "Create an empty isolated profile without authentication or capture",
    )
    .requiredOption("--environment <id>", "Exact ready environment ID")
    .option(
      "--expected-host <id>",
      "Refuse a workspace that moved to another machine",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (providerId: string, opts: AccountOptions) => {
        const result = await createCliBbSdk(
          getUrl(),
        ).providers.experimental_accountProfiles.create({
          ...(opts.name === undefined ? {} : { displayName: opts.name }),
          ...(opts.expectedHost === undefined
            ? {}
            : { expectedHostId: opts.expectedHost }),
          providerId,
          environmentId: opts.environment,
        });
        if (outputJson(opts, result)) return;
        console.log(
          `Created account profile ${result.profileId} on ${result.hostId}`,
        );
      }),
    );
  profile
    .command("revoke <providerId> <profileId>")
    .description(
      "Permanently deny a registered profile and confirm host revocation",
    )
    .requiredOption("--environment <id>", "Exact ready environment ID")
    .option("--expected-host <id>", "Original host ID for an exact retry")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(
        async (providerId: string, value: string, opts: AccountOptions) => {
          const profileId = providerAccountProfileIdSchema.parse(value);
          const sdk = createCliBbSdk(getUrl());
          const expectedHostId =
            opts.expectedHost ??
            (
              await sdk.providers.experimental_accountProfiles.list({
                providerId,
                environmentId: opts.environment,
              })
            ).hostId;
          const result =
            await sdk.providers.experimental_accountProfiles.revoke({
              providerId,
              environmentId: opts.environment,
              profileId,
              expectedHostId,
            });
          if (outputJson(opts, result)) return;
          console.log(
            `Revoked account profile ${result.profileId} on ${result.hostId}`,
          );
        },
      ),
    );
  profile
    .command("logout <providerId> <profileId>")
    .description(
      "Log out one exact native profile through the durable auth keeper; never substitutes revoke",
    )
    .requiredOption("--environment <id>", "Exact environment ID")
    .requiredOption("--expected-host <id>", "Original machine ID")
    .requiredOption(
      "--client-request <id>",
      "Stable ID for replay of this owner action",
    )
    .option("--json", "Print machine-readable JSON errors")
    .action(
      action(
        async (
          providerId: string,
          value: string,
          opts: {
            environment: string;
            expectedHost: string;
            clientRequest: string;
            json?: boolean;
          },
        ) => {
          const result = await createCliBbSdk(
            getUrl(),
          ).providers.experimental_accountProfiles.logout({
            providerId,
            environmentId: opts.environment,
            expectedHostId: opts.expectedHost,
            profileId: providerAccountProfileIdSchema.parse(value),
            clientRequestId: opts.clientRequest,
          });
          printSignIn(result, opts);
        },
      ),
    );
  const signIn = profile
    .command("sign-in")
    .description(
      "Explicit owner-only Codex profile sign-in; start awaits the security gate",
    );
  signIn
    .command("start <profileId>")
    .description(
      "Start one Codex sign-in with a stable owner request ID; no automatic retry",
    )
    .requiredOption("--environment <id>", "Original ready environment ID")
    .requiredOption("--expected-host <id>", "Exact host ID")
    .requiredOption(
      "--client-request <id>",
      "Stable ID for replay of this owner action",
    )
    .option("--json", "Print the transient owner response")
    .action(
      action(
        async (
          value: string,
          opts: {
            environment: string;
            expectedHost: string;
            clientRequest: string;
            json?: boolean;
          },
        ) => {
          const result = await createCliBbSdk(
            getUrl(),
          ).providers.experimental_accountProfiles.signIn.start({
            environmentId: opts.environment,
            expectedHostId: opts.expectedHost,
            profileId: providerAccountProfileIdSchema.parse(value),
            clientRequestId: opts.clientRequest,
          });
          printSignIn(result, opts);
        },
      ),
    );
  for (const operation of ["continue", "status", "cancel", "capture"] as const)
    signIn
      .command(operation + " <runId>")
      .description(
        operation === "capture"
          ? "Explicitly confirm a completed sign-in as an immutable binding"
          : operation === "cancel"
            ? "Cancel the exact original sign-in without starting another"
            : "Observe the exact existing sign-in without restarting or capturing",
      )
      .option("--json", "Print the transient owner response")
      .action(
        action(async (runId: string, opts: { json?: boolean }) => {
          const result = await createCliBbSdk(
            getUrl(),
          ).providers.experimental_accountProfiles.signIn[operation]({ runId });
          if ("binding" in result) {
            if (!outputJson(opts, result))
              console.log(
                `Account binding confirmed: ${result.binding.bindingId}`,
              );
          } else printSignIn(result, opts);
        }),
      );
}

function printSignIn(
  result: ProviderProfileSignInResponse,
  opts: { json?: boolean },
): void {
  const failed =
    result.state === "failed" ||
    result.state === "expired" ||
    result.state === "uncertain";
  const operation = result.operation === "logout" ? "logout" : "sign-in";
  reportCommandResult(opts, result, {
    text: () => {
      console.log(`Profile ${operation} ${result.runId}: ${result.state}`);
      if (result.prompt !== undefined) {
        console.log(result.prompt.verificationUrl);
        if (result.prompt.kind === "device-code")
          console.log(result.prompt.userCode);
      }
    },
    failure: failed
      ? {
          message: `Profile ${operation} ${result.runId}: ${result.state}`,
          code: "provider_profile_signin_" + result.state,
          hint: "Inspect the exact run before an explicit owner recovery action.",
        }
      : null,
  });
}
