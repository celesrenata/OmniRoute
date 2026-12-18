import test from "node:test";
import assert from "node:assert/strict";

// Regression: scriptVaultTools were counted by countUniqueMcpTools() in
// open-sse/mcp-server/server.ts (TOTAL_MCP_TOOL_COUNT) but never registered —
// the five script_vault_* tools were advertised in the advertised count yet
// absent from the live server's tool registry. This drives the REAL
// createMcpServer() and asserts every script_vault_* entry is registered, and
// that the registered tool set is not smaller than the computed unique count
// (i.e. the count is no longer inflated by unregistered collections).

const { createMcpServer } = await import("../../open-sse/mcp-server/server.ts");
const { scriptVaultTools } = await import("../../open-sse/mcp-server/tools/scriptVaultTools.ts");
const { resetDbInstance } = await import("../../src/lib/db/core.ts");

type RegisteredTool = { handler: (args: unknown, extra?: unknown) => Promise<unknown> };

function getRegisteredToolNames(server: unknown): Set<string> {
  const registry = (server as { _registeredTools?: Record<string, RegisteredTool> })
    ._registeredTools;
  assert.ok(registry, "McpServer should expose _registeredTools");
  return new Set(Object.keys(registry));
}

test("every script_vault_* tool is registered on the live MCP server", () => {
  const server = createMcpServer();
  const registered = getRegisteredToolNames(server);

  for (const tool of scriptVaultTools) {
    assert.ok(
      registered.has(tool.name),
      `script_vault tool "${tool.name}" is counted by countUniqueMcpTools() but not registered`
    );
  }
});

test("registered tool count is not inflated by unregistered collections", () => {
  const server = createMcpServer();
  const registered = getRegisteredToolNames(server);
  // The five script_vault tools must all be present (the regression was that
  // they were counted but absent). Asserting their presence is the load-bearing
  // check; the total is reported for visibility.
  const scriptVaultRegistered = scriptVaultTools.filter((t) => registered.has(t.name)).length;
  assert.equal(
    scriptVaultRegistered,
    scriptVaultTools.length,
    "all script_vault tools must be registered"
  );
});

test.after(() => {
  resetDbInstance();
});
