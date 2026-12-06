import { registerCodexAiService } from "./src/ai-service.js";
import { registerAsyncQuestions } from "./src/async-questions.js";
import { registerUsageSource } from "./src/usage-source.js";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { codexExtensionKinds } from "./src/extension-kinds.js";
import { CODEX_NATIVE_ROOTS_DECLARATION } from "./src/native-roots.js";
import {
  DEFAULT_MAX_CONCURRENT_SUBAGENTS,
  maxConcurrentSubagentsSchema,
} from "./src/subagent-limits.js";

export default function plugin(bb: BbPluginApi) {
  registerUsageSource(bb);
  registerCodexAiService(bb);
  registerAsyncQuestions(bb);

  bb.settings.define({
    memoryEnabled: {
      type: "boolean",
      label: "Codex memory",
      description:
        "Allow Codex to recall existing memories and generate new memories from bb threads.",
      default: true,
    },
    subagentsDisabled: {
      type: "boolean",
      label: "Disable provider subagents",
      description:
        "Prevent Codex from starting native subagents so agents use bb for delegation.",
      default: false,
    },
    maxConcurrentSubagents: {
      type: "number",
      label: "Maximum concurrent subagents",
      description:
        "Maximum native Codex subagents per session, excluding the primary agent. Applies on the next turn; disabling provider subagents takes precedence.",
      experimental_schema: maxConcurrentSubagentsSchema,
      default: DEFAULT_MAX_CONCURRENT_SUBAGENTS,
    },
  });

  bb.providers.register({
    id: "codex",
    displayName: "Codex",
    experimental_bridgeOptions: {
      managedNativeSubagentsPolicy: "disabled-v1",
    },
    icon: "./icons/codex.svg",
    strings: {
      signInHint: "Run `codex` on the machine to sign in.",
      expiredHint: "Your Codex session expired. Run `codex`, then reload.",
      installUrl: "https://developers.openai.com/codex/cli",
      brandPrefix: "GPT-",
    },
    models: { scope: "host" },
    ...CODEX_NATIVE_ROOTS_DECLARATION,
    maintenance: {
      health: true,
      usage: true,
      installation: true,
      experimental_currentAccount: true,
      experimental_accountProfiles: true,
    },
    capabilities: {
      supportsServiceTier: true,
      supportsNativeUserQuestion: false,
      fork: "checkpoint",
      supportsManualCompaction: true,
      supportsThreadArchive: true,
      supportsThreadRename: true,
      permissionModes: ["accept-edits", "auto", "full"],
      reasoningLevels: [
        "none",
        "low",
        "medium",
        "high",
        "xhigh",
        "max",
        "ultra",
      ],
    },
    reasoningLevels: [
      { id: "none", label: "None" },
      { id: "low", label: "Low" },
      { id: "medium", label: "Medium" },
      { id: "high", label: "High" },
      { id: "xhigh", label: "Extra High" },
      { id: "max", label: "Max" },
      {
        id: "ultra",
        label: "Ultra",
        description: "Max effort plus automatic task delegation.",
      },
    ],
    serviceTiers: [
      { id: "default", label: "Default" },
      { id: "fast", label: "Fast" },
      {
        id: "ultrafast",
        label: "Ultrafast",
        experimental_icon: "provider-codex/ultrafast",
      },
    ],
    composerActions: ["plan", "goal"],
    internal_DO_NOT_USE_guidedSignIn: true,
    deriveProviderOptions(context) {
      return {
        memoryEnabled: context.settings.memoryEnabled !== false,
        providerSubagentsEnabled: context.settings.subagentsDisabled !== true,
        maxConcurrentSubagents:
          context.settings.maxConcurrentSubagents ??
          DEFAULT_MAX_CONCURRENT_SUBAGENTS,
      };
    },
    extensionKinds: codexExtensionKinds,
  });
}
