const AUTH_METADATA_MODE = Symbol.for("bb.providerAuthMetadataOnly");

const methods = new Set([
  "initialize",
  "initialized",
  "provider/account/profiles/sign-in/context",
  "provider/account/profiles/sign-in/start",
  "provider/account/profiles/sign-in/status",
  "provider/account/profiles/sign-in/cancel",
  "config/read",
  "configRequirements/read",
  "account/login/start",
  "account/login/cancel",
  "account/login/completed",
  "account/updated",
  "account/logout",
  "account/read",
]);

export const AUTH_BRIDGE_REQUEST_METHODS = [
  "initialize",
  "provider/account/profiles/sign-in/context",
  "provider/account/profiles/sign-in/start",
  "provider/account/profiles/sign-in/status",
  "provider/account/profiles/sign-in/cancel",
] as const;

export type AuthBridgeRequestMethod =
  (typeof AUTH_BRIDGE_REQUEST_METHODS)[number];
export type AuthBridgeOperationMethod = Exclude<
  AuthBridgeRequestMethod,
  "initialize"
>;
export type ProviderAuthMetadataCategory =
  | "request"
  | "response"
  | "notification"
  | "unknown"
  | "stderr"
  | "exit";
export type ProviderAuthMetadataDirection =
  | "runtime→bridge"
  | "bridge→runtime"
  | "bridge→provider"
  | "provider→bridge";
export type ProviderAuthMetadataEvent = {
  direction: ProviderAuthMetadataDirection;
  category: ProviderAuthMetadataCategory;
  method?: string;
};

const categories = new Set([
  "request",
  "response",
  "notification",
  "unknown",
  "stderr",
  "exit",
]);
const directions = new Set([
  "runtime→bridge",
  "bridge→runtime",
  "bridge→provider",
  "provider→bridge",
]);

function lockWorkerPurpose(auth: boolean): void {
  const existing = Object.getOwnPropertyDescriptor(
    globalThis,
    AUTH_METADATA_MODE,
  );
  if (existing !== undefined && existing.value !== auth)
    throw new Error("Provider worker purpose mismatch");
  Object.defineProperty(globalThis, AUTH_METADATA_MODE, {
    value: auth,
    writable: false,
    configurable: false,
  });
}

export function lockProviderAuthMetadataOnly(): void {
  lockWorkerPurpose(true);
}
export function lockProviderExecutionWorker(): void {
  lockWorkerPurpose(false);
}

export type ProviderAuthHost = Readonly<{
  hostId: string;
  hostSessionId: string;
}>;

export function parseProviderAuthHost(value: unknown): ProviderAuthHost | null {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  if (Object.keys(value).sort().join(",") !== "hostId,hostSessionId")
    return null;
  const hostId: unknown = Reflect.get(value, "hostId");
  const hostSessionId: unknown = Reflect.get(value, "hostSessionId");
  const identifier = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/u;
  if (
    typeof hostId !== "string" ||
    !identifier.test(hostId) ||
    typeof hostSessionId !== "string" ||
    !identifier.test(hostSessionId)
  )
    return null;
  return Object.freeze({ hostId, hostSessionId });
}

export function isProviderAuthMetadataOnly(): boolean {
  return Reflect.get(globalThis, AUTH_METADATA_MODE) === true;
}

export function sanitizeProviderAuthMetadata(
  value: ProviderAuthMetadataEvent,
): ProviderAuthMetadataEvent | null {
  if (value === null || typeof value !== "object") return null;
  if (!directions.has(value.direction) || !categories.has(value.category))
    return null;
  return {
    direction: value.direction,
    category: value.category,
    ...(typeof value.method === "string" && methods.has(value.method)
      ? { method: value.method }
      : {}),
  };
}

export function providerAuthLineMetadata(
  direction: ProviderAuthMetadataDirection,
  line: string,
): ProviderAuthMetadataEvent {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { direction, category: "unknown" };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return { direction, category: "unknown" };
  const method: unknown = Reflect.get(value, "method");
  if (typeof method === "string") {
    if (!methods.has(method)) return { direction, category: "unknown" };
    return {
      direction,
      category: Reflect.has(value, "id") ? "request" : "notification",
      method,
    };
  }
  return {
    direction,
    category:
      Reflect.has(value, "result") || Reflect.has(value, "error")
        ? "response"
        : "unknown",
  };
}

export function isAuthBridgeRequestMethod(
  value: unknown,
): value is AuthBridgeRequestMethod {
  return (
    typeof value === "string" &&
    AUTH_BRIDGE_REQUEST_METHODS.some((method) => method === value)
  );
}

export function isIssuedAuthRequestId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function parseAuthObject(line: string): Record<string, unknown> | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  return value as Record<string, unknown>;
}
