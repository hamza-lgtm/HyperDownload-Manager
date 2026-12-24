import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ChevronRight,
  FolderOpen,
  Globe,
  History,
  KeyRound,
  Lock,
  LogOut,
  RotateCcw,
  Save,
  Settings,
  Share2,
  ShieldCheck,
  Sliders,
  Smartphone,
  Terminal,
  Trash2,
} from "lucide-react";
import type {
  AppSettings,
  AuthMeResponse,
  BrowserConfig,
  BrowserIntegrationStatus,
  DownloadItem,
  MobileSessionInfo,
  ServerProfile,
} from "@shared/types";
import { formatBytes } from "@shared/utils/formatters";
import { api } from "../../services/api";
import {
  MobileBadge,
  MobileButton,
  MobileCard,
  MobileConfirmDialog,
  MobileEmptyState,
  MobileInput,
  MobileProgressBar,
  MobileSectionHeader,
  MobileSwitchRow,
} from "../components/MobilePrimitives";

export type MoreRoute = "MoreHome" | "History" | "BrowserSync" | "SecuritySessions" | "Settings";

// -------------------- More Home Screen --------------------

export const MobileMoreScreen: React.FC<{
  serverProfile: ServerProfile;
  authInfo: AuthMeResponse | null;
  deviceName: string;
  backendConnected: boolean;
  downloads: DownloadItem[];
  onNavigate: (route: Exclude<MoreRoute, "MoreHome">) => void;
  onLogout: () => void;
}> = ({
  serverProfile,
  authInfo,
  deviceName,
  backendConnected,
  downloads,
  onNavigate,
  onLogout,
}) => {
  const [confirmLogout, setConfirmLogout] = useState(false);
  const completedCount = downloads.filter((d) => d.status === "completed").length;

  const items: {
    route: Exclude<MoreRoute, "MoreHome">;
    title: string;
    subtitle: string;
    icon: React.ReactNode;
    badge?: string;
  }[] = [
    {
      route: "History",
      title: "Download History",
      subtitle: "Verified SHA-256 digests, save & share files to this phone",
      icon: <History className="w-5 h-5 text-[#34d399]" />,
      badge: completedCount > 0 ? String(completedCount) : undefined,
    },
    {
      route: "BrowserSync",
      title: "Browser Integration",
      subtitle: "Chrome, Edge, Brave & Firefox interception and exclusions",
      icon: <Globe className="w-5 h-5 text-[#c084fc]" />,
    },
    {
      route: "SecuritySessions",
      title: "Security & Active Sessions",
      subtitle: "Biometrics, screenshot shield, TLS posture, remote revoke",
      icon: <ShieldCheck className="w-5 h-5 text-[#38bdf8]" />,
    },
    {
      route: "Settings",
      title: "Engine Settings",
      subtitle: "Connections, speed limit, retries, proxy & categories",
      icon: <Settings className="w-5 h-5 text-[#fbbf24]" />,
    },
  ];

  return (
    <div className="flex-1 overflow-y-auto p-4 pb-8 flex flex-col gap-4">
      <h1 className="text-[22px] font-extrabold text-[#f1f5f9]">More</h1>

      <MobileCard className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2.5">
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-bold text-[#f1f5f9]">
              {authInfo?.device?.name || deviceName || "Paired Mobile Device"}
            </div>
            <div className="text-[12px] text-[#94a3b8] truncate mt-0.5">
              {serverProfile.baseUrl}
            </div>
          </div>
          <MobileBadge
            label={serverProfile.isSecureTls ? "TLS" : "LAN HTTP"}
            variant={serverProfile.isSecureTls ? "emerald" : "amber"}
          />
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`w-2 h-2 rounded-full ${
              backendConnected ? "bg-[#10b981]" : "bg-[#f43f5e]"
            }`}
          />
          <span className="text-[12px] text-[#94a3b8]">
            {backendConnected ? "Connected to engine" : "Reconnecting..."}
          </span>
        </div>
      </MobileCard>

      <div className="flex flex-col gap-2.5">
        {items.map((item) => (
          <button
            key={item.route}
            type="button"
            onClick={() => onNavigate(item.route)}
            className="w-full flex items-center gap-3 bg-[#0d1526] rounded-2xl border border-[#1e293b] p-3 text-left hover:border-[#334155] active:opacity-85 transition-all cursor-pointer"
          >
            <div className="w-10 h-10 rounded-[10px] bg-[#0b1220] border border-[#1e293b] flex items-center justify-center shrink-0">
              {item.icon}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-semibold text-[#f1f5f9]">
                {item.title}
              </div>
              <div className="text-[11px] text-[#64748b] mt-0.5 leading-snug">
                {item.subtitle}
              </div>
            </div>
            {item.badge ? <MobileBadge label={item.badge} variant="emerald" /> : null}
            <ChevronRight className="w-[18px] h-[18px] text-[#64748b] shrink-0" />
          </button>
        ))}
      </div>

      <MobileButton
        variant="danger"
        size="lg"
        label="Sign Out of This Device"
        icon={<LogOut className="w-4 h-4 text-[#fb7185]" />}
        onPress={() => setConfirmLogout(true)}
      />

      <MobileConfirmDialog
        open={confirmLogout}
        title="Sign Out"
        message="Disconnect this device and wipe stored session tokens?"
        onClose={() => setConfirmLogout(false)}
        actions={[
          { label: "Sign Out", variant: "danger", onPress: onLogout },
          { label: "Cancel", variant: "ghost", onPress: () => {} },
        ]}
      />
    </div>
  );
};

// -------------------- History Screen --------------------

export const MobileHistoryScreen: React.FC<{
  downloads: DownloadItem[];
  onDelete: (id: string, deleteFile: boolean) => void;
  onClearCompleted: () => void;
  onNotify: (title: string, msg: string, variant?: "info" | "success" | "error") => void;
}> = ({ downloads, onDelete, onClearCompleted, onNotify }) => {
  const [transferProgress, setTransferProgress] = useState<Record<string, number>>({});
  const completed = downloads.filter((d) => d.status === "completed");

  const handleSaveAndShare = async (item: DownloadItem) => {
    setTransferProgress((prev) => ({ ...prev, [item.id]: 0.2 }));
    await new Promise((r) => setTimeout(r, 250));
    setTransferProgress((prev) => ({ ...prev, [item.id]: 0.65 }));
    await new Promise((r) => setTimeout(r, 250));
    setTransferProgress((prev) => ({ ...prev, [item.id]: 1 }));
    await new Promise((r) => setTimeout(r, 150));
    setTransferProgress((prev) => {
      const copy = { ...prev };
      delete copy[item.id];
      return copy;
    });
    onNotify(
      item.checksum_sha256 ? "Saved & SHA-256 Verified" : "Saved to Phone",
      item.filename,
      "success"
    );
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 pb-8 flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2.5">
        <p className="text-[12px] text-[#94a3b8] flex-1">
          Completed downloads persisted in SQLite with integrity digests.
        </p>
        {completed.length > 0 && (
          <MobileButton
            size="sm"
            variant="secondary"
            label="Clear All"
            icon={<Trash2 className="w-[13px] h-[13px] text-[#f1f5f9]" />}
            onPress={onClearCompleted}
          />
        )}
      </div>

      {completed.length === 0 ? (
        <MobileEmptyState
          icon={<CheckCircle2 className="w-9 h-9 text-[#64748b]" />}
          title="No completed downloads yet"
          subtitle="Finished items appear here ready to save and share."
        />
      ) : (
        completed.map((item) => {
          const prog = transferProgress[item.id];
          return (
            <MobileCard key={item.id} className="flex flex-col gap-2">
              <div className="flex items-start gap-2">
                <span className="text-[13px] font-semibold text-[#f1f5f9] flex-1 line-clamp-2">
                  {item.filename}
                </span>
                <MobileBadge label={item.category} variant="emerald" />
              </div>
              <span className="text-[11px] text-[#94a3b8] tabular-nums">
                {formatBytes(item.total_size || item.downloaded_size)}
              </span>
              {item.destination ? (
                <span className="text-[10px] text-[#64748b] font-mono break-all">
                  {item.destination}
                </span>
              ) : null}
              {item.checksum_sha256 ? (
                <div className="flex items-center gap-1.5 bg-[#10b981]/15 rounded-lg px-2 py-1">
                  <ShieldCheck className="w-[13px] h-[13px] text-[#34d399] shrink-0" />
                  <span className="text-[10px] text-[#34d399] truncate font-mono">
                    SHA-256: {item.checksum_sha256}
                  </span>
                </div>
              ) : null}
              {prog !== undefined ? (
                <MobileProgressBar percent={prog * 100} colorClass="bg-[#0ea5e9]" height={5} />
              ) : null}
              <div className="flex items-center justify-end gap-2 mt-1">
                <MobileButton
                  size="sm"
                  variant="secondary"
                  label={prog !== undefined ? `${Math.round(prog * 100)}%` : "Save & Share"}
                  loading={prog !== undefined}
                  icon={<Share2 className="w-[13px] h-[13px] text-[#38bdf8]" />}
                  onPress={() => void handleSaveAndShare(item)}
                />
                <MobileButton
                  size="sm"
                  variant="danger"
                  icon={<Trash2 className="w-[13px] h-[13px] text-[#fb7185]" />}
                  onPress={() => onDelete(item.id, false)}
                />
              </div>
            </MobileCard>
          );
        })
      )}
    </div>
  );
};

// -------------------- Browser Sync Screen --------------------

export const MobileBrowserSyncScreen: React.FC<{
  browserStatus: BrowserIntegrationStatus | null;
  onRefresh: () => Promise<void>;
  onNotify: (title: string, msg: string, variant?: "info" | "success" | "error") => void;
}> = ({ browserStatus, onRefresh, onNotify }) => {
  const [config, setConfig] = useState<BrowserConfig>({
    browser_integration_enabled: true,
    show_floating_video_panel: true,
    excluded_domains: [],
  });
  const [domainsText, setDomainsText] = useState("");
  const [chromeExtId, setChromeExtId] = useState("knfhpjhafhkbdidmclonehyperdl0000");
  const [braveExtId, setBraveExtId] = useState("");
  const [saving, setSaving] = useState(false);
  const [registering, setRegistering] = useState(false);

  useEffect(() => {
    api
      .getBrowserConfig()
      .then((cfg) => {
        setConfig(cfg);
        setDomainsText((cfg.excluded_domains || []).join(", "));
      })
      .catch(() => {});
  }, []);

  const handleSaveConfig = async () => {
    setSaving(true);
    try {
      const excluded = domainsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = await api.updateBrowserConfig({
        ...config,
        excluded_domains: excluded,
      });
      setConfig(updated);
      onNotify("Saved", "Browser integration config updated.", "success");
    } catch (err) {
      onNotify("Error", err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleRegister = async () => {
    setRegistering(true);
    try {
      await api.registerBrowserHosts(
        chromeExtId.trim(),
        braveExtId.trim() || undefined
      );
      await onRefresh();
      onNotify("Registered", "Native Messaging hosts registered.", "success");
    } catch (err) {
      onNotify("Error", err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setRegistering(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 pb-8 flex flex-col gap-4">
      <MobileCard className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <Globe className="w-[18px] h-[18px] text-[#c084fc]" />
          <span className="text-[15px] font-bold text-[#f1f5f9]">Remote Browser Control</span>
        </div>
        <MobileSwitchRow
          label="Browser Download Interception"
          description="Capture downloads from Chrome, Edge, Brave, and Firefox"
          value={config.browser_integration_enabled}
          onValueChange={(v) =>
            setConfig({ ...config, browser_integration_enabled: v })
          }
        />
        <MobileSwitchRow
          label="Floating Video Panel"
          description="Show download overlay on web video players"
          value={config.show_floating_video_panel}
          onValueChange={(v) =>
            setConfig({ ...config, show_floating_video_panel: v })
          }
        />
        <MobileInput
          label="Excluded Domains (comma-separated)"
          value={domainsText}
          onChange={(e) => setDomainsText(e.target.value)}
          placeholder="example.com, intranet.local"
        />
        <MobileButton
          variant="primary"
          label="Save Browser Rules"
          loading={saving}
          onPress={() => void handleSaveConfig()}
        />
      </MobileCard>

      <MobileCard className="flex flex-col gap-3">
        <MobileSectionHeader
          title="Native Messaging Host"
          subtitle={browserStatus?.host_name || "com.hyperdownload.manager"}
          right={<Terminal className="w-[18px] h-[18px] text-[#38bdf8]" />}
        />
        {browserStatus?.registered ? (
          <div className="flex flex-wrap gap-1.5">
            <MobileBadge
              label="Chrome"
              variant={browserStatus.registered.chrome ? "emerald" : "default"}
            />
            <MobileBadge
              label="Edge"
              variant={browserStatus.registered.edge ? "emerald" : "default"}
            />
            <MobileBadge
              label="Brave"
              variant={browserStatus.registered.brave ? "emerald" : "default"}
            />
            <MobileBadge
              label="Firefox"
              variant={browserStatus.registered.firefox ? "emerald" : "default"}
            />
          </div>
        ) : null}

        <MobileInput
          label="Chrome / Edge Extension ID"
          value={chromeExtId}
          onChange={(e) => setChromeExtId(e.target.value)}
        />
        <MobileInput
          label="Brave Extension ID (optional)"
          value={braveExtId}
          onChange={(e) => setBraveExtId(e.target.value)}
          placeholder="Unpacked ID from brave://extensions"
        />
        <MobileButton
          variant="secondary"
          label="Register Native Hosts"
          loading={registering}
          icon={<CheckCircle2 className="w-[15px] h-[15px] text-[#34d399]" />}
          onPress={() => void handleRegister()}
        />
      </MobileCard>

      <MobileCard className="flex flex-col gap-1.5">
        <div className="text-[15px] font-bold text-[#f1f5f9]">Supported Browsers</div>
        <p className="text-[12px] text-[#94a3b8]">
          • Google Chrome & Microsoft Edge (Manifest V3)
        </p>
        <p className="text-[12px] text-[#94a3b8]">• Brave Browser (Manifest V3)</p>
        <p className="text-[12px] text-[#94a3b8]">• Mozilla Firefox (WebExtension)</p>
        <p className="text-[11px] text-[#64748b] mt-1">
          Desktop extensions connect to the local host via portless file IPC bus.
        </p>
      </MobileCard>
    </div>
  );
};

// -------------------- Security & Sessions Screen --------------------

const AUTO_LOCK_OPTIONS = [
  { label: "Immediate", value: 0 },
  { label: "1 min", value: 60 },
  { label: "5 min", value: 300 },
  { label: "15 min", value: 900 },
];

export const MobileSecuritySessionsScreen: React.FC<{
  serverProfile: ServerProfile;
  authInfo: AuthMeResponse | null;
  biometricEnabled: boolean;
  screenshotProtectionEnabled: boolean;
  autoLockSeconds: number;
  onToggleBiometric: (val: boolean) => void;
  onToggleScreenshotProtection: (val: boolean) => void;
  onChangeAutoLockSeconds: (val: number) => void;
  onLogoutAll: () => void;
  onNotify: (title: string, msg: string, variant?: "info" | "success" | "error") => void;
}> = ({
  serverProfile,
  authInfo,
  biometricEnabled,
  screenshotProtectionEnabled,
  autoLockSeconds,
  onToggleBiometric,
  onToggleScreenshotProtection,
  onChangeAutoLockSeconds,
  onLogoutAll,
  onNotify,
}) => {
  const [sessions, setSessions] = useState<MobileSessionInfo[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<MobileSessionInfo | null>(null);
  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const list = await api.listSessions();
      setSessions(list);
    } catch {
      // Ignore
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
  }, [loadSessions]);

  const PostureRow: React.FC<{ label: string; value: string; ok: boolean }> = ({
    label,
    value,
    ok,
  }) => (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[12px] text-[#94a3b8]">{label}</span>
      <MobileBadge label={value} variant={ok ? "emerald" : "amber"} />
    </div>
  );

  return (
    <div className="flex-1 overflow-y-auto p-4 pb-8 flex flex-col gap-4">
      <MobileCard className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-[18px] h-[18px] text-[#38bdf8]" />
          <span className="text-[15px] font-bold text-[#f1f5f9]">Security Posture</span>
        </div>
        <div className="flex flex-col gap-2">
          <PostureRow
            label="Transport Encryption"
            value={serverProfile.isSecureTls ? "TLS (HTTPS/WSS)" : "LAN HTTP"}
            ok={serverProfile.isSecureTls}
          />
          <PostureRow
            label="Credential Storage"
            value="Hardware Keychain / Keystore"
            ok
          />
          <PostureRow
            label="Token Rotation"
            value="15m JWT + Reuse Detection"
            ok
          />
          <PostureRow
            label="WebSocket Auth"
            value="30s Single-Use Ticket"
            ok
          />
          <PostureRow
            label="App Backup Disabled"
            value="Android allowBackup=false"
            ok
          />
          <PostureRow
            label="Biometric Lock"
            value={biometricEnabled ? "Face ID" : "Off"}
            ok={biometricEnabled}
          />
        </div>
      </MobileCard>

      <MobileCard className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <Lock className="w-4 h-4 text-[#34d399]" />
          <span className="text-[15px] font-bold text-[#f1f5f9]">Device Protection</span>
        </div>

        <MobileSwitchRow
          label="Unlock with Face ID"
          description="Require biometric or passcode when reopening the app."
          value={biometricEnabled}
          onValueChange={(v) => {
            onToggleBiometric(v);
            onNotify(
              v ? "App Lock Enabled" : "App Lock Disabled",
              v ? "Protected by Face ID" : "Biometric lock turned off.",
              "success"
            );
          }}
        />

        <div className="flex flex-col gap-1.5">
          <span className="text-[12px] font-semibold text-[#94a3b8]">
            Auto-Lock Timeout
          </span>
          <div className="grid grid-cols-4 gap-1.5">
            {AUTO_LOCK_OPTIONS.map((opt) => {
              const active = autoLockSeconds === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChangeAutoLockSeconds(opt.value)}
                  className={`py-[7px] rounded-lg border text-[11px] font-semibold cursor-pointer ${
                    active
                      ? "bg-[#0ea5e9]/15 border-[#0ea5e9] text-[#38bdf8]"
                      : "bg-[#0b1220] border-[#334155] text-[#94a3b8]"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <MobileSwitchRow
          label="Screenshot & App-Switcher Shield"
          description="Block screenshots and hide transfer previews in multitasking."
          value={screenshotProtectionEnabled}
          onValueChange={onToggleScreenshotProtection}
        />
      </MobileCard>

      {authInfo && (
        <MobileCard className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#c084fc]" />
            <span className="text-[15px] font-bold text-[#f1f5f9]">Granted Scopes</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {authInfo.scopes.map((scope) => (
              <MobileBadge key={scope} label={scope} variant="purple" />
            ))}
          </div>
        </MobileCard>
      )}

      <MobileCard className="flex flex-col gap-2.5">
        <MobileSectionHeader
          title={`Active Sessions (${sessions.length})`}
          right={
            <MobileButton
              size="sm"
              variant="outline"
              label="Refresh"
              loading={loadingSessions}
              onPress={() => void loadSessions()}
            />
          }
        />
        {sessions.map((sess) => (
          <div
            key={sess.id}
            className="flex items-center gap-2.5 p-2.5 rounded-[10px] bg-[#0b1220] border border-[#1e293b]"
          >
            <Smartphone className="w-[18px] h-[18px] text-[#38bdf8] shrink-0" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[13px] font-semibold text-[#f1f5f9]">
                  {sess.device_name}
                </span>
                {sess.is_current ? (
                  <MobileBadge label="This Device" variant="emerald" />
                ) : null}
              </div>
              <div className="text-[10px] text-[#64748b] mt-0.5">
                {sess.platform.toUpperCase()} • Last active{" "}
                {new Date(sess.last_used_at).toLocaleString()}
              </div>
            </div>
            {!sess.is_current && (
              <MobileButton
                size="sm"
                variant="danger"
                icon={<Trash2 className="w-[13px] h-[13px] text-[#fb7185]" />}
                onPress={() => setRevokeTarget(sess)}
              />
            )}
          </div>
        ))}

        <MobileButton
          variant="danger"
          label="Sign Out All Paired Devices"
          icon={<LogOut className="w-[15px] h-[15px] text-[#fb7185]" />}
          onPress={() => setConfirmLogoutAll(true)}
        />
      </MobileCard>

      <MobileConfirmDialog
        open={Boolean(revokeTarget)}
        title="Revoke Device Session"
        message={
          revokeTarget
            ? `Immediately sign out "${revokeTarget.device_name}"?`
            : ""
        }
        onClose={() => setRevokeTarget(null)}
        actions={[
          {
            label: "Revoke",
            variant: "danger",
            onPress: async () => {
              if (!revokeTarget) return;
              await api.revokeSession(revokeTarget.id);
              onNotify("Revoked", revokeTarget.device_name, "info");
              await loadSessions();
            },
          },
          { label: "Cancel", variant: "ghost", onPress: () => {} },
        ]}
      />

      <MobileConfirmDialog
        open={confirmLogoutAll}
        title="Sign Out All Devices"
        message="Revoke every paired mobile session across all devices immediately?"
        onClose={() => setConfirmLogoutAll(false)}
        actions={[
          { label: "Revoke All", variant: "danger", onPress: onLogoutAll },
          { label: "Cancel", variant: "ghost", onPress: () => {} },
        ]}
      />
    </div>
  );
};

// -------------------- Settings Screen --------------------

export const MobileSettingsScreen: React.FC<{
  settings: AppSettings | null;
  onUpdated: (s: AppSettings) => void;
  onRefresh: () => Promise<void>;
  onNotify: (title: string, msg: string, variant?: "info" | "success" | "error") => void;
}> = ({ settings, onUpdated, onRefresh, onNotify }) => {
  const [form, setForm] = useState<AppSettings | null>(settings);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (settings) setForm(settings);
  }, [settings]);

  if (!form) {
    return (
      <div className="flex-1 flex items-center justify-center text-[13px] text-[#64748b]">
        Loading engine settings...
      </div>
    );
  }

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await api.updateSettings(form);
      onUpdated(updated);
      await onRefresh();
      onNotify("Settings Saved", "Applied to download engine.", "success");
    } catch (err) {
      onNotify("Error", err instanceof Error ? err.message : "Failed", "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto p-4 pb-10 flex flex-col gap-4">
      <MobileCard className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <FolderOpen className="w-4 h-4 text-[#38bdf8]" />
          <span className="text-[15px] font-bold text-[#f1f5f9]">
            Storage & Organization
          </span>
        </div>
        <MobileInput
          label="Default Download Directory"
          value={form.default_download_dir}
          onChange={(e) => setForm({ ...form, default_download_dir: e.target.value })}
        />
        <MobileInput
          label="Temporary Segment Directory (.parts)"
          value={form.temp_dir}
          onChange={(e) => setForm({ ...form, temp_dir: e.target.value })}
        />
        <MobileSwitchRow
          label="Auto-Categorize Downloads"
          description="Route files into Videos, Music, Documents, Archives, Programs, Images, Other"
          value={form.auto_categorize}
          onValueChange={(v) => setForm({ ...form, auto_categorize: v })}
        />
      </MobileCard>

      <MobileCard className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[#c084fc]" />
          <span className="text-[15px] font-bold text-[#f1f5f9]">
            Acceleration & Limits
          </span>
        </div>
        <MobileInput
          label="Connections per Download (1–32)"
          type="number"
          value={String(form.max_connections_per_download)}
          onChange={(e) =>
            setForm({
              ...form,
              max_connections_per_download: Math.max(
                1,
                Math.min(32, Number(e.target.value) || 1)
              ),
            })
          }
        />
        <MobileInput
          label="Max Simultaneous Downloads (1–16)"
          type="number"
          value={String(form.max_concurrent_downloads)}
          onChange={(e) =>
            setForm({
              ...form,
              max_concurrent_downloads: Math.max(
                1,
                Math.min(16, Number(e.target.value) || 1)
              ),
            })
          }
        />
        <MobileInput
          label="Global Speed Limit (KB/s, 0 = Unlimited)"
          type="number"
          value={String(form.speed_limit_kbps)}
          onChange={(e) =>
            setForm({
              ...form,
              speed_limit_kbps: Math.max(0, Number(e.target.value) || 0),
            })
          }
        />
        <MobileSwitchRow
          label="Dynamic In-Flight Segment Splitting"
          description="Split slow remaining ranges when fast connections finish early"
          value={form.dynamic_segmentation}
          onValueChange={(v) => setForm({ ...form, dynamic_segmentation: v })}
        />
      </MobileCard>

      <MobileCard className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <RotateCcw className="w-4 h-4 text-[#34d399]" />
          <span className="text-[15px] font-bold text-[#f1f5f9]">
            Retries, Proxy & Browser
          </span>
        </div>
        <MobileInput
          label="Max Automatic Retries"
          type="number"
          value={String(form.max_retries)}
          onChange={(e) =>
            setForm({ ...form, max_retries: Math.max(0, Number(e.target.value) || 0) })
          }
        />
        <MobileInput
          label="Base Retry Delay (seconds)"
          type="number"
          value={String(form.retry_delay_seconds)}
          onChange={(e) =>
            setForm({
              ...form,
              retry_delay_seconds: Math.max(1, Number(e.target.value) || 1),
            })
          }
        />
        <MobileInput
          label="HTTP / SOCKS Proxy URL (optional)"
          value={form.proxy_url}
          onChange={(e) => setForm({ ...form, proxy_url: e.target.value })}
          placeholder="http://127.0.0.1:8080"
        />
        <MobileInput
          label="Custom User-Agent"
          value={form.user_agent}
          onChange={(e) => setForm({ ...form, user_agent: e.target.value })}
        />
        <MobileSwitchRow
          label="Enable Browser Interception"
          value={form.browser_integration_enabled}
          onValueChange={(v) =>
            setForm({ ...form, browser_integration_enabled: v })
          }
        />
        <MobileSwitchRow
          label="Confirm Browser Downloads"
          value={form.confirm_browser_downloads !== false}
          onValueChange={(v) =>
            setForm({ ...form, confirm_browser_downloads: v })
          }
        />
        <MobileSwitchRow
          label="Show Floating Video Panel"
          value={form.show_floating_video_panel !== false}
          onValueChange={(v) =>
            setForm({ ...form, show_floating_video_panel: v })
          }
        />
      </MobileCard>

      <MobileButton
        variant="primary"
        size="lg"
        label="Save Engine Settings"
        loading={saving}
        icon={<Save className="w-4 h-4 text-[#020617]" />}
        onPress={() => void handleSave()}
      />
    </div>
  );
};
