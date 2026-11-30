import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const catalogSchema = z
  .object({
    state: z.enum(["ready", "missing", "invalid"]),
    servers: z.array(
      z
        .object({
          name: z.string(),
          transport: z.enum(["http", "stdio", "unknown"]),
          onDemand: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();

export const catalogRpcContract = defineRpcContract({
  catalog: { input: z.null(), output: catalogSchema },
});

const registrySchema = z.object({
  servers: z.record(
    z.string(),
    z.object({
      url: z.string().optional(),
      command: z.string().optional(),
      enabled: z.boolean().optional(),
    }),
  ),
});

export async function readMcpCatalog(
  dataDir: string,
): Promise<z.infer<typeof catalogSchema>> {
  let raw: string;
  try {
    raw = await readFile(join(dataDir, "mcp.json"), "utf8");
  } catch (error) {
    return {
      state:
        error instanceof Error && "code" in error && error.code === "ENOENT"
          ? "missing"
          : "invalid",
      servers: [],
    };
  }
  try {
    const registry = registrySchema.parse(JSON.parse(raw));
    return {
      state: "ready",
      servers: Object.entries(registry.servers)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, server]) => ({
          name,
          transport: server.url ? "http" : server.command ? "stdio" : "unknown",
          onDemand: server.enabled !== true,
        })),
    };
  } catch {
    return { state: "invalid", servers: [] };
  }
}

export async function profileActivatesCatalogOnly(
  dataDir: string,
): Promise<boolean> {
  let raw: string;
  try {
    raw = await readFile(
      join(dataDir, "personal-profile", "personal-mac.json"),
      "utf8",
    );
  } catch (error) {
    return !(
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    );
  }
  try {
    const journal = z
      .object({
        versions: z.record(
          z.string(),
          z.object({
            complete: z.boolean(),
            operations: z.record(z.string(), z.unknown()),
          }),
        ),
      })
      .parse(JSON.parse(raw));
    return Object.values(journal.versions).some(
      (version) =>
        !version.complete &&
        z
          .object({ status: z.literal("pending"), desired: z.literal(true) })
          .safeParse(version.operations["plugin:bb--mcp:enabled"]).success,
    );
  } catch {
    return true;
  }
}
