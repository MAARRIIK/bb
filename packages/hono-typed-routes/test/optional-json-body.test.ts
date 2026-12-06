import { expect, it } from "vitest";
import { Hono } from "hono";
import { z } from "zod";
import {
  defineRoute,
  jsonRequest,
  jsonResponse,
  typedRoutes,
  type ApiSchemaFromRouteDescriptors,
} from "../src/index.js";

const body = z.strictObject({ target: z.string().optional() }).default({});
const routes = {
  compatible: defineRoute({
    path: "/compatible",
    method: "post",
    request: jsonRequest<Record<never, never>, z.infer<typeof body>>(body, {
      allowEmptyBody: true,
    }),
    response: jsonResponse<z.infer<typeof body>>(),
  }),
  strict: defineRoute({
    path: "/strict",
    method: "post",
    request: jsonRequest<Record<never, never>, z.infer<typeof body>>(body),
    response: jsonResponse<z.infer<typeof body>>(),
  }),
};

it("accepts an explicitly allowed empty body while retaining schema and malformed JSON validation", async () => {
  const app = new Hono();
  app.onError((error, context) =>
    context.json({ message: error.message }, 400),
  );
  const { post } =
    typedRoutes<ApiSchemaFromRouteDescriptors<typeof routes>>(app);
  post(routes.compatible, (context, input) => context.json(input));
  post(routes.strict, (context, input) => context.json(input));
  const empty = await app.request("/compatible", { method: "POST" });
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual({});
  const explicit = await app.request("/compatible", {
    method: "POST",
    body: JSON.stringify({ target: "captured-target" }),
  });
  expect(explicit.status).toBe(200);
  expect(await explicit.json()).toEqual({ target: "captured-target" });
  for (const payload of [
    "{",
    " ",
    JSON.stringify({ unexpected: true }),
    JSON.stringify({ target: 7 }),
  ])
    expect(
      (await app.request("/compatible", { method: "POST", body: payload }))
        .status,
    ).toBe(400);
  expect((await app.request("/strict", { method: "POST" })).status).toBe(400);
});
