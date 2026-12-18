/**
 * Node-resolution seam for the realtime-audio proxy.
 *
 * The proxy needs the list of arcforge-stt STT nodes (their base URLs) to
 * build WS candidates and fail over between them. In the host that list comes
 * from the `provider_nodes` table via `resolveDynamicAudioProviders` — a core
 * DB read the plugin must not perform directly (it runs as a separate repo /
 * sidecar).
 *
 * So node resolution is an INJECTED seam: the host wires a resolver that
 * returns `{ id, baseUrl }[]`; the plugin filters to the STT prefix, derives
 * WS URLs, and fails over. When no resolver is wired (standalone / dev), the
 * proxy falls back to the hardcoded registry node from its own config.
 *
 * The resolver contract mirrors the host's `resolveDynamicAudioProviders`
 * output shape (the subset the proxy consumes): each entry has an `id` (the
 * provider prefix, e.g. `arcforge-stt`) and a `baseUrl` carrying the audio
 * path suffix (e.g. `http://host:10300/v1/audio/transcriptions`).
 *
 * @module plugins/realtime-audio/nodeResolution
 */

/** One STT node as the proxy consumes it. */
export interface AudioNodeRef {
  /** Provider prefix / row id (e.g. "arcforge-stt"). */
  id: string;
  /** Base URL carrying the audio path suffix. */
  baseUrl: string;
}

/**
 * Resolves the candidate STT nodes for the realtime proxy. Returns an empty
 * array when none are configured (the proxy then falls back to its hardcoded
 * registry node, and refuses the connection if that is also absent).
 *
 * Must never throw — a resolution failure degrades to "no dynamic nodes",
 * matching the host's `resolveDynamicAudioProviders` contract.
 */
export type NodeResolver = () => Promise<AudioNodeRef[]> | AudioNodeRef[];

/**
 * The process-wide resolver, wired by the host at startup
 * (`setNodeResolver`). Null when running standalone.
 */
let resolver: NodeResolver | null = null;

/** Wire the host's node resolver. Idempotent (last call wins). */
export function setNodeResolver(next: NodeResolver | null): void {
  resolver = next;
}

/** Read the wired resolver (null when standalone). */
export function getNodeResolver(): NodeResolver | null {
  return resolver;
}

/**
 * Resolve the dynamic STT nodes through the wired seam, degrading to an empty
 * list on any failure (never throws — the proxy must survive a broken host
 * wiring exactly as it survives a broken DB).
 */
export async function resolveAudioNodes(): Promise<AudioNodeRef[]> {
  if (!resolver) return [];
  try {
    const nodes = await resolver();
    return Array.isArray(nodes) ? nodes : [];
  } catch {
    return [];
  }
}
