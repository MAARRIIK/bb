import { codexProfileQuotaReader } from "../services/system/codex-profile-quota.js";
import { quotaResetStateSchema } from "@bb/server-contract";
import { createQuotaControls } from "../services/system/quota-controls.js";
import type { Hono } from "hono";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import {
  listQuotaResetOperations,
  listProviderAccountRegistry,
  listProviderAccountSignedOutProfileIds,
} from "@bb/db";
import type { AppDeps } from "../types.js";
import type { PluginService } from "../services/plugins/plugin-service.js";
import { ApiError } from "../errors.js";
import { getGateAuthKind } from "../request-context.js";
import { browserRequestProblem } from "../browser-request-guard.js";
import {
  createQuotaReader,
  quotaProfileLinks,
} from "../services/system/quota.js";
export function registerQuotaRoutes(
  app: Hono,
  deps: AppDeps,
  plugins: PluginService,
) {
  const controls = createQuotaControls(deps);
  const profileQuota = codexProfileQuotaReader(deps);
  const routes = publicApiRoutes.quota,
    reader = createQuotaReader(plugins);
  const { post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (m) => new ApiError(400, "invalid_request", m),
  });
  for (const route of Object.values(routes))
    app.use(route.path, async (c, next) => {
      if (getGateAuthKind(c) === "machine")
        throw new ApiError(403, "forbidden", "Quota requires owner access");
      const problem = browserRequestProblem(c, deps, {
        requireJsonForMutation: true,
      });
      if (problem)
        throw new ApiError(
          problem.status,
          "quota_request_rejected",
          problem.error,
        );
      c.header("Cache-Control", "no-store");
      await next();
    });
  post(routes.resetTargets, (c) => c.json(controls.targets()));
  post(routes.resetState, async (c, input) =>
    c.json(quotaResetStateSchema.parse(await controls.state(input.target))),
  );
  post(routes.resetManual, async (c, input) =>
    c.json(
      await controls.manual(
        input.target,
        input.clientRequestId,
        c.req.raw.signal,
      ),
    ),
  );
  post(routes.resetReconcile, async (c, input) =>
    c.json(await controls.reconcile(input.target, input.idempotencyKey)),
  );
  post(routes.resetPolicy, async (c, input) =>
    c.json(
      await controls.setPolicy(
        input.target,
        input.enabled,
        input.expectedRevision,
      ),
    ),
  );
  post(routes.inventory, async (c, input) => {
    const liveProfiles =
      input.live && !input.cachedObservations
        ? profileQuota(c.req.raw.signal).catch(() => [])
        : Promise.resolve([]);
    const inventory = await reader.inventory(
      c.req.raw.signal,
      input.cachedObservations,
      input.live,
    );
    const profileLinks = quotaProfileLinks(inventory.snapshots, (hostId) => {
      const scope = { hostId, providerId: "codex" };
      return {
        entries: listProviderAccountRegistry(deps.db, scope).filter(
          (entry) => entry.identity.profile.kind !== "registered",
        ),
        signedOut: new Set(
          listProviderAccountSignedOutProfileIds(deps.db, scope),
        ),
      };
    });
    for (const { snapshot, link } of await liveProfiles) {
      inventory.snapshots.push(snapshot);
      profileLinks.push(link);
      inventory.availability = "ready";
    }
    return c.json(
      profileLinks.length ? { ...inventory, profileLinks } : inventory,
    );
  });
  post(routes.read, async (c, input) =>
    c.json(await reader.read(input, c.req.raw.signal)),
  );
  post(routes.ledger, (c, input) =>
    c.json({
      operations: listQuotaResetOperations(
        deps.db,
        input.accountRef,
        input.limit,
      ),
    }),
  );
  return controls;
}
