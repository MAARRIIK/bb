import { readAgentTeamDestination } from "../services/teams/agent-team-destination.js";
import type { Hono } from "hono";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { AppDeps } from "../types.js";
import { ApiError } from "../errors.js";
import { getGateAuthKind } from "../request-context.js";
import {
  readProjectAgentTeams,
  readProjectAgentTeam,
  saveProjectAgentTeam,
  configureProjectAgentTeam,
} from "../services/teams/agent-team-configuration.js";

export function registerAgentTeamRoutes(app: Hono, deps: AppDeps): void {
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });
  const routes = publicApiRoutes.agentTeams;
  const requireOwner = (context: Parameters<typeof getGateAuthKind>[0]) => {
    if (getGateAuthKind(context) === "machine")
      throw new ApiError(
        403,
        "forbidden",
        "Machine credentials cannot access team configuration",
      );
  };
  get(routes.destination, (context) =>
    context.json(readAgentTeamDestination(deps.db, context.req.param("id"))),
  );
  get(routes.list, (context) => {
    requireOwner(context);
    return context.json(
      readProjectAgentTeams(deps.db, context.req.param("id")),
    );
  });
  get(routes.get, (context) => {
    requireOwner(context);
    return context.json(
      readProjectAgentTeam(
        deps.db,
        context.req.param("id"),
        context.req.param("teamId"),
      ),
    );
  });
  post(routes.save, (context, payload) => {
    requireOwner(context);
    const projectId = context.req.param("id");
    const result = saveProjectAgentTeam(deps.db, projectId, payload);
    deps.hub.notifyProject(projectId, ["project-updated"]);
    return context.json(result);
  });
  post(routes.bind, (context, payload) => {
    requireOwner(context);
    const projectId = context.req.param("id");
    const result = configureProjectAgentTeam(deps.db, projectId, payload);
    deps.hub.notifyProject(projectId, ["project-updated"]);
    return context.json(result);
  });
}
