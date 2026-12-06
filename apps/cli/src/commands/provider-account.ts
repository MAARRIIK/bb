import { providerAccountProfileIdSchema } from "@bb/domain";
import type { Command } from "commander";
import { action } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { outputJson } from "../command-result.js";
import { columnWidths, printBorderlessTable } from "../table.js";

interface AccountOptions {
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
  const profile = account
    .command("profile")
    .description("Manage isolated registered account profiles");
  profile
    .command("list <providerId>")
    .description("List profile IDs and states on the environment's host")
    .requiredOption("--environment <id>", "Exact ready environment ID")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (providerId: string, opts: AccountOptions) => {
        const result = await createCliBbSdk(
          getUrl(),
        ).providers.experimental_accountProfiles.list({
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
    .description(
      "Create an empty isolated profile without authentication or capture",
    )
    .requiredOption("--environment <id>", "Exact ready environment ID")
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (providerId: string, opts: AccountOptions) => {
        const result = await createCliBbSdk(
          getUrl(),
        ).providers.experimental_accountProfiles.create({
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
}
