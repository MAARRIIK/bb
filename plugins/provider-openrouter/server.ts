import { defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { registerOpenRouter } from "./src/connection.js";

export default function plugin(bb: BbPluginApi) {
  bb.cli.register(
    defineCli({
      name: "openrouter",
      summary: "Configure the OpenRouter API provider",
      commands: registerOpenRouter(bb),
    }),
  );
  const provider = bb.providers.register({
    id: "openrouter",
    displayName: "OpenRouter",
    icon: "./icons/openrouter.svg",
    strings: {
      signInHint:
        "Save an API key in Settings → Plugins → OpenRouter on the execution machine.",
      expiredHint: "Update the API key in Settings → Plugins → OpenRouter.",
      installUrl: "https://pi.dev",
    },
    maintenance: { health: true, usage: false, installation: true },
    env: {
      passthrough: ["BB_PI_BRIDGE_COMMAND", "BB_PI_BRIDGE_ARGS"],
      experimental_private: ["OPENROUTER_API_KEY"],
    },
    capabilities: {
      supportsServiceTier: false,
      supportsNativeUserQuestion: false,
      fork: "checkpoint",
      supportsManualCompaction: true,
      supportsThreadArchive: false,
      supportsThreadRename: false,
      permissionModes: ["full"],
      reasoningLevels: ["none", "low", "medium", "high", "xhigh", "max"],
    },
    composerActions: [],
  });
  bb.onDispose(() => provider.dispose());
}
