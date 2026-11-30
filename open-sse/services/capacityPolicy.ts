/**
 * Strict capacity policy for self-hosted providers whose context window and output room are real resources
 * (Inkling on a single GPU). For a strict provider:
 *   - an unknown context window (only the generic 128000 catch-all resolved) makes the model unavailable for
 *     capacity-aware routing: the request is refused with `context_window_unknown` instead of being sized
 *     against a guessed window;
 *   - an explicit output limit (max_tokens / max_completion_tokens / max_output_tokens) is never reduced
 *     silently: the request is refused with `output_exceeds_capacity`, unless the client sent
 *     `X-OmniRoute-Allow-Output-Clamp: true`, in which case the reduction is reported in the
 *     X-OmniRoute-Requested-Max-Tokens / -Effective-Max-Tokens / -Output-Clamped response headers.
 * Other providers keep their existing behaviour. OMNIROUTE_STRICT_CAPACITY_PROVIDERS (comma list) replaces the
 * default set; an empty value turns the policy off.
 */
import { OMNIROUTE_RESPONSE_HEADERS } from "@/shared/constants/headers";

export const DEFAULT_STRICT_CAPACITY_PROVIDERS: readonly string[] = ["inkling"];
export const OUTPUT_CLAMP_PERMISSION_HEADER = "x-omniroute-allow-output-clamp";
/**
 * Tokens a permitted clamp leaves unused below the estimated room. The input count here is an estimate
 * (the chat template's own tokens are not in it) and a strict engine refuses prompt + max_tokens above its
 * window instead of truncating, so a clamp to the exact estimated room is refused upstream. The margin is
 * max(OMNIROUTE_STRICT_CLAMP_MARGIN_TOKENS (default 1024), 10% of the estimated input).
 */
export function strictClampMarginTokens(
  estimatedInputTokens: number,
  env: string | undefined = process.env.OMNIROUTE_STRICT_CLAMP_MARGIN_TOKENS
): number {
  const parsed = env === undefined ? NaN : Number.parseInt(env, 10);
  const floor = Number.isFinite(parsed) && parsed >= 0 ? parsed : 1024;
  const input = Number.isFinite(estimatedInputTokens) && estimatedInputTokens > 0 ? estimatedInputTokens : 0;
  return Math.max(floor, Math.ceil(input * 0.1));
}

export function strictCapacityProviders(env: string | undefined = process.env.OMNIROUTE_STRICT_CAPACITY_PROVIDERS): Set<string> {
  if (env === undefined) return new Set(DEFAULT_STRICT_CAPACITY_PROVIDERS);
  return new Set(
    env
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function isStrictCapacityProvider(provider: string | null | undefined, env?: string): boolean {
  if (!provider) return false;
  return strictCapacityProviders(env === undefined ? process.env.OMNIROUTE_STRICT_CAPACITY_PROVIDERS : env).has(
    provider.toLowerCase()
  );
}

type HeaderSource = Headers | Record<string, unknown> | null | undefined;

function readHeader(headers: HeaderSource, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name);
  const rec = headers as Record<string, unknown>;
  const key = Object.keys(rec).find((k) => k.toLowerCase() === name);
  const value = key === undefined ? undefined : rec[key];
  if (Array.isArray(value)) return value.length ? String(value[0]) : null;
  return value == null ? null : String(value);
}

export function clientAllowsOutputClamp(headers: HeaderSource): boolean {
  const v = readHeader(headers, OUTPUT_CLAMP_PERMISSION_HEADER);
  return v != null && ["1", "true", "yes"].includes(v.trim().toLowerCase());
}

export type OutputClamp = { requested: number; effective: number };

export function outputClampHeaders(clamp: OutputClamp | null | undefined): Record<string, string> {
  if (!clamp) return {};
  return {
    [OMNIROUTE_RESPONSE_HEADERS.requestedMaxTokens]: String(clamp.requested),
    [OMNIROUTE_RESPONSE_HEADERS.effectiveMaxTokens]: String(clamp.effective),
    [OMNIROUTE_RESPONSE_HEADERS.outputClamped]: "true",
  };
}

export function unknownContextWindowMessage(provider: string, model: string | null | undefined): string {
  return (
    `Context window for ${provider}/${model ?? "?"} is not configured, discovered or qualified, so it is not ` +
    `available for capacity-aware routing. Set a context override for this model, or make the server report its ` +
    `window (Basalt: /v1/models meta.n_ctx).`
  );
}

export function outputExceedsCapacityMessage(
  provider: string,
  model: string | null | undefined,
  requested: number,
  available: number
): string {
  return (
    `Requested output of ${requested} tokens exceeds the ${available} tokens ${provider}/${model ?? "?"} can serve ` +
    `for this prompt. Lower max_tokens, route to a model with more room, or send ` +
    `X-OmniRoute-Allow-Output-Clamp: true to accept a reduced limit (reported in X-OmniRoute-Effective-Max-Tokens).`
  );
}

/**
 * Fallback contract headers: set when a combo leg other than the first served the request (an earlier leg failed
 * or was skipped). The combo loop only falls through before a response is committed to the client, so a partially
 * streamed reply is never restarted elsewhere; these headers make the substitution visible.
 */
export function fallbackHeaders(
  fallbackAttempts: number | null | undefined,
  fallbackReason: string | null | undefined,
  requestedModel: string | null | undefined,
  provider: string | null | undefined,
  model: string | null | undefined
): Record<string, string> {
  if (!fallbackAttempts || fallbackAttempts < 1) return {};
  const clean = (v: string) => v.replace(/[^\x20-\x7e]/g, "?");
  return {
    [OMNIROUTE_RESPONSE_HEADERS.fallback]: "true",
    [OMNIROUTE_RESPONSE_HEADERS.requestedModel]: clean(requestedModel || "unknown"),
    [OMNIROUTE_RESPONSE_HEADERS.servedModel]: clean(provider && model ? `${provider}/${model}` : model || "unknown"),
    [OMNIROUTE_RESPONSE_HEADERS.fallbackReason]: clean(fallbackReason || "unknown"),
  };
}
