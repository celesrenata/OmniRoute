import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeDiscoveredModels } from "@/lib/providerModels/modelDiscovery";
import {
  LOCAL_PROVIDERS,
  isLocalProvider,
  isSelfHostedChatProvider,
} from "@/shared/constants/providers";
import { defaultUseUpstream429BreakerHints } from "../../src/shared/utils/providerHints.ts";

// Inkling (Basalt) lists its loaded window as `meta.n_ctx` in /v1/models, not as `max_model_len`.
test("inkling profile is a local, self-hosted, passthrough provider with no declared window", () => {
  assert.equal(isLocalProvider("inkling"), true);
  assert.equal(isSelfHostedChatProvider("inkling"), true);
  assert.equal(LOCAL_PROVIDERS.inkling.passthroughModels, true);
  assert.equal("contextLength" in LOCAL_PROVIDERS.inkling, false);
  assert.match(LOCAL_PROVIDERS.inkling.localDefault, /^http:\/\/127\.0\.0\.1:/);
});

test("inkling profile does not trip the upstream 429 breaker defaults", () => {
  assert.equal(defaultUseUpstream429BreakerHints("inkling"), false);
});

test("discovery maps Basalt meta.n_ctx into inputTokenLimit", () => {
  const [model] = normalizeDiscoveredModels([
    { id: "inkling-2-mini", object: "model", owned_by: "basalt", meta: { n_ctx: 8192 } },
  ]);
  assert.equal(model.inputTokenLimit, 8192);
});

test("discovery ignores meta.n_ctx_train (training window, not the loaded window)", () => {
  const [model] = normalizeDiscoveredModels([
    { id: "inkling-2-mini", meta: { n_ctx_train: 1048576 } },
  ]);
  assert.equal(model.inputTokenLimit, undefined);
});

test("discovery keeps max_model_len ahead of meta.n_ctx", () => {
  const [model] = normalizeDiscoveredModels([
    { id: "vendor/both", max_model_len: 131072, meta: { n_ctx: 8192 } },
  ]);
  assert.equal(model.inputTokenLimit, 131072);
});

test("discovery ignores a non-positive or non-numeric meta.n_ctx", () => {
  const [zero] = normalizeDiscoveredModels([{ id: "a", meta: { n_ctx: 0 } }]);
  const [text] = normalizeDiscoveredModels([{ id: "b", meta: { n_ctx: "8192" } }]);
  assert.equal(zero.inputTokenLimit, undefined);
  assert.equal(text.inputTokenLimit, undefined);
});
