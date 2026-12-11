import { Command } from "commander";
import { readFile } from "node:fs/promises";
import {
  portablePreferencesSchema,
  portableRevisionsSchema,
} from "@bb/server-contract";
import { action } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { printJsonResult } from "../command-result.js";
export function registerIdeCommands(program: Command, getUrl: () => string) {
  const ide = program
    .command("ide")
    .description(
      "Explicit-context helper, scoped title/file search and safe diagnostics",
    );
  const area = () => createCliBbSdk(getUrl()).experimental_ideTools;
  ide
    .command("helper <question>")
    .description(
      "Prepare a reviewed ordinary-chat draft; no model call or settings change",
    )
    .option("--context-file <path>", "Explicit context UTF-8 file")
    .action(
      action(async (question: string, o: { contextFile?: string }) =>
        printJsonResult(
          await area().prepare({
            question,
            context: o.contextFile ? await readFile(o.contextFile, "utf8") : "",
          }),
        ),
      ),
    );
  ide
    .command("search <query>")
    .requiredOption("--project <id>", "Exact project")
    .requiredOption("--host <id>", "Exact host")
    .option("--environment <id>", "Exact environment for bounded file names")
    .option("--cursor <value>", "Exact previous query cursor")
    .option("--limit <count>", "Thread/file limit,1–50", "20")
    .action(
      action(
        async (
          query: string,
          o: {
            project: string;
            host: string;
            environment?: string;
            cursor?: string;
            limit: string;
          },
        ) =>
          printJsonResult(
            await area().search({
              projectId: o.project,
              hostId: o.host,
              environmentId: o.environment ?? null,
              query,
              cursor: o.cursor ?? null,
              limit: Number(o.limit),
            }),
          ),
      ),
    );
  ide
    .command("diagnostics <threadId>")
    .description(
      "Allowlisted persisted state only; no prompts, credentials, paths or raw errors",
    )
    .action(
      action(async (threadId: string) =>
        printJsonResult(await area().diagnostics({ threadId })),
      ),
    );
  const prefs = ide
    .command("preferences")
    .description(
      "Two portable boolean core UI preferences; never history or credentials",
    );
  prefs
    .command("export")
    .action(
      action(async () => printJsonResult(await area().preferencesExport())),
    );
  prefs
    .command("import <file>")
    .requiredOption(
      "--revisions <file>",
      "JSON revisions object from a fresh export",
    )
    .action(
      action(async (file: string, o: { revisions: string }) =>
        printJsonResult(
          await area().preferencesApply({
            document: portablePreferencesSchema.parse(
              JSON.parse(await readFile(file, "utf8")),
            ),
            expectedRevisions: portableRevisionsSchema.parse(
              JSON.parse(await readFile(o.revisions, "utf8")),
            ),
          }),
        ),
      ),
    );
  prefs
    .command("reset")
    .requiredOption(
      "--revisions <file>",
      "JSON revisions object; rejects concurrent changes",
    )
    .action(
      action(async (o: { revisions: string }) =>
        printJsonResult(
          await area().preferencesReset({
            expectedRevisions: portableRevisionsSchema.parse(
              JSON.parse(await readFile(o.revisions, "utf8")),
            ),
          }),
        ),
      ),
    );
}
