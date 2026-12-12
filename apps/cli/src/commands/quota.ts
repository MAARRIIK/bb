import { Command } from "commander";
import {
  quotaReadSchema,
  quotaResetManualSchema,
  quotaResetPolicyInputSchema,
} from "@bb/server-contract";
import { action } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { printJsonResult } from "../command-result.js";
export function registerQuotaCommands(program: Command, getUrl: () => string) {
  const quota = program
    .command("quota")
    .description(
      "Exact source-account usage, gated native reset and durable ledger",
    );
  const api = () => createCliBbSdk(getUrl()).experimental_quota;
  const reset = quota
    .command("reset")
    .description(
      "Exact active bound Codex reset; explicit credit spend and per-account opt-in",
    );
  reset
    .command("targets")
    .action(action(async () => printJsonResult(await api().resetTargets())));
  reset
    .command("status")
    .requiredOption("--thread <id>")
    .requiredOption("--account <ref>")
    .action(
      action(async (o: { thread: string; account: string }) =>
        printJsonResult(
          await api().resetState({ threadId: o.thread, accountRef: o.account }),
        ),
      ),
    );
  reset
    .command("consume")
    .requiredOption("--thread <id>")
    .requiredOption("--account <ref>")
    .requiredOption(
      "--request <uuid>",
      "Stable client request id; reuse after timeout",
    )
    .option("--confirm", "Confirm one eligible credit spend", false)
    .action(
      action(
        async (o: {
          thread: string;
          account: string;
          request: string;
          confirm: boolean;
        }) =>
          printJsonResult(
            await api().resetManual(
              quotaResetManualSchema.parse({
                target: { threadId: o.thread, accountRef: o.account },
                clientRequestId: o.request,
                confirmed: o.confirm,
              }),
            ),
          ),
      ),
    );
  reset
    .command("reconcile <key>")
    .requiredOption("--thread <id>")
    .requiredOption("--account <ref>")
    .action(
      action(async (key: string, o: { thread: string; account: string }) =>
        printJsonResult(
          await api().resetReconcile({
            target: { threadId: o.thread, accountRef: o.account },
            idempotencyKey: key,
          }),
        ),
      ),
    );
  reset
    .command("auto <state>")
    .requiredOption("--thread <id>")
    .requiredOption("--account <ref>")
    .requiredOption("--revision <number>")
    .action(
      action(
        async (
          state: string,
          o: { thread: string; account: string; revision: string },
        ) => {
          if (state !== "on" && state !== "off")
            throw new Error("Use on or off");
          printJsonResult(
            await api().resetPolicy(
              quotaResetPolicyInputSchema.parse({
                target: { threadId: o.thread, accountRef: o.account },
                expectedRevision: Number(o.revision),
                enabled: state === "on",
              }),
            ),
          );
        },
      ),
    );
  quota
    .command("sources")
    .description("List quota sources and optionally load usage")
    .option("--live", "Read usage with the Provider Usage two-minute cache")
    .option(
      "--cached-observations",
      "Read stored source observations without requesting fresh usage",
    )
    .action(
      action(async (options: { cachedObservations?: boolean; live?: boolean }) => {
        if (options.live && options.cachedObservations)
          throw new Error("Choose either --live or --cached-observations");
        return printJsonResult(
          await api().inventory(
            options.live ? { live: true } : options.cachedObservations ? { cachedObservations: true } : {},
          ),
        );
      }),
    );
  quota
    .command("read")
    .requiredOption("--target <json>", "Exact target object from quota sources")
    .option("--refresh", "Explicit exact-account quota refresh", false)
    .action(
      action(async (o: { target: string; refresh: boolean }) =>
        printJsonResult(
          await api().read(
            quotaReadSchema.parse({
              target: JSON.parse(o.target),
              refresh: o.refresh,
            }),
          ),
        ),
      ),
    );
  quota
    .command("ledger <accountRef>")
    .option("--limit <count>", "1–100 most recent operations", "50")
    .action(
      action(async (accountRef: string, o: { limit: string }) =>
        printJsonResult(
          await api().ledger({ accountRef, limit: Number(o.limit) }),
        ),
      ),
    );
}
