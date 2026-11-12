import React, { useState } from "react";
import {
  Play,
  Pause,
  RotateCcw,
  FolderOpen,
  Trash2,
  ChevronDown,
  ChevronRight,
  Link2,
  Layers,
  ShieldCheck,
  Film,
  Magnet,
} from "lucide-react";
import { DownloadItem } from "../types";
import { Badge, Button, cn } from "./ui/primitives";
import { formatBytes, formatEta, formatSpeed } from "../utils/formatters";

interface DownloadTableProps {
  downloads: DownloadItem[];
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRetry: (id: string) => void;
  onDelete: (id: string, deleteFile: boolean) => void;
  onRefreshExpiredUrl: (item: DownloadItem) => void;
  onShowInFolder: (path: string) => void;
}

export const DownloadTable: React.FC<DownloadTableProps> = ({
  downloads,
  onPause,
  onResume,
  onRetry,
  onDelete,
  onRefreshExpiredUrl,
  onShowInFolder,
}) => {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const isTorrentItem = (item: DownloadItem) =>
    item.mime_type === "application/x-bittorrent" ||
    item.url.toLowerCase().startsWith("magnet:?");

  const renderStatusBadge = (item: DownloadItem) => {
    const status = item.status;
    switch (status) {
      case "downloading":
        return <Badge variant="sky">Downloading</Badge>;
      case "probing":
        return (
          <Badge variant="sky">
            {isTorrentItem(item) ? "Fetching Metadata..." : "Probing..."}
          </Badge>
        );
      case "assembling":
        return <Badge variant="purple">Assembling Parts</Badge>;
      case "completed":
        return <Badge variant="emerald">Completed</Badge>;
      case "paused":
        return <Badge variant="amber">Paused</Badge>;
      case "queued":
        return <Badge variant="default">Queued</Badge>;
      case "scheduled":
        return <Badge variant="purple">Scheduled</Badge>;
      case "expired_url":
        return <Badge variant="rose">Link Expired</Badge>;
      case "failed":
        return <Badge variant="rose">Failed</Badge>;
      default:
        return <Badge variant="default">{status}</Badge>;
    }
  };

  if (downloads.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center border border-dashed border-slate-800 rounded-2xl bg-slate-900/20">
        <Layers className="w-10 h-10 text-slate-600 mb-3" />
        <p className="text-sm font-medium text-slate-300">No downloads in this view</p>
        <p className="text-xs text-slate-500 mt-1">
          Click &ldquo;Add URL&rdquo; or &ldquo;Extract Video / Audio&rdquo; to start a multi-segment download.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-800/90 bg-[#0d1526] overflow-hidden shadow-lg">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-800/80 bg-slate-900/60 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              <th className="py-3 pl-4 pr-2 w-8" />
              <th className="py-3 px-3">File Name</th>
              <th className="py-3 px-3 w-48">Progress</th>
              <th className="py-3 px-3 w-28">Size</th>
              <th className="py-3 px-3 w-28">Speed</th>
              <th className="py-3 px-3 w-20">ETA</th>
              <th className="py-3 px-3 w-28">Status</th>
              <th className="py-3 pl-3 pr-5 text-right w-40">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60 text-xs">
            {downloads.map((item) => {
              const isExpanded = Boolean(expandedIds[item.id]);
              return (
                <React.Fragment key={item.id}>
                  <tr className="hover:bg-slate-800/30 transition-colors group">
                    <td className="py-3 pl-4 pr-2">
                      <button
                        onClick={() => toggleExpand(item.id)}
                        className="p-1 rounded-md hover:bg-slate-800 text-slate-400 hover:text-white"
                        title="Inspect Multi-Connection Segments"
                      >
                        {isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </td>
                    <td className="py-3 px-3 max-w-xs">
                      <div className="flex items-center gap-2">
                        {isTorrentItem(item) ? (
                          <Magnet className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        ) : item.is_media ? (
                          <Film className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                        ) : null}
                        <span
                          className="font-medium text-slate-100 truncate"
                          title={item.filename}
                        >
                          {item.filename}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 mt-1 text-[11px] text-slate-500">
                        <span className="px-1.5 py-0.2 rounded bg-slate-800/80 text-slate-400">
                          {item.category}
                        </span>
                        <span>•</span>
                        {isTorrentItem(item) ? (
                          <>
                            <span className="text-amber-400/90 font-medium">BitTorrent</span>
                            <span>•</span>
                            <span>{item.connections} peers</span>
                          </>
                        ) : (
                          <>
                            <span>{item.connections} conn</span>
                            {item.supports_range && (
                              <>
                                <span>•</span>
                                <span className="text-sky-400/90">Range</span>
                              </>
                            )}
                          </>
                        )}
                        {item.checksum_sha256 && item.status === "completed" && (
                          <>
                            <span>•</span>
                            <span
                              className="inline-flex items-center gap-0.5 text-emerald-400"
                              title={`SHA-256: ${item.checksum_sha256}`}
                            >
                              <ShieldCheck className="w-3 h-3" />
                              SHA-256
                            </span>
                          </>
                        )}
                      </div>
                      {item.error_message && (
                        <p className="text-[11px] text-rose-400 mt-1 truncate" title={item.error_message}>
                          {item.error_message}
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex items-center justify-between text-[11px] mb-1">
                        <span className="font-mono text-slate-200">{item.progress.toFixed(1)}%</span>
                        {item.segments.length > 1 && (
                          <span className="text-slate-500">{item.segments.length} segs</span>
                        )}
                      </div>
                      <div className="w-full h-2 rounded-full bg-slate-800 overflow-hidden">
                        <div
                          className={cn(
                            "h-full transition-all duration-300 rounded-full",
                            item.status === "completed"
                              ? "bg-emerald-500"
                              : item.status === "paused"
                              ? "bg-amber-500"
                              : item.status === "failed" || item.status === "expired_url"
                              ? "bg-rose-500"
                              : "bg-gradient-to-r from-sky-500 to-blue-400"
                          )}
                          style={{ width: `${Math.min(100, Math.max(0, item.progress))}%` }}
                        />
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-300">
                      <div>{formatBytes(item.downloaded_size)}</div>
                      {item.total_size > 0 && (
                        <div className="text-[10px] text-slate-500">
                          of {formatBytes(item.total_size)}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 font-mono text-sky-400">
                      {item.status === "downloading" ? formatSpeed(item.speed) : "—"}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-400">
                      {item.status === "downloading" ? formatEta(item.eta) : "—"}
                    </td>
                    <td className="py-3 px-3">{renderStatusBadge(item)}</td>
                    <td className="py-3 pl-3 pr-5 text-right">
                      <div className="inline-flex items-center justify-end gap-1">
                        {item.status === "downloading" || item.status === "probing" ? (
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => onPause(item.id)}
                            title="Pause Download"
                          >
                            <Pause className="w-3.5 h-3.5 text-amber-400" />
                          </Button>
                        ) : null}

                        {item.status === "paused" || item.status === "queued" || item.status === "scheduled" ? (
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => onResume(item.id)}
                            title="Start / Resume Download"
                          >
                            <Play className="w-3.5 h-3.5 text-emerald-400" />
                          </Button>
                        ) : null}

                        {item.status === "failed" ? (
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => onRetry(item.id)}
                            title="Retry Download"
                          >
                            <RotateCcw className="w-3.5 h-3.5 text-sky-400" />
                          </Button>
                        ) : null}

                        {item.status === "expired_url" ? (
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => onRefreshExpiredUrl(item)}
                            title="Refresh Expired Link to Resume"
                          >
                            <Link2 className="w-3.5 h-3.5 text-amber-400" />
                          </Button>
                        ) : null}

                        {item.status === "completed" && item.destination ? (
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => onShowInFolder(item.destination)}
                            title="Show in Folder"
                          >
                            <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
                          </Button>
                        ) : null}

                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => onDelete(item.id, false)}
                          title="Remove Download"
                        >
                          <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                        </Button>
                      </div>
                    </td>
                  </tr>

                  {/* Expandable Multi-Connection Segment Inspector */}
                  {isExpanded && (
                    <tr className="bg-slate-950/60">
                      <td colSpan={8} className="px-6 py-4">
                        <div className="space-y-3">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-slate-300">
                              Multi-Connection Segment Allocation ({item.segments.length} segment
                              {item.segments.length === 1 ? "" : "s"})
                            </span>
                            <span className="text-slate-400 font-mono text-[11px] truncate max-w-xl">
                              Destination: {item.destination}
                            </span>
                          </div>

                          {/* Visual Combined Segment Map Bar */}
                          {item.segments.length > 0 && item.total_size > 0 && (
                            <div className="h-3 w-full rounded-lg bg-slate-900 border border-slate-800 flex overflow-hidden p-0.5 gap-0.5">
                              {item.segments.map((seg) => {
                                const segWidthPct = Math.max(
                                  2,
                                  (seg.total_bytes / item.total_size) * 100
                                );
                                const segFillPct =
                                  seg.total_bytes > 0
                                    ? Math.min(100, (seg.downloaded_bytes / seg.total_bytes) * 100)
                                    : 0;
                                return (
                                  <div
                                    key={seg.index}
                                    style={{ width: `${segWidthPct}%` }}
                                    className="h-full bg-slate-800/80 rounded-xs overflow-hidden relative"
                                    title={`Segment #${seg.index + 1}: ${formatBytes(
                                      seg.downloaded_bytes
                                    )} / ${formatBytes(seg.total_bytes)} (${seg.status})`}
                                  >
                                    <div
                                      className={cn(
                                        "h-full transition-all duration-200",
                                        seg.status === "completed"
                                          ? "bg-emerald-500"
                                          : seg.status === "downloading"
                                          ? "bg-sky-400"
                                          : "bg-amber-500"
                                      )}
                                      style={{ width: `${segFillPct}%` }}
                                    />
                                  </div>
                                );
                              })}
                            </div>
                          )}

                          {/* Individual Segment Cards */}
                          {item.segments.length > 0 ? (
                            <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                              {item.segments.map((seg) => {
                                const pct =
                                  seg.total_bytes > 0
                                    ? Math.min(100, (seg.downloaded_bytes / seg.total_bytes) * 100)
                                    : item.status === "completed"
                                    ? 100
                                    : 0;
                                return (
                                  <div
                                    key={seg.index}
                                    className="p-2.5 rounded-xl bg-slate-900/90 border border-slate-800/90 text-[11px]"
                                  >
                                    <div className="flex items-center justify-between mb-1">
                                      <span className="font-semibold text-slate-200">
                                        Conn #{seg.index + 1}
                                      </span>
                                      <span className="font-mono text-sky-400">
                                        {seg.status === "downloading"
                                          ? formatSpeed(seg.speed)
                                          : seg.status}
                                      </span>
                                    </div>
                                    <div className="w-full h-1.5 rounded-full bg-slate-800 overflow-hidden mb-1">
                                      <div
                                        className={cn(
                                          "h-full rounded-full",
                                          seg.status === "completed"
                                            ? "bg-emerald-500"
                                            : "bg-sky-500"
                                        )}
                                        style={{ width: `${pct}%` }}
                                      />
                                    </div>
                                    <div className="flex justify-between text-[10px] text-slate-400 font-mono">
                                      <span>{formatBytes(seg.downloaded_bytes)}</span>
                                      <span>
                                        {seg.total_bytes > 0
                                          ? formatBytes(seg.total_bytes)
                                          : "Stream"}
                                      </span>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            <p className="text-xs text-slate-500">
                              Segments will initialize when download probing starts.
                            </p>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

