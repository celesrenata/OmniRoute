/**
 * GET /api/plugins must be exempt from the LOCAL_ONLY gate for safe read
 * methods; every write method stays loopback-only.
 *
 * Why: the dashboard's /dashboard/plugins page fetches GET /api/plugins.
 * With the whole /api/plugins prefix LOCAL_ONLY (Hard Rules #15/#17 — the
 * family spawns child processes for scan/install/activate), a remote (non-
 * loopback) dashboard silently received 403 and rendered the false empty
 * state "No plugins installed".
 *
 * The exemption rule (routeGuard.ts LOCAL_ONLY_API_GET_EXEMPTIONS doc):
 * a path qualifies only when the READ methods perform NO child-process
 * spawn and expose NO privileged mutation. GET /api/plugins is a pure
 * SELECT over the plugins table (src/lib/db/plugins.ts listPlugins) plus
 * the compiled-in built-in extensions list (src/lib/plugins/
 * builtinExtensions.ts) — no spawn, no mutation. POST (install), POST
 * /scan, POST /activate, POST /deactivate, DELETE /api/plugins/[name] all
 * remain local-only.
 *
 * Precedent: /api/mcp/audit (#13941) — read-only SQLite queries exempt,
 * transport/spawn siblings stay local-only.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isLocalOnlyPath,
  LOCAL_ONLY_API_GET_EXEMPTIONS,
  LOCAL_ONLY_API_PREFIXES,
} from "../../src/server/authz/routeGuard.ts";

test("/api/plugins is GET-exempt for safe read methods", () => {
  assert.equal(isLocalOnlyPath("/api/plugins", "GET"), false);
  assert.equal(isLocalOnlyPath("/api/plugins", "HEAD"), false);
  assert.equal(isLocalOnlyPath("/api/plugins", "OPTIONS"), false);
});

test("/api/plugins write methods remain local-only (install/activate spawn)", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal(
      isLocalOnlyPath("/api/plugins", method),
      true,
      `${method} /api/plugins must stay local-only`
    );
  }
});

test("sub-paths of /api/plugins stay local-only for every method (prefix match preserved)", () => {
  // Exact-match exemption semantics: the GET exemption must NOT open
  // /api/plugins/scan, /api/plugins/marketplace, /api/plugins/[name]/...
  for (const sub of [
    "/api/plugins/scan",
    "/api/plugins/marketplace",
    "/api/plugins/langfuse",
    "/api/plugins/langfuse/activate",
    "/api/plugins/langfuse/config",
  ]) {
    assert.equal(isLocalOnlyPath(sub, "GET"), true, `GET ${sub} must stay local-only`);
    assert.equal(isLocalOnlyPath(sub, "POST"), true, `POST ${sub} must stay local-only`);
  }
});

test("no-method call (security-scan default) stays conservative: local-only", () => {
  assert.equal(isLocalOnlyPath("/api/plugins"), true);
});

test("the bare /api/plugins path is in the GET exemption set and still in the prefix list", () => {
  assert.ok(
    LOCAL_ONLY_API_GET_EXEMPTIONS.has("/api/plugins"),
    "/api/plugins must be in LOCAL_ONLY_API_GET_EXEMPTIONS"
  );
  // The prefix entry stays so write methods and sub-paths remain gated.
  assert.ok(LOCAL_ONLY_API_PREFIXES.includes("/api/plugins"));
});
