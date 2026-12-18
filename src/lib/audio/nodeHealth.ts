/**
 * Vendored node-health helpers for the realtime-audio proxy.
 *
 * Extracted verbatim (behavior-preserving) from the fork's
 * `open-sse/utils/audioNodeFailover.ts` — the `#arcforge-stt node failover`
 * module. The realtime proxy uses exactly two of its exports:
 *
 *   - `audioNodeRoot`        — strip the audio-path suffix from a node baseUrl
 *                              to get the HTTP root for the /healthz probe.
 *   - `probeAudioNodeHealth` — a liveness probe: any HTTP answer (even 404)
 *                              means the service loop is alive; only a
 *                              timeout/refusal counts as dead.
 *
 * The fork's batch transcription path (`audioTranscription.ts`) shares this
 * module, but the proxy only needs the two read-only helpers above — the
 * response-start-timeout / read-ahead helpers are batch-only and are NOT
 * vendored here. Keeping just these two keeps the plugin free of the batch
 * routing coupling that made the whole audio stack non-extractable.
 *
 * @module plugins/realtime-audio/nodeHealth
 */

/** The audio API path the dynamic provider baseUrl carries as suffix. */
const AUDIO_PATH = "/v1/audio/transcriptions";

const HEALTH_PROBE_PATH = "/healthz";
const DEFAULT_HEALTH_PROBE_TIMEOUT_MS = 3_000;

function readPositiveInt(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed);
  return fallback;
}

/**
 * The node's HTTP root with the audio path suffix stripped — the base for the
 * `/healthz` probe. Null when the baseUrl does not carry the audio path
 * (hardcoded provider, or a path mismatch we must not guess at).
 */
export function audioNodeRoot(node: { baseUrl: string }, audioPath = AUDIO_PATH): string | null {
  if (!node.baseUrl.endsWith(audioPath)) return null;
  return node.baseUrl.slice(0, node.baseUrl.length - audioPath.length);
}

/**
 * Liveness probe for one node. The ArcForge STT service serves a synchronous
 * `/healthz` on the FastAPI loop: a wedged GPU context starves even that
 * (observed: 0 bytes in 5s), while a healthy node answers in <10ms. Any HTTP
 * status means the service loop is alive — only a timeout/refusal counts as
 * dead, so a 404 on the probe path does NOT trigger failover.
 */
export async function probeAudioNodeHealth(
  nodeRoot: string,
  timeoutMs = readPositiveInt(
    "OMNIROUTE_AUDIO_NODE_HEALTH_PROBE_TIMEOUT_MS",
    DEFAULT_HEALTH_PROBE_TIMEOUT_MS
  )
): Promise<{ alive: boolean; status?: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${nodeRoot}${HEALTH_PROBE_PATH}`, {
      method: "GET",
      signal: controller.signal,
    });
    return { alive: true, status: res.status };
  } catch {
    return { alive: false };
  } finally {
    clearTimeout(timer);
  }
}
