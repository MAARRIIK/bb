import type { ProviderBridgeEntry } from "./provider-bridge.js";
import { createPiProviderBridge } from "./internal/pi/bridge/bridge.js";

export function experimental_createPiProviderBridge(
  routeProvider: string | null = null,
): ProviderBridgeEntry {
  return createPiProviderBridge(routeProvider);
}
