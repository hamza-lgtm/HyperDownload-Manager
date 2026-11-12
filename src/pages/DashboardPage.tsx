import React from "react";
import {
  Activity,
  CheckCircle2,
  DownloadCloud,
  HardDrive,
  AlertTriangle,
  Zap,
  Cpu,
} from "lucide-react";
import { DownloadItem, DownloadStats } from "../types";
import { formatBytes, formatSpeed } from "../utils/formatters";
import { DownloadTable } from "../components/DownloadTable";
import { Badge } from "../components/ui/primitives";

interface DashboardPageProps {
  downloads: DownloadItem[];
  stats: DownloadStats | null;
  speedHistory: number[];
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRetry: (id: string) => void;
  onDelete: (id: string, deleteFile: boolean) => void;
  onRefreshExpiredUrl: (item: DownloadItem) => void;
  onShowInFolder: (path: string) => void;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  downloads,
  stats,
  speedHistory,
  onPause,
  onResume,
  onRetry,
  onDelete,
  onRefreshExpiredUrl,
  onShowInFolder,
}) => {
  const activeDownloads = downloads.filter(
    (d) => d.status === "downloading" || d.status === "probing" || d.status === "assembling"
  );
  const totalBytes = downloads.reduce((acc, d) => acc + (d.downloaded_size || 0), 0);
  const currentSpeed = activeDownloads.reduce((acc, d) => acc + (d.speed || 0), 0);
  const maxChartSpeed = Math.max(...speedHistory, 1024 * 100);

  const cards = [
    {
      label: "Active Transfers",
      value: String(activeDownloads.length),
      sub: `${downloads.filter((d) => d.status === "queued").length} queued`,
      icon: Activity,
      color: "text-sky-400",
      bg: "bg-sky-500/10 border-sky-500/20",
    },
    {
      label: "Completed Downloads",
      value: String(downloads.filter((d) => d.status === "completed").length),
      sub: `of ${downloads.length} total items`,
      icon: CheckCircle2,
      color: "text-emerald-400",
      bg: "bg-emerald-500/10 border-emerald-500/20",
    },
    {
      label: "Total Data Transferred",
      value: formatBytes(totalBytes),
      sub: "Persisted in SQLite WAL",
      icon: HardDrive,
      color: "text-purple-400",
      bg: "bg-purple-500/10 border-purple-500/20",
    },
    {
      label: "Failed / Expired Links",
      value: String(
        downloads.filter((d) => d.status === "failed" || d.status === "expired_url").length
      ),
      sub: "Auto-retry & link refresh ready",
      icon: AlertTriangle,
      color: "text-amber-400",
      bg: "bg-amber-500/10 border-amber-500/20",
    },
  ];

  return (
    <div className="space-y-6">
      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <div
              key={c.label}
              className="p-4 rounded-2xl bg-[#0d1526] border border-slate-800/90 flex items-start justify-between"
            >
              <div>
                <p className="text-xs text-slate-400 font-medium">{c.label}</p>
                <p className="text-2xl font-bold text-white mt-1 font-mono">{c.value}</p>
                <p className="text-[11px] text-slate-500 mt-1">{c.sub}</p>
              </div>
              <div className={`p-2.5 rounded-xl border ${c.bg}`}>
                <Icon className={`w-5 h-5 ${c.color}`} />
              </div>
            </div>
          );
        })}
      </div>

      {/* Live Throughput Chart & Category Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 p-5 rounded-2xl bg-[#0d1526] border border-slate-800/90 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                <Zap className="w-4 h-4 text-sky-400" />
                Real-Time Multi-Connection Bandwidth
              </h3>
              <p className="text-xs text-slate-400">
                30-second throughput window across all concurrent HTTP Range segments
              </p>
            </div>
            <div className="text-right">
              <div className="text-lg font-bold font-mono text-sky-400">
                {formatSpeed(currentSpeed)}
              </div>
              <div className="flex items-center gap-1.5 justify-end mt-0.5">
                <Badge variant={stats?.ffmpeg_available ? "emerald" : "amber"}>
                  <Cpu className="w-3 h-3" />
                  {stats?.ffmpeg_available ? "FFmpeg Ready" : "yt-dlp Direct Mode"}
                </Badge>
              </div>
            </div>
          </div>

          {/* Bar Chart */}
          <div className="h-36 flex items-end gap-1.5 pt-4 border-t border-slate-800/60">
            {speedHistory.map((spd, idx) => {
              const heightPct = Math.max(4, Math.min(100, (spd / maxChartSpeed) * 100));
              return (
                <div
                  key={idx}
                  className="flex-1 h-full flex items-end bg-slate-900/50 rounded-t-sm overflow-hidden"
                >
                  <div
                    className="w-full bg-gradient-to-t from-sky-600 to-cyan-400 rounded-t-sm transition-all duration-300"
                    style={{ height: `${heightPct}%` }}
                    title={formatSpeed(spd)}
                  />
                </div>
              );
            })}
          </div>
        </div>

        {/* Category Breakdown */}
        <div className="p-5 rounded-2xl bg-[#0d1526] border border-slate-800/90">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2 mb-1">
            <DownloadCloud className="w-4 h-4 text-purple-400" />
            Storage by Category
          </h3>
          <p className="text-xs text-slate-400 mb-4">
            Automatic file organization breakdown
          </p>

          <div className="space-y-3">
            {["Videos", "Music", "Documents", "Archives", "Programs", "Images", "Other"].map(
              (cat) => {
                const catItems = downloads.filter((d) => d.category === cat);
                const catBytes = catItems.reduce((a, b) => a + (b.downloaded_size || 0), 0);
                const pct = totalBytes > 0 ? Math.min(100, (catBytes / totalBytes) * 100) : 0;
                return (
                  <div key={cat} className="text-xs">
                    <div className="flex justify-between text-slate-300 mb-1">
                      <span className="font-medium">
                        {cat}{" "}
                        <span className="text-slate-500">({catItems.length})</span>
                      </span>
                      <span className="font-mono text-slate-400">
                        {formatBytes(catBytes)}
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-sky-500 rounded-full"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              }
            )}
          </div>
        </div>
      </div>

      {/* Recent & Active Downloads Table */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-white">
            Active & Recent Downloads
          </h3>
          <span className="text-xs text-slate-400">
            Click the arrow next to any item to inspect live HTTP Range connections
          </span>
        </div>
        <DownloadTable
          downloads={downloads.slice(0, 12)}
          onPause={onPause}
          onResume={onResume}
          onRetry={onRetry}
          onDelete={onDelete}
          onRefreshExpiredUrl={onRefreshExpiredUrl}
          onShowInFolder={onShowInFolder}
        />
      </div>
    </div>
  );
};

