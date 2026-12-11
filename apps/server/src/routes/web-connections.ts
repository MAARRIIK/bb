import type { Hono } from "hono";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { AppDeps } from "../types.js";
import { ApiError } from "../errors.js";
import { getGateAuthKind } from "../request-context.js";
import { browserRequestProblem } from "../browser-request-guard.js";
import {
  readWebCatalog,
  readWebProfiles,
  createWebProfile,
  actOnWebProfile,
} from "../services/web-connections.js";
export function registerWebConnectionRoutes(app: Hono, deps: AppDeps) {
  const routes = publicApiRoutes.webConnections;
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (m) => new ApiError(400, "invalid_request", m),
  });
  for (const route of Object.values(routes))
    app.use(route.path, async (c, next) => {
      if (getGateAuthKind(c) === "machine")
        throw new ApiError(
          403,
          "forbidden",
          "WEB profiles require owner access",
        );
      const problem = browserRequestProblem(c, deps, {
        requireJsonForMutation: true,
      });
      if (problem)
        throw new ApiError(
          problem.status,
          "web_profile_request_rejected",
          problem.error,
        );
      c.header("Cache-Control", "no-store");
      await next();
    });
  get(routes.catalog, async (c) => c.json(readWebCatalog(deps)));
  post(routes.list, async (c, input) =>
    c.json(readWebProfiles(deps, input.hostId)),
  );
  post(routes.create, async (c, input) =>
    c.json(createWebProfile(deps, input)),
  );
  post(routes.action, async (c, input) =>
    c.json(await actOnWebProfile(deps, input)),
  );
}
