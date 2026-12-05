import { z } from "zod";
import {
  cliCommand,
  defineRpcContract,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";

export const OPENROUTER_API_PROVIDER = {
  id: "openrouter",
  name: "OpenRouter",
  provider: "openrouter",
  environmentVariable: "OPENROUTER_API_KEY",
  documentationUrl: "https://openrouter.ai/docs/api_reference/authentication",
  credentialStorage: "provider-secret",
} as const;

const statusSchema = z.object({ configured: z.boolean(), hostId: z.string() });

export const openRouterContract = defineRpcContract({
  "openrouter.status": {
    input: z.object({}).strict(),
    output: statusSchema,
  },
});

export function registerOpenRouter(bb: BbPluginApi) {
  const settings = bb.settings.define({
    openrouterApiKey: {
      type: "string",
      label: "OpenRouter API key",
      description:
        "Only passed to OpenRouter on the OpenRouter machine. Saving sends no API request.",
      secret: true,
      experimental_schema: z
        .string()
        .regex(/^sk-or-v1-[a-f0-9]{64}$/, "Use an OpenRouter API key"),
    },
    openrouterHostId: {
      type: "string",
      label: "OpenRouter machine ID",
      description:
        "Select the machine in the OpenRouter API connection section. An empty ID disables forwarding.",
      default: "",
    },
  });
  async function status() {
    const value = await settings.get();
    return {
      configured: Boolean(value.openrouterApiKey),
      hostId: value.openrouterHostId,
    };
  }
  bb.rpc.register(openRouterContract, { "openrouter.status": status });
  bb.providers.experimental_contributeEnv("openrouter", async ({ hostId }) => {
    const value = await settings.get();
    return value.openrouterApiKey && hostId === value.openrouterHostId
      ? [
          {
            name: "OPENROUTER_API_KEY",
            value: value.openrouterApiKey,
            reason: "OpenRouter API connection on this machine",
          },
        ]
      : [];
  });
  return {
    status: cliCommand({
      summary:
        "Show the OpenRouter connection machine and whether a key is saved",
      async run() {
        return { exitCode: 0, stdout: JSON.stringify(await status()) + "\n" };
      },
    }),
    connect: cliCommand({
      summary:
        "Save an OpenRouter key for OpenRouter on one machine; use --api-key-stdin",
      options: {
        machine: {
          type: "string",
          required: true,
          description: "Machine ID for the OpenRouter connection",
        },
        "api-key": {
          type: "string",
          required: true,
          stdin: true,
          description: "OpenRouter API key; read with --api-key-stdin",
        },
      },
      async run(input) {
        await bb.sdk.hosts.get({ hostId: input.options.machine });
        await settings.experimental_set({
          openrouterApiKey: input.options["api-key"],
          openrouterHostId: input.options.machine,
        });
        return { exitCode: 0, stdout: JSON.stringify(await status()) + "\n" };
      },
    }),
    disconnect: cliCommand({
      summary: "Remove the saved OpenRouter key and its machine binding",
      async run() {
        await settings.experimental_set({
          openrouterApiKey: null,
          openrouterHostId: null,
        });
        return { exitCode: 0, stdout: JSON.stringify(await status()) + "\n" };
      },
    }),
  };
}
