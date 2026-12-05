import {
  cliCommand,
  defineRpcContract,
  type BbPluginApi,
  type PluginCliSpec,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { customAcpAgentSchema, type CustomAcpAgentSettings } from "./agents.js";

export const openCodeConnectionContract = defineRpcContract({
  "opencode.setup": {
    input: z.object({}).strict(),
    output: z.object({ nativeLaunch: z.boolean() }),
  },
  "opencode.login": {
    input: z.object({ hostId: z.string().min(1) }).strict(),
    output: z.object({ terminalId: z.string() }),
  },
});

export function registerOpenCodeConnection(
  bb: BbPluginApi,
  customAgents: CustomAcpAgentSettings,
): PluginCliSpec["commands"] {
  async function setup() {
    const value = (await customAgents.read()).trim();
    const agents = z
      .array(customAcpAgentSchema)
      .parse(value ? JSON.parse(value) : []);
    const agent = agents.find((entry) => entry.id === "opencode");
    return {
      nativeLaunch:
        agent === undefined ||
        (agent.command === "opencode" &&
          JSON.stringify(agent.args) === '["acp"]' &&
          Object.keys(agent.env).length === 0 &&
          agent.cwd === undefined),
    };
  }
  const pending = new Map<string, Promise<{ terminalId: string }>>();
  async function open(hostId: string) {
    if (!(await setup()).nativeLaunch)
      throw new Error(
        "Sign in using the custom OpenCode command and environment.",
      );
    const host = await bb.sdk.hosts.get({ hostId });
    if (host.status !== "connected")
      throw new Error("The sign-in machine must be connected.");
    const title = "BB sign-in: OpenCode";
    const { sessions } = await bb.sdk.terminals.list({
      scope: { kind: "host_path", hostId },
    });
    if (!(await setup()).nativeLaunch)
      throw new Error(
        "OpenCode configuration changed. Review it before signing in.",
      );
    const existing = sessions.find(
      (session) => session.title === title && session.status === "running",
    );
    if (existing) return { terminalId: existing.id };
    const terminal = await bb.sdk.terminals.create({
      cols: 100,
      rows: 28,
      scope: { kind: "host_path", hostId, cwd: null },
      title,
      start: { mode: "command", command: "opencode auth login" },
    });
    return { terminalId: terminal.id };
  }
  function login(hostId: string) {
    const current = pending.get(hostId);
    if (current) return current;
    const next = open(hostId);
    pending.set(hostId, next);
    void next.then(
      () => pending.delete(hostId),
      () => pending.delete(hostId),
    );
    return next;
  }
  bb.rpc.register(openCodeConnectionContract, {
    "opencode.setup": setup,
    "opencode.login": ({ hostId }) => login(hostId),
  });
  return {
    "opencode status": cliCommand({
      summary: "Show whether OpenCode uses its native launch configuration",
      async run() {
        return { exitCode: 0, stdout: JSON.stringify(await setup()) + "\n" };
      },
    }),
    "opencode login": cliCommand({
      summary:
        "Open the native OpenCode sign-in terminal on a connected machine",
      options: {
        machine: {
          type: "string",
          required: true,
          description: "Connected machine ID",
        },
      },
      async run(input) {
        return {
          exitCode: 0,
          stdout: JSON.stringify(await login(input.options.machine)) + "\n",
        };
      },
    }),
  };
}
