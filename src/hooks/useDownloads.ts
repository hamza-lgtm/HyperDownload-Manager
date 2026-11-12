import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../services/api";
import { wsClient } from "../services/websocket";
import {
  AppSettings,
  BrowserDownloadPrompt,
  BrowserIntegrationStatus,
  DownloadItem,
  DownloadStats,
  QueueConfig,
  ScheduleTask,
  ToastNotification,
} from "../types";

export function useDownloadsManager() {
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [queues, setQueues] = useState<QueueConfig[]>([]);
  const [schedules, setSchedules] = useState<ScheduleTask[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [stats, setStats] = useState<DownloadStats | null>(null);
  const [browserStatus, setBrowserStatus] = useState<BrowserIntegrationStatus | null>(null);
  const [toasts, setToasts] = useState<ToastNotification[]>([]);
  const [speedHistory, setSpeedHistory] = useState<number[]>(Array(30).fill(0));
  const [backendConnected, setBackendConnected] = useState<boolean>(false);
  const [pendingBrowserPrompt, setPendingBrowserPrompt] =
    useState<BrowserDownloadPrompt | null>(null);
  const downloadsRef = useRef<DownloadItem[]>([]);
  downloadsRef.current = downloads;

  const pushToast = useCallback(
    (
      title: string,
      message: string,
      variant: ToastNotification["variant"] = "info"
    ) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-4), { id, title, message, variant }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const [dlList, qList, schedList, stData, appSet, brStat] = await Promise.all([
        api.listDownloads(),
        api.listQueues(),
        api.listSchedules(),
        api.getStats(),
        api.getSettings(),
        api.getBrowserStatus(),
      ]);
      setDownloads(dlList);
      setQueues(qList);
      setSchedules(schedList);
      setStats(stData);
      setSettings(appSet);
      setBrowserStatus(brStat);
      setBackendConnected(true);
    } catch {
      setBackendConnected(false);
    }
  }, []);

  useEffect(() => {
    refreshAll();
    wsClient.connect();

    const unsubscribe = wsClient.subscribe((msg) => {
      setBackendConnected(true);
      const { event, data } = msg;

      if (event === "ws_connected") {
        refreshAll();
        return;
      }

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
          pushToast("Download Complete", `${item.filename} finished downloading.`, "success");
          window.electronAPI?.showNotification(
            "Download Complete",
            `${item.filename} saved to ${item.category}`
          );
          api.getStats().then(setStats).catch(() => {});
        } else if (event === "download_failed") {
          const reason = item.error_message || "Download encountered an error.";
          pushToast(
            item.status === "expired_url" ? "Link Expired" : "Download Failed",
            `${item.filename}: ${reason}`,
            item.status === "expired_url" ? "warning" : "error"
          );
          window.electronAPI?.showNotification("Download Failed", `${item.filename}: ${reason}`);
          api.getStats().then(setStats).catch(() => {});
        }
      } else if (event === "download_deleted") {
        const deletedId = (data as { id?: string }).id;
        if (deletedId) {
          setDownloads((prev) => prev.filter((d) => d.id !== deletedId));
          api.getStats().then(setStats).catch(() => {});
        }
      } else if (event === "queue_updated") {
        const updatedQueue = data as unknown as QueueConfig;
        setQueues((prev) =>
          prev.map((q) => (q.id === updatedQueue.id ? updatedQueue : q))
        );
      } else if (event === "browser_download_prompt") {
        const promptData = data as unknown as BrowserDownloadPrompt;
        setPendingBrowserPrompt(promptData);
        window.electronAPI?.focusWindow?.();
        pushToast(
          "Download Detected from Browser",
          promptData.filename || promptData.url,
          "info"
        );
      } else if (event === "scheduler_post_action") {
        const action = (data as { action?: string }).action;
        if (action === "exit_app") {
          window.electronAPI?.quitApp();
        }
      }
    });

    // Periodic speed history & stats sampler
    const speedInterval = window.setInterval(() => {
      const currentSpeed = downloadsRef.current
        .filter((d) => d.status === "downloading")
        .reduce((acc, d) => acc + (d.speed || 0), 0);
      setSpeedHistory((prev) => [...prev.slice(1), currentSpeed]);
    }, 1000);

    // Periodic list sync so UI always reflects newly added or completed items even across backend restarts
    const syncInterval = window.setInterval(() => {
      api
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
                  speed:
                    incoming.speed > 0
                      ? incoming.speed
                      : existing.speed,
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
    }, 3000);

    return () => {
      unsubscribe();
      wsClient.disconnect();
      clearInterval(speedInterval);
      clearInterval(syncInterval);
    };
  }, [pushToast, refreshAll]);

  return {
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
    setDownloads,
    setQueues,
    setSchedules,
    setSettings,
    setBrowserStatus,
  };
}

