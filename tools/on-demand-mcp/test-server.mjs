import readline from "node:readline";

const input = readline.createInterface({ input: process.stdin });
input.on("line", async (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  let result;
  if (message.method === "initialize")
    result = {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "fixture", version: "1" },
    };
  else if (message.method === "tools/call") {
    await new Promise((resolve) => setTimeout(resolve, 500));
    result = { content: [{ type: "text", text: "done" }] };
  } else result = { tools: [] };
  process.stdout.write(
    JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\n",
  );
});
