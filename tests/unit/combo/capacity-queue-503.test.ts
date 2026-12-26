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
    // The queue is independent of maxRetries: with the default budget (8) it
    // runs 1 initial dispatch + 8 queued retries = 9 attempts.
    config: { retryDelayMs: 1, capacityQueueMaxRetries: 2 },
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

  // The queue must have retried the SAME target (capacityQueueMaxRetries=2 →
  // 1 initial dispatch + 2 queued retries = 3 attempts), not given up after
  // one capacity-503.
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

test("capacity queue is NOT bounded by maxRetries (fleet runs maxRetries=1)", async () => {
  clearAllModelLockouts();
  clearCooldownState();

  const { executeTargetAttempt } =
    await import("../../../open-sse/services/combo/executeTargetAttempt.ts");

  // The live fleet runs combos with maxRetries=1 (DEFAULT_COMBO_CONFIG). The
  // capacity queue must survive that: a single-slot model busy for several
  // queue windows must still be retried the full capacityQueueMaxRetries times,
  // not cut off after maxRetries loop iterations (2026-12-25 22:20 incident:
  // every log line showed "queuing (attempt 1/8)" then terminal 503 — the
  // queue never got past attempt 1 because it was chained onto the retry loop).
  let attempts = 0;
  const target = llamaTarget();
  const deps = baseDeps({
    maxRetries: 1, // fleet default — the queue must not inherit this bound
    config: {
      retryDelayMs: 1,
      capacityQueueMaxRetries: 4,
      capacityQueueBudgetMs: 60_000,
    },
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

  // 1 initial dispatch + 4 queued retries = 5 attempts total.
  assert.equal(
    attempts,
    5,
    `capacity queue must run its full retry budget independent of maxRetries, got ${attempts} attempts`
  );
  assert.equal(result, null);
  assert.equal(
    isModelLocked("llama-cpp", target.connectionId, "deepseek-v4.1-flash-1017-gsq-rco-coder"),
    false,
    "a capacity-busy 503 must not record a model lockout"
  );
});

test("capacity queue gives up cleanly when the budget expires (dead model)", async () => {
  clearAllModelLockouts();
  clearCooldownState();

  const { executeTargetAttempt } =
    await import("../../../open-sse/services/combo/executeTargetAttempt.ts");

  // Budget of ~0ms: the queue must stop after the first attempt and fall
  // through to the normal failure path (not queue forever on a dead model).
  let attempts = 0;
  const target = llamaTarget();
  const deps = baseDeps({
    maxRetries: 1,
    config: { retryDelayMs: 1, capacityQueueMaxRetries: 8, capacityQueueBudgetMs: 0 },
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

  assert.equal(attempts, 1, "budget=0 must not queue; one dispatch then give up");
  // Budget exhausted → the normal failure path applies: the target records
  // its failure and the model gets locked out (genuinely-dead fallback).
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

test("capacity-busy 503 never records a model lockout even when the queue budget is spent", async () => {
  clearAllModelLockouts();
  clearCooldownState();

  const { executeTargetAttempt } =
    await import("../../../open-sse/services/combo/executeTargetAttempt.ts");

  // Budget fully spent → fall through to the ordinary failure path. The
  // capacity-busy signal must STILL not lock the model out there: a recorded
  // busy-lockout benches every later request pre-dispatch ("all targets were
  // skipped", 2026-12-25 22:20 incident). The busy signal is a queue signal
  // at every point in the loop, not a failure signal at any of them.
  const target = llamaTarget();
  const deps = baseDeps({
    maxRetries: 1,
    config: { retryDelayMs: 1, capacityQueueBudgetMs: 0, capacityQueueMaxRetries: 8 },
    settings: {
      modelLockout: {
        enabled: true,
        errorCodes: [403, 404, 429, 502, 503, 504],
        baseCooldownMs: 3000,
        maxCooldownMs: 3000,
      },
    },
    handleSingleModelWithTimeout: async () => capacity503(),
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

  assert.equal(
    getModelLockoutInfo("llama-cpp", target.connectionId, "deepseek-v4.1-flash-1017-gsq-rco-coder"),
    null,
    "a capacity-busy 503 must never record a model lockout — even on the fall-through path"
  );
  assert.equal(
    isModelLocked("llama-cpp", target.connectionId, "deepseek-v4.1-flash-1017-gsq-rco-coder"),
    false,
    "a capacity-busy 503 must never leave the model locked out for later requests"
  );
});

test("AUTH layer: capacity-busy 503 never records a model lockout (markAccountUnavailable)", async () => {
  clearAllModelLockouts();
  clearCooldownState();

  // The live cascade came from the dispatch layer, not the combo loop: every
  // busy 503 fired `Model-only lockout ... 503 server_error 3s` from
  // markAccountUnavailable (AUTH tag) BEFORE the combo loop even queued —
  // see the 2026-12-25 22:20:55.612/.621 log pair. That lockout is what made
  // LATER requests skip the target pre-dispatch ("all targets were skipped").
  const auth = await import("../../../src/sse/services/auth.ts");

  const result = await auth.markAccountUnavailable(
    "3f570b5c-9dde-4564-9fff-bbedaeea6305",
    503,
    "[503]: deepseek-v41-1017 is at capacity (1/1)",
    "llama-cpp",
    "deepseek-v4.1-flash-1017-gsq-rco-coder"
  );

  assert.equal(result.shouldFallback, true, "the caller must still rotate/queue on a busy signal");
  assert.equal(
    getModelLockoutInfo(
      "llama-cpp",
      "3f570b5c-9dde-4564-9fff-bbedaeea6305",
      "deepseek-v4.1-flash-1017-gsq-rco-coder"
    ),
    null,
    "a capacity-busy 503 must not record a model lockout in the AUTH layer either"
  );
  assert.equal(
    isModelLocked(
      "llama-cpp",
      "3f570b5c-9dde-4564-9fff-bbedaeea6305",
      "deepseek-v4.1-flash-1017-gsq-rco-coder"
    ),
    false
  );
});

test("AUTH layer: a non-capacity 503 still records a model lockout (no regression)", async () => {
  clearAllModelLockouts();
  clearCooldownState();

  const auth = await import("../../../src/sse/services/auth.ts");

  const result = await auth.markAccountUnavailable(
    "3f570b5c-9dde-4564-9fff-bbedaeea6305",
    503,
    "internal server error",
    "llama-cpp",
    "deepseek-v4.1-flash-1017-gsq-rco-coder"
  );

  assert.equal(result.shouldFallback, true);
  assert.ok(
    isModelLocked(
      "llama-cpp",
      "3f570b5c-9dde-4564-9fff-bbedaeea6305",
      "deepseek-v4.1-flash-1017-gsq-rco-coder"
    ),
    "a genuine 503 must still record a model lockout — the busy carve-out must not swallow real failures"
  );
});
