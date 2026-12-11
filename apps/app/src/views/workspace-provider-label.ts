export function workspaceProviderLabel(displayName: string) {
  return displayName === "Google Antigravity"
    ? "Antigravity"
    : displayName === "DeepSeek Web (experimental)"
      ? "DeepSeek Web"
      : displayName === "opencode"
        ? "OpenCode"
        : displayName;
}
