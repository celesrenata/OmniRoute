/**
 * Capacity-queue TDD (Hard Rule #18) — the 2026-12-25 planner incident.
 *
 * Live evidence: a single-slot llama-cpp returned its OWN busy message
 *   `[503]: deepseek-v41-1017 is at capacity (1/1)`
 * while grinding a 291k-token prompt. OmniRoute classified that 503 as a plain
 * SERVER_ERROR → model-only lockout (3s) + target skip → "All models failed" →
 * cascade into tier-3. One busy single-slot model took the whole planner path
 * down across all replicas.
 *
 * Tolerant behavior (operator decision: pure queue): a capacity-busy 503 is a
 * "the model is busy, try again later" signal, NOT a model failure. The loop
 * must retry the SAME target with bounded backoff (a real queue) instead of
 * lockout+skip+cascade. The retry delay bounds the queue (no hot-loop); the
 * existing global-attempt cap bounds total time.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type {
  AttemptLoopDeps,
  AttemptLoopState,
} from "../../../open-sse/services/combo/attemptLoopTypes.ts";
import type { ResolvedComboTarget } from "../../../open-sse/services/combo/types.ts";
import {
  clearAllModelLockouts,
  getModelLockoutInfo,
  isModelLocked,
} from "../../../open-sse/services/accountFallback.ts";
import { clearCooldownState } from "../../../open-sse/services/providerCooldownTracker.ts";

function emptyState(overrides: Partial<AttemptLoopState> = {}): AttemptLoopState {
  return {
    orderedTargets: [],
    fallbackCount: 0,
    recordedAttempts: 0,
    comboErrors: [],
    lastError: null,
    lastStatus: null,
    earliestRetryAfter: null,
    comboExpired: false,
    exhaustedProviders: new Set(),
    exhaustedConnections: new Set(),
    transientRateLimitedProviders: new Set(),
    abortControllers: new Map([[0, new AbortController()]]),
    dispatchedTargets: new Set(),
    targetFailureTrust: new Map(),
    comboAttemptOrder: [],
    skippedForCircuitOpen: false,
    earliestCircuitOpenRetryMs: 0,
    globalAttempts: 0,
    observedFailure: false,
    allObservedFailuresQuota: true,
    observeFailure() {},
    ...overrides,
  };
}

function baseDeps(overrides: Partial<AttemptLoopDeps> = {}): AttemptLoopDeps {
  return {
    strategy: "priority",
    combo: { name: "pool/tier1/planner", models: [] },
    config: {},
    log: { info() {}, warn() {}, debug() {}, error() {} },
    settings: null,
    resilienceSettings: {
      providerCooldown: { enabled: false },
    } as AttemptLoopDeps["resilienceSettings"],
    sticky: { targets: [], messageHash: null, stuck: false },
    effectiveSessionId: null,
    preScreenMap: new Map(),
    quotaCutoffResetWindowConfig: {} as AttemptLoopDeps["quotaCutoffResetWindowConfig"],
    maxRetries: 2,
    traceInvocationId: "inv-capacity",
    clientRequestedStream: false,
    handleSingleModelWithTimeout: async () => {
      throw new Error("handleSingleModel must be stubbed");
    },
    body: { messages: [{ role: "user", content: "hi" }] },
    startTime: Date.now(),
    releaseStickyPinOnFailure() {},
    clearStaleLKGP() {},
    ...overrides,
  };
}

function llamaTarget(): ResolvedComboTarget {
  return {
    kind: "model",
    stepId: "s1",
    executionKey: "ek-llama",
    modelStr: "llama-cpp/deepseek-v4.1-flash-1017-gsq-rco-coder",
    provider: "llama-cpp",
    providerId: null,
    connectionId: "3f570b5c-9dde-4564-9fff-bbedaeea6305",
    weight: 1,
    label: null,
  };
}

// The EXACT live body: llama-cpp's own busy message, wrapped by formatProviderError
// as "[503]: deepseek-v41-1017 is at capacity (1/1)".
function capacity503(): Response {
  return new Response("[503]: deepseek-v41-1017 is at capacity (1/1)", {
    status: 503,
    headers: {
      "content-type": "text/plain",
      "x-omniroute-selected-connection-id": "3f570b5c-9dde-4564-9fff-bbedaeea6305",
    },
  });
}

test("capacity-busy 503 retries the same target (queue) instead of lockout+skip", async () => {
  clearAllModelLockouts();
  clearCooldownState();

  const { executeTargetAttempt } =
    await import("../../../open-sse/services/combo/executeTargetAttempt.ts");

  let attempts = 0;
  const target = llamaTarget();
  const deps = baseDeps({
    maxRetries: 2,
    // Tiny retry delay so the queue's exponential backoff (retryDelayMs * 2^n,
    // capped at 30s) stays fast in CI. Production uses the combo default (2s).
    config: { retryDelayMs: 1 },
    // Model lockout enabled + 503 in errorCodes — exactly the live config that
    // produced the 3s lockout + skip + cascade.
    settings: {
      modelLockout: {
        enabled: true,
        errorCodes: [403, 404, 429, 502, 503, 504],
        baseCooldownMs: 3000,
        maxCooldownMs: 3000,
      },
    },
    handleSingleModelWithTimeout: async () => {
      attempts += 1;
      return capacity503();
    },
  });
  const state = emptyState({
    orderedTargets: [target],
    abortControllers: new Map([[0, new AbortController()]]),
  });

  const result = await executeTargetAttempt({
    index: 0,
    state,
    deps,
    targetForAttempt: target,
    profile: {},
    protectedPriorityTarget: false,
  });

  // The queue must have retried the SAME target (maxRetries=2 → 3 attempts),
  // not given up after one capacity-503.
  assert.equal(
    attempts,
    3,
    `capacity-503 must queue/retry the same target, got ${attempts} attempts`
  );
  // No model lockout may be recorded for a transient capacity-busy 503 — the
  // model is BUSY, not broken. Locking it benches every later request for the
  // whole busy window (the live 3s lockout → cascade).
  assert.equal(
    getModelLockoutInfo("llama-cpp", target.connectionId, "deepseek-v4.1-flash-1017-gsq-rco-coder"),
    null,
    "a capacity-busy 503 must not record a model lockout"
  );
  assert.equal(
    isModelLocked("llama-cpp", target.connectionId, "deepseek-v4.1-flash-1017-gsq-rco-coder"),
    false
  );
  // The loop returns null (exhausted its queue) rather than cascading to a
  // fallback target — there is no fallback here, and a busy model is not a
  // cascade trigger.
  assert.equal(result, null);
});

test("a non-capacity 503 still lockouts (no regression on the failure path)", async () => {
  clearAllModelLockouts();
  clearCooldownState();

  const { executeTargetAttempt } =
    await import("../../../open-sse/services/combo/executeTargetAttempt.ts");

  let attempts = 0;
  const target = llamaTarget();
  const deps = baseDeps({
    maxRetries: 2,
    settings: {
      modelLockout: {
        enabled: true,
        errorCodes: [403, 404, 429, 502, 503, 504],
        baseCooldownMs: 3000,
        maxCooldownMs: 3000,
      },
    },
    handleSingleModelWithTimeout: async () => {
      attempts += 1;
      return new Response("internal server error", {
        status: 503,
        headers: { "x-omniroute-selected-connection-id": target.connectionId },
      });
    },
  });
  const state = emptyState({
    orderedTargets: [target],
    abortControllers: new Map([[0, new AbortController()]]),
  });

  await executeTargetAttempt({
    index: 0,
    state,
    deps,
    targetForAttempt: target,
    profile: {},
    protectedPriorityTarget: false,
  });

  // A genuine 503 (not a capacity-busy signal) must still lock the model out —
  // the queue fix must not swallow real upstream failures.
  assert.ok(
    isModelLocked("llama-cpp", target.connectionId, "deepseek-v4.1-flash-1017-gsq-rco-coder"),
    "a non-capacity 503 must still record a model lockout"
  );
  assert.ok(attempts >= 1);
});
