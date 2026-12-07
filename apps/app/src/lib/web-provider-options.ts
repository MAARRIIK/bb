export const WEB_PROVIDER_OPTIONS = [
  { id: "claude-web", label: "Claude Web", url: "https://claude.ai/login" },
  { id: "kimi-web", label: "Kimi Web", url: "https://www.kimi.com/" },
  { id: "qwen-web", label: "Qwen Web", url: "https://chat.qwen.ai/auth" },
  {
    id: "deepseek-web",
    label: "DeepSeek Web",
    url: "https://chat.deepseek.com/sign_in",
  },
] as const;
export function isWebProvider(id: string) {
  return WEB_PROVIDER_OPTIONS.some((provider) => provider.id === id);
}
