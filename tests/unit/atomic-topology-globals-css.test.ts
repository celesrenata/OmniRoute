/**
 * Regression guard: the atomic-topology plugin's stylesheet must live in
 * src/app/globals.css.
 *
 * The atomic-topology renderer (src/plugins/atomic-topology/) ships its DOM
 * overlays (scene host, labels, legend, controls, tooltip) as bare class
 * names — the plugin itself carries NO css file. All presentation lives in
 * the globals.css "Atomic topology scene" block, transplanted byte-for-byte
 * from the fork (origin/release/v3.8.52, globals.css lines 857-1179).
 *
 * The vanilla-beta migration initially dropped that whole block, so the
 * legend/controls rendered as unstyled, overlapping text on /home. This
 * test pins the load-bearing selectors so a future migration or cleanup
 * cannot silently strip the stylesheet again.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const css = fs.readFileSync(path.join(repoRoot, "src/app/globals.css"), "utf8");

/** Selectors that carry load-bearing layout/presentation for the scene. */
const REQUIRED_SELECTORS = [
  // Scene host + canvas backdrop (fixed-dark regardless of app theme).
  ".atomic-scene-host",
  ".atomic-scene-canvas",
  // Per-atom label chips (projected + roster modes).
  ".atomic-labels__row",
  ".atomic-labels--projected",
  ".atomic-labels--roster",
  // Legend (Lanes/States/Events key) — the unstyled-overlap bug.
  ".atomic-legend",
  ".atomic-legend__section",
  ".atomic-legend__item",
  ".atomic-legend__swatch",
  // Pause/Reset/Fullscreen controls.
  ".atomic-controls",
  ".atomic-controls__btn",
  // Hover tooltip.
  ".atomic-tooltip",
];

test("globals.css carries the atomic-topology stylesheet", () => {
  for (const selector of REQUIRED_SELECTORS) {
    // Exact selector match: the selector must appear as a complete class
    // token, not merely as a substring of a longer one (e.g. `.atomic-legend`
    // must not be satisfied by `.atomic-legend__section` alone).
    const escaped = selector.replace(/[-]/g, "\\-");
    const pattern = new RegExp(escaped + "(?![a-zA-Z0-9_-])");
    assert.ok(
      pattern.test(css),
      `globals.css is missing the atomic-topology rule "${selector}" — the scene overlays would render unstyled`
    );
  }
});

test("the legend rules lay items out in flex rows (the overlap bug)", () => {
  // The exact failure mode: .atomic-legend__item must be inline-flex so the
  // swatch + label never collapse onto each other.
  assert.match(css, /\.atomic-legend__item\s*\{[^}]*display:\s*inline-flex/);
  assert.match(css, /\.atomic-legend__section\s*\{[^}]*display:\s*flex/);
});

test("every atomic-* class used as a DOM class is styled or inline-styled", () => {
  // Guard the contract itself: any atomic-* class the renderer emits via
  // className/classList must have a rule here OR be documented as
  // inline-styled. A NEW unstyled class fails this test instead of
  // shipping as an unstyled-overlap bug.
  //
  // Scope: only `className="…"` / `classList` string literals are scanned.
  // data-attribute names (`data-atomic-*`), CSS custom properties
  // (`--atomic-*`), and prose/comments are deliberately excluded — they
  // are not class selectors.
  const pluginDir = path.join(repoRoot, "src/plugins/atomic-topology");
  const used = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(tsx?|ts)$/.test(entry.name)) {
        const src = fs.readFileSync(full, "utf8");
        // className="..." / className={`...`} / classList.add("...") string
        // literals only. Strip data-attribute and custom-property tokens
        // before extracting so they never count as classes.
        const cleaned = src.replace(/data-atomic-[a-z-]+/g, "").replace(/--atomic-[a-z-]+/g, "");
        for (const m of cleaned.matchAll(
          /(?:className|classList\.\w+)\s*[=(]\s*[`"']([^`"']*)[`"']/g
        )) {
          for (const cls of m[1].split(/\s+/)) {
            if (/^atomic-[a-z][a-z0-9-]*$/.test(cls)) used.add(cls);
          }
        }
      }
    }
  };
  walk(pluginDir);

  // Classes styled in globals.css (as .class selectors).
  const styled = new Set<string>();
  for (const m of css.matchAll(/\.(atomic-[a-z][a-z0-9-]*)/g)) styled.add(m[1]);

  // Classes with inline styles in the component (style={{...}}) or purely
  // programmatic hooks (data-* query targets) — verified by hand, listed here
  // so a NEW unstyled class fails this test instead of shipping broken.
  const INLINE_OR_PROGRAMMATIC = new Set([
    "atomic-controls--live", // state modifier on .atomic-controls (styled base)
    "atomic-detail", // detail panel: inline-styled in AtomicDetailPanel
    "atomic-overlays", // overlay container: layout via inline style in renderer
    "atomic-scene-empty", // empty state: inline-styled in renderer
    "atomic-telemetry-diagnostics", // dev diagnostics: inline-styled
    "atomic-telemetry-status", // telemetry badge: inline-styled
  ]);

  const unstyled = [...used].filter((c) => !styled.has(c) && !INLINE_OR_PROGRAMMATIC.has(c));
  assert.deepEqual(
    unstyled,
    [],
    `atomic-* classes emitted by the plugin but styled nowhere: ${unstyled.join(", ")}`
  );
});
