import type { Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ApiError } from "../errors.js";

export async function providerAccountNoStore(
  context: Context,
  next: () => Promise<void>,
): Promise<void> {
  context.header("cache-control", "no-store");
  await next();
  context.header("cache-control", "no-store");
}

export function registerProviderAccountNoStore(app: Hono, prefix = ""): void {
  for (const suffix of [
    "account-profiles",
    "account-profiles/*",
    "account-bindings",
    "account-bindings/*",
    "account-registry",
    "account-registry/*",
  ])
    app.use(prefix + "/system/providers/:id/" + suffix, providerAccountNoStore);
}

const accountErrorCodes = new Set([
  "account_binding_context_changed",
  "account_binding_environment_unavailable",
  "account_binding_host_unavailable",
  "account_binding_placement_unavailable",
  "account_binding_thread_mismatch",
  "account_binding_unavailable",
  "account_binding_unsupported",
  "account_identity_mismatch",
  "account_identity_unavailable",
  "account_models_unavailable",
  "account_profile_create_unavailable",
  "account_profile_host_changed",
  "account_profile_revoke_unavailable",
  "account_profile_revoked",
  "account_profiles_unavailable",
  "account_registry_scope_unavailable",
  "account_registry_unavailable",
  "account_profile_logout_unsupported",
]);

export function providerAccountErrorResponse(
  error: Error,
  context: Context,
  kind: "account" | "signin",
): Response {
  context.header("cache-control", "no-store");
  if (error instanceof HTTPException && error.status === 403)
    return context.json(
      {
        code: "forbidden",
        message: "Only the server owner can manage provider accounts",
      },
      403,
    );
  if (error instanceof HTTPException && error.status === 400)
    return context.json(
      { code: "invalid_request", message: "Invalid provider account request" },
      400,
    );
  if (error instanceof ApiError && error.status === 409) {
    if (error.body.code === "provider_profile_signin_conflict")
      return context.json(
        {
          code: "provider_profile_signin_conflict",
          message: "Profile sign-in request conflicts with an existing run",
        },
        409,
      );
    if (accountErrorCodes.has(error.body.code))
      return context.json(
        {
          code: error.body.code,
          message:
            error.body.code === "account_binding_unavailable"
              ? "The selected account binding is no longer available"
              : error.body.code === "account_profile_logout_unsupported"
                ? "This adapter does not support verified native profile logout; no credentials were changed"
                : "The selected account operation is unavailable or requires explicit recovery",
        },
        409,
      );
  }
  return context.json(
    {
      code:
        kind === "signin"
          ? "provider_profile_signin_unavailable"
          : "account_operation_unavailable",
      message:
        "The selected account operation is unavailable or requires explicit recovery",
    },
    409,
  );
}
