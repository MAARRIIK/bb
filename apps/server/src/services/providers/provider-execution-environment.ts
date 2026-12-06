import type { AppDeps } from "../../types.js";
import {
  mergeHostAndProviderEnvironment,
  resolveHostEnvironment,
} from "../hosts/host-environment.js";
import { resolvePluginProviderEnv } from "../plugins/plugin-agent-contributions.js";

export async function resolveProviderExecutionEnvironment(
  deps: Pick<AppDeps, "db" | "config">,
  args: {
    hostId: string;
    projectId: string | null;
    threadId: string | null;
    providerId: string;
  },
) {
  return mergeHostAndProviderEnvironment(
    await resolveHostEnvironment(deps, {
      hostId: args.hostId,
      projectId: args.projectId,
    }),
    await resolvePluginProviderEnv({
      providerId: args.providerId,
      context: {
        hostId: args.hostId,
        projectId: args.projectId,
        threadId: args.threadId,
      },
    }),
  );
}
