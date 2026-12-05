import {
  cliCommand,
  defineCli,
  PluginCliError,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import {
  auditCatalog,
  auditRequestSchema,
  MAX_PAIRS,
  type AuditRequest,
} from "./audit.js";
import { rpcContract } from "./contract.js";

export default function plugin(bb: BbPluginApi): void {
  async function audit(request: AuditRequest) {
    const { skills } = await bb.sdk.skills.list({
      projectId: request.projectId,
      environmentId: request.environmentId,
    });
    return auditCatalog(skills, request);
  }

  bb.rpc.register(
    rpcContract,
    { audit },
    {
      experimental_discoverable: true,
      experimental_description:
        "Read-only skill catalog audit with bounded pair coverage and advisory overlap candidates.",
    },
  );
  bb.cli.register(
    defineCli({
      name: "skill-portfolio",
      summary: "Read-only audit of the existing skill catalog",
      commands: {
        audit: cliCommand({
          summary:
            "Inventory skills and report possible name/description overlaps as JSON",
          positionals: [
            { name: "project", description: "BB project id", required: true },
          ],
          options: {
            environment: {
              type: "string",
              description: "BB environment id; defaults to project catalog",
            },
            "max-pairs": {
              type: "string",
              description: `Pair budget, 0 to ${MAX_PAIRS}; default 5000`,
            },
          },
          async run(input) {
            const budget = input.options["max-pairs"];
            const parsed = auditRequestSchema.safeParse({
              projectId: input.positionals.project,
              environmentId: input.options.environment ?? null,
              maxPairs:
                budget === undefined
                  ? 5000
                  : /^\d+$/.test(budget)
                    ? Number(budget)
                    : Number.NaN,
            });
            if (!parsed.success)
              throw new PluginCliError("Invalid audit scope or pair budget", {
                code: "invalid_audit_input",
              });
            const report = await audit(parsed.data);
            return { exitCode: 0, stdout: JSON.stringify(report) };
          },
        }),
      },
    }),
  );
}
