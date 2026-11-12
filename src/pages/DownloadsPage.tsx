import React, { useState } from "react";
import { DownloadItem } from "../types";
import { DownloadTable } from "../components/DownloadTable";
import { cn } from "../components/ui/primitives";

interface DownloadsPageProps {
  downloads: DownloadItem[];
  selectedCategory: string | null;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRetry: (id: string) => void;
  onDelete: (id: string, deleteFile: boolean) => void;
  onRefreshExpiredUrl: (item: DownloadItem) => void;
  onShowInFolder: (path: string) => void;
}

const STATUS_TABS = [
  { id: "all", label: "All" },
  { id: "downloading", label: "Downloading" },
  { id: "paused", label: "Paused" },
  { id: "queued", label: "Queued" },
  { id: "completed", label: "Completed" },
  { id: "failed", label: "Failed / Expired" },
] as const;

export const DownloadsPage: React.FC<DownloadsPageProps> = ({
  downloads,
  selectedCategory,
  onPause,
  onResume,
  onRetry,
  onDelete,
  onRefreshExpiredUrl,
  onShowInFolder,
}) => {
  const [statusFilter, setStatusFilter] = useState<string>("all");

  const filtered = downloads.filter((item) => {
    if (selectedCategory && item.category !== selectedCategory) return false;
    if (statusFilter === "all") return true;
    if (statusFilter === "downloading") {
      return (
        item.status === "downloading" ||
        item.status === "probing" ||
        item.status === "assembling"
      );
    }
    if (statusFilter === "failed") {
      return item.status === "failed" || item.status === "expired_url";
    }
    return item.status === statusFilter;
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-white">
            {selectedCategory ? `${selectedCategory} Downloads` : "All Downloads"}
          </h2>
          <p className="text-xs text-slate-400">
            Showing {filtered.length} download{filtered.length === 1 ? "" : "s"}
          </p>
        </div>

        <div className="flex items-center gap-1.5 bg-slate-900/90 p-1 rounded-xl border border-slate-800">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setStatusFilter(tab.id)}
              className={cn(
                "px-3 py-1.5 rounded-lg text-xs font-medium transition-all",
                statusFilter === tab.id
                  ? "bg-sky-500 text-slate-950 font-semibold"
                  : "text-slate-400 hover:text-slate-200"
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <DownloadTable
        downloads={filtered}
        onPause={onPause}
        onResume={onResume}
        onRetry={onRetry}
        onDelete={onDelete}
        onRefreshExpiredUrl={onRefreshExpiredUrl}
        onShowInFolder={onShowInFolder}
      />
    </div>
  );
};

