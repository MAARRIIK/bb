import { freeLlmApiSetup } from "./freellmapi-setup.js";
import { cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { listPiApiProviders } from "./api-providers.js";

export function registerPiCli(bb: BbPluginApi): void {
  bb.cli.register(
    defineCli({
      name: "pi",
      summary: "Configure Pi API connections",
      commands: {
        "freellmapi-setup": cliCommand({
          summary:
            "Explain optional FreeLLMAPI setup and print a reviewable assistant request",
          options: {
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
            language: { type: "string", description: "Language: en or ru" },
          },
          run(input) {
            const language = input.options.language ?? "en";
            if (language !== "en" && language !== "ru")
              throw new Error("Language must be en or ru");
            const guide = freeLlmApiSetup(language);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(guide, null, 2) + "\n"
                : [
                    guide.title,
                    guide.description,
                    guide.disclosure,
                    guide.review,
                    guide.prompt,
                  ].join("\n\n") + "\n",
            };
          },
        }),
        "api-providers": cliCommand({
          summary:
            "List API connection presets and their environment variable names",
          description:
            "Save keys with bb machine env set NAME, which reads the value from stdin. Add --project <id> for project scope. This list does not validate credentials.",
          options: {
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          run(input) {
            const result = listPiApiProviders();
            return {
              exitCode: 0,
              stdout: input.options.json
                ? `${JSON.stringify(result, null, 2)}\n`
                : `${result.providers.map((provider) => `${provider.name}\t${provider.provider}\t${provider.environmentVariable}`).join("\n")}\n`,
            };
          },
        }),
      },
    }),
  );
}
