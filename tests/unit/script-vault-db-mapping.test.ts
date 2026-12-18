/**
 * Regression guard for the Script Vault data layer (plugin: skill-hub).
 *
 * The fork shipped `src/lib/db/scripts.ts` with snake_case/camelCase
 * mismatches that were never exercised (no test ever called these functions):
 *
 * 1. `ScriptCreateSchema` required `id`, but `createScript()` generates the
 *    id when absent — every id-less create (the import path) threw ZodError.
 * 2. `INSERT ... ON CONFLICT DO NOTHING` has no RETURNING, so `.get()`
 *    threw "This statement does not return data. Use run() instead".
 * 3. Every read path did `SELECT * ... as Script` — raw rows use snake_case
 *    columns (created_by, install_count, script_content, created_at,
 *    updated_at) while the `Script` interface is camelCase, so
 *    `createdBy`/`installCount`/`scriptContent` came back `undefined` from
 *    create/get/list/search.
 * 4. `updateScript()` built its SET clause from raw camelCase keys —
 *    `{ scriptContent: ... }` produced `SET scriptContent = ?` → SQLite
 *    "no such column" error.
 *
 * This test asserts the full lifecycle round-trips through the DB layer.
 *
 * Self-isolating: DATA_DIR points at a fresh temp dir before any `@/lib/db/*`
 * module loads.
 */
import { describe, it, after } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "script-vault-db-"));
process.env.DATA_DIR = TEST_DATA_DIR;

const {
  createScript,
  getScript,
  getScriptByVersion,
  listScripts,
  searchScripts,
  updateScript,
  incrementInstallCount,
  deleteScript,
} = await import("../../src/lib/db/scripts.ts");
const { resetDbInstance } = await import("../../src/lib/db/core.ts");

const baseScript = {
  name: "audit-script",
  version: "1.0.0",
  description: "audit regression script",
  scriptContent: "#!/bin/sh\necho hello",
  hash: "abc123",
  metadata: JSON.stringify({ tags: "audit", category: "general" }),
  createdBy: "audit-session",
  tags: "audit,test",
  status: "active" as const,
  installCount: 0,
};

describe("script vault db layer — camelCase/snake_case mapping round-trip", () => {
  after(() => {
    resetDbInstance();
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("createScript without an id generates one (bug 1: schema required id)", async () => {
    const created = await createScript({ ...baseScript } as never);
    assert.ok(created.id, "createScript must generate an id when none is passed");
    assert.strictEqual(created.name, "audit-script");
  });

  it("createScript maps row columns back to camelCase (bug 3: SELECT * cast)", async () => {
    const created = await createScript({
      ...baseScript,
      name: "audit-script-2",
      version: "1.0.0",
    } as never);
    assert.strictEqual(
      created.scriptContent,
      baseScript.scriptContent,
      "scriptContent must round-trip"
    );
    assert.strictEqual(created.createdBy, "audit-session", "createdBy must map from created_by");
    assert.strictEqual(created.installCount, 0, "installCount must map from install_count");
    assert.ok(created.createdAt, "createdAt must map from created_at");
    assert.ok(created.updatedAt, "updatedAt must map from updated_at");
  });

  it("duplicate name+version is rejected without throwing 'does not return data' (bug 2)", async () => {
    await assert.rejects(
      () => createScript({ ...baseScript, name: "audit-script", version: "1.0.0" } as never),
      /already exists/
    );
  });

  it("getScript / getScriptByVersion map camelCase fields", async () => {
    const created = await createScript({
      ...baseScript,
      name: "audit-get",
      version: "2.0.0",
    } as never);
    const byId = await getScript(created.id);
    assert.ok(byId, "getScript must find the row");
    assert.strictEqual(byId!.createdBy, "audit-session");
    assert.strictEqual(byId!.scriptContent, baseScript.scriptContent);

    const byVersion = await getScriptByVersion("audit-get", "2.0.0");
    assert.ok(byVersion, "getScriptByVersion must find the row");
    assert.strictEqual(byVersion!.id, created.id);
  });

  it("listScripts / searchScripts map camelCase fields", async () => {
    const list = await listScripts({ query: "audit-script", limit: 10, offset: 0 });
    assert.ok(list.total >= 1, "listScripts must find the seeded rows");
    const row = list.scripts.find((s) => s.name === "audit-script");
    assert.ok(row, "seeded script must be in the list");
    assert.strictEqual(row!.createdBy, "audit-session");
    assert.strictEqual(row!.installCount, 0);

    const found = await searchScripts("audit-script", 20);
    assert.ok(found.length >= 1, "searchScripts must find the seeded row");
    assert.ok(
      found.every((s) => typeof s.createdBy === "string"),
      "search rows must map createdBy"
    );
  });

  it("updateScript with camelCase keys updates the right columns (bug 4)", async () => {
    const created = await createScript({
      ...baseScript,
      name: "audit-update",
      version: "1.0.0",
    } as never);
    const updated = await updateScript(created.id, {
      description: "updated description",
      scriptContent: "#!/bin/sh\necho updated",
    });
    assert.ok(updated, "updateScript must return the updated row");
    assert.strictEqual(updated!.description, "updated description");
    assert.strictEqual(updated!.scriptContent, "#!/bin/sh\necho updated");
    assert.strictEqual(updated!.createdBy, "audit-session", "untouched fields must survive");
  });

  it("incrementInstallCount bumps install_count and the row reflects it", async () => {
    const created = await createScript({
      ...baseScript,
      name: "audit-inc",
      version: "1.0.0",
    } as never);
    const bumped = await incrementInstallCount(created.id);
    assert.strictEqual(bumped, true);
    const reread = await getScript(created.id);
    assert.strictEqual(reread!.installCount, 1);
  });

  it("deleteScript removes the row", async () => {
    const created = await createScript({
      ...baseScript,
      name: "audit-del",
      version: "1.0.0",
    } as never);
    const deleted = await deleteScript(created.id);
    assert.strictEqual(deleted, true);
    const gone = await getScript(created.id);
    assert.strictEqual(gone, null);
  });
});
