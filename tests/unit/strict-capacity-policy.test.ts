import test from "node:test";
import assert from "node:assert/strict";
import { enforceOutputTokenBudget } from "../../open-sse/handlers/chatCore/outputTokenBudget.ts";
import {
  clientAllowsOutputClamp,
  isStrictCapacityProvider,
  outputClampHeaders,
  strictCapacityProviders,
} from "../../open-sse/services/capacityPolicy.ts";

const STRICT = { strict: true, allowClamp: false };
const STRICT_CLAMP = { strict: true, allowClamp: true };

test("strict: an explicit max_tokens above the room left is refused, not clamped", () => {
  // window 163840, input 100000: 63840 left; client asks 100000
  const r = enforceOutputTokenBudget({ max_tokens: 100_000 }, 100_000, 163_840, 0, null, null, null, STRICT);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.requestedOutputTokens, 100_000);
  assert.equal(r.availableOutputTokens, 63_840);
});

test("legacy (non-strict) behaviour still clamps the same request", () => {
  const r = enforceOutputTokenBudget({ max_tokens: 100_000 }, 100_000, 163_840);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.body.max_tokens, 63_840);
  assert.equal(r.clamp, undefined);
});

test("strict with client permission clamps and reports requested and effective", () => {
  const r = enforceOutputTokenBudget({ max_tokens: 100_000 }, 100_000, 163_840, 0, null, null, 40_960, STRICT_CLAMP);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  // room 63,840 minus the estimate margin max(1024, 10% of 100,000 input) = 10,000
  assert.equal(r.body.max_tokens, 53_840);
  assert.deepEqual(r.clamp, { requested: 100_000, effective: 53_840 });
});

test("strict: a model output cap below the request is also refused without permission", () => {
  const r = enforceOutputTokenBudget({ max_tokens: 32_768 }, 1_000, 163_840, 0, 16_384, null, null, STRICT);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.availableOutputTokens, 16_384);
});

test("strict: a request that fits is untouched", () => {
  const r = enforceOutputTokenBudget({ max_tokens: 8_192 }, 57_000, 163_840, 0, null, null, 8_192, STRICT);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.body.max_tokens, 8_192);
  assert.deepEqual(r.adjustedFields, []);
  assert.equal(r.clamp, undefined);
});

test("strict without an explicit limit keeps the default reserve check", () => {
  const r = enforceOutputTokenBudget({}, 160_000, 163_840, 0, null, null, 16_384, STRICT);
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.equal(r.outputReserveTokens, 16_384);
  assert.equal(r.requestedOutputTokens, undefined);
});

test("strict without permission: reserve rejection still applies when input + request exceed the window", () => {
  const r = enforceOutputTokenBudget({ max_tokens: 32_768 }, 140_000, 163_840, 0, null, null, 32_768, STRICT);
  assert.equal(r.ok, false);
});

test("policy set: inkling by default, env replaces it, empty env turns it off", () => {
  assert.equal(isStrictCapacityProvider("inkling", undefined), strictCapacityProviders(undefined).has("inkling"));
  assert.deepEqual([...strictCapacityProviders(undefined)], ["inkling"]);
  assert.equal(isStrictCapacityProvider("vllm", "inkling"), false);
  assert.equal(isStrictCapacityProvider("Inkling", "inkling,vllm"), true);
  assert.equal(isStrictCapacityProvider("vllm", "inkling,vllm"), true);
  assert.equal(isStrictCapacityProvider("inkling", ""), false);
  assert.equal(isStrictCapacityProvider(null), false);
});

test("clamp permission header: Headers and plain objects, case-insensitive", () => {
  assert.equal(clientAllowsOutputClamp(new Headers({ "X-OmniRoute-Allow-Output-Clamp": "true" })), true);
  assert.equal(clientAllowsOutputClamp({ "x-omniroute-allow-output-clamp": "1" }), true);
  assert.equal(clientAllowsOutputClamp({ "X-OmniRoute-Allow-Output-Clamp": ["yes"] }), true);
  assert.equal(clientAllowsOutputClamp({ "x-omniroute-allow-output-clamp": "false" }), false);
  assert.equal(clientAllowsOutputClamp(null), false);
});

test("clamp headers carry requested, effective and the flag; none without a clamp", () => {
  assert.deepEqual(outputClampHeaders({ requested: 8192, effective: 4096 }), {
    "X-OmniRoute-Requested-Max-Tokens": "8192",
    "X-OmniRoute-Effective-Max-Tokens": "4096",
    "X-OmniRoute-Output-Clamped": "true",
  });
  assert.deepEqual(outputClampHeaders(null), {});
});

test("fallback headers: none on the first leg; requested, served and reason on a later leg", async () => {
  const { fallbackHeaders } = await import("../../open-sse/services/capacityPolicy.ts");
  assert.deepEqual(fallbackHeaders(0, null, "local/code", "inkling", "inkling-2-mini"), {});
  assert.deepEqual(fallbackHeaders(undefined, null, "local/code", "inkling", "inkling-2-mini"), {});
  assert.deepEqual(fallbackHeaders(1, "provider", "local/code", "vllm", "qwen3.8-27b-nvfp4"), {
    "X-OmniRoute-Fallback": "true",
    "X-OmniRoute-Requested-Model": "local/code",
    "X-OmniRoute-Served-Model": "vllm/qwen3.8-27b-nvfp4",
    "X-OmniRoute-Fallback-Reason": "provider",
  });
  assert.equal(fallbackHeaders(2, null, null, null, "m")["X-OmniRoute-Fallback-Reason"], "unknown");
});

test("strict clamp keeps a margin for the template tokens the estimate leaves out (live 2026-11-29)", () => {
  // a 10-token estimate against a 163,840 window: the engine counted 17 and refused a clamp to 163,830
  const r = enforceOutputTokenBudget({ max_tokens: 200_000 }, 10, 163_840, 0, null, null, null, STRICT_CLAMP);
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.body.max_tokens, 163_830 - 1024);
});

test("strict clamp with no room left after the margin is refused, not clamped to nothing", () => {
  const r = enforceOutputTokenBudget({ max_tokens: 4_000 }, 163_000, 163_840, 0, null, null, null, STRICT_CLAMP);
  assert.equal(r.ok, false);
});
