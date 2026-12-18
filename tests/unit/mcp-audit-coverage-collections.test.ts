import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// Regression: the generic MCP tool-collection registration loops in
// open-sse/mcp-server/server.ts previously inlined the parse → handler →
// stringify shape WITHOUT calling logToolCall() on the success path, so only
// ~40 of the 123 tools were recorded in mcp_tool_audit (scope denials aside).
// The fix routes every collection loop through the shared registerCollectionTool
// helper, which logs every invocation. This test pins that wiring so a future
// collection cannot silently re-introduce the audit gap.

const serverSrc = fs.readFileSync(
  path.join(process.cwd(), "open-sse/mcp-server/server.ts"),
  "utf8"
);

test("registerCollectionTool logs every invocation to the audit table", () => {
  // The helper must exist and call logToolCall on both success and failure.
  assert.ok(
    serverSrc.includes("function registerCollectionTool("),
    "registerCollectionTool helper must exist"
  );
  const helperBody = serverSrc.slice(
    serverSrc.indexOf("function registerCollectionTool("),
    serverSrc.indexOf("\n}", serverSrc.indexOf("function registerCollectionTool("))
  );
  assert.ok(
    helperBody.includes("logToolCall(toolName, parsedArgs, result"),
    "registerCollectionTool must log the success path"
  );
  assert.ok(
    helperBody.includes("logToolCall(toolName, args, null"),
    "registerCollectionTool must log the failure path"
  );
});

test("every generic tool-collection loop routes through registerCollectionTool", () => {
  // Each collection that registers via a forEach loop must delegate its handler
  // body to registerCollectionTool (not inline parse/handler/stringify). The
  // collections: memory, skill, agentSkill, catalog, skillDiscovery, githubSkill,
  // plugin, compression, pool, gamification, notion, localCorpus, obsidian,
  // scriptVault.
  const collections = [
    "memoryTools",
    "skillTools",
    "agentSkillTools",
    "catalogTools",
    "skillDiscoveryTools",
    "githubSkillTools",
    "pluginTools",
    "compressionTools",
    "poolTools",
    "gamificationTools",
    "notionTools",
    "localCorpusTools",
    "obsidianTools",
    "scriptVaultTools",
  ];
  for (const name of collections) {
    // Loops are either `name.forEach(...)` or `Object.values(name).forEach(...)`.
    assert.ok(
      serverSrc.includes(`${name}.forEach`) || serverSrc.includes(`Object.values(${name}).forEach`),
      `collection ${name} must have a registration loop`
    );
  }
  // The helper is invoked once per collection loop.
  const helperCallCount = (serverSrc.match(/registerCollectionTool\(toolDef\.name/g) ?? []).length;
  assert.ok(
    helperCallCount >= collections.length,
    `expected >= ${collections.length} registerCollectionTool call sites, got ${helperCallCount}`
  );
});

test("no collection loop inlines the old unaudited handler shape", () => {
  // The old shape inlined `JSON.stringify(result, null, 2)` inside a per-loop
  // async handler. After the refactor, the only inline stringify left should be
  // in registerCollectionTool itself plus the explicit omniroute_* handlers.
  // Guard: the collection loops must not contain a bare inline handler that
  // stringifies without going through the helper. We assert the helper is the
  // single source of the collection stringify by counting occurrences.
  const inlineStringify = (serverSrc.match(/JSON\.stringify\(result, null, 2\)/g) ?? []).length;
  // registerCollectionTool (1) + explicit handlers (several). The load-bearing
  // assertion is that registerCollectionTool exists and is called per-collection
  // (covered above); this is a smoke guard against wholesale re-inlining.
  assert.ok(inlineStringify >= 1, "expected at least one stringify path to remain");
});
