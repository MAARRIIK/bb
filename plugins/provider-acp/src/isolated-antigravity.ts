import { z } from "zod";
import { customAcpAgentSchema, type CustomAcpAgent } from "./agents.js";

export const isolatedName = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/);
export const isolatedPrefix = "agy-isolated-";
export const isolatedImage = "bb-agy-isolated:1.5.29-arm64";
export function isolatedAgent(name: string) {
  const slug = isolatedName.parse(name);
  return customAcpAgentSchema.parse({
    id: isolatedPrefix + slug,
    displayName: "Antigravity · " + slug,
    command: "docker",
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
      "type=volume,source=bb-agy-home-" + slug + ",target=/home/node",
      isolatedImage,
      "acp",
    ],
  });
}
export function isolatedLogin(agent: CustomAcpAgent, name: string) {
  const expected = isolatedAgent(name);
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
