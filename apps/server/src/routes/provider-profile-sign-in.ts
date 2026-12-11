import { Hono, type Context } from "hono";
import {
  providerAccountErrorResponse,
  providerAccountNoStore,
} from "./provider-account-boundary.js";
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
export const providerProfileSignInNoStore = providerAccountNoStore;
export function registerProviderProfileSignInRoutes(
  parent: Hono,
  args: {
    service: ProviderProfileSignInService;
    requireOwner(context: Context): Promise<void>;
    ready?: () => Promise<void>;
  },
): void {
  const app = new Hono();
  app.onError((error, context) =>
    providerAccountErrorResponse(error, context, "signin"),
  );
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
  post(routes.providerProfileSignInContinue, async (context, payload) =>
    context.json(
      providerProfileSignInResponseSchema.parse(
        await args.service.continue(payload),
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
