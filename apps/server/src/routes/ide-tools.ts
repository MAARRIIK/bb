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
  prepareHelper,
  searchIde,
  exportIdeDiagnostics,
} from "../services/ide-tools.js";
import {
  exportPortablePreferences,
  applyPortablePreferences,
} from "../services/system/portable-preferences.js";
export function registerIdeToolRoutes(app: Hono, deps: AppDeps) {
  const routes = publicApiRoutes.ideTools;
  const { post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (m) => new ApiError(400, "invalid_request", m),
  });
  for (const route of Object.values(routes))
    app.use(route.path, async (c, next) => {
      if (getGateAuthKind(c) === "machine")
        throw new ApiError(403, "forbidden", "IDE tools require owner access");
      const problem = browserRequestProblem(c, deps, {
        requireJsonForMutation: true,
      });
      if (problem)
        throw new ApiError(
          problem.status,
          "ide_request_rejected",
          problem.error,
        );
      c.header("Cache-Control", "no-store");
      await next();
    });
  post(routes.prepare, (c, input) => c.json(prepareHelper(input)));
  post(routes.search, async (c, input) =>
    c.json(await searchIde(deps, input, c.req.raw.signal)),
  );
  post(routes.diagnostics, (c, input) =>
    c.json(exportIdeDiagnostics(deps, input.threadId)),
  );
  post(routes.preferencesExport, (c) =>
    c.json(exportPortablePreferences(deps)),
  );
  post(routes.preferencesApply, (c, input) =>
    c.json(applyPortablePreferences(deps, input)),
  );
  post(routes.preferencesReset, (c, input) =>
    c.json(applyPortablePreferences(deps, input)),
  );
}
