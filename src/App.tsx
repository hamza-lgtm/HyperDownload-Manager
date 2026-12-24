import React, { useEffect, useState } from "react";
import { Smartphone } from "lucide-react";
import { api } from "./services/api";
import { useDownloadsManager } from "./hooks/useDownloads";
import { AppScreen, DownloadItem } from "./types";
import { Sidebar } from "./components/Sidebar";
import { TopToolbar } from "./components/TopToolbar";
import { AddUrlModal } from "./components/AddUrlModal";
import { VideoFormatModal } from "./components/VideoFormatModal";
import { RefreshUrlModal } from "./components/RefreshUrlModal";
import { ToastContainer } from "./components/ToastContainer";
import { DashboardPage } from "./pages/DashboardPage";
import { DownloadsPage } from "./pages/DownloadsPage";
import { QueuesPage } from "./pages/QueuesPage";
import { SchedulerPage } from "./pages/SchedulerPage";
import { HistoryPage } from "./pages/HistoryPage";
import { BrowserIntegrationPage } from "./pages/BrowserIntegrationPage";
import { SettingsPage } from "./pages/SettingsPage";
import { MobileAppPreview } from "./mobile/MobileAppPreview";

export const App: React.FC = () => {
  const {
    downloads,
    queues,
    schedules,
    settings,
    stats,
    browserStatus,
    toasts,
    speedHistory,
    backendConnected,
    pendingBrowserPrompt,
    setPendingBrowserPrompt,
    pushToast,
    dismissToast,
    refreshAll,
    setSettings,
  } = useDownloadsManager();

  const [viewMode, setViewMode] = useState<"mobile" | "desktop">("mobile");
  const [activeScreen, setActiveScreen] = useState<AppScreen>("dashboard");
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [addUrlModalOpen, setAddUrlModalOpen] = useState(false);
  const [videoModalOpen, setVideoModalOpen] = useState(false);
  const [modalInitialUrl, setModalInitialUrl] = useState("");
  const [modalInitialFilename, setModalInitialFilename] = useState("");
  const [modalInitialCategory, setModalInitialCategory] = useState("Auto");
  const [modalInitialHeaders, setModalInitialHeaders] = useState<
    Record<string, string> | undefined
  >(undefined);
  const [modalInitialFormatId, setModalInitialFormatId] = useState("best");
  const [modalAutoProbe, setModalAutoProbe] = useState(false);
  const [refreshingItem, setRefreshingItem] = useState<DownloadItem | null>(null);

  useEffect(() => {
    if (!window.electronAPI) return;
    const unsubscribe = window.electronAPI.onDeepLinkUrl((url) => {
      setModalInitialUrl(url);
      setModalInitialFilename("");
      setModalInitialCategory("Auto");
      setModalInitialHeaders(undefined);
      setModalAutoProbe(Boolean(url));
      setAddUrlModalOpen(true);
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!pendingBrowserPrompt) return;
    setModalInitialUrl(pendingBrowserPrompt.url);
    setModalInitialFilename(pendingBrowserPrompt.filename || "");
    setModalInitialCategory(pendingBrowserPrompt.category || "Auto");
    setModalInitialHeaders(pendingBrowserPrompt.headers);
    setModalInitialFormatId(pendingBrowserPrompt.format_id || "best");

    if (pendingBrowserPrompt.is_media) {
      setVideoModalOpen(true);
    } else {
      setModalAutoProbe(true);
      setAddUrlModalOpen(true);
    }
    setPendingBrowserPrompt(null);
  }, [pendingBrowserPrompt, setPendingBrowserPrompt]);

  const filteredDownloads = downloads.filter((d) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      d.filename.toLowerCase().includes(q) ||
      d.url.toLowerCase().includes(q) ||
      d.category.toLowerCase().includes(q)
    );
  });

  const totalSpeed = downloads
    .filter((d) => d.status === "downloading")
    .reduce((acc, d) => acc + (d.speed || 0), 0);

  const handlePause = async (id: string) => {
    try {
      await api.pauseDownload(id);
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed to pause", "error");
    }
  };

  const handleResume = async (id: string) => {
    try {
      await api.resumeDownload(id);
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed to resume", "error");
    }
  };

  const handleRetry = async (id: string) => {
    try {
      await api.retryDownload(id);
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed to retry", "error");
    }
  };

  const handleDelete = async (id: string, deleteFile: boolean) => {
    try {
      await api.deleteDownload(id, deleteFile);
      refreshAll();
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed to delete", "error");
    }
  };

  const handleShowInFolder = (fullPath: string) => {
    if (window.electronAPI) {
      window.electronAPI.showItemInFolder(fullPath);
    } else {
      pushToast("File Location", fullPath, "info");
    }
  };

  const handleResumeAll = async () => {
    await api.resumeAll();
    pushToast("Resumed All", "Queued paused downloads for execution.", "info");
  };

  const handlePauseAll = async () => {
    await api.pauseAll();
    pushToast("Paused All", "All active transfers paused.", "info");
  };

  const handleClearCompleted = async () => {
    const count = await api.clearCompleted();
    refreshAll();
    pushToast("Cleared Completed", `Removed ${count} completed item(s).`, "info");
  };

  if (viewMode === "mobile") {
    return (
      <MobileAppPreview
        downloads={downloads}
        queues={queues}
        schedules={schedules}
        settings={settings}
        stats={stats}
        browserStatus={browserStatus}
        speedHistory={speedHistory}
        backendConnected={backendConnected}
        toasts={toasts}
        onDismissToast={dismissToast}
        onPushToast={pushToast}
        onRefreshAll={refreshAll}
        onSettingsUpdated={(updated) => {
          setSettings(updated);
          void refreshAll();
        }}
        onPause={handlePause}
        onResume={handleResume}
        onRetry={handleRetry}
        onDelete={handleDelete}
        onPauseAll={() => void handlePauseAll()}
        onResumeAll={() => void handleResumeAll()}
        onClearCompleted={() => void handleClearCompleted()}
        onSwitchToDesktop={() => setViewMode("desktop")}
      />
    );
  }

  return (
    <div className="relative flex h-screen w-screen overflow-hidden bg-[#090d16] text-slate-100">
      <button
        type="button"
        onClick={() => setViewMode("mobile")}
        className="fixed bottom-4 right-4 z-40 inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-sky-500 text-slate-950 font-semibold text-xs shadow-lg shadow-sky-500/25 hover:bg-sky-400 transition-colors cursor-pointer"
      >
        <Smartphone className="w-4 h-4" />
        Mobile Preview
      </button>
      <Sidebar
        activeScreen={activeScreen}
        selectedCategory={selectedCategory}
        onSelectScreen={(screen, category = null) => {
          setActiveScreen(screen);
          setSelectedCategory(category);
        }}
        downloads={downloads}
        backendConnected={backendConnected}
      />

      <div className="flex-1 flex flex-col min-w-0 h-screen">
        <TopToolbar
          onOpenAddUrl={() => {
            setModalInitialUrl("");
            setModalInitialFilename("");
            setModalInitialCategory("Auto");
            setModalInitialHeaders(undefined);
            setModalAutoProbe(false);
            setAddUrlModalOpen(true);
          }}
          onOpenVideoExtract={() => {
            setModalInitialUrl("");
            setModalInitialHeaders(undefined);
            setModalInitialFormatId("best");
            setVideoModalOpen(true);
          }}
          onResumeAll={async () => {
            await api.resumeAll();
            pushToast("Resumed All", "Queued paused downloads for execution.", "info");
          }}
          onPauseAll={async () => {
            await api.pauseAll();
            pushToast("Paused All", "All active transfers paused.", "info");
          }}
          onClearCompleted={async () => {
            const count = await api.clearCompleted();
            refreshAll();
            pushToast("Cleared Completed", `Removed ${count} completed item(s).`, "info");
          }}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          totalSpeed={totalSpeed}
          speedLimitKbps={settings?.speed_limit_kbps || 0}
        />

        <main className="flex-1 overflow-y-auto p-6">
          {activeScreen === "dashboard" && (
            <DashboardPage
              downloads={filteredDownloads}
              stats={stats}
              speedHistory={speedHistory}
              onPause={handlePause}
              onResume={handleResume}
              onRetry={handleRetry}
              onDelete={handleDelete}
              onRefreshExpiredUrl={setRefreshingItem}
              onShowInFolder={handleShowInFolder}
            />
          )}

          {activeScreen === "downloads" && (
            <DownloadsPage
              downloads={filteredDownloads}
              selectedCategory={selectedCategory}
              onPause={handlePause}
              onResume={handleResume}
              onRetry={handleRetry}
              onDelete={handleDelete}
              onRefreshExpiredUrl={setRefreshingItem}
              onShowInFolder={handleShowInFolder}
            />
          )}

          {activeScreen === "queues" && (
            <QueuesPage
              queues={queues}
              downloads={downloads}
              onRefresh={refreshAll}
              onNotify={pushToast}
            />
          )}

          {activeScreen === "scheduler" && (
            <SchedulerPage
              schedules={schedules}
              queues={queues}
              downloads={downloads}
              onRefresh={refreshAll}
              onNotify={pushToast}
            />
          )}

          {activeScreen === "history" && (
            <HistoryPage
              downloads={filteredDownloads}
              onShowInFolder={handleShowInFolder}
              onDelete={handleDelete}
              onClearCompleted={async () => {
                await api.clearCompleted();
                refreshAll();
              }}
            />
          )}

          {activeScreen === "browser" && (
            <BrowserIntegrationPage
              browserStatus={browserStatus}
              onRefresh={refreshAll}
              onNotify={pushToast}
            />
          )}

          {activeScreen === "settings" && (
            <SettingsPage
              settings={settings}
              onUpdated={(updated) => {
                setSettings(updated);
                refreshAll();
              }}
              onNotify={pushToast}
            />
          )}
        </main>
      </div>

      <AddUrlModal
        open={addUrlModalOpen}
        onClose={() => setAddUrlModalOpen(false)}
        queues={queues}
        defaultConnections={settings?.max_connections_per_download || 8}
        initialUrl={modalInitialUrl}
        initialFilename={modalInitialFilename}
        initialCategory={modalInitialCategory}
        initialHeaders={modalInitialHeaders}
        autoProbe={modalAutoProbe}
        onCreated={refreshAll}
        onSwitchToVideoModal={(videoUrl) => {
          setModalInitialUrl(videoUrl);
          setVideoModalOpen(true);
        }}
      />

      <VideoFormatModal
        open={videoModalOpen}
        onClose={() => setVideoModalOpen(false)}
        initialUrl={modalInitialUrl}
        initialFormatId={modalInitialFormatId}
        initialHeaders={modalInitialHeaders}
        queues={queues}
        onCreated={refreshAll}
      />

      <RefreshUrlModal
        item={refreshingItem}
        onClose={() => setRefreshingItem(null)}
        onRefreshed={refreshAll}
      />

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};

