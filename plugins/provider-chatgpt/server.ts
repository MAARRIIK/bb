import {
  cliCommand,
  defineCli,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { hostContract, rpcContract } from "./src/contracts.js";

export default function plugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const provider = bb.providers.register({
    id: "chatgpt",
    displayName: "ChatGPT",
    icon: "./icons/chatgpt.svg",
    strings: {
      signInHint:
        "Войдите через Настройки → Плагины → ChatGPT на машине выполнения.",
      expiredHint: "Подключите ChatGPT заново в настройках плагина.",
      installUrl: "https://chatgpt.com/",
    },
    maintenance: { health: true, usage: false, installation: false },
    capabilities: {
      supportsServiceTier: false,
      supportsNativeUserQuestion: false,
      fork: "none",
      supportsManualCompaction: false,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      permissionModes: ["accept-edits", "full"],
      reasoningLevels: ["medium"],
    },
    composerActions: [],
  });
  bb.onDispose(() => provider.dispose());
  bb.rpc.register(rpcContract, {
    connection: async ({ hostId, action }, ctx) => {
      if (ctx.experimental_caller?.kind !== "client")
        throw new experimental_PluginRpcRefusal({
          code: "forbidden",
          message: "Open the ChatGPT plugin settings to manage the connection.",
        });
      return host.call(
        "connection",
        { action },
        { hostId, timeoutMs: 55000, signal: ctx.experimental_signal },
      );
    },
  });
  bb.cli.register(
    defineCli({
      name: "chatgpt",
      summary: "Inspect ChatGPT on an execution machine",
      commands: {
        status: cliCommand({
          summary: "Check whether ChatGPT is connected",
          options: {
            machine: {
              type: "string",
              required: true,
              description: "Execution machine ID",
            },
          },
          async run({ options }) {
            const { phase, connected, email } = await host.call(
              "connection",
              { action: "status" },
              { hostId: options.machine, timeoutMs: 35000 },
            );
            return {
              exitCode: 0,
              stdout: JSON.stringify({ phase, connected, email }) + "\n",
            };
          },
        }),
      },
    }),
  );
}
