import { instructionsReviewInputSchema } from "./review-schema.js";
import { instructionsReviewContract } from "./review-contract.js";
import {
  PluginCliError,
  cliCommand,
  defineCli,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";

export const MAX_CUSTOM_INSTRUCTIONS_LENGTH = 32_768;
const STORAGE_KEY = "customInstructions";
const customInstructionsSchema = z
  .string()
  .max(
    MAX_CUSTOM_INSTRUCTIONS_LENGTH,
    `Custom instructions must be at most ${MAX_CUSTOM_INSTRUCTIONS_LENGTH} characters`,
  );

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    instructions: {
      type: "string",
      label: "Custom instructions",
      description:
        "Give agents extra instructions and context for tasks on this bb host.",
      experimental_multiline: true,
      experimental_schema: customInstructionsSchema,
      default: "",
    },
    remindOnUpdate: {
      type: "boolean",
      label: "Remind me about custom instructions after updates",
      description: "Show the instructions again after the IDE version changes.",
      default: false,
    },
  });

  let current = await settings.get();
  const legacy = await bb.storage.kv.get<string>(STORAGE_KEY);
  if (legacy !== undefined) {
    if (current.instructions.length === 0 && legacy.length > 0) {
      current = await settings.experimental_set({ instructions: legacy });
    }
    await bb.storage.kv.delete(STORAGE_KEY);
  }
  let customInstructions = current.instructions;
  let remindOnUpdate = current.remindOnUpdate;
  const readReview = async () => ({
    instructions: customInstructions,
    remindOnUpdate,
    reviewedVersion:
      (await bb.storage.kv.get<string>("reviewedVersion")) ?? null,
  });
  const acknowledge = async (input: {
    version: string;
    remindOnUpdate: boolean;
  }) => {
    input = instructionsReviewInputSchema.parse(input);
    const next = await settings.experimental_set({
      remindOnUpdate: input.remindOnUpdate,
    });
    remindOnUpdate = next.remindOnUpdate;
    await bb.storage.kv.set("reviewedVersion", input.version);
    return readReview();
  };
  bb.rpc.register(instructionsReviewContract, {
    "review.get": readReview,
    "review.acknowledge": acknowledge,
  });

  settings.onChange((next) => {
    customInstructions = next.instructions;
    remindOnUpdate = next.remindOnUpdate;
  });

  bb.agents.contributeInstructions(() =>
    customInstructions.trim().length > 0 ? customInstructions : null,
  );

  bb.cli.register(
    defineCli({
      name: "instructions",
      summary: "Read and update the custom instructions injected into agents",
      description:
        "The text is appended to the instructions bb already gives every agent on this host.",
      commands: {
        "review-status": cliCommand({
          summary: "Show the instructions review and update reminder state",
          options: { json: JSON_OPTION },
          async run() {
            return { exitCode: 0, stdout: JSON.stringify(await readReview()) };
          },
        }),
        review: cliCommand({
          summary: "Acknowledge the instructions for an IDE version",
          options: {
            version: {
              type: "string",
              required: true,
              description: "Reviewed IDE version",
            },
            remind: {
              type: "boolean",
              description: "Remind after IDE updates",
            },
            json: JSON_OPTION,
          },
          async run(input) {
            const result = await acknowledge({
              version: input.options.version,
              remindOnUpdate: input.options.remind === true,
            });
            return { exitCode: 0, stdout: JSON.stringify(result) };
          },
        }),
        get: cliCommand({
          summary: "Print the current custom instructions",
          options: { json: JSON_OPTION },
          run: (input) => ({
            exitCode: 0,
            stdout: input.options.json
              ? JSON.stringify({ instructions: customInstructions })
              : customInstructions,
          }),
        }),
        set: cliCommand({
          summary: "Replace the custom instructions",
          positionals: [
            {
              name: "text",
              description: `Replacement instructions, joined with single spaces; at most ${MAX_CUSTOM_INSTRUCTIONS_LENGTH} characters`,
              required: true,
              variadic: true,
            },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const parsed = customInstructionsSchema.safeParse(
              input.positionals.text.join(" "),
            );
            if (!parsed.success) {
              throw new PluginCliError(
                parsed.error.issues[0]?.message ?? "invalid instructions",
                { code: "invalid_instructions" },
              );
            }
            const next = await settings.experimental_set({
              instructions: parsed.data,
            });
            customInstructions = next.instructions;
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ instructions: customInstructions })
                : "Custom instructions updated",
            };
          },
        }),
        clear: cliCommand({
          summary: "Clear the custom instructions",
          options: { json: JSON_OPTION },
          async run(input) {
            const next = await settings.experimental_set({ instructions: "" });
            customInstructions = next.instructions;
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ instructions: "" })
                : "Custom instructions cleared",
            };
          },
        }),
      },
    }),
  );
}
