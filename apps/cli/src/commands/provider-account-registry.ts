import type { Command } from "commander";
import type { ProviderAccountRegistryResponse } from "@bb/server-contract";
import { providerAccountDisplayNameSchema } from "@bb/domain";
import { action } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { outputJson } from "../command-result.js";
import { columnWidths, printBorderlessTable } from "../table.js";

type RegistryOptions = {
  environment: string;
  expectedHost: string;
  json?: boolean;
};
type RegistryReadOptions = Omit<RegistryOptions, "environment"> & {
  environment?: string;
};

function printRegistry(
  result: ProviderAccountRegistryResponse,
  opts: RegistryReadOptions,
): void {
  if (outputJson(opts, result)) return;
  console.log(
    `Account binding: ${result.capabilities.accountBinding}; isolated profiles: ${result.capabilities.isolatedProfiles}`,
  );
  console.log(
    `Host: ${result.policy.host.platform ?? "unknown"}; connected: ${result.policy.host.connected}; compatible: ${result.policy.host.compatible}; required protocol: ${result.policy.requiredHostDaemonProtocolVersion}`,
  );
  console.log(
    result.policy.signIn.publicStartEnabled
      ? "Sign-in start available"
      : `Sign-in start unavailable: ${result.policy.signIn.startBlocker}`,
  );
  console.log(
    `Native logout: ${result.policy.logout.supported ? "supported" : "unsupported"}; profile usage: unavailable (machine/provider usage only)`,
  );
  const rows = result.entries.map((entry) => [
    entry.accountRef,
    entry.displayName ?? "",
    entry.revokedAt !== null
      ? "revoked"
      : entry.removedAt !== null
        ? "removed"
        : entry.requiresSignIn
          ? "requires-sign-in"
          : "registered",
    entry.isDefault ? "yes" : "",
  ]);
  if (rows.length === 0) {
    console.log("No captured accounts");
    return;
  }
  printBorderlessTable(
    {
      head: ["Account ref", "Name", "State", "Default"],
      colWidths: columnWidths(rows, [11, 4, 5, 7]),
    },
    rows,
  );
}

export function registerProviderAccountRegistryCommands(
  account: Command,
  getUrl: () => string,
): void {
  const registry = account
    .command("registry")
    .description(
      "Owner-only metadata for captured account refs; does not modify native credentials",
    );
  const scope = (command: Command, readOnly = false) =>
    (readOnly
      ? command.option(
          "--environment <id>",
          "Exact environment ID, optional for host-only reads",
        )
      : command.requiredOption("--environment <id>", "Exact environment ID")
    )
      .requiredOption("--expected-host <id>", "Original machine ID")
      .option("--json", "Print machine-readable JSON output");
  scope(
    registry
      .command("list <providerId>")
      .description(
        "Read account metadata, adapter capabilities and server auth gates, including removed accounts",
      ),
    true,
  ).action(
    action(async (providerId: string, opts: RegistryReadOptions) => {
      printRegistry(
        await createCliBbSdk(
          getUrl(),
        ).providers.experimental_accountRegistry.list({
          providerId,
          environmentId: opts.environment,
          expectedHostId: opts.expectedHost,
        }),
        opts,
      );
    }),
  );
  scope(
    registry
      .command("rename <providerId> <accountRef> [name]")
      .description("Rename a captured account; omit name to clear its label"),
  ).action(
    action(
      async (
        providerId: string,
        accountRef: string,
        name: string | undefined,
        opts: RegistryOptions,
      ) => {
        printRegistry(
          await createCliBbSdk(
            getUrl(),
          ).providers.experimental_accountRegistry.rename({
            providerId,
            environmentId: opts.environment,
            expectedHostId: opts.expectedHost,
            accountRef,
            displayName:
              name === undefined
                ? null
                : providerAccountDisplayNameSchema.parse(name),
          }),
          opts,
        );
      },
    ),
  );
  for (const operation of ["remove", "restore"] as const)
    scope(
      registry
        .command(operation + " <providerId> <accountRef>")
        .description(
          operation === "remove"
            ? "Hide from new selections; keep native credentials and accepted snapshots"
            : "Restore a removed account; cannot undo revocation",
        ),
    ).action(
      action(
        async (
          providerId: string,
          accountRef: string,
          opts: RegistryOptions,
        ) => {
          printRegistry(
            await createCliBbSdk(
              getUrl(),
            ).providers.experimental_accountRegistry[operation]({
              providerId,
              environmentId: opts.environment,
              expectedHostId: opts.expectedHost,
              accountRef,
            }),
            opts,
          );
        },
      ),
    );
  scope(
    registry
      .command("default <providerId> <accountRef>")
      .description(
        "Choose an account for future root threads; use 'none' to explicitly clear",
      ),
  ).action(
    action(
      async (providerId: string, accountRef: string, opts: RegistryOptions) => {
        printRegistry(
          await createCliBbSdk(
            getUrl(),
          ).providers.experimental_accountRegistry.setDefault({
            providerId,
            environmentId: opts.environment,
            expectedHostId: opts.expectedHost,
            accountRef: accountRef === "none" ? null : accountRef,
          }),
          opts,
        );
      },
    ),
  );
}
