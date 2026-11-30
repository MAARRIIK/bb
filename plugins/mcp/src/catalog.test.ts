import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readMcpCatalog } from "./catalog.js";

const directories: string[] = [];
async function fixture() {
  const path = await mkdtemp(join(tmpdir(), "mcp-catalog-"));
  directories.push(path);
  return path;
}
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("IDE MCP catalog", () => {
  it("reads the IDE registry without exposing credentials, arguments or modifying the file", async () => {
    const directory = await fixture();
    const raw = JSON.stringify({
      vars: { TOKEN: "private" },
      servers: {
        remote: {
          url: "https://user:private@example.com/mcp?key=private",
          enabled: false,
          headers: { Authorization: "private" },
        },
        local: {
          command: "private-binary",
          args: ["private"],
          env: { TOKEN: "private" },
          enabled: false,
        },
        user: { command: "custom", enabled: true },
      },
    });
    await writeFile(join(directory, "mcp.json"), raw);
    const result = await readMcpCatalog(directory);
    expect(result).toEqual({
      state: "ready",
      servers: [
        { name: "local", transport: "stdio", onDemand: true },
        { name: "remote", transport: "http", onDemand: true },
        { name: "user", transport: "stdio", onDemand: false },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("private");
    expect(await readFile(join(directory, "mcp.json"), "utf8")).toBe(raw);
  });
  it("distinguishes missing, malformed and empty registries", async () => {
    const directory = await fixture();
    expect(await readMcpCatalog(directory)).toEqual({
      state: "missing",
      servers: [],
    });
    await writeFile(join(directory, "mcp.json"), "broken");
    expect(await readMcpCatalog(directory)).toEqual({
      state: "invalid",
      servers: [],
    });
    await writeFile(join(directory, "mcp.json"), '{"servers":{}}');
    expect(await readMcpCatalog(directory)).toEqual({
      state: "ready",
      servers: [],
    });
  });
});
