import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import {
  publicApiRoutes,
  typedRoutes,
  providerProfileSignInResponseSchema,
  type PublicApiSchema,
} from "@bb/server-contract";
import { ApiError } from "../errors.js";
import type { ProviderProfileSignInService } from "../services/providers/provider-profile-sign-in.js";
import { publicProviderAccountBinding } from "./provider-account-bindings.js";

export const PROVIDER_PROFILE_SIGN_IN_PATH =
  "/system/providers/codex/account-profiles/sign-in/*";
export async function providerProfileSignInNoStore(
  context: Context,
  next: () => Promise<void>,
): Promise<void> {
  context.header("cache-control", "no-store");
  await next();
  context.header("cache-control", "no-store");
}
export function registerProviderProfileSignInRoutes(
  parent: Hono,
  args: {
    service: ProviderProfileSignInService;
    requireOwner(context: Context): Promise<void>;
    ready?: () => Promise<void>;
  },
): void {
  const app = new Hono();
  app.onError((error, context) => {
    if (error instanceof ApiError && error.status === 403)
      return context.json(
        {
          code: "forbidden",
          message: "Only the server owner can manage profile sign-in",
        },
        403,
      );
    if (
      error instanceof ApiError &&
      error.body.code === "provider_profile_signin_conflict"
    )
      return context.json(
        {
          code: "provider_profile_signin_conflict",
          message: "Profile sign-in request conflicts with an existing run",
        },
        409,
      );
    if (
      (error instanceof ApiError && error.status === 400) ||
      (error instanceof HTTPException && error.status === 400)
    )
      return context.json(
        { code: "invalid_request", message: "Invalid profile sign-in request" },
        400,
      );
    return context.json(
      {
        code: "provider_profile_signin_unavailable",
        message: "Profile sign-in is unavailable or requires explicit recovery",
      },
      409,
    );
  });
  app.use(PROVIDER_PROFILE_SIGN_IN_PATH, providerProfileSignInNoStore);
  app.use(PROVIDER_PROFILE_SIGN_IN_PATH, async (context, next) => {
    await args.requireOwner(context);
    if (args.ready !== undefined) await args.ready();
    await next();
  });
  const { post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: () =>
      new ApiError(400, "invalid_request", "Invalid profile sign-in request"),
  });
  const routes = publicApiRoutes.system;
  post(routes.providerProfileSignInStart, async (context, payload) =>
    context.json(
      providerProfileSignInResponseSchema.parse(
        await args.service.start({ ...payload, providerId: "codex" }),
      ),
    ),
  );
  post(routes.providerProfileSignInStatus, async (context, payload) =>
    context.json(
      providerProfileSignInResponseSchema.parse(
        await args.service.status(payload),
      ),
    ),
  );
  post(routes.providerProfileSignInCancel, async (context, payload) =>
    context.json(
      providerProfileSignInResponseSchema.parse(
        await args.service.cancel(payload),
      ),
    ),
  );
  post(routes.providerProfileSignInCapture, async (context, payload) => {
    const result = await args.service.capture(payload);
    return context.json({
      binding: publicProviderAccountBinding(result.binding),
      created: result.created,
    });
  });
  parent.route("/", app);
}
