import React, { useState } from "react";
import { Globe, CheckCircle2, FolderOpen, Terminal } from "lucide-react";
import { api } from "../services/api";
import { BrowserIntegrationStatus } from "../types";
import { Badge, Button, Input } from "../components/ui/primitives";

interface BrowserIntegrationPageProps {
  browserStatus: BrowserIntegrationStatus | null;
  onRefresh: () => void;
  onNotify: (title: string, msg: string, variant?: "info" | "success" | "error") => void;
}

export const BrowserIntegrationPage: React.FC<BrowserIntegrationPageProps> = ({
  browserStatus,
  onRefresh,
  onNotify,
}) => {
  const [chromeExtId, setChromeExtId] = useState("knfhpjhafhkbdidmclonehyperdl0000");
  const [braveExtId, setBraveExtId] = useState("");
  const [registering, setRegistering] = useState(false);

  const handleRegister = async () => {
    setRegistering(true);
    try {
      await api.registerBrowserHosts(chromeExtId.trim(), braveExtId.trim() || undefined);
      onRefresh();
      const isMac = window.electronAPI?.platform === "darwin";
      const isWin = window.electronAPI?.platform === "win32";
      const locationText = isMac
        ? "~/Library/Application Support/.../NativeMessagingHosts"
        : isWin
        ? "Windows Registry (HKCU)"
        : "browser NativeMessagingHosts directories";
      onNotify(
        "Native Messaging Registered",
        `Chrome, Edge, Brave, and Firefox manifests registered in ${locationText}.`,
        "success"
      );
    } catch (err) {
      onNotify("Error", err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setRegistering(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-white">
          Browser Integration (Chrome, Edge, Brave & Firefox)
        </h2>
        <p className="text-xs text-slate-400">
          Intercept downloads and capture video/audio streams directly from Google Chrome, Microsoft Edge, Brave Browser, and Mozilla Firefox.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Native Messaging Host Card */}
        <div className="p-5 rounded-2xl bg-[#0d1526] border border-slate-800 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Terminal className="w-4 h-4 text-sky-400" />
              Native Messaging Host & Local Bridge
            </h3>
            <Badge variant="emerald">Active on 127.0.0.1:17650</Badge>
          </div>

          <p className="text-xs text-slate-400 leading-relaxed">
            HyperDownload Manager registers the native host{" "}
            <code className="text-sky-300 font-mono">com.hyperdownload.manager</code>{" "}
            and exposes a localhost bridge so extensions in Chrome, Edge, Brave, and Firefox can hand off URLs, cookies, and referrers automatically.
          </p>

          <div className="space-y-3">
            <div>
              <label className="block text-xs text-slate-300 mb-1">
                Chrome / Edge Extension ID (for Native Messaging Origin Whitelist)
              </label>
              <Input
                value={chromeExtId}
                onChange={(e) => setChromeExtId(e.target.value)}
                className="font-mono text-xs"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">
                Brave Extension ID (optional, if different from Chrome)
              </label>
              <div className="flex gap-2">
                <Input
                  value={braveExtId}
                  onChange={(e) => setBraveExtId(e.target.value)}
                  placeholder="Paste unpacked ID from brave://extensions"
                  className="font-mono text-xs"
                />
                <Button
                  variant="primary"
                  size="sm"
                  disabled={registering}
                  onClick={handleRegister}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  {registering ? "Registering..." : "Register Native Host"}
                </Button>
              </div>
            </div>
          </div>

          {browserStatus && (
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1.5 text-[11px] font-mono text-slate-300">
              <div className="truncate">
                Launcher: <span className="text-slate-400">{browserStatus.manifests.launcher}</span>
              </div>
              <div className="truncate">
                Chrome/Edge Manifest:{" "}
                <span className="text-slate-400">{browserStatus.manifests.chromium_manifest}</span>
              </div>
              {browserStatus.manifests.brave_manifest && (
                <div className="truncate">
                  Brave Manifest:{" "}
                  <span className="text-slate-400">{browserStatus.manifests.brave_manifest}</span>
                </div>
              )}
              <div className="truncate">
                Firefox Manifest:{" "}
                <span className="text-slate-400">{browserStatus.manifests.firefox_manifest}</span>
              </div>
            </div>
          )}
        </div>

        {/* Browser Extensions Installation Guide */}
        <div className="p-5 rounded-2xl bg-[#0d1526] border border-slate-800 space-y-4">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Globe className="w-4 h-4 text-purple-400" />
            Load Bundled Browser Extensions
          </h3>

          <div className="space-y-3 text-xs text-slate-300">
            <div className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">
                  Google Chrome & Microsoft Edge (Manifest V3)
                </span>
                {browserStatus && window.electronAPI && (
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() =>
                      window.electronAPI?.openPath(browserStatus.extensions_dir.chrome_edge)
                    }
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
                    Open Extension Folder
                  </Button>
                )}
              </div>
              <ol className="list-decimal list-inside text-slate-400 space-y-1">
                <li>
                  Open <code className="text-slate-200">chrome://extensions</code> or{" "}
                  <code className="text-slate-200">edge://extensions</code> and enable{" "}
                  <strong>Developer mode</strong>.
                </li>
                <li>
                  Click <strong>Load unpacked</strong> and select:{" "}
                  <code className="text-sky-300 font-mono">
                    {browserStatus?.extensions_dir.chrome_edge || "extensions/chrome"}
                  </code>
                </li>
              </ol>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">
                  Brave Browser (Manifest V3)
                </span>
                {browserStatus?.extensions_dir.brave && window.electronAPI && (
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() =>
                      window.electronAPI?.openPath(browserStatus.extensions_dir.brave!)
                    }
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-orange-400" />
                    Open Brave Folder
                  </Button>
                )}
              </div>
              <ol className="list-decimal list-inside text-slate-400 space-y-1">
                <li>
                  Open <code className="text-slate-200">brave://extensions</code> and enable{" "}
                  <strong>Developer mode</strong>.
                </li>
                <li>
                  Click <strong>Load unpacked</strong> and select:{" "}
                  <code className="text-sky-300 font-mono">
                    {browserStatus?.extensions_dir.brave || "extensions/brave"}
                  </code>
                </li>
                <li>
                  Copy the generated Extension ID into the <strong>Brave Extension ID</strong> field and click{" "}
                  <strong>Register Native Host</strong>.
                </li>
              </ol>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-white">
                  Mozilla Firefox (WebExtension)
                </span>
                {browserStatus && window.electronAPI && (
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() =>
                      window.electronAPI?.openPath(browserStatus.extensions_dir.firefox)
                    }
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
                    Open Firefox Folder
                  </Button>
                )}
              </div>
              <ol className="list-decimal list-inside text-slate-400 space-y-1">
                <li>
                  Open <code className="text-slate-200">about:debugging#/runtime/this-firefox</code>.
                </li>
                <li>
                  Click <strong>Load Temporary Add-on</strong> and choose{" "}
                  <code className="text-sky-300 font-mono">
                    {browserStatus?.extensions_dir.firefox || "extensions/firefox"}
                    /manifest.json
                  </code>
                </li>
              </ol>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
