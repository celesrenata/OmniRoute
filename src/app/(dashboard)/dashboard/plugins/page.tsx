"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, Button, EmptyState } from "@/shared/components";
import { useNotificationStore } from "@/store/notificationStore";
import { useTranslations } from "next-intl";
import Link from "next/link";

interface PluginInfo {
  name: string;
  version: string;
  description?: string;
  author?: string;
  status: string;
  enabled: boolean;
  hooks: string[];
  /** True for compiled-in extensions (not runtime child-process plugins). */
  builtin?: boolean;
  /** Source repo for built-in extensions. */
  source?: string;
  /** Capability tags for built-in extensions. */
  capabilities?: string[];
  /** Dashboard route owning this extension's own controls. */
  controlPath?: string;
  /** Built-in extensions with a real on/off switch elsewhere (skill-hub). */
  hasExternalToggle?: boolean;
}

export default function PluginsPage() {
  const { addNotification } = useNotificationStore();
  const t = useTranslations("plugins");
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const fetchPlugins = useCallback(async () => {
    try {
      const res = await fetch("/api/plugins");
      if (res.ok) {
        const data = await res.json();
        setPlugins(data.plugins || []);
        setLoadError(null);
      } else {
        // Surface the failure instead of silently showing an empty list —
        // a LOCAL_ONLY 403 or a 5xx must not masquerade as "no plugins".
        setLoadError(t("loadFailed", { status: res.status }));
      }
    } catch {
      setLoadError(t("loadFailed", { status: "network" }));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void (async () => {
      await fetchPlugins();
    })();
  }, [fetchPlugins]);

  const handleScan = async () => {
    setScanning(true);
    try {
      const res = await fetch("/api/plugins/scan", { method: "POST" });
      if (res.ok) {
        addNotification({ type: "success", message: t("pluginScanComplete") });
        await fetchPlugins();
      } else {
        addNotification({ type: "error", message: t("pluginScanFailed") });
      }
    } catch {
      addNotification({ type: "error", message: t("pluginScanFailed") });
    } finally {
      setScanning(false);
    }
  };

  const handleToggle = async (name: string, enable: boolean) => {
    const endpoint = enable ? "activate" : "deactivate";
    try {
      const res = await fetch(`/api/plugins/${name}/${endpoint}`, { method: "POST" });
      if (res.ok) {
        addNotification({
          type: "success",
          message: enable ? t("activated", { name }) : t("deactivated", { name }),
        });
        await fetchPlugins();
      } else {
        addNotification({
          type: "error",
          message: enable ? t("activateFailed", { name }) : t("deactivateFailed", { name }),
        });
      }
    } catch {
      addNotification({
        type: "error",
        message: enable ? t("activateFailed", { name }) : t("deactivateFailed", { name }),
      });
    }
  };

  const handleUninstall = async (name: string) => {
    if (!confirm(t("uninstallConfirm", { name }))) return;
    try {
      const res = await fetch(`/api/plugins/${name}`, { method: "DELETE" });
      if (res.ok) {
        addNotification({ type: "success", message: t("uninstalled", { name }) });
        await fetchPlugins();
      } else {
        addNotification({ type: "error", message: t("uninstallFailed", { name }) });
      }
    } catch {
      addNotification({ type: "error", message: t("uninstallFailed", { name }) });
    }
  };

  if (loading) {
    return <div className="p-6">{t("loading")}</div>;
  }

  if (loadError) {
    return (
      <div className="p-6">
        <EmptyState title={t("loadFailedTitle")} description={loadError} />
      </div>
    );
  }

  return (
    <div className="space-y-6 p-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">{t("title")}</h1>
      </div>

      <div className="flex items-center justify-end">
        <Button onClick={handleScan} disabled={scanning}>
          {scanning ? t("scanning") : t("scanForPlugins")}
        </Button>
      </div>
      {plugins.length === 0 ? (
        <EmptyState title={t("noPlugins")} description={t("noPluginsDescription")} />
      ) : (
        <div className="grid gap-4">
          {plugins.map((plugin) => (
            <Card key={plugin.name} className="p-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-semibold">
                    {plugin.name}
                    {plugin.builtin && (
                      <span className="ml-2 rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
                        {t("builtinBadge")}
                      </span>
                    )}
                  </h3>
                  <p className="text-sm text-gray-500">
                    v{plugin.version}
                    {plugin.author ? ` by ${plugin.author}` : ""}
                    {plugin.description ? ` — ${plugin.description}` : ""}
                  </p>
                  {plugin.source && <p className="mt-0.5 text-xs text-gray-400">{plugin.source}</p>}
                  <div className="mt-1 flex flex-wrap gap-1">
                    {(plugin.builtin ? (plugin.capabilities ?? []) : plugin.hooks).map((tag) => (
                      <span
                        key={tag}
                        className="rounded bg-blue-100 px-2 py-0.5 text-xs text-blue-700"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex gap-2">
                  {plugin.builtin ? (
                    // Built-in (compiled-in) extensions are read-only here:
                    // they are not runtime child-process plugins, so
                    // activate/deactivate/uninstall do not apply. skill-hub
                    // exposes its real switch on its own dashboard page.
                    plugin.controlPath ? (
                      <Link href={plugin.controlPath}>
                        <Button variant="secondary">{t("manage")}</Button>
                      </Link>
                    ) : (
                      <span className="self-center text-xs text-gray-400">{t("builtinNote")}</span>
                    )
                  ) : (
                    <>
                      <Button
                        variant={plugin.enabled ? "secondary" : "primary"}
                        onClick={() => handleToggle(plugin.name, !plugin.enabled)}
                      >
                        {plugin.enabled ? t("deactivate") : t("activate")}
                      </Button>
                      <Button variant="danger" onClick={() => handleUninstall(plugin.name)}>
                        {t("uninstall")}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
