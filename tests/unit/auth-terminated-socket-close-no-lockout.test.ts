/**
 * TDD (Hard Rule #18) — the 2026-12-25/26 planner `terminated` incident.
 *
 * Live evidence (pod omniroute-669c9b869-*): a long single-slot llama-cpp
 * request streamed its first content at ~525s, the combo logged success
 * (terminal 200) at header/readiness level, the local proxy finished cleanly
 * (200, finish=tool_calls) — then undici destroyed the body socket ~17s later
 * with `TypeError: terminated`. That surfaced as a mid-stream 502 whose
 * message is the bare transport word "terminated", and
 * `markAccountUnavailable` classified it as a model-scoped server error:
 *
 *   Model-only lockout for llama-cpp:deepseek-v4.1-flash-1017-gsq-rco-coder
 *   — 502 server_error 3s (failureCount=1, connection stays active)
 *
 * A transient socket close between the proxy and OmniRoute is NOT a signal
 * about the model's health. Benching the single-slot model for the whole
 * window made every LATER request skip the target ("all targets were
 * skipped") — the same state-poisoning class as the capacity-busy 503
 * (capacity-queue-503.test.ts). The fix mirrors the existing
 * `isSyntheticEmptyStreamFailure` carve-out: a transient socket-close 5xx is
 * recorded for observability but must NOT lock the model out.
 *
 * Harness mirrors tests/unit/auth-disable-cooling-2997.test.ts (temp DATA_DIR,
 * real markAccountUnavailable, in-memory model-lockout assertions).
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "omniroute-terminated-no-lockout-"));
process.env.DATA_DIR = TEST_DATA_DIR;

const core = await import("../../src/lib/db/core.ts");
const providersDb = await import("../../src/lib/db/providers.ts");
const auth = await import("../../src/sse/services/auth.ts");
const { clearAllModelLockouts, isModelLocked, getModelLockoutInfo } =
  await import("../../open-sse/services/accountFallback.ts");

const PROVIDER = "llama-cpp";
const MODEL = "deepseek-v4.1-flash-1017-gsq-rco-coder";

async function resetStorage() {
  core.resetDbInstance();
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  fs.mkdirSync(TEST_DATA_DIR, { recursive: true });
}

async function seedLlamaCpp() {
  return providersDb.createProviderConnection({
    provider: PROVIDER,
    authType: "apikey",
    apiKey: "sk-no-key-required",
    isActive: true,
    testStatus: "active",
  });
}

test.after(() => {
  clearAllModelLockouts();
  core.resetDbInstance();
  fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test("a mid-stream `terminated` socket-close 502 must NOT record a model lockout", async () => {
  await resetStorage();
  clearAllModelLockouts();
  const conn = await seedLlamaCpp();
  const connectionId = (conn as { id: string }).id;

  const result = await auth.markAccountUnavailable(
    connectionId,
    502,
    "terminated",
    PROVIDER,
    MODEL
  );

  // The model is healthy — the socket merely dropped after the response was
  // produced. No lockout may be recorded, or every later request skips this
  // single-slot target for the whole cooldown window.
  assert.equal(
    isModelLocked(PROVIDER, connectionId, MODEL),
    false,
    "a transient `terminated` socket-close 502 must not lock the model out"
  );
  assert.equal(
    getModelLockoutInfo(PROVIDER, connectionId, MODEL),
    null,
    "no lockout info may be recorded for a transient socket close"
  );
  // The request still falls through (combo/client can retry the healthy model),
  // but with NO cooldown — the model stays immediately eligible.
  assert.equal(result.shouldFallback, true);
  assert.equal(result.cooldownMs, 0, "a transient socket close must not cool the model");
});

test("a genuine upstream 502 STILL records a model lockout (no regression)", async () => {
  await resetStorage();
  clearAllModelLockouts();
  const conn = await seedLlamaCpp();
  const connectionId = (conn as { id: string }).id;

  await auth.markAccountUnavailable(connectionId, 502, "Bad gateway", PROVIDER, MODEL);

  // A real provider 502 (not a transport socket close) keeps the pre-existing
  // model-lockout path — the carve-out is narrow to the socket-close family.
  assert.equal(
    isModelLocked(PROVIDER, connectionId, MODEL),
    true,
    "a genuine upstream 502 must still lock the model out"
  );
});

test("the socket-close family is recognised across its transport signatures", async () => {
  await resetStorage();
  clearAllModelLockouts();

  const signatures = [
    "terminated",
    "TypeError: terminated",
    "socket hang up",
    "other side closed",
    "read ECONNRESET",
    "UND_ERR_SOCKET",
  ];
  for (const message of signatures) {
    clearAllModelLockouts();
    const conn = await seedLlamaCpp();
    const connectionId = (conn as { id: string }).id;
    await auth.markAccountUnavailable(connectionId, 502, message, PROVIDER, MODEL);
    assert.equal(
      isModelLocked(PROVIDER, connectionId, MODEL),
      false,
      `socket-close signature ${JSON.stringify(message)} must not lock the model out`
    );
  }
});
