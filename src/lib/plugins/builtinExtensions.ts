/**
 * Built-in (compiled-in) extensions registry.
 *
 * OmniRoute's runtime plugin system (`src/lib/plugins/`) only represents
 * child-process hook plugins discovered under the plugin directory. The fork's
 * flagship extensions — the Atomic topology renderer and the Skill Hub — are
 * compiled into the app as source (React UI + REST routes + MCP tools + DB
 * migrations), which the runtime plugin system cannot express. This registry
 * lists them so `/dashboard/plugins` gives an honest inventory of what is
 * actually installed, instead of an empty page.
 *
 * These entries are read-only by design:
 * - they are NOT runtime plugins, so activate/deactivate/uninstall do not
 *   apply (the UI must not offer those actions for `builtin: true`);
 * - skill-hub exposes its real on/off switch through the existing service
 *   gate (`/api/skills/service/toggle`, `settings.skillsEnabled`) on its own
 *   dashboard page — `controlPath` links to it;
 * - atomic-topology is a compiled-in renderer with no runtime toggle; its
 *   2D/Atomic switch lives on the home page topology card.
 *
 * @module lib/plugins/builtinExtensions
 */

export interface BuiltinExtension {
  /** Stable kebab-case id (matches the runtime plugin `name` shape). */
  name: string;
  version: string;
  description: string;
  author: string;
  /** Source repo this extension is extracted from. */
  source: string;
  /** What the extension contributes (shown as tags/badges). */
  capabilities: string[];
  /** Dashboard route that owns this extension's own controls, if any. */
  controlPath?: string;
  /** True when the extension has a real on/off switch elsewhere (skill-hub). */
  hasExternalToggle: boolean;
}

/** The compiled-in extensions shipped with this fork. */
export const BUILTIN_EXTENSIONS: readonly BuiltinExtension[] = [
  {
    name: "atomic-topology",
    version: "1.0.0",
    description:
      "WebGL2 atomic topology renderer for the home provider graph (2D/Atomic toggle, live telemetry lanes).",
    author: "celesrenata",
    source: "celesrenata/omniroute-plugin-atomic-topology",
    capabilities: ["renderer", "telemetry", "webgl2"],
    controlPath: "/home",
    hasExternalToggle: false,
  },
  {
    name: "skill-hub",
    version: "1.0.0",
    description:
      "Skill catalog, discovery, install/remove and the Script Vault (16 MCP tools, durable snapshots, scoped API keys).",
    author: "celesrenata",
    source: "celesrenata/omniroute-plugin-skill-hub",
    capabilities: ["skills", "mcp-tools", "script-vault"],
    controlPath: "/dashboard/skill-hub",
    hasExternalToggle: true,
  },
] as const;

/** Shape returned by GET /api/plugins for a built-in entry. */
export interface BuiltinPluginView {
  name: string;
  version: string;
  description: string;
  author: string;
  status: "active";
  enabled: true;
  hooks: string[];
  builtin: true;
  source: string;
  capabilities: string[];
  controlPath?: string;
  hasExternalToggle: boolean;
}

/** Project a BuiltinExtension into the plugin-list view shape. */
export function toBuiltinPluginView(ext: BuiltinExtension): BuiltinPluginView {
  return {
    name: ext.name,
    version: ext.version,
    description: ext.description,
    author: ext.author,
    status: "active",
    enabled: true,
    hooks: [],
    builtin: true,
    source: ext.source,
    capabilities: ext.capabilities,
    controlPath: ext.controlPath,
    hasExternalToggle: ext.hasExternalToggle,
  };
}
