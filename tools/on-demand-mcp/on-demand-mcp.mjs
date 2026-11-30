import {
  readFile,
  writeFile,
  mkdir,
  rm,
  chmod,
  readdir,
  lstat,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { protectSecrets, safeJson } from "./redact.mjs";

protectSecrets(
  Object.entries(process.env)
    .filter(([key]) =>
      /key|token|secret|password|authorization|credential/i.test(key),
    )
    .map(([, value]) => value),
);

const MAX = 512_000;
const root = process.env.AI_IDE_MCP_REGISTRY_FILE
  ? dirname(process.env.AI_IDE_MCP_REGISTRY_FILE)
  : process.env.BB_DATA_DIR ||
    (existsSync(join(homedir(), ".ai-ide", "mcp.json"))
      ? join(homedir(), ".ai-ide")
      : join(homedir(), ".bb"));
const runtime = join(tmpdir(), `aiide-mcp-${process.getuid()}`);
const owner =
  process.env.BB_THREAD_ID ||
  `cwd-${createHash("sha256").update(process.cwd()).digest("hex").slice(0, 20)}`;
const self = fileURLToPath(import.meta.url);
const validId = (id) => typeof id === "string" && /^[a-f0-9]{24}$/.test(id);
const paths = (id) => {
  if (!validId(id))
    throw new Error("A session ID is required. Run open <server> first.");
  return {
    socket: join(runtime, id + ".sock"),
    metadata: join(runtime, id + ".json"),
    error: join(runtime, id + ".error"),
  };
};
const output = (value) => {
  const text = safeJson(value, 2);
  if (text.length > MAX)
    throw new Error("Result exceeds 512 KB; narrow the request.");
  process.stdout.write(text + "\n");
};
async function prepareRuntime() {
  await mkdir(runtime, { recursive: true, mode: 0o700 });
  const stat = await lstat(runtime);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid()
  )
    throw new Error("Unsafe MCP runtime directory");
  await chmod(runtime, 0o700);
}
async function loadRegistry() {
  return JSON.parse(
    await readFile(
      process.env.AI_IDE_MCP_REGISTRY_FILE || join(root, "mcp.json"),
      "utf8",
    ),
  );
}
async function metadata(id) {
  const value = JSON.parse(
    await readFile(paths(id).metadata, "utf8").catch(() => {
      throw new Error("Session is closed or expired; open a new session.");
    }),
  );
  if (value.owner !== owner)
    throw new Error("Session belongs to a different task/thread.");
  return value;
}
async function request(id, operation, tool, args) {
  await metadata(id);
  const text = JSON.stringify({ owner, operation, tool, args }) + "\n";
  if (Buffer.byteLength(text) > MAX) throw new Error("Request exceeds 512 KB");
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(paths(id).socket);
    let buffer = "";
    const finish = (error, value) => {
      clearTimeout(timer);
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(
      () =>
        finish(
          new Error("Session request timed out; its state was not reset."),
        ),
      65_000,
    );
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(text));
    socket.on("error", () =>
      finish(
        new Error("Session is unavailable or expired; open a new session."),
      ),
    );
    socket.on("data", (chunk) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > MAX + 1000)
        return finish(new Error("Response too large"));
      if (!buffer.includes("\n")) return;
      try {
        const response = JSON.parse(buffer.slice(0, buffer.indexOf("\n")));
        finish(response.ok ? null : new Error(response.error), response.result);
      } catch (error) {
        finish(error);
      }
    });
    socket.on("end", () => {
      if (!buffer.includes("\n")) finish(new Error("Session disconnected"));
    });
  });
}
async function connectServer(name) {
  const registry = await loadRegistry();
  const spec = Object.hasOwn(registry.servers ?? {}, name)
    ? registry.servers[name]
    : null;
  if (!spec) throw new Error(`Unknown MCP server: ${name}`);
  const local = JSON.parse(
    await readFile(join(root, "mcp.local.json"), "utf8").catch((error) => {
      if (error.code === "ENOENT") return "{}";
      throw error;
    }),
  );
  try {
    process.loadEnvFile(
      process.env.AI_IDE_MCP_CREDENTIALS_FILE ||
        join(process.env.BB_DATA_DIR || (root === join(homedir(), ".bb") ? join(homedir(), ".ai-ide") : root), "tools", "on-demand-mcp", "credentials.env"),
    );
  } catch (error) {
    if (error.code !== "ENOENT")
      throw new Error("Could not load protected MCP credentials");
  }
  const variables = { ...process.env, ...(local.vars ?? {}) };
  protectSecrets(
    Object.entries(variables)
      .filter(([key]) =>
        /key|token|secret|password|authorization|credential/i.test(key),
      )
      .map(([, value]) => value),
  );
  const expand = (value) =>
    String(value).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key) => {
      if (variables[key] === undefined)
        throw new Error(`Missing variable: ${key}`);
      return variables[key];
    });
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const client = new Client({ name: "ai-ide-task-mcp", version: "2.0.0" });
  let transport;
  if (spec.url) {
    const { StreamableHTTPClientTransport } =
      await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
    const headers = Object.fromEntries(
      Object.entries(spec.headers ?? {}).map(([key, value]) => [
        key,
        expand(value),
      ]),
    );
    if (name === "21st") {
      if (!variables.API_KEY_21ST)
        throw new Error("21st requires API_KEY_21ST");
      headers["x-api-key"] = variables.API_KEY_21ST;
    }
    protectSecrets(
      Object.entries(headers)
        .filter(([key]) =>
          /authorization|api.?key|cookie|token|secret/i.test(key),
        )
        .map(([, value]) => value),
    );
    transport = new StreamableHTTPClientTransport(new URL(expand(spec.url)), {
      requestInit: { headers },
    });
  } else {
    const { StdioClientTransport } =
      await import("@modelcontextprotocol/sdk/client/stdio.js");
    const args = (spec.args ?? []).map(expand);
    transport = new StdioClientTransport({
      command: expand(spec.command),
      args,
      env: Object.fromEntries(
        Object.entries(spec.env ?? {}).map(([key, value]) => [
          key,
          expand(value),
        ]),
      ),
      stderr: "ignore",
    });
  }
  try {
    await client.connect(transport);
  } catch (error) {
    await transport.close();
    throw error;
  }
  return { client, transport };
}
async function worker(id, name, taskOwner, idleMs) {
  const locations = paths(id);
  let connection;
  let server;
  let idle;
  let idleDeadline = 0;
  let busy = 0;
  let stopping = false;
  let queue = Promise.resolve();
  const sockets = new Set();
  const startup = setTimeout(() => process.exit(124), 45_000);
  async function stop(reason) {
    if (stopping) return;
    stopping = true;
    clearTimeout(idle);
    clearTimeout(startup);
    const forced = setTimeout(() => process.exit(1), 5000);
    server?.close();
    for (const socket of sockets) socket.end();
    try {
      if (connection) {
        try {
          await connection.transport.terminateSession?.();
        } catch {}
        try {
          await connection.client.close();
        } finally {
          await connection.transport.close();
        }
      }
    } finally {
      await Promise.all(
        [locations.socket, locations.metadata, locations.error].map((path) =>
          rm(path, { force: true }),
        ),
      );
      clearTimeout(forced);
    }
  }
  const armIdle = () => {
    clearTimeout(idle);
    if (busy || stopping) return;
    idle = setTimeout(
      () => {
        if (busy || stopping) return;
        if (performance.now() < idleDeadline) armIdle();
        else void stop("idle");
      },
      Math.max(0, idleDeadline - performance.now()),
    );
  };
  try {
    connection = await connectServer(name);
    const { client } = connection;
    async function execute(message) {
      if (stopping) throw new Error("Session is closing");
      if (!message || message.owner !== taskOwner)
        throw new Error("Session belongs to a different task/thread.");
      if (
        !["status", "close", "tools", "schema", "call"].includes(
          message.operation,
        )
      )
        throw new Error("Unknown session operation");
      if (message.operation === "status" || message.operation === "close")
        return {
          sessionId: id,
          server: name,
          pid: process.pid,
          idleMs,
          closing: message.operation === "close",
        };
      if (message.operation === "call") {
        if (
          typeof message.tool !== "string" ||
          !message.tool ||
          typeof message.args !== "object" ||
          message.args === null ||
          Array.isArray(message.args)
        )
          throw new Error("call needs a tool name and JSON object");
        return client.callTool(
          { name: message.tool, arguments: message.args },
          undefined,
          { timeout: 45_000 },
        );
      }
      const tools = [];
      const cursors = new Set();
      let cursor;
      do {
        const page = await client.listTools(cursor ? { cursor } : {}, {
          timeout: 20_000,
        });
        tools.push(...page.tools);
        cursor = page.nextCursor;
        if (cursor && cursors.has(cursor))
          throw new Error("Repeated tool cursor");
        if (cursor) cursors.add(cursor);
      } while (cursor && tools.length < 500);
      if (message.operation === "schema") {
        const tool = tools.find((item) => item.name === message.tool);
        if (!tool) throw new Error("Unknown tool");
        return tool;
      }
      return {
        sessionId: id,
        server: name,
        total: tools.length,
        tools: tools.slice(0, 50).map((tool) => ({
          name: tool.name,
          description: (tool.description ?? "").slice(0, 200),
        })),
      };
    }
    server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => {});
      socket.setEncoding("utf8");
      let buffer = "";
      let received = false;
      const inputTimeout = setTimeout(() => socket.destroy(), 5000);
      socket.on("close", () => clearTimeout(inputTimeout));
      socket.on("data", (chunk) => {
        if (received) return;
        buffer += chunk;
        if (Buffer.byteLength(buffer) > MAX) return socket.destroy();
        if (!buffer.includes("\n")) return;
        received = true;
        clearTimeout(inputTimeout);
        let message;
        try {
          message = JSON.parse(buffer.slice(0, buffer.indexOf("\n")));
        } catch {
          socket.end(
            JSON.stringify({ ok: false, error: "Invalid JSON" }) + "\n",
          );
          return;
        }
        if (stopping) {
          socket.end(
            JSON.stringify({ ok: false, error: "Session closing" }) + "\n",
          );
          return;
        }
        busy++;
        if (message.operation !== "status") clearTimeout(idle);
        queue = queue
          .then(async () => {
            try {
              const result = await execute(message);
              const text = safeJson({ ok: true, result });
              if (Buffer.byteLength(text) > MAX)
                throw new Error("Result exceeds 512 KB; narrow the request.");
              socket.end(text + "\n");
            } catch (error) {
              socket.end(safeJson({ ok: false, error: error.message }) + "\n");
            } finally {
              busy--;
              if (
                message.owner === taskOwner &&
                ["tools", "schema", "call"].includes(message.operation)
              )
                idleDeadline = performance.now() + idleMs;
            }
            if (message.operation === "close" && message.owner === taskOwner)
              await stop("explicit");
            else armIdle();
          })
          .catch(() => {
            void stop("worker-error");
          });
      });
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(locations.socket, resolve);
    });
    await chmod(locations.socket, 0o600);
    await writeFile(
      locations.metadata,
      JSON.stringify({
        id,
        server: name,
        owner: taskOwner,
        pid: process.pid,
        idleMs,
        createdAt: Date.now(),
      }),
      { mode: 0o600 },
    );
    clearTimeout(startup);
    idleDeadline = performance.now() + idleMs;
    armIdle();
    process.once("SIGTERM", () => {
      void stop("signal");
    });
    process.once("SIGINT", () => {
      void stop("signal");
    });
    client.onclose = () => {
      void stop("transport-closed");
    };
  } catch (error) {
    clearTimeout(startup);
    await stop("startup-error");
    await writeFile(locations.error, safeJson({ error: error.message }), {
      mode: 0o600,
    });
    await connection?.transport.close();
    process.exitCode = 1;
  }
}
async function run() {
  const [action = "list", name, argument, inputFile] = process.argv.slice(2);
  await prepareRuntime();
  if (action === "__worker") {
    const [id, server, taskOwner, ttl] = process.argv.slice(3);
    if (
      !validId(id) ||
      !taskOwner ||
      !Number.isInteger(Number(ttl)) ||
      Number(ttl) < 100 ||
      Number(ttl) > 3_600_000
    )
      throw new Error("Invalid worker arguments");
    await worker(id, server, taskOwner, Number(ttl));
    return;
  }
  if (action === "list") {
    const registry = await loadRegistry();
    const sessions = [];
    for (const file of await readdir(runtime))
      if (/^[a-f0-9]{24}\.json$/.test(file)) {
        try {
          const meta = await metadata(file.slice(0, -5));
          const live = await request(meta.id, "status");
          sessions.push(live);
        } catch {}
      }
    output({
      mode: "task-session",
      servers: Object.keys(registry.servers ?? {}),
      sessions,
    });
    return;
  }
  if (action === "skills") {
    const result = spawnSync("bb", ["skill", "list", "--json"], {
      encoding: "utf8",
      timeout: 30_000,
    });
    if (result.status !== 0)
      throw new Error("Could not query BB skill catalog");
    const query = (name ?? "").toLowerCase();
    const skills = JSON.parse(result.stdout).skills.filter((skill) =>
      `${skill.name} ${skill.description}`.toLowerCase().includes(query),
    );
    output({
      total: skills.length,
      skills: skills.slice(0, 10).map((skill) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description.slice(0, 180),
      })),
      read: "bb skill show <id>",
    });
    return;
  }
  if (action === "open") {
    const registry = await loadRegistry();
    if (!Object.hasOwn(registry.servers ?? {}, name ?? ""))
      throw new Error("Unknown server");
    const idleMs = Number(process.env.AI_IDE_MCP_IDLE_MS ?? 300_000);
    if (!Number.isInteger(idleMs) || idleMs < 100 || idleMs > 3_600_000)
      throw new Error("Invalid idle timeout");
    const id = randomBytes(12).toString("hex");
    const location = paths(id);
    const child = spawn(
      process.execPath,
      [self, "__worker", id, name, owner, String(idleMs)],
      { detached: true, stdio: "ignore" },
    );
    child.unref();
    let launchError;
    child.once("error", (error) => {
      launchError = error;
    });
    for (const deadline = Date.now() + 46_000; Date.now() < deadline;) {
      if (launchError) throw launchError;
      try {
        const failure = JSON.parse(await readFile(location.error, "utf8"));
        await rm(location.error, { force: true });
        throw new Error(failure.error);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      try {
        const meta = await metadata(id);
        output({
          sessionId: id,
          server: name,
          pid: meta.pid,
          idleMs,
          close: `close ${id}`,
        });
        return;
      } catch (error) {
        if (!error.message.includes("closed or expired")) throw error;
      }
      await delay(100);
    }
    child.kill("SIGTERM");
    throw new Error("MCP startup timed out");
  }
  if (!["tools", "schema", "call", "close", "status"].includes(action))
    throw new Error(
      "Use open <server>, tools/schema/call/status/close <sessionId>, list, skills <query>",
    );
  let args;
  if (action === "call") {
    if (!argument || !inputFile)
      throw new Error("call <sessionId> <tool> <input.json>");
    args = JSON.parse(await readFile(inputFile, "utf8"));
  }
  output(await request(name, action, argument, args));
}
try {
  await run();
} catch (error) {
  process.stderr.write(safeJson({ error: error.message }) + "\n");
  process.exitCode = 1;
}
