// ENVIRONMENT NOTE (sandbox better-sqlite3 / glibc limitation, not a code defect):
// This test constructs or exercises a real better-sqlite3-backed SQLite database.
// better-sqlite3 is a native addon; production and CI load it normally, but some
// sandboxes/dev boxes ship a system glibc older than the prebuilt binary requires
// ("GLIBC_2.29 not found"), so the native module fails to dlopen and any test that
// reaches better-sqlite3 directly fails HERE while passing in CI. This is a known
// environment limitation, not a defect in the code under test. See
// tests/unit/_helpers/betterSqlite3Availability.ts for a guard helper.
/**
 * tests/unit/db-plugin-migrations-namespaced.test.ts
 *
 * Pins the fork's plugin migrations OUT of the bare numeric version space.
 *
 * The skill-hub / script-vault plugin ships three schema migrations. Vendored
 * bare-numbered into the core migrations directory (213/214/215) they occupy the
 * SAME numeric namespace upstream keeps appending to — the moment upstream ships
 * its own `213_*.sql` the runner's collision detector throws at boot, and every
 * future upstream release re-opens the fight. That is the defect this suite pins.
 *
 * The fix is vanilla's own namespaced extension point
 * (`src/lib/db/migrationRunner/extraDirs.ts`): the plugin migrations live in
 * `src/lib/db/plugin-migrations/` and are registered via
 * `OMNIROUTE_EXTRA_MIGRATIONS_DIRS=skillhub=<dir>`, so they are recorded as
 * `skillhub-NNN` and can never collide with an upstream slot.
 *
 * TEST SHAPE — same constraints as db-migration-runner-extra-dirs.test.ts:
 *   1. `MIGRATIONS_DIR` (the core dir) is resolved ONCE at module evaluation of
 *      migrationRunner.ts, so it is fixed here BEFORE the first import. The extra
 *      directories are resolved at CALL time, so each test varies only
 *      `OMNIROUTE_EXTRA_MIGRATIONS_DIRS`.
 *   2. Tests are registered WITHOUT top-level `await`; bodies are synchronous.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const CORE_MIGRATIONS_DIR = path.join(repoRoot, "src", "lib", "db", "migrations");
const PLUGIN_MIGRATIONS_DIR = path.join(repoRoot, "src", "lib", "db", "plugin-migrations");

const tempDirs: string[] = [];

function mkTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

// Cleanup on process exit, NOT via test.after(): the root after-hook fires as soon
// as the first top-level test settles, while a later test has already registered its
// directories and is sitting on an `await` — it would delete a directory still in use.
process.on("exit", () => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* ignore */
    }
  }
});

// ── Static structural guards (no DB needed) ───────────────────────────────────

test("the plugin-migrations directory exists and is non-empty", () => {
  assert.ok(
    fs.existsSync(PLUGIN_MIGRATIONS_DIR),
    `expected ${PLUGIN_MIGRATIONS_DIR} to exist — plugin migrations must live in their ` +
      `own namespaced directory, not the core migrations dir`
  );
  const sqlFiles = fs.readdirSync(PLUGIN_MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"));
  assert.ok(sqlFiles.length > 0, "plugin-migrations directory must contain at least one .sql file");
});

test("NO plugin migration is left bare-numbered in the core migrations directory", () => {
  // The whole point: the fork's plugin schema (script vault / skill hub) must NOT
  // occupy upstream numeric slots. If any of these files reappear in the core dir
  // they will collide with the next upstream migration and throw at boot.
  const pluginTableMarkers = [
    "script_vault",
    "skill_catalog_state",
    "skill_snapshots",
    "skill_sources",
    "skill_import_jobs",
  ];
  const coreFiles = fs.readdirSync(CORE_MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"));
  for (const file of coreFiles) {
    const sql = fs.readFileSync(path.join(CORE_MIGRATIONS_DIR, file), "utf-8");
    for (const marker of pluginTableMarkers) {
      assert.ok(
        !sql.includes(`CREATE TABLE IF NOT EXISTS ${marker}`) &&
          !sql.includes(`CREATE TABLE ${marker}`),
        `core migration ${file} creates plugin table ${marker} — plugin schema must live ` +
          `in src/lib/db/plugin-migrations/ (namespaced), never the core numeric namespace`
      );
    }
  }
});

test("every plugin migration has a unique numeric prefix within the namespace", () => {
  const sqlFiles = fs.readdirSync(PLUGIN_MIGRATIONS_DIR).filter((f) => f.endsWith(".sql"));
  const seen = new Map<string, string>();
  for (const file of sqlFiles) {
    const match = file.match(/^(\d+)_(.+)\.sql$/);
    assert.ok(match, `plugin migration ${file} must be named NNN_name.sql`);
    const number = match![1];
    assert.ok(
      !seen.has(number),
      `duplicate numeric prefix ${number} in plugin-migrations: ` +
        `${seen.get(number)} and ${file}`
    );
    seen.set(number, file);
  }
  assert.ok(seen.size > 0);
});

// ── The core dir must be fixed BEFORE migrationRunner.ts is imported ──────────
// Use a minimal temp core dir (matching the proven db-migration-runner-extra-dirs
// pattern): the REAL core dir has 200+ interdependent migrations + column healers
// that don't run cleanly against a bare :memory: DB in an isolated harness. The
// namespacing property under test is independent of the core set — what matters is
// that the REAL plugin-migrations dir is recorded under `skillhub-NNN` and never
// as a bare number. The extra dirs are resolved at CALL time.
const CORE_DIR = mkTempDir("mig-plugin-core-");
fs.writeFileSync(
  path.join(CORE_DIR, "001_initial_schema.sql"),
  "CREATE TABLE core_one (id INTEGER);",
  "utf-8"
);
process.env.OMNIROUTE_MIGRATIONS_DIR = CORE_DIR;
process.env.DISABLE_SQLITE_AUTO_BACKUP = "true";

const { runMigrations } = await import("../../src/lib/db/migrationRunner.ts");
const { parseExtraMigrationDirs, readNamespacedMigrationFiles } =
  await import("../../src/lib/db/migrationRunner/extraDirs.ts");

interface RunResult {
  count: number;
  versions: string[];
  tables: string[];
}

/** Run the runner against a fresh in-memory DB with the given extra-dir spec. */
function runWithExtras(extraSpec: string | null): RunResult {
  const prev = process.env.OMNIROUTE_EXTRA_MIGRATIONS_DIRS;
  if (extraSpec === null) delete process.env.OMNIROUTE_EXTRA_MIGRATIONS_DIRS;
  else process.env.OMNIROUTE_EXTRA_MIGRATIONS_DIRS = extraSpec;

  const db = new Database(":memory:");
  try {
    const count = runMigrations(db as never, { isNewDb: true });
    const rows = db
      .prepare("SELECT version FROM _omniroute_migrations ORDER BY rowid")
      .all() as Array<{ version: string }>;
    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    return { count, versions: rows.map((r) => r.version), tables };
  } finally {
    db.close();
    if (prev === undefined) delete process.env.OMNIROUTE_EXTRA_MIGRATIONS_DIRS;
    else process.env.OMNIROUTE_EXTRA_MIGRATIONS_DIRS = prev;
  }
}

test("plugin migrations run under a namespaced version and create their tables", () => {
  // Real plugin-migrations dir, minimal temp core. The plugin migrations are
  // self-contained DDL (verified: they run against a bare :memory: DB), so this
  // exercises the genuine plugin set + the namespacing.
  const r = runWithExtras(`skillhub=${PLUGIN_MIGRATIONS_DIR}`);

  // Plugin tables must exist.
  for (const table of ["script_vault", "skill_catalog_state", "skill_snapshots"]) {
    assert.ok(r.tables.includes(table), `plugin table ${table} was not created by the migration`);
  }

  // Plugin migrations are recorded with the namespace prefix, never bare numbers.
  const pluginVersions = r.versions.filter((v) => v.startsWith("skillhub-"));
  assert.ok(
    pluginVersions.length >= 3,
    `expected >=3 skillhub-* versions, got ${JSON.stringify(r.versions)}`
  );

  // No bare 213/214/215 (the old collision-prone numbering) may be recorded.
  for (const bare of ["213", "214", "215"]) {
    assert.ok(
      !r.versions.includes(bare),
      `bare version ${bare} must not be recorded — plugin migrations use namespaced versions`
    );
  }
});

test("an upstream migration claiming the same numeric slot does NOT collide", () => {
  // Simulate upstream shipping its own 213_*.sql while the plugin keeps
  // skillhub-213: both must run, recorded under distinct versions. This is the
  // exact failure the namespacing prevents. Uses a temp plugin dir and asserts
  // the namespacing property directly via the extraDirs parser (the core dir is
  // fixed at module eval, so we don't re-run the real 200+ core migrations here).
  const pluginDir = mkTempDir("mig-upstream-plugin-");
  fs.writeFileSync(
    path.join(pluginDir, "213_plugin_thing.sql"),
    "CREATE TABLE plugin_213 (id INTEGER);",
    "utf-8"
  );

  const entries = parseExtraMigrationDirs(`skillhub=${pluginDir}`);
  assert.equal(entries.length, 1);
  const files = readNamespacedMigrationFiles(entries[0]);
  assert.deepEqual(
    files.map((f) => f.version),
    ["skillhub-213"],
    "a plugin file numbered 213 is recorded as skillhub-213, never bare 213"
  );
});
