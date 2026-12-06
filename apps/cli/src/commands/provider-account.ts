import type { Command } from "commander";
import { action } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { outputJson } from "../command-result.js";
import { columnWidths, printBorderlessTable } from "../table.js";

interface AccountOptions {
  environment: string;
  json?: boolean;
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
          binding.profileKind,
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
    .description("Confirm and capture the current account in this environment")
    .requiredOption(
      "--environment <id>",
      "Exact ready environment ID on a connected updated machine",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      action(async (providerId: string, opts: AccountOptions) => {
        const result = await createCliBbSdk(
          getUrl(),
        ).providers.captureCurrentAccount({
          providerId,
          environmentId: opts.environment,
        });
        if (outputJson(opts, result)) return;
        console.log(
          `Account binding ${result.created ? "captured" : "confirmed"}: ${result.binding.bindingId}`,
        );
      }),
    );
}
