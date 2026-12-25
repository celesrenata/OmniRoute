import test from "node:test";
import assert from "node:assert/strict";

// A 413 whose body names a request SIZE limit (llama-cpp: "[413]: Maximum request
// body size 1048576 exceeded.", generic "entity/payload too large") is a
// request-shape rejection, not model capacity: every account of that provider
// rejects the same oversized body, so cooling the connection down only locks a
// HEALTHY account out for other (smaller) requests and amplifies into
// ALL_TARGETS_SKIPPED (each repeat 413 also bumps backoffLevel, lengthening the
// cooldown). 413 fell to checkFallbackError's MODEL_CAPACITY branch and got a
// scaled cooldown; a body-size 413 is classified like the 400/422 request errors
// instead — fall over to the next target with NO cooldown. A 413 WITHOUT
// body-size language (TPM / rate-limit throttling) keeps the capacity cooldown.

const { checkFallbackError } = await import("../../open-sse/services/accountFallback.ts");
const { RateLimitReason } = await import("../../open-sse/config/constants.ts");

// Real llama-cpp 413 envelope captured from the live planner incident (2026-12-25).
const LLAMA_CPP_BODY_SIZE_413 = "[413]: Maximum request body size 1048576 exceeded.";

test("a body-size 413 (llama-cpp) does not cool the account down", () => {
  const res = checkFallbackError(413, LLAMA_CPP_BODY_SIZE_413, 0, null, "llama-cpp");
  assert.equal(res.shouldFallback, true, "combo must still advance to the next target");
  assert.equal(res.cooldownMs, 0, "a request-shape rejection must not apply a cooldown");
});

test("a body-size 413 keeps the model_capacity reason (no quota/exhaustion signal)", () => {
  const res = checkFallbackError(413, LLAMA_CPP_BODY_SIZE_413, 0, null, "llama-cpp");
  assert.equal(res.reason, RateLimitReason.MODEL_CAPACITY);
});

test("a generic 'entity too large' 413 does not cool the account down", () => {
  const res = checkFallbackError(413, "Entity Too Large", 0, null, "llama-cpp");
  assert.equal(res.shouldFallback, true);
  assert.equal(res.cooldownMs, 0);
});

test("a generic 'payload too large' 413 does not cool the account down", () => {
  const res = checkFallbackError(413, "Payload Too Large", 0, null, "openai-compatible-x");
  assert.equal(res.shouldFallback, true);
  assert.equal(res.cooldownMs, 0);
});

test("a 'maximum N bytes exceeded' 413 does not cool the account down", () => {
  const res = checkFallbackError(413, "Maximum 2097152 bytes exceeded for request", 0, null, null);
  assert.equal(res.shouldFallback, true);
  assert.equal(res.cooldownMs, 0);
});

test("a body-size 413 does not cool the account down even at a high backoff level", () => {
  // The amplifier: repeated 413s escalate backoffLevel. A body-size 413 must stay
  // at zero cooldown regardless of backoff level.
  const res = checkFallbackError(413, LLAMA_CPP_BODY_SIZE_413, 4, null, "llama-cpp");
  assert.equal(res.cooldownMs, 0, "backoff level must not amplify a request-shape rejection");
});

test("a TPM / rate-limit 413 STILL cools the account down (capacity unchanged)", () => {
  // Rate-limit phrasing is intercepted by the earlier text classifier
  // (rate_limit_exceeded), so a genuine throttling 413 never reaches the
  // body-size branch and keeps its cooldown either way.
  const res = checkFallbackError(
    413,
    "Rate limit reached for tokens per minute, please reduce your request size",
    0,
    null,
    "openai"
  );
  assert.equal(res.shouldFallback, true);
  assert.ok(res.cooldownMs > 0, "a genuine capacity/throttling 413 keeps its cooldown");
});

test("a bare 413 with no body-size language STILL cools the account down", () => {
  const res = checkFallbackError(413, "Request rejected", 0, null, "openai");
  assert.equal(res.shouldFallback, true);
  assert.ok(res.cooldownMs > 0, "an unclassified 413 keeps the existing capacity cooldown");
});
