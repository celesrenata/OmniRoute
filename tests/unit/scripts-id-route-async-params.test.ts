/**
 * Regression guard for the Script Vault [id] route — Next 16 async params.
 *
 * Next 16 passes dynamic-route `params` as a Promise; the fork-origin route
 * handlers used the old synchronous `{ params }: { params: { id: string } }`
 * destructure, so `params.id` was undefined at runtime and every
 * GET/PUT/DELETE /api/scripts/[id] call hit the "Script not found" branch.
 *
 * These tests call the handlers the way Next 16 does — with a Promise params —
 * and assert the id is resolved correctly.
 *
 * Self-isolating: DATA_DIR points at a fresh temp dir before any `@/lib/db/*`
 * module loads.
 */
import { describe, it, after, beforeEach } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scripts-id-route-"));
process.env.DATA_DIR = TEST_DATA_DIR;

const core = await import("../../src/lib/db/core.ts");
const { createScript } = await import("../../src/lib/db/scripts.ts");
const route = await import("../../src/app/api/scripts/[id]/route.ts");

function makeRequest(method: string, url: string, body?: unknown): Request {
  return new Request(`http://localhost:3000${url}`, {
    method,
    ...(body !== undefined
      ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } }
      : {}),
  });
}

describe("scripts [id] route — Next 16 async params resolution", () => {
  beforeEach(() => {
    core.resetDbInstance();
  });

  after(() => {
    core.resetDbInstance();
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("GET resolves the id from a Promise params and returns the script", async () => {
    const created = await createScript({
      name: "route-audit",
      version: "1.0.0",
      description: "route audit",
      scriptContent: "#!/bin/sh\necho hi",
      hash: "abc",
      metadata: "{}",
      createdBy: "audit",
      tags: "audit",
      status: "active",
      installCount: 0,
    } as never);

    // Next 16 contract: params is a Promise.
    const res = await route.GET(makeRequest("GET", `/api/scripts/${created.id}`), {
      params: Promise.resolve({ id: created.id }),
    } as never);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.id, created.id);
    assert.strictEqual(body.name, "route-audit");
    assert.strictEqual(body.createdBy, "audit");
  });

  it("PUT resolves the id and applies the update", async () => {
    const created = await createScript({
      name: "route-audit-put",
      version: "1.0.0",
      description: "before",
      scriptContent: "#!/bin/sh\necho hi",
      hash: "abc",
      metadata: "{}",
      createdBy: "audit",
      tags: "audit",
      status: "active",
      installCount: 0,
    } as never);

    const res = await route.PUT(
      makeRequest("PUT", `/api/scripts/${created.id}`, { description: "after" }),
      { params: Promise.resolve({ id: created.id }) } as never
    );
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.description, "after");
    assert.strictEqual(body.id, created.id);
  });

  it("DELETE resolves the id and removes the script", async () => {
    const created = await createScript({
      name: "route-audit-del",
      version: "1.0.0",
      description: "to delete",
      scriptContent: "#!/bin/sh\necho hi",
      hash: "abc",
      metadata: "{}",
      createdBy: "audit",
      tags: "audit",
      status: "active",
      installCount: 0,
    } as never);

    const res = await route.DELETE(makeRequest("DELETE", `/api/scripts/${created.id}`), {
      params: Promise.resolve({ id: created.id }),
    } as never);
    assert.strictEqual(res.status, 200);
    const body = await res.json();
    assert.strictEqual(body.message, "Script deleted successfully");

    const gone = await route.GET(makeRequest("GET", `/api/scripts/${created.id}`), {
      params: Promise.resolve({ id: created.id }),
    } as never);
    assert.strictEqual(gone.status, 404);
  });
});
