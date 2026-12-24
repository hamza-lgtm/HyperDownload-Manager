import React, { useEffect, useState } from "react";
import {
  Battery,
  CalendarClock,
  ChevronLeft,
  Download,
  Fingerprint,
  Layers,
  LayoutDashboard,
  Maximize2,
  Menu,
  Monitor,
  Shield,
  Signal,
  Smartphone,
  Wifi,
} from "lucide-react";
import type {
  AppSettings,
  AuthMeResponse,
  BrowserIntegrationStatus,
  DownloadItem,
  DownloadStats,
  QueueConfig,
  ScheduleTask,
  ServerProfile,
  ToastNotification,
} from "@shared/types";
import { api } from "../services/api";
import {
  MobileAddDownloadSheet,
  MobileBiometricLockScreen,
  MobileRefreshUrlSheet,
  MobileToastBanner,
  MobileVideoFormatSheet,
} from "./components/MobileSheets";
import {
  MobileConnectScreen,
  MobileDashboardScreen,
  MobileDownloadsScreen,
  MobileQueuesScreen,
  MobileSchedulerScreen,
} from "./screens/MobilePrimaryScreens";
import {
  MobileBrowserSyncScreen,
  MobileHistoryScreen,
  MobileMoreScreen,
  MobileSecuritySessionsScreen,
  MobileSettingsScreen,
  type MoreRoute,
} from "./screens/MobileMoreScreens";

type MobileTab = "Dashboard" | "Downloads" | "Queues" | "Scheduler" | "More";

const MORE_TITLES: Record<Exclude<MoreRoute, "MoreHome">, string> = {
  History: "Download History",
  BrowserSync: "Browser Integration",
  SecuritySessions: "Security & Sessions",
  Settings: "Engine Settings",
};

interface MobileAppPreviewProps {
  downloads: DownloadItem[];
  queues: QueueConfig[];
  schedules: ScheduleTask[];
  settings: AppSettings | null;
  stats: DownloadStats | null;
  browserStatus: BrowserIntegrationStatus | null;
  speedHistory: number[];
  backendConnected: boolean;
  toasts: ToastNotification[];
  onDismissToast: (id: string) => void;
  onPushToast: (
    title: string,
    message: string,
    variant?: ToastNotification["variant"]
  ) => void;
  onRefreshAll: () => Promise<void>;
  onSettingsUpdated: (s: AppSettings) => void;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRetry: (id: string) => void;
  onDelete: (id: string, deleteFile: boolean) => void;
  onPauseAll: () => void;
  onResumeAll: () => void;
  onClearCompleted: () => void;
  onSwitchToDesktop: () => void;
}

export const MobileAppPreview: React.FC<MobileAppPreviewProps> = ({
  downloads,
  queues,
  schedules,
  settings,
  stats,
  browserStatus,
  speedHistory,
  backendConnected,
  toasts,
  onDismissToast,
  onPushToast,
  onRefreshAll,
  onSettingsUpdated,
  onPause,
  onResume,
  onRetry,
  onDelete,
  onPauseAll,
  onResumeAll,
  onClearCompleted,
  onSwitchToDesktop,
}) => {
  const [activeTab, setActiveTab] = useState<MobileTab>("Dashboard");
  const [moreRoute, setMoreRoute] = useState<MoreRoute>("MoreHome");
  const [isAuthenticated, setIsAuthenticated] = useState(true);
  const [isLocked, setIsLocked] = useState(false);
  const [frameMode, setFrameMode] = useState<"device" | "full">("device");

  const [addOpen, setAddOpen] = useState(false);
  const [videoOpen, setVideoOpen] = useState(false);
  const [modalInitialUrl, setModalInitialUrl] = useState("");
  const [refreshingItem, setRefreshingItem] = useState<DownloadItem | null>(null);

  const [authInfo, setAuthInfo] = useState<AuthMeResponse | null>(null);
  const [deviceName, setDeviceName] = useState("iPhone 16 Pro");
  const [revocationMessage, setRevocationMessage] = useState<string | null>(null);
  const [serverProfile, setServerProfile] = useState<ServerProfile>(() => ({
    baseUrl:
      typeof window !== "undefined"
        ? window.location.origin
        : "https://downloads.hyperdl.app",
    allowInsecureLan: false,
    isSecureTls:
      typeof window !== "undefined"
        ? window.location.protocol === "https:"
        : true,
  }));

  const [biometricEnabled, setBiometricEnabled] = useState(true);
  const [screenshotProtectionEnabled, setScreenshotProtectionEnabled] = useState(true);
  const [autoLockSeconds, setAutoLockSeconds] = useState(60);

  useEffect(() => {
    api
      .getCurrentAuth()
      .then((me) => {
        setAuthInfo(me);
        if (me.device?.name) setDeviceName(me.device.name);
      })
      .catch(() => {});
  }, []);

  const handleSaveAndShare = (item: DownloadItem) => {
    onPushToast(
      item.checksum_sha256 ? "Saved & SHA-256 Verified" : "Saved to Device",
      item.filename,
      "success"
    );
  };

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setIsAuthenticated(false);
    setRevocationMessage(null);
    setMoreRoute("MoreHome");
  };

  const handleLogoutAll = async () => {
    await api.logoutAll().catch(() => {});
    setIsAuthenticated(false);
    setRevocationMessage("All paired sessions were revoked remotely.");
    setMoreRoute("MoreHome");
  };

  const tabs: { id: MobileTab; label: string; icon: React.ReactNode }[] = [
    { id: "Dashboard", label: "Dashboard", icon: <LayoutDashboard className="w-5 h-5" /> },
    { id: "Downloads", label: "Downloads", icon: <Download className="w-5 h-5" /> },
    { id: "Queues", label: "Queues", icon: <Layers className="w-5 h-5" /> },
    { id: "Scheduler", label: "Scheduler", icon: <CalendarClock className="w-5 h-5" /> },
    { id: "More", label: "More", icon: <Menu className="w-5 h-5" /> },
  ];

  const mobileViewportContent = (
    <div className="relative flex flex-col w-full h-full bg-[#090d16] text-[#f1f5f9] overflow-hidden select-none">
      {/* iOS Status Bar (shown in device frame mode) */}
      {frameMode === "device" && (
        <div className="relative flex items-center justify-between px-7 pt-3 pb-2 bg-[#090d16] shrink-0 text-[12px] font-semibold text-[#f1f5f9]">
          <span className="tabular-nums">9:41</span>
          <div className="absolute left-1/2 -translate-x-1/2 top-2.5 w-[104px] h-[26px] rounded-full bg-black border border-slate-800/80 flex items-center justify-end pr-2.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#0f172a] border border-slate-700/80" />
          </div>
          <div className="flex items-center gap-1.5 text-[#f1f5f9]">
            <Signal className="w-3.5 h-3.5" />
            <Wifi className="w-3.5 h-3.5" />
            <Battery className="w-4 h-4" />
          </div>
        </div>
      )}

      {/* Main Mobile Screen Area */}
      {!isAuthenticated ? (
        <MobileConnectScreen
          serverProfile={serverProfile}
          revocationMessage={revocationMessage}
          onPaired={(profile, name) => {
            setServerProfile(profile);
            setDeviceName(name);
            setRevocationMessage(null);
            setIsAuthenticated(true);
            onPushToast("Device Paired", `Connected as ${name}`, "success");
          }}
        />
      ) : (
        <>
          {/* Stack Header when inside a More sub-screen */}
          {activeTab === "More" && moreRoute !== "MoreHome" && (
            <div className="flex items-center gap-2 px-3 py-3 bg-[#0c1322] border-b border-[#1e293b] shrink-0">
              <button
                type="button"
                onClick={() => setMoreRoute("MoreHome")}
                className="inline-flex items-center gap-1 text-[#0ea5e9] text-[13px] font-semibold px-1.5 py-1 rounded-lg hover:bg-[#1e293b]/50 cursor-pointer"
              >
                <ChevronLeft className="w-5 h-5" />
                <span>More</span>
              </button>
              <span className="text-[15px] font-bold text-[#f1f5f9] truncate">
                {MORE_TITLES[moreRoute]}
              </span>
            </div>
          )}

          {/* Active Screen */}
          <div className="flex-1 flex flex-col min-h-0">
            {activeTab === "Dashboard" && (
              <MobileDashboardScreen
                downloads={downloads}
                stats={stats}
                speedHistory={speedHistory}
                backendConnected={backendConnected}
                onOpenAddUrl={() => {
                  setModalInitialUrl("");
                  setAddOpen(true);
                }}
                onOpenVideoExtract={() => {
                  setModalInitialUrl("");
                  setVideoOpen(true);
                }}
                onPause={onPause}
                onResume={onResume}
                onRetry={onRetry}
                onDelete={onDelete}
                onPauseAll={onPauseAll}
                onResumeAll={onResumeAll}
                onRefreshExpiredUrl={setRefreshingItem}
                onSaveAndShare={handleSaveAndShare}
              />
            )}

            {activeTab === "Downloads" && (
              <MobileDownloadsScreen
                downloads={downloads}
                onOpenAddUrl={() => {
                  setModalInitialUrl("");
                  setAddOpen(true);
                }}
                onOpenVideoExtract={() => {
                  setModalInitialUrl("");
                  setVideoOpen(true);
                }}
                onPause={onPause}
                onResume={onResume}
                onRetry={onRetry}
                onDelete={onDelete}
                onPauseAll={onPauseAll}
                onResumeAll={onResumeAll}
                onClearCompleted={onClearCompleted}
                onRefreshExpiredUrl={setRefreshingItem}
                onSaveAndShare={handleSaveAndShare}
              />
            )}

            {activeTab === "Queues" && (
              <MobileQueuesScreen
                queues={queues}
                downloads={downloads}
                onRefresh={onRefreshAll}
                onNotify={onPushToast}
              />
            )}

            {activeTab === "Scheduler" && (
              <MobileSchedulerScreen
                schedules={schedules}
                queues={queues}
                downloads={downloads}
                onRefresh={onRefreshAll}
                onNotify={onPushToast}
              />
            )}

            {activeTab === "More" && moreRoute === "MoreHome" && (
              <MobileMoreScreen
                serverProfile={serverProfile}
                authInfo={authInfo}
                deviceName={deviceName}
                backendConnected={backendConnected}
                downloads={downloads}
                onNavigate={(route) => setMoreRoute(route)}
                onLogout={() => void handleLogout()}
              />
            )}

            {activeTab === "More" && moreRoute === "History" && (
              <MobileHistoryScreen
                downloads={downloads}
                onDelete={onDelete}
                onClearCompleted={onClearCompleted}
                onNotify={onPushToast}
              />
            )}

            {activeTab === "More" && moreRoute === "BrowserSync" && (
              <MobileBrowserSyncScreen
                browserStatus={browserStatus}
                onRefresh={onRefreshAll}
                onNotify={onPushToast}
              />
            )}

            {activeTab === "More" && moreRoute === "SecuritySessions" && (
              <MobileSecuritySessionsScreen
                serverProfile={serverProfile}
                authInfo={authInfo}
                biometricEnabled={biometricEnabled}
                screenshotProtectionEnabled={screenshotProtectionEnabled}
                autoLockSeconds={autoLockSeconds}
                onToggleBiometric={setBiometricEnabled}
                onToggleScreenshotProtection={setScreenshotProtectionEnabled}
                onChangeAutoLockSeconds={setAutoLockSeconds}
                onLogoutAll={() => void handleLogoutAll()}
                onNotify={onPushToast}
              />
            )}

            {activeTab === "More" && moreRoute === "Settings" && (
              <MobileSettingsScreen
                settings={settings}
                onUpdated={onSettingsUpdated}
                onRefresh={onRefreshAll}
                onNotify={onPushToast}
              />
            )}
          </div>

          {/* Bottom Tab Bar */}
          <nav className="h-[62px] bg-[#0c1322] border-t border-[#1e293b] px-2 pt-1.5 pb-2 flex items-center justify-around shrink-0">
            {tabs.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id);
                    if (tab.id === "More" && activeTab === "More") {
                      setMoreRoute("MoreHome");
                    }
                  }}
                  className={`flex-1 flex flex-col items-center justify-center gap-1 py-1 cursor-pointer transition-colors ${
                    active ? "text-[#0ea5e9]" : "text-[#64748b] hover:text-[#94a3b8]"
                  }`}
                >
                  {tab.icon}
                  <span className="text-[10px] font-semibold leading-none">
                    {tab.label}
                  </span>
                </button>
              );
            })}
          </nav>
        </>
      )}

      {/* iOS Home Indicator */}
      {frameMode === "device" && (
        <div className="bg-[#0c1322] pb-2 pt-1 flex justify-center shrink-0">
          <div className="w-32 h-1 rounded-full bg-slate-600/80" />
        </div>
      )}

      {/* Bottom Sheets & Overlays */}
      <MobileAddDownloadSheet
        visible={addOpen}
        onClose={() => setAddOpen(false)}
        queues={queues}
        defaultConnections={settings?.max_connections_per_download || 8}
        initialUrl={modalInitialUrl}
        onCreated={() => void onRefreshAll()}
        onSwitchToVideo={(videoUrl) => {
          setModalInitialUrl(videoUrl);
          setVideoOpen(true);
        }}
      />

      <MobileVideoFormatSheet
        visible={videoOpen}
        onClose={() => setVideoOpen(false)}
        queues={queues}
        initialUrl={modalInitialUrl}
        onCreated={() => void onRefreshAll()}
      />

      <MobileRefreshUrlSheet
        item={refreshingItem}
        onClose={() => setRefreshingItem(null)}
        onRefreshed={() => void onRefreshAll()}
      />

      <MobileToastBanner toasts={toasts} onDismiss={onDismissToast} />

      {isLocked && (
        <MobileBiometricLockScreen
          label="Face ID"
          error={null}
          onUnlock={() => {
            setIsLocked(false);
            onPushToast("Unlocked", "Face ID verified.", "success");
          }}
        />
      )}
    </div>
  );

  return (
    <div className="flex flex-col h-screen w-screen bg-[#050810] text-slate-100 overflow-hidden">
      {/* Preview Studio Header Bar */}
      <header className="h-12 px-4 bg-[#090d16] border-b border-slate-800/90 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[#0ea5e9]/15 border border-[#0ea5e9]/35 flex items-center justify-center shrink-0">
            <Smartphone className="w-4 h-4 text-[#38bdf8]" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-white truncate">
              HyperDownload Mobile Preview
            </div>
            <div className="text-[10px] text-slate-400 truncate hidden sm:block">
              Expo / React Native UI • Live Engine Connected
            </div>
          </div>
        </div>

        {/* Preview State Controls */}
        <div className="flex items-center gap-1.5">
          <div className="hidden md:flex items-center bg-[#0b1220] border border-slate-800 rounded-lg p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => {
                setIsLocked(false);
                setIsAuthenticated(true);
              }}
              className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-colors ${
                isAuthenticated && !isLocked
                  ? "bg-[#0ea5e9] text-[#020617]"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Paired App
            </button>
            <button
              type="button"
              onClick={() => {
                setIsLocked(false);
                setIsAuthenticated(false);
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-colors ${
                !isAuthenticated && !isLocked
                  ? "bg-[#0ea5e9] text-[#020617]"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Shield className="w-3 h-3" />
              Connect Screen
            </button>
            <button
              type="button"
              onClick={() => setIsLocked(true)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-colors ${
                isLocked
                  ? "bg-[#0ea5e9] text-[#020617]"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Fingerprint className="w-3 h-3" />
              Face ID Lock
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              setFrameMode((m) => (m === "device" ? "full" : "device"))
            }
            title={
              frameMode === "device"
                ? "Expand to full viewport"
                : "Switch to iPhone frame"
            }
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-[11px] font-medium text-slate-300 hover:text-white hover:border-slate-700 cursor-pointer"
          >
            {frameMode === "device" ? (
              <>
                <Maximize2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Full Screen</span>
              </>
            ) : (
              <>
                <Smartphone className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Phone Frame</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onSwitchToDesktop}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-[11px] font-medium text-slate-300 hover:text-white hover:border-slate-700 cursor-pointer"
          >
            <Monitor className="w-3.5 h-3.5 text-sky-400" />
            <span>Desktop View</span>
          </button>
        </div>
      </header>

      {/* Preview Stage */}
      {frameMode === "full" ? (
        <div className="flex-1 min-h-0 w-full max-w-[460px] mx-auto border-x border-slate-800/80 shadow-2xl">
          {mobileViewportContent}
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex items-center justify-center p-4 bg-[radial-gradient(ellipse_at_top,_rgba(14,165,233,0.12),_transparent_55%)] overflow-hidden">
          <div
            className="relative rounded-[48px] p-[11px] bg-gradient-to-b from-slate-700 via-slate-800 to-slate-900 shadow-[0_24px_80px_rgba(0,0,0,0.75)] ring-1 ring-white/10"
            style={{
              width: "min(412px, 100%)",
              height: "min(860px, calc(100vh - 80px))",
            }}
          >
            <div className="w-full h-full rounded-[38px] overflow-hidden bg-[#090d16] ring-1 ring-black">
              {mobileViewportContent}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
