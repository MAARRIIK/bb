import { z } from "zod";
import { customAcpAgentSchema, type CustomAcpAgent } from "./agents.js";

export const isolatedName = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/);
export const isolatedProject = z
  .string()
  .max(4096)
  .refine(
    (path) =>
      path.startsWith("/") &&
      path.split("/").length >= 4 &&
      path
        .slice(1)
        .split("/")
        .every((segment) => segment.length > 0 && !segment.startsWith(".")) &&
      !/[,"\\\r\n]/u.test(path) &&
      !path.includes(String.fromCharCode(0)),
    "Expected an absolute project directory",
  );
export const isolatedFamily = z.enum(["agy", "kimi", "qwen"]);
export type IsolatedFamily = z.infer<typeof isolatedFamily>;
const launchers = {
  agy: { label: "Antigravity", image: "bb-agy-isolated:1.5.29-arm64" },
  kimi: { label: "Kimi Code", image: "bb-kimi-isolated:2.7.3" },
  qwen: { label: "Qwen Code", image: "bb-qwen-isolated:0.28.4" },
};
export function isolatedAgent(
  name: string,
  project?: string | null,
  hostId?: string,
  family: IsolatedFamily = "agy",
) {
  const launcher = launchers[isolatedFamily.parse(family)];
  const slug = isolatedName.parse(name);
  return customAcpAgentSchema.parse({
    id: family + "-isolated-" + slug,
    displayName: launcher.label + " · " + slug,
    command: "docker",
    env:
      project == null
        ? {}
        : {
            BB_AGY_READONLY_PROJECT: isolatedProject.parse(project),
            BB_AGY_PROJECT_HOST: z.string().min(1).parse(hostId),
          },
    args: [
      "--context",
      "desktop-linux",
      "run",
      "--rm",
      "--pull=never",
      "-i",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--mount",
      "type=volume,source=bb-" +
        family +
        "-home-" +
        slug +
        ",target=/home/node",
      launcher.image,
      "acp",
    ],
  });
}
export function isolatedLogin(
  agent: CustomAcpAgent,
  name: string,
  family: IsolatedFamily = "agy",
) {
  const expected = isolatedAgent(
    name,
    agent.env.BB_AGY_READONLY_PROJECT,
    agent.env.BB_AGY_PROJECT_HOST,
    family,
  );
  if (
    JSON.stringify(customAcpAgentSchema.parse(agent)) !==
    JSON.stringify(expected)
  )
    throw new Error(
      "Profile configuration does not match the isolated launcher",
    );
  return [
    expected.command,
    ...expected.args.map((arg) => (arg === "-i" ? "-it" : arg)),
    "--login",
  ].join(" ");
}
