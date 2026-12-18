/**
 * GET /api/plugins must merge the compiled-in (built-in) extensions into the
 * response so /dashboard/plugins shows an honest inventory of what is
 * actually installed — including the fork's source-vendored extensions
 * (atomic-topology renderer + skill-hub) that the runtime plugin system
 * cannot represent.
 *
 * Contract:
 * - Built-in entries carry `builtin: true` (UI renders them read-only).
 * - They surface for unfiltered requests and for ?status=active only;
 *   narrower runtime status filters (installed/inactive/error) exclude
 *   them, since "active" is their only honest state.
 * - Runtime DB plugins are never duplicated or reordered into built-ins.
 * - The registry itself declares exactly the two fork extensions with
 *   accurate metadata (name/version/source/controls).
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "omniroute-builtin-ext-"));
const originalDataDir = process.env.DATA_DIR;
process.env.DATA_DIR = TEST_DATA_DIR;

const core = await import("../../src/lib/db/core.ts");
const pluginsDb = await import("../../src/lib/db/plugins.ts");
const registry = await import("../../src/lib/plugins/builtinExtensions.ts");
const { GET } = await import("../../src/app/api/plugins/route.ts");

before(() => {
  pluginsDb.insertPlugin({
    id: "runtime-plugin-builtin-test",
    name: "runtime-plugin-builtin-test",
    version: "1.0.0",
    main: "index.js",
    manifest: {},
    status: "installed",
    pluginDir: "/tmp/runtime-plugin-builtin-test",
  });
});

after(() => {
  core.resetDbInstance();
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

test("registry declares exactly the two fork extensions with accurate metadata", () => {
  const names = registry.BUILTIN_EXTENSIONS.map((e) => e.name).sort();
  assert.deepEqual(names, ["atomic-topology", "skill-hub"]);

  const skillHub = registry.BUILTIN_EXTENSIONS.find((e) => e.name === "skill-hub");
  assert.ok(skillHub, "skill-hub entry must exist");
  assert.equal(skillHub.hasExternalToggle, true, "skill-hub has the real skillsEnabled switch");
  assert.equal(skillHub.controlPath, "/dashboard/skill-hub");
  assert.equal(skillHub.source, "celesrenata/omniroute-plugin-skill-hub");

  const atomic = registry.BUILTIN_EXTENSIONS.find((e) => e.name === "atomic-topology");
  assert.ok(atomic, "atomic-topology entry must exist");
  assert.equal(atomic.hasExternalToggle, false, "atomic-topology has no runtime toggle");
  assert.equal(atomic.source, "celesrenata/omniroute-plugin-atomic-topology");
});

test("toBuiltinPluginView projects the read-only view shape", () => {
  const view = registry.toBuiltinPluginView(registry.BUILTIN_EXTENSIONS[0]);
  assert.equal(view.builtin, true);
  assert.equal(view.status, "active");
  assert.equal(view.enabled, true);
  assert.deepEqual(view.hooks, [], "built-ins have no runtime hooks");
});

test("GET /api/plugins merges built-ins with runtime plugins (unfiltered)", async () => {
  // @ts-ignore - handler accepts NextRequest at runtime
  const res = await GET(new NextRequest("http://localhost:3000/api/plugins"));
  const body = await res.json();
  assert.equal(res.status, 200);

  const builtinNames = body.plugins
    .filter((p: { builtin?: boolean }) => p.builtin)
    .map((p: { name: string }) => p.name);
  assert.deepEqual(builtinNames.sort(), ["atomic-topology", "skill-hub"]);

  const runtime = body.plugins.find(
    (p: { name: string }) => p.name === "runtime-plugin-builtin-test"
  );
  assert.ok(runtime, "runtime DB plugin must still be listed");
  assert.equal(runtime.builtin, undefined, "runtime plugins must not be flagged builtin");
});

test("?status=active includes built-ins; narrower filters exclude them", async () => {
  // @ts-ignore
  const resActive = await GET(new NextRequest("http://localhost:3000/api/plugins?status=active"));
  const bodyActive = await resActive.json();
  assert.equal(resActive.status, 200);
  assert.ok(
    bodyActive.plugins.some((p: { builtin?: boolean }) => p.builtin),
    "built-ins must appear for ?status=active"
  );

  // @ts-ignore
  const resInstalled = await GET(
    new NextRequest("http://localhost:3000/api/plugins?status=installed")
  );
  const bodyInstalled = await resInstalled.json();
  assert.equal(resInstalled.status, 200);
  assert.ok(
    bodyInstalled.plugins.every((p: { builtin?: boolean }) => !p.builtin),
    "built-ins must not appear under ?status=installed"
  );
  assert.ok(
    bodyInstalled.plugins.some((p: { name: string }) => p.name === "runtime-plugin-builtin-test"),
    "the installed runtime plugin must still appear"
  );
});
