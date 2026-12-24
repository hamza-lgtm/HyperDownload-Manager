import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { AppState, AppStateStatus } from "react-native";
import * as Haptics from "expo-haptics";
import * as Notifications from "expo-notifications";
import type {
  AppSettings,
  BrowserIntegrationStatus,
  DownloadItem,
  DownloadStats,
  QueueConfig,
  ScheduleTask,
  ToastNotification,
} from "@shared/types";
import { mobileApi } from "../services/mobileApi";
import { mobileWsClient } from "../services/mobileWs";
import { useAuth } from "./AuthContext";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

interface DownloadsContextValue {
  downloads: DownloadItem[];
  queues: QueueConfig[];
  schedules: ScheduleTask[];
  settings: AppSettings | null;
  stats: DownloadStats | null;
  browserStatus: BrowserIntegrationStatus | null;
  speedHistory: number[];
  backendConnected: boolean;
  refreshing: boolean;
  toasts: ToastNotification[];
  pushToast: (
    title: string,
    message: string,
    variant?: ToastNotification["variant"]
  ) => void;
  dismissToast: (id: string) => void;
  refreshAll: () => Promise<void>;
  setSettings: React.Dispatch<React.SetStateAction<AppSettings | null>>;
  pauseDownload: (id: string) => Promise<void>;
  resumeDownload: (id: string) => Promise<void>;
  retryDownload: (id: string) => Promise<void>;
  deleteDownload: (id: string, deleteFile?: boolean) => Promise<void>;
  pauseAll: () => Promise<void>;
  resumeAll: () => Promise<void>;
  clearCompleted: () => Promise<void>;
}

const DownloadsContext = createContext<DownloadsContextValue | null>(null);

export const DownloadsProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { isAuthenticated } = useAuth();
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [queues, setQueues] = useState<QueueConfig[]>([]);
  const [schedules, setSchedules] = useState<ScheduleTask[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [stats, setStats] = useState<DownloadStats | null>(null);
  const [browserStatus, setBrowserStatus] = useState<BrowserIntegrationStatus | null>(
    null
  );
  const [speedHistory, setSpeedHistory] = useState<number[]>(Array(30).fill(0));
  const [backendConnected, setBackendConnected] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [toasts, setToasts] = useState<ToastNotification[]>([]);
  const downloadsRef = useRef<DownloadItem[]>([]);
  downloadsRef.current = downloads;

  const pushToast = useCallback(
    (
      title: string,
      message: string,
      variant: ToastNotification["variant"] = "info"
    ) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, title, message, variant }]);
      globalThis.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshAll = useCallback(async () => {
    if (!isAuthenticated) return;
    setRefreshing(true);
    try {
      const [dlList, qList, schedList, stData, appSet, brStat] = await Promise.all([
        mobileApi.listDownloads(),
        mobileApi.listQueues(),
        mobileApi.listSchedules(),
        mobileApi.getStats(),
        mobileApi.getSettings(),
        mobileApi.getBrowserStatus().catch(() => null),
      ]);
      setDownloads(dlList);
      setQueues(qList);
      setSchedules(schedList);
      setStats(stData);
      setSettings(appSet);
      if (brStat) setBrowserStatus(brStat);
      setBackendConnected(true);
    } catch {
      setBackendConnected(false);
    } finally {
      setRefreshing(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) {
      mobileWsClient.disconnect();
      setDownloads([]);
      setQueues([]);
      setSchedules([]);
      setSettings(null);
      setStats(null);
      setBackendConnected(false);
      return;
    }

    Notifications.requestPermissionsAsync().catch(() => {});
    void refreshAll();
    void mobileWsClient.connect();

    const unsubscribe = mobileWsClient.subscribe((msg) => {
      const { event, data } = msg;

      if (event === "ws_connected") {
        setBackendConnected(true);
        void refreshAll();
        return;
      }

      if (event === "ws_disconnected") {
        setBackendConnected(false);
        return;
      }

      setBackendConnected(true);

      if (
        event === "download_added" ||
        event === "download_progress" ||
        event === "download_updated" ||
        event === "download_completed" ||
        event === "download_failed"
      ) {
        const item = data as unknown as DownloadItem;
        setDownloads((prev) => {
          const idx = prev.findIndex((d) => d.id === item.id);
          if (idx === -1) return [item, ...prev];
          const copy = [...prev];
          copy[idx] = item;
          return copy;
        });

        if (event === "download_added") {
          pushToast("Download Added", item.filename, "info");
        } else if (event === "download_completed") {
          pushToast("Download Complete", `${item.filename} finished.`, "success");
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
            () => {}
          );
          Notifications.scheduleNotificationAsync({
            content: {
              title: "Download Complete",
              body: `${item.filename} saved to ${item.category}`,
            },
            trigger: null,
          }).catch(() => {});
          mobileApi.getStats().then(setStats).catch(() => {});
        } else if (event === "download_failed") {
          const reason = item.error_message || "Download failed.";
          pushToast(
            item.status === "expired_url" ? "Link Expired" : "Download Failed",
            `${item.filename}: ${reason}`,
            item.status === "expired_url" ? "warning" : "error"
          );
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(
            () => {}
          );
          Notifications.scheduleNotificationAsync({
            content: {
              title: "Download Failed",
              body: `${item.filename}: ${reason}`,
            },
            trigger: null,
          }).catch(() => {});
          mobileApi.getStats().then(setStats).catch(() => {});
        }
      } else if (event === "download_deleted") {
        const deletedId = (data as { id?: string }).id;
        if (deletedId) {
          setDownloads((prev) => prev.filter((d) => d.id !== deletedId));
          mobileApi.getStats().then(setStats).catch(() => {});
        }
      } else if (event === "queue_updated") {
        const updatedQueue = data as unknown as QueueConfig;
        setQueues((prev) =>
          prev.map((q) => (q.id === updatedQueue.id ? updatedQueue : q))
        );
      }
    });

    const appStateSub = AppState.addEventListener("change", (state: AppStateStatus) => {
      if (state === "active") {
        mobileWsClient.resume();
        void refreshAll();
      } else if (state === "background") {
        mobileWsClient.pause();
      }
    });

    const speedInterval = globalThis.setInterval(() => {
      const currentSpeed = downloadsRef.current
        .filter((d) => d.status === "downloading")
        .reduce((acc, d) => acc + (d.speed || 0), 0);
      setSpeedHistory((prev) => [...prev.slice(1), currentSpeed]);
    }, 1000);

    const syncInterval = globalThis.setInterval(() => {
      mobileApi
        .listDownloads()
        .then((dlList) => {
          setDownloads((prev) => {
            const prevMap = new Map(prev.map((d) => [d.id, d]));
            return dlList.map((incoming) => {
              const existing = prevMap.get(incoming.id);
              if (
                existing &&
                existing.status === "downloading" &&
                incoming.status === "downloading"
              ) {
                return {
                  ...incoming,
                  downloaded_size: Math.max(
                    incoming.downloaded_size,
                    existing.downloaded_size
                  ),
                  speed: incoming.speed > 0 ? incoming.speed : existing.speed,
                  eta:
                    incoming.eta !== null && incoming.eta !== undefined
                      ? incoming.eta
                      : existing.eta,
                  segments:
                    incoming.segments && incoming.segments.length > 0
                      ? incoming.segments
                      : existing.segments,
                };
              }
              return incoming;
            });
          });
          setBackendConnected(true);
        })
        .catch(() => {});
    }, 5000);

    return () => {
      unsubscribe();
      appStateSub.remove();
      mobileWsClient.disconnect();
      globalThis.clearInterval(speedInterval);
      globalThis.clearInterval(syncInterval);
    };
  }, [isAuthenticated, pushToast, refreshAll]);

  const pauseDownload = useCallback(
    async (id: string) => {
      try {
        await mobileApi.pauseDownload(id);
        Haptics.selectionAsync().catch(() => {});
      } catch (err) {
        pushToast("Error", err instanceof Error ? err.message : "Pause failed", "error");
      }
    },
    [pushToast]
  );

  const resumeDownload = useCallback(
    async (id: string) => {
      try {
        await mobileApi.resumeDownload(id);
        Haptics.selectionAsync().catch(() => {});
      } catch (err) {
        pushToast("Error", err instanceof Error ? err.message : "Resume failed", "error");
      }
    },
    [pushToast]
  );

  const retryDownload = useCallback(
    async (id: string) => {
      try {
        await mobileApi.retryDownload(id);
        Haptics.selectionAsync().catch(() => {});
      } catch (err) {
        pushToast("Error", err instanceof Error ? err.message : "Retry failed", "error");
      }
    },
    [pushToast]
  );

  const deleteDownload = useCallback(
    async (id: string, deleteFile = false) => {
      try {
        await mobileApi.deleteDownload(id, deleteFile);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(
          () => {}
        );
        await refreshAll();
      } catch (err) {
        pushToast("Error", err instanceof Error ? err.message : "Delete failed", "error");
      }
    },
    [pushToast, refreshAll]
  );

  const pauseAll = useCallback(async () => {
    try {
      await mobileApi.pauseAll();
      pushToast("Paused All", "Active downloads paused.", "info");
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed", "error");
    }
  }, [pushToast]);

  const resumeAll = useCallback(async () => {
    try {
      await mobileApi.resumeAll();
      pushToast("Resumed All", "Paused downloads queued.", "success");
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed", "error");
    }
  }, [pushToast]);

  const clearCompleted = useCallback(async () => {
    try {
      const count = await mobileApi.clearCompleted();
      await refreshAll();
      pushToast("Cleared Completed", `Removed ${count} completed item(s).`, "info");
    } catch (err) {
      pushToast("Error", err instanceof Error ? err.message : "Failed", "error");
    }
  }, [pushToast, refreshAll]);

  return (
    <DownloadsContext.Provider
      value={{
        downloads,
        queues,
        schedules,
        settings,
        stats,
        browserStatus,
        speedHistory,
        backendConnected,
        refreshing,
        toasts,
        pushToast,
        dismissToast,
        refreshAll,
        setSettings,
        pauseDownload,
        resumeDownload,
        retryDownload,
        deleteDownload,
        pauseAll,
        resumeAll,
        clearCompleted,
      }}
    >
      {children}
    </DownloadsContext.Provider>
  );
};

export function useDownloads(): DownloadsContextValue {
  const ctx = useContext(DownloadsContext);
  if (!ctx) throw new Error("useDownloads must be used within DownloadsProvider");
  return ctx;
}
