import { readFile } from "node:fs/promises";
import { Command } from "commander";
import { saveAgentTeamRequestSchema } from "@bb/server-contract";
import { action } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { printJsonResult } from "../command-result.js";

function revision(value: string): number | null {
  if (value === "none") return null;
  if (!/^[1-9][0-9]*$/u.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Error("Revision must be a positive safe integer or none.");
  return Number(value);
}

export function registerProjectTeamCommands(
  project: Command,
  getUrl: () => string,
): void {
  const team = project
    .command("team")
    .description("Manage project team definitions and attachment");
  team
    .command("activity <threadId>")
    .description("Read paged team task, attempt and native execution facts")
    .option("--request <id>", "Select an accepted request of this origin")
    .option("--cursor <cursor>", "Continue the returned activity page")
    .option("--limit <count>", "Page size (1-100)", "50")
    .action(action(async (threadId: string, options: { request?: string; cursor?: string; limit: string }) => {
      if (!/^[1-9][0-9]*$/u.test(options.limit) || Number(options.limit) > 100) throw new Error("Limit must be 1-100.");
      printJsonResult(await createCliBbSdk(getUrl()).experimental_agentTeams.activity({
        threadId, requestId: options.request, cursor: options.cursor, limit: Number(options.limit),
      }));
    }));
  team
    .command("destination <threadId>")
    .description("Read a conversation's effective team or provider destination")
    .action(
      action(async (threadId: string) => {
        printJsonResult(
          await createCliBbSdk(getUrl()).experimental_agentTeams.destination({
            threadId,
          }),
        );
      }),
    );
  team
    .command("list <projectId>")
    .description("Read team definitions and current binding")
    .option("--controller-route", "Include the supported attached controller graph ID and revision")
    .option("--summaries", "Include task counts for the latest visible request per team")
    .action(
      action(async (projectId: string, options: { summaries?: boolean; controllerRoute?: boolean }) => {
        printJsonResult(
          await createCliBbSdk(getUrl()).experimental_agentTeams.list({
            projectId,
            ...(options.controllerRoute ? {controllerRoute:true} : {}),
            ...(options.summaries ? { summaries: true } : {}),
          }),
        );
      }),
    );
  team
    .command("archive <projectId> <teamId>")
    .description("Archive an unused team without deleting accepted request history")
    .requiredOption("--team-revision <revision>", "Current team revision")
    .action(action(async (projectId: string, teamId: string, options: { teamRevision: string }) => {
      const expectedRevision = revision(options.teamRevision);
      if (expectedRevision === null) throw new Error("Team revision must be a positive safe integer.");
      printJsonResult(await createCliBbSdk(getUrl()).experimental_agentTeams.archive({ projectId, teamId, expectedRevision }));
    }));
  team
    .command("show <projectId> <teamId>")
    .description("Read a team definition")
    .action(
      action(async (projectId: string, teamId: string) => {
        printJsonResult(
          await createCliBbSdk(getUrl()).experimental_agentTeams.get({
            projectId,
            teamId,
          }),
        );
      }),
    );
  team
    .command("save <projectId>")
    .description(
      "Create or revise a team from a JSON request on this CLI machine",
    )
    .requiredOption(
      "--client-file <path>",
      "JSON with definition, expectedRevision (null for create) and optional assignment",
    )
    .action(
      action(async (projectId: string, opts: { clientFile: string }) => {
        const request = saveAgentTeamRequestSchema.parse(
          JSON.parse(await readFile(opts.clientFile, "utf8")),
        );
        printJsonResult(
          await createCliBbSdk(getUrl()).experimental_agentTeams.save({
            projectId,
            ...request,
          }),
        );
      }),
    );
  team
    .command("attach <projectId> <teamId>")
    .description("Attach an exact team revision for future chat submissions")
    .requiredOption(
      "--team-revision <revision>",
      "Selected team definition revision",
    )
    .requiredOption(
      "--binding-revision <revision-or-none>",
      "Current binding revision, or none if no binding exists",
    )
    .action(
      action(
        async (
          projectId: string,
          teamId: string,
          opts: { teamRevision: string; bindingRevision: string },
        ) => {
          const teamRevision = revision(opts.teamRevision);
          if (teamRevision === null)
            throw new Error("Team revision must be a positive safe integer.");
          printJsonResult(
            await createCliBbSdk(getUrl()).experimental_agentTeams.bind({
              projectId,
              teamId,
              expectedRevision: revision(opts.bindingRevision),
              expectedTeamRevision: teamRevision,
            }),
          );
        },
      ),
    );
  team
    .command("detach <projectId>")
    .description("Detach the team for future chat submissions")
    .requiredOption(
      "--binding-revision <revision-or-none>",
      "Current binding revision, or none if no binding exists",
    )
    .action(
      action(async (projectId: string, opts: { bindingRevision: string }) => {
        printJsonResult(
          await createCliBbSdk(getUrl()).experimental_agentTeams.bind({
            projectId,
            teamId: null,
            expectedRevision: revision(opts.bindingRevision),
            expectedTeamRevision: null,
          }),
        );
      }),
    );
  for (const command of team.commands)
    command.option("--json", "Print JSON output and structured errors");
}
