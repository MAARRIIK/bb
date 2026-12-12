export const subscriptions = {
  agy: {
    id: "acp-antigravity-acp",
    label: "Antigravity",
    image: "bb-agy-isolated:1.5.29-arm64",
  },
  kimi: {
    id: "acp-kimi-code",
    label: "Kimi Code",
    image: "bb-kimi-isolated:2.7.3",
  },
  qwen: {
    id: "acp-qwen-code",
    label: "Qwen Code",
    image: "bb-qwen-isolated:0.28.4",
  },
} as const;
export type Family = keyof typeof subscriptions;
export function isolatedProfile(id: string) {
  const m = /^acp-(agy|kimi|qwen)-isolated-([a-z][a-z0-9-]{0,30})$/.exec(id);
  if (!m || !m[2]) return null;
  return { family: m[1] as Family, name: m[2] };
}
export function modelMenuProviderId(id: string) {
  const profile = isolatedProfile(id);
  return profile ? subscriptions[profile.family].id : id;
}
