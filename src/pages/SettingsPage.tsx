import React, { useEffect, useState } from "react";
import { Save, FolderOpen, Sliders, RotateCcw } from "lucide-react";
import { api } from "../services/api";
import { AppSettings } from "../types";
import { Button, Input } from "../components/ui/primitives";

interface SettingsPageProps {
  settings: AppSettings | null;
  onUpdated: (s: AppSettings) => void;
  onNotify: (title: string, msg: string, variant?: "info" | "success" | "error") => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  settings,
  onUpdated,
  onNotify,
}) => {
  const [form, setForm] = useState<AppSettings | null>(settings);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (settings) {
      setForm(settings);
    }
  }, [settings]);

  if (!form) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const updated = await api.updateSettings(form);
      onUpdated(updated);
      onNotify("Settings Saved", "Preferences updated and applied to engine.", "success");
    } catch (err) {
      onNotify("Error", err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="space-y-6 max-w-4xl">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold text-white">Settings & Engine Preferences</h2>
          <p className="text-xs text-slate-400">
            Configure multi-connection segmentation, bandwidth limits, retry behavior, and automatic category folders.
          </p>
        </div>
        <Button type="submit" variant="primary" disabled={saving}>
          <Save className="w-4 h-4" />
          {saving ? "Saving..." : "Save Settings"}
        </Button>
      </div>

      {/* Directories & File Organization */}
      <div className="p-5 rounded-2xl bg-[#0d1526] border border-slate-800 space-y-4">
        <h3 className="text-sm font-semibold text-white flex items-center gap-2">
          <FolderOpen className="w-4 h-4 text-sky-400" />
          Storage & Automatic File Organization
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Default Download Directory
            </label>
            <div className="flex gap-2">
              <Input
                value={form.default_download_dir}
                onChange={(e) =>
                  setForm({ ...form, default_download_dir: e.target.value })
                }
              />
              {window.electronAPI && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={async () => {
                    const dir = await window.electronAPI?.selectDirectory(
                      form.default_download_dir
                    );
                    if (dir) setForm({ ...form, default_download_dir: dir });
                  }}
                >
                  Browse
                </Button>
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Temporary Segment Parts Directory (.parts)
            </label>
            <Input
              value={form.temp_dir}
              onChange={(e) => setForm({ ...form, temp_dir: e.target.value })}
            />
          </div>
        </div>

        <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={form.auto_categorize}
            onChange={(e) =>
              setForm({ ...form, auto_categorize: e.target.checked })
            }
            className="accent-sky-500"
          />
          Automatically organize completed downloads into Category subfolders (Videos, Music, Documents, Archives, Programs, Images, Other)
        </label>
      </div>

      {/* Acceleration & Connections */}
      <div className="p-5 rounded-2xl bg-[#0d1526] border border-slate-800 space-y-4">
        <h3 className="text-sm font-semibold text-white flex items-center gap-2">
          <Sliders className="w-4 h-4 text-purple-400" />
          Download Acceleration & Segmentation
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Default Connections per Download (1–32)
            </label>
            <Input
              type="number"
              min={1}
              max={32}
              value={form.max_connections_per_download}
              onChange={(e) =>
                setForm({
                  ...form,
                  max_connections_per_download: Number(e.target.value),
                })
              }
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Max Simultaneous Downloads
            </label>
            <Input
              type="number"
              min={1}
              max={16}
              value={form.max_concurrent_downloads}
              onChange={(e) =>
                setForm({
                  ...form,
                  max_concurrent_downloads: Number(e.target.value),
                })
              }
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Global Speed Limit (KB/s, 0 = Unlimited)
            </label>
            <Input
              type="number"
              min={0}
              value={form.speed_limit_kbps}
              onChange={(e) =>
                setForm({
                  ...form,
                  speed_limit_kbps: Number(e.target.value),
                })
              }
            />
          </div>
        </div>

        <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={form.dynamic_segmentation}
            onChange={(e) =>
              setForm({ ...form, dynamic_segmentation: e.target.checked })
            }
            className="accent-sky-500"
          />
          Enable Dynamic In-Flight Segment Splitting (splits large remaining byte ranges when a connection finishes early)
        </label>
      </div>

      {/* Retries & Network Proxy */}
      <div className="p-5 rounded-2xl bg-[#0d1526] border border-slate-800 space-y-4">
        <h3 className="text-sm font-semibold text-white flex items-center gap-2">
          <RotateCcw className="w-4 h-4 text-emerald-400" />
          Automatic Retries & Network Proxy
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Max Automatic Retries
            </label>
            <Input
              type="number"
              min={0}
              max={50}
              value={form.max_retries}
              onChange={(e) =>
                setForm({ ...form, max_retries: Number(e.target.value) })
              }
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Base Retry Delay (seconds)
            </label>
            <Input
              type="number"
              min={1}
              max={120}
              value={form.retry_delay_seconds}
              onChange={(e) =>
                setForm({ ...form, retry_delay_seconds: Number(e.target.value) })
              }
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">
              HTTP / SOCKS Proxy URL (optional)
            </label>
            <Input
              value={form.proxy_url}
              onChange={(e) => setForm({ ...form, proxy_url: e.target.value })}
              placeholder="http://127.0.0.1:8080"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs text-slate-300 mb-1">
            Custom HTTP User-Agent
          </label>
          <Input
            value={form.user_agent}
            onChange={(e) => setForm({ ...form, user_agent: e.target.value })}
          />
        </div>

        <div className="pt-2 border-t border-slate-800 space-y-2.5">
          <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={form.browser_integration_enabled}
              onChange={(e) =>
                setForm({
                  ...form,
                  browser_integration_enabled: e.target.checked,
                })
              }
              className="accent-sky-500"
            />
            Enable Browser Download Interception (Chrome, Edge &amp; Firefox)
          </label>

          <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={form.confirm_browser_downloads !== false}
              onChange={(e) =>
                setForm({
                  ...form,
                  confirm_browser_downloads: e.target.checked,
                })
              }
              className="accent-sky-500"
            />
            Ask for confirmation before starting browser-intercepted downloads (Download File Info dialog)
          </label>

          <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={form.show_floating_video_panel !== false}
              onChange={(e) =>
                setForm({
                  ...form,
                  show_floating_video_panel: e.target.checked,
                })
              }
              className="accent-sky-500"
            />
            Show Floating &ldquo;Download this video&rdquo; Panel on Web Video Players
          </label>
        </div>
      </div>
    </form>
  );
};

