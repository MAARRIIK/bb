import { Command } from "commander";
import { z } from "zod";
import { webProviderIdSchema } from "@bb/domain";
import { action } from "../action.js";
import { createCliBbSdk } from "../client.js";
import { printJsonResult, reportCommandResult } from "../command-result.js";
export function registerWebCommands(program: Command, getUrl: () => string) {
  const web = program
    .command("web")
    .description("Private WEB profiles and manual native sign-in");
  const area = () => createCliBbSdk(getUrl()).experimental_webConnections;
  web
    .command("catalog")
    .description("Read actual WEB adapter availability")
    .action(action(async () => printJsonResult(await area().catalog())));
  web
    .command("list")
    .requiredOption("--host <id>", "Exact profile host")
    .description("Read WEB profiles without cookies")
    .action(
      action(async (options: { host: string }) =>
        printJsonResult(await area().list({ hostId: options.host })),
      ),
    );
  web
    .command("create")
    .requiredOption("--host <id>", "Exact profile host")
    .requiredOption("--provider <id>", "WEB provider ID")
    .requiredOption("--name <label>", "Account profile label")
    .description("Create a signed-out private profile")
    .action(
      action(
        async (options: { host: string; provider: string; name: string }) =>
          reportCommandResult(
            { json: true },
            await area().create({
              hostId: options.host,
              providerId: webProviderIdSchema.parse(options.provider),
              label: options.name,
            }),
            { text: [], failure: null },
          ),
      ),
    );
  for (const operation of [
    "login",
    "finish",
    "cancel",
    "status",
    "logout",
  ] as const) {
    web
      .command(operation + " <profileId>")
      .description(
        operation === "logout"
          ? "Close this profile's windows/tabs and clear its local cookies; no other profile is cleared"
          : "Explicit WEB profile " + operation,
      )
      .requiredOption("--revision <number>", "Observed profile revision")
      .option("--host <id>", "Host for starting manual sign-in")
      .option("--desktop <id>", "Exact native window ID")
      .option("--generation <id>", "Exact native window generation")
      .action(
        action(
          async (
            profileId: string,
            options: {
              revision: string;
              host?: string;
              desktop?: string;
              generation?: string;
            },
          ) => {
            if (!/^[1-9][0-9]*$/u.test(options.revision))
              throw new Error("Revision must be a positive safe integer");
            const revision = Number(options.revision);
            if (!Number.isSafeInteger(revision))
              throw new Error("Revision must be a positive safe integer");
            const provided = [
              options.host,
              options.desktop,
              options.generation,
            ].filter((x) => x !== undefined).length;
            if (
              (provided !== 0 && provided !== 3) ||
              (operation === "login" && provided !== 3)
            )
              throw new Error(
                "Pass --host, --desktop and --generation together for manual login",
              );
            const target =
              provided === 3
                ? {
                    hostId: z.string().min(1).parse(options.host),
                    instanceId: z.string().min(1).parse(options.desktop),
                    generation: z.string().min(1).parse(options.generation),
                  }
                : null;
            const profile = await area().action({
              profileId: z.uuid().parse(profileId),
              expectedRevision: revision,
              operation,
              target,
            });
            const incomplete =
              (operation === "logout" && profile.state !== "signed-out") ||
              (operation === "login" && profile.state !== "manual-login") ||
              (operation === "finish" && profile.state !== "unverified") ||
              (operation === "cancel" && profile.state !== "cancelled");
            reportCommandResult({ json: true }, profile, {
              text: [],
              failure: incomplete
                ? {
                    message: "WEB operation did not reach its expected state",
                    code: "web_profile_incomplete",
                    hint: "Inspect the exact profile with bb web list; no authentication is implied.",
                  }
                : null,
            });
          },
        ),
      );
  }
}
