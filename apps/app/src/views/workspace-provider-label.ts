export function workspaceProviderLabel(displayName: string) {
  return displayName === "Google Antigravity"
    ? "Antigravity"
    : /^(Claude|Kimi|DeepSeek|Qwen) Web \(experimental\)$/.test(displayName)
      ? displayName.replace(" (experimental)", "")
      : displayName === "opencode"
        ? "OpenCode"
        : displayName;
}
