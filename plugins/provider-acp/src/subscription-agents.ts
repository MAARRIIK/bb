import {
  cliCommand,
  defineRpcContract,
  type BbPluginApi,
  type PluginCliSpec,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { customAcpAgentSchema, type CustomAcpAgentSettings } from "./agents.js";

import {
  subscriptionAgentIdSchema,
  SUBSCRIPTION_AGENT_PROFILES as profiles,
} from "./subscription-profiles.js";

import {
  isolatedName,
  isolatedFamily,
  type IsolatedFamily,
  isolatedProject,
  isolatedAgent,
  isolatedLogin,
} from "./isolated-antigravity.js";
const profileViewSchema = z.object({
  id: subscriptionAgentIdSchema,
  name: z.string(),
  providerId: z.string(),
  signInCommand: z.string(),
  documentationUrl: z.string(),
  requiresInstallation: z.boolean(),
  configured: z.boolean(),
  matchesProfile: z.boolean(),
});

export const subscriptionRpcContract = defineRpcContract({
  isolatedAntigravityProject: {
    input: z
      .object({
        family: isolatedFamily.optional(),
        name: isolatedName,
        hostId: z.string().min(1),
        project: isolatedProject.nullable().optional(),
      })
      .strict(),
    output: z.object({ project: isolatedProject.nullable() }),
  },
  configureIsolatedAntigravity: {
    input: z
      .object({ family: isolatedFamily.optional(), name: isolatedName })
      .strict(),
    output: z.object({ providerId: z.string(), created: z.boolean() }),
  },
  signInIsolatedAntigravity: {
    input: z
      .object({
        family: isolatedFamily.optional(),
        name: isolatedName,
        hostId: z.string().min(1),
      })
      .strict(),
    output: z.object({ terminalId: z.string() }),
  },
  listSubscriptionAgents: {
    input: z.object({}).strict(),
    output: z.array(profileViewSchema),
  },
  configureSubscriptionAgent: {
    input: z.object({ id: subscriptionAgentIdSchema }).strict(),
    output: z.array(profileViewSchema),
  },
  startSubscriptionSignIn: {
    input: z
      .object({ id: subscriptionAgentIdSchema, hostId: z.string().min(1) })
      .strict(),
    output: z.object({ terminalId: z.string() }),
  },
});

export function registerSubscriptionAgents(deps: {
  bb: Pick<BbPluginApi, "rpc" | "sdk">;
  customAgents: CustomAcpAgentSettings;
}): PluginCliSpec["commands"] {
  const { bb } = deps;
  function entries(setting: string) {
    const value = setting.trim();
    return z
      .array(customAcpAgentSchema)
      .parse(value === "" ? [] : JSON.parse(value));
  }
  async function list() {
    const configured = entries(await deps.customAgents.read());
    return profiles.map((profile) => {
      const existing = configured.find((entry) => entry.id === profile.id);
      return {
        id: profile.id,
        name: profile.name,
        providerId: `acp-${profile.id}`,
        signInCommand: profile.signInCommand,
        documentationUrl: profile.documentationUrl,
        requiresInstallation: profile.requiresInstallation,
        configured: true,
        matchesProfile:
          existing === undefined ||
          (existing.command === profile.command &&
            JSON.stringify(existing.args) === JSON.stringify(profile.args) &&
            Object.keys(existing.env).length === 0 &&
            existing.cwd === undefined),
      };
    });
  }
  async function configure(id: z.infer<typeof subscriptionAgentIdSchema>) {
    const profile = profiles.find((entry) => entry.id === id);
    if (profile === undefined) throw new Error("Unknown subscription agent");
    await deps.customAgents.update((value) => {
      const current = entries(value);
      if (current.some((entry) => entry.id === id)) return value;
      return JSON.stringify(
        [
          ...current,
          {
            id,
            displayName: profile.name,
            command: profile.command,
            args: profile.args,
          },
        ],
        null,
        2,
      );
    });
    return list();
  }
  async function isolate(name: string, family?: IsolatedFamily) {
    const profile = isolatedAgent(name, undefined, undefined, family);
    let created = false;
    await deps.customAgents.update((value) => {
      const all = entries(value);
      const existing = all.find((agent) => agent.id === profile.id);
      created = !existing;
      if (existing) {
        isolatedLogin(existing, name, family);
        return value;
      }
      const raw = value.trim()
        ? z.array(z.unknown()).parse(JSON.parse(value))
        : [];
      return JSON.stringify([...raw, profile], null, 2);
    });
    return { providerId: "acp-" + profile.id, created };
  }
  async function projectAccess(
    name: string,
    hostId: string,
    project?: string | null,
    family?: IsolatedFamily,
  ) {
    if (!hostId) throw Error("Select the machine with --machine");
    if (project) {
      const host = await bb.sdk.hosts.get({ hostId });
      if (host.status !== "connected" || host.id !== hostId)
        throw Error("Machine unavailable");
    }
    const id = isolatedAgent(name, undefined, undefined, family).id;
    function inspect(value: string) {
      const all = entries(value);
      const index = all.findIndex((agent) => agent.id === id);
      const profile = all[index];
      if (!profile || all.filter((agent) => agent.id === id).length !== 1)
        throw Error("Expected one isolated profile");
      isolatedLogin(profile, name, family);
      if (
        profile.env.BB_AGY_PROJECT_HOST &&
        profile.env.BB_AGY_PROJECT_HOST !== hostId
      )
        throw Error("Detach the project on its original machine first.");
      return { index, project: profile.env.BB_AGY_READONLY_PROJECT ?? null };
    }
    if (project === undefined)
      return { project: inspect(await deps.customAgents.read()).project };
    await deps.customAgents.update((value) => {
      const { index } = inspect(value);
      const raw = z.array(z.unknown()).parse(JSON.parse(value));
      raw[index] = isolatedAgent(name, project, hostId, family);
      return JSON.stringify(raw, null, 2);
    });
    return { project };
  }
  async function openIsolated(
    name: string,
    hostId: string,
    family?: IsolatedFamily,
  ) {
    const expected = isolatedAgent(name, undefined, undefined, family);
    const host = await bb.sdk.hosts.get({ hostId });
    if (host.status !== "connected" || host.id !== hostId)
      throw Error("Machine unavailable");
    const title = "BB isolated login · " + expected.displayName;
    const profile = entries(await deps.customAgents.read()).find(
      (agent) => agent.id === expected.id,
    );
    if (!profile) throw Error("Missing isolated profile");
    const command = isolatedLogin(profile, name, family);
    const terminal = await bb.sdk.terminals.create({
      cols: 100,
      rows: 28,
      scope: { kind: "host_path", hostId, cwd: null },
      title,
      start: { mode: "command", command },
    });
    return { terminalId: terminal.id };
  }
  function isolatedSignIn(
    name: string,
    hostId: string,
    family?: IsolatedFamily,
  ) {
    const key = JSON.stringify(["isolated", family ?? "agy", name, hostId]);
    const pending = pendingSignIns.get(key);
    if (pending) return pending;
    const next = openIsolated(name, hostId, family).finally(() =>
      pendingSignIns.delete(key),
    );
    pendingSignIns.set(key, next);
    return next;
  }
  async function openSignIn(
    id: z.infer<typeof subscriptionAgentIdSchema>,
    hostId: string,
  ) {
    const profile = (await list()).find((entry) => entry.id === id);
    if (profile === undefined || !profile.matchesProfile) {
      throw new Error(
        "A custom launch configuration must sign in using its own command and environment.",
      );
    }
    const host = await bb.sdk.hosts.get({ hostId });
    if (host.status !== "connected")
      throw new Error("The sign-in machine must be connected.");
    const title = `BB subscription sign-in: ${profile.name}`;
    const { sessions } = await bb.sdk.terminals.list({
      scope: { kind: "host_path", hostId },
    });
    const current = (await list()).find((entry) => entry.id === id);
    if (current === undefined || !current.matchesProfile)
      throw new Error(
        "The subscription profile changed. Review its configuration before signing in.",
      );
    const running = sessions.find(
      (session) => session.status === "running" && session.title === title,
    );
    if (running !== undefined) return { terminalId: running.id };
    const terminal = await bb.sdk.terminals.create({
      cols: 100,
      rows: 28,
      scope: { kind: "host_path", hostId, cwd: null },
      title,
      start: { mode: "command", command: profile.signInCommand },
    });
    return { terminalId: terminal.id };
  }
  const pendingSignIns = new Map<string, Promise<{ terminalId: string }>>();
  function signIn(
    id: z.infer<typeof subscriptionAgentIdSchema>,
    hostId: string,
  ) {
    const key = JSON.stringify([id, hostId]);
    const pending = pendingSignIns.get(key);
    if (pending !== undefined) return pending;
    const next = openSignIn(id, hostId);
    pendingSignIns.set(key, next);
    void next.then(
      () => pendingSignIns.delete(key),
      () => pendingSignIns.delete(key),
    );
    return next;
  }
  bb.rpc.register(subscriptionRpcContract, {
    isolatedAntigravityProject: ({ name, hostId, project, family }) =>
      projectAccess(name, hostId, project, family),
    configureIsolatedAntigravity: ({ name, family }) => isolate(name, family),
    signInIsolatedAntigravity: ({ name, hostId, family }) =>
      isolatedSignIn(name, hostId, family),
    listSubscriptionAgents: () => list(),
    configureSubscriptionAgent: ({ id }) => configure(id),
    startSubscriptionSignIn: ({ id, hostId }) => signIn(id, hostId),
  });
  return {
    "subscriptions project": cliCommand({
      summary: "Show or set the read-only project for a Docker Desktop profile",
      positionals: [
        { name: "name", description: "Isolated profile", required: true },
      ],
      options: {
        provider: {
          type: "string",
          description: "agy (default), kimi or qwen",
        },
        machine: {
          type: "string",
          description: "Machine ID for the grant",
          required: true,
        },
        directory: {
          type: "string",
          description:
            "Absolute path, shared read-only only in matching new sessions",
        },
        detach: {
          type: "boolean",
          description: "Do not mount the directory in new sessions",
        },
      },
      async run(input) {
        if (input.options.detach && input.options.directory !== undefined)
          throw Error("Choose either --directory or --detach");
        const result = await projectAccess(
          isolatedName.parse(input.positionals.name),
          z.string().min(1).parse(input.options.machine),
          input.options.detach
            ? null
            : isolatedProject.optional().parse(input.options.directory),
          isolatedFamily.optional().parse(input.options.provider),
        );
        return { exitCode: 0, stdout: JSON.stringify(result) };
      },
    }),
    "subscriptions isolate": cliCommand({
      summary:
        "Configure a separate Docker Desktop profile and optionally open its native login",
      positionals: [
        { name: "name", description: "Local profile name", required: true },
      ],
      options: {
        provider: {
          type: "string",
          description: "agy (default), kimi or qwen",
        },
        machine: { type: "string", description: "Open login on this machine" },
      },
      async run(input) {
        const name = isolatedName.parse(input.positionals.name);
        const family = isolatedFamily.optional().parse(input.options.provider);
        const result = await isolate(name, family);
        const login = input.options.machine
          ? await isolatedSignIn(name, input.options.machine, family)
          : {};
        return { exitCode: 0, stdout: JSON.stringify({ ...result, ...login }) };
      },
    }),
    "subscriptions list": cliCommand({
      summary: "List supported subscription profiles and their setup status",
      options: {
        json: {
          type: "boolean",
          description: "Emit machine-readable JSON",
        },
      },
      async run(input) {
        const rows = await list();
        return {
          exitCode: 0,
          stdout: input.options.json
            ? JSON.stringify(rows)
            : rows
                .map(
                  (row) =>
                    `${row.id}: ${row.configured ? "configured" : "not configured"}\nSign in: ${row.signInCommand}\nGuide: ${row.documentationUrl}`,
                )
                .join("\n\n"),
        };
      },
    }),
    "subscriptions add": cliCommand({
      summary:
        "Add a subscription profile without replacing existing custom agents",
      positionals: [
        {
          name: "id",
          description: "Subscription profile id",
          required: true,
        },
      ],
      async run(input) {
        const rows = await configure(
          subscriptionAgentIdSchema.parse(input.positionals.id),
        );
        return { exitCode: 0, stdout: JSON.stringify(rows) };
      },
    }),
    "subscriptions login": cliCommand({
      summary:
        "Open the agent's native login in a BB terminal on a connected machine",
      positionals: [
        {
          name: "id",
          description: "Subscription profile id",
          required: true,
        },
      ],
      options: {
        machine: {
          type: "string",
          description: "Connected machine ID",
          required: true,
        },
      },
      async run(input) {
        const result = await signIn(
          subscriptionAgentIdSchema.parse(input.positionals.id),
          input.options.machine,
        );
        return { exitCode: 0, stdout: JSON.stringify(result) };
      },
    }),
  };
}
