/**
 * Vendored API-key extraction for the realtime-audio proxy.
 *
 * The proxy authenticates the WS client the same way the batch transcription
 * route does: an `Authorization: Bearer` / `x-api-key` header, or — because
 * browsers cannot set request headers on a WebSocket handshake — a key in the
 * path (`/realtime-audio/<key>`). The query-string `?key=` form is
 * intentionally NOT supported (security #3300 — credential-in-URL leaks into
 * logs/Referer).
 *
 * This is a minimal, dependency-free extraction of the header-reading half of
 * the host's `src/sse/services/auth.ts::extractApiKey`. It does NOT validate
 * the key — validation is an injected seam (`validateKey`) so the plugin runs
 * standalone (env-only check) or plugged into the host (full DB check).
 *
 * @module plugins/realtime-audio/clientAuth
 */

/** Minimal request shape the extractor needs (headers + url). */
export interface AuthRequestLike {
  headers?: Record<string, string | string[] | undefined> | Headers;
  url?: string;
}

function readHeaderValue(
  headers: AuthRequestLike["headers"],
  name: string
): string | string[] | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  // Case-insensitive lookup over a plain object.
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) return headers[key];
  }
  return undefined;
}

/**
 * Extract the client's API key from request headers, mirroring the host's
 * precedence: `Authorization: Bearer <key>` first, then `x-api-key` for
 * Anthropic-shaped clients, then `x-goog-api-key`. URL tokens are NOT read
 * here — the realtime path-scoped key is handled separately by the proxy
 * (`/realtime-audio/<key>`), and the query-string form is forbidden (#3300).
 */
export function extractApiKeyFromHeaders(request: AuthRequestLike): string | null {
  const authHeader =
    readHeaderValue(request?.headers, "Authorization") ||
    readHeaderValue(request?.headers, "authorization");
  if (typeof authHeader === "string") {
    const trimmed = authHeader.trim();
    if (trimmed.toLowerCase().startsWith("bearer ")) {
      return trimmed.slice(7).trim() || null;
    }
  }

  // Anthropic Messages API clients authenticate via x-api-key. Gate the
  // fallback on anthropic-version OR a claude/anthropic user-agent so local
  // requests from non-Anthropic clients are not tripped up.
  const anthropicVersion =
    readHeaderValue(request?.headers, "anthropic-version") ||
    readHeaderValue(request?.headers, "Anthropic-Version");
  const userAgentRaw =
    readHeaderValue(request?.headers, "user-agent") ||
    readHeaderValue(request?.headers, "User-Agent");
  const userAgent = typeof userAgentRaw === "string" ? userAgentRaw : undefined;
  if (anthropicVersion || (userAgent && /claude-code|claude-cli|anthropic/i.test(userAgent))) {
    const xApiKey =
      readHeaderValue(request?.headers, "x-api-key") ||
      readHeaderValue(request?.headers, "X-Api-Key");
    if (typeof xApiKey === "string") {
      const trimmed = xApiKey.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }

  const xGoogApiKey = readHeaderValue(request?.headers, "x-goog-api-key"); // Issue #7034
  if (typeof xGoogApiKey === "string" && xGoogApiKey.trim().length > 0) {
    return xGoogApiKey.trim();
  }

  return null;
}
