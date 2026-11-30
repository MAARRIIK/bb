# On-demand MCP

A task-scoped MCP client that keeps a server connection alive across CLI calls. Requires Node.js with `process.loadEnvFile`, a Unix domain socket, and installed package dependencies. Configure servers under `servers` in `<BB_DATA_DIR>/mcp.json`, or set `AI_IDE_MCP_REGISTRY_FILE`. Without either override, the helper selects `~/.ai-ide/mcp.json` when present and otherwise uses legacy `~/.bb/mcp.json`, using MCP stdio (`command`, `args`, `env`) or streamable HTTP (`url`, `headers`). Optional `~/.bb/mcp.local.json` supplies a `vars` object; `${NAME}` references are expanded from it or the environment. Credentials can be loaded from `~/.ai-ide/tools/on-demand-mcp/credentials.env`, or from the file named by `AI_IDE_MCP_CREDENTIALS_FILE`.

```sh
node tools/on-demand-mcp/on-demand-mcp.mjs list
node tools/on-demand-mcp/on-demand-mcp.mjs open SERVER
node tools/on-demand-mcp/on-demand-mcp.mjs tools SESSION_ID
node tools/on-demand-mcp/on-demand-mcp.mjs schema SESSION_ID TOOL
node tools/on-demand-mcp/on-demand-mcp.mjs call SESSION_ID TOOL input.json
node tools/on-demand-mcp/on-demand-mcp.mjs status SESSION_ID
node tools/on-demand-mcp/on-demand-mcp.mjs close SESSION_ID
node tools/on-demand-mcp/on-demand-mcp.mjs skills QUERY
```

Use one session for related calls and close it when finished. Sessions are bound to `BB_THREAD_ID`, or the current directory when it is unset. The default idle timeout is five minutes; `AI_IDE_MCP_IDLE_MS` can set 100–3600000 ms. Status does not extend the deadline. Output and errors are redacted; avoid storing raw server responses or credentials in the repository.
