import type { SystemPersonalProfileStatus } from "@bb/server-contract";
import type { PluginService } from "../plugins/plugin-service.js";
import {
  loadBundledPersonalProfile,
  readPersonalProfileStatus,
} from "./bundled-personal-profile.js";

export async function personalProfileInstructionsStatus(args: {
  dataDir: string;
  pluginService: PluginService;
}): Promise<SystemPersonalProfileStatus> {
  const profile = loadBundledPersonalProfile();
  const settings = await args.pluginService.getSettings("custom-instructions");
  if (
    typeof settings?.values.instructions === "string" &&
    settings.values.instructions.length > 0
  ) {
    return { version: profile.version, instructionsReady: true };
  }
  const state = await readPersonalProfileStatus({
    dataDir: args.dataDir,
    profile,
  });
  const operation =
    state.versions[profile.version]?.operations[
      "plugin:custom-instructions:setting:instructions"
    ];
  return {
    version: profile.version,
    instructionsReady:
      operation?.status === "applied" || operation?.status === "preserved",
  };
}
