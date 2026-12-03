import { z } from "zod";

export const subscriptionAgentIdSchema = z.enum([
  "antigravity-acp",
  "kimi-code",
  "qwen-code",
]);

export const SUBSCRIPTION_AGENT_PROFILES = [
  {
    id: "antigravity-acp",
    name: "Google Antigravity",
    command: "agy",
    args: ["acp"],
    signInCommand: "agy acp --login",
    documentationUrl: "https://antigravity.google/docs/cli/acp/",
    requiresInstallation: true,
  },
  {
    id: "kimi-code",
    name: "Kimi Code",
    command: "kimi",
    args: ["acp"],
    signInCommand: "kimi login",
    documentationUrl: "https://moonshotai.github.io/kimi-code/",
    requiresInstallation: true,
  },
  {
    id: "qwen-code",
    name: "Qwen Code",
    command: "qwen",
    args: ["--acp", "--experimental-skills"],
    signInCommand: "qwen",
    documentationUrl:
      "https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/",
    requiresInstallation: true,
  },
] satisfies {
  id: z.infer<typeof subscriptionAgentIdSchema>;
  name: string;
  command: string;
  args: string[];
  signInCommand: string;
  documentationUrl: string;
  requiresInstallation: boolean;
}[];
