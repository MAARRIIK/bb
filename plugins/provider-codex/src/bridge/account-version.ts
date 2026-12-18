import { experimental_compareVersions as compareVersions } from "@get-bb/plugin-sdk/provider-bridge";

export const minimumCodexAccountVersion = "0.174.0";

export function supportsAccountVersion(
  version: string | null | undefined,
): version is string {
  return (
    typeof version === "string" &&
    /^(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})$/u.test(
      version,
    ) &&
    compareVersions(version, minimumCodexAccountVersion) >= 0
  );
}
