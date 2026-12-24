import React, { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Film,
  Link2,
  Magnet,
  Pause,
  Play,
  RotateCcw,
  Share2,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { DownloadItem } from "@shared/types";
import { formatBytes, formatEta, formatSpeed } from "@shared/utils/formatters";
import {
  MobileBadge,
  MobileBadgeVariant,
  MobileButton,
  MobileConfirmDialog,
  MobileProgressBar,
} from "./MobilePrimitives";

interface MobileDownloadCardProps {
  item: DownloadItem;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
  onRetry: (id: string) => void;
  onDelete: (id: string, deleteFile: boolean) => void;
  onRefreshExpiredUrl: (item: DownloadItem) => void;
  onSaveAndShare?: (item: DownloadItem) => void;
}

export const MobileDownloadCard: React.FC<MobileDownloadCardProps> = ({
  item,
  onPause,
  onResume,
  onRetry,
  onDelete,
  onRefreshExpiredUrl,
  onSaveAndShare,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const isTorrent =
    item.mime_type === "application/x-bittorrent" ||
    item.url.toLowerCase().startsWith("magnet:?");

  const statusMeta = (): {
    label: string;
    variant: MobileBadgeVariant;
    barClass: string;
  } => {
    switch (item.status) {
      case "downloading":
        return { label: "Downloading", variant: "sky", barClass: "bg-[#0ea5e9]" };
      case "probing":
        return {
          label: isTorrent ? "Metadata..." : "Probing...",
          variant: "sky",
          barClass: "bg-[#0ea5e9]",
        };
      case "assembling":
        return { label: "Assembling", variant: "purple", barClass: "bg-[#a855f7]" };
      case "completed":
        return { label: "Completed", variant: "emerald", barClass: "bg-[#10b981]" };
      case "paused":
        return { label: "Paused", variant: "amber", barClass: "bg-[#f59e0b]" };
      case "queued":
        return { label: "Queued", variant: "default", barClass: "bg-[#334155]" };
      case "scheduled":
        return { label: "Scheduled", variant: "purple", barClass: "bg-[#a855f7]" };
      case "expired_url":
        return { label: "Link Expired", variant: "rose", barClass: "bg-[#f43f5e]" };
      case "failed":
        return { label: "Failed", variant: "rose", barClass: "bg-[#f43f5e]" };
      default:
        return { label: item.status, variant: "default", barClass: "bg-[#334155]" };
    }
  };

  const st = statusMeta();

  return (
    <div className="bg-[#0d1526] rounded-2xl border border-[#1e293b] p-3 flex flex-col gap-2.5">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex items-center gap-2 text-left w-full cursor-pointer"
      >
        <div className="w-[22px] flex items-center justify-center shrink-0 text-[#94a3b8]">
          {expanded ? (
            <ChevronDown className="w-4 h-4" />
          ) : (
            <ChevronRight className="w-4 h-4" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {isTorrent ? (
              <Magnet className="w-3.5 h-3.5 text-[#fbbf24] shrink-0" />
            ) : item.is_media ? (
              <Film className="w-3.5 h-3.5 text-[#c084fc] shrink-0" />
            ) : null}
            <span className="text-[13px] font-semibold text-[#f1f5f9] truncate">
              {item.filename}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 mt-1">
            <span className="bg-[#1e293b] text-[#94a3b8] text-[10px] px-1.5 py-[1px] rounded">
              {item.category}
            </span>
            <span className="text-[11px] text-[#64748b]">
              {isTorrent ? `${item.connections} peers` : `${item.connections} conn`}
            </span>
            {item.supports_range && !isTorrent ? (
              <span className="text-[11px] text-[#38bdf8]">Range</span>
            ) : null}
            {item.checksum_sha256 && item.status === "completed" ? (
              <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-[#34d399]">
                <ShieldCheck className="w-3 h-3" />
                SHA-256
              </span>
            ) : null}
          </div>
        </div>
        <MobileBadge label={st.label} variant={st.variant} />
      </button>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-[#94a3b8] tabular-nums">
            {item.progress.toFixed(1)}% • {formatBytes(item.downloaded_size)}
            {item.total_size > 0 ? ` / ${formatBytes(item.total_size)}` : ""}
          </span>
          {item.status === "downloading" ? (
            <span className="text-[11px] font-semibold text-[#38bdf8] tabular-nums">
              {formatSpeed(item.speed)} • {formatEta(item.eta)}
            </span>
          ) : null}
        </div>
        <MobileProgressBar percent={item.progress} colorClass={st.barClass} height={7} />
      </div>

      {item.error_message ? (
        <div className="text-[11px] text-[#fb7185] bg-[#f43f5e]/15 rounded-lg px-2 py-1.5 line-clamp-2">
          {item.error_message}
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        {(item.status === "downloading" || item.status === "probing") && (
          <MobileButton
            size="sm"
            variant="outline"
            label="Pause"
            icon={<Pause className="w-[13px] h-[13px] text-[#fbbf24]" />}
            onPress={() => onPause(item.id)}
          />
        )}
        {(item.status === "paused" ||
          item.status === "queued" ||
          item.status === "scheduled") && (
          <MobileButton
            size="sm"
            variant="outline"
            label="Resume"
            icon={<Play className="w-[13px] h-[13px] text-[#34d399]" />}
            onPress={() => onResume(item.id)}
          />
        )}
        {item.status === "failed" && (
          <MobileButton
            size="sm"
            variant="outline"
            label="Retry"
            icon={<RotateCcw className="w-[13px] h-[13px] text-[#38bdf8]" />}
            onPress={() => onRetry(item.id)}
          />
        )}
        {item.status === "expired_url" && (
          <MobileButton
            size="sm"
            variant="outline"
            label="Refresh URL"
            icon={<Link2 className="w-[13px] h-[13px] text-[#fbbf24]" />}
            onPress={() => onRefreshExpiredUrl(item)}
          />
        )}
        {item.status === "completed" && onSaveAndShare && (
          <MobileButton
            size="sm"
            variant="secondary"
            label="Save & Share"
            icon={<Share2 className="w-[13px] h-[13px] text-[#38bdf8]" />}
            onPress={() => onSaveAndShare(item)}
          />
        )}
        <div className="flex-1" />
        <MobileButton
          size="sm"
          variant="ghost"
          icon={<Trash2 className="w-[15px] h-[15px] text-[#fb7185]" />}
          onPress={() => setDeleteDialogOpen(true)}
        />
      </div>

      {expanded && (
        <div className="mt-1 pt-2.5 border-t border-[#1e293b] flex flex-col gap-2">
          <div className="text-[12px] font-semibold text-[#f1f5f9]">
            Multi-Connection Segments ({item.segments.length})
          </div>
          {item.destination ? (
            <div className="text-[10px] text-[#64748b] break-all font-mono">
              {item.destination}
            </div>
          ) : null}

          {item.segments.length > 0 && item.total_size > 0 && (
            <div className="h-2.5 rounded-md bg-[#0f172a] border border-[#1e293b] flex overflow-hidden p-[1px] gap-[1px]">
              {item.segments.map((seg) => {
                const widthPct = Math.max(2, (seg.total_bytes / item.total_size) * 100);
                const fillPct =
                  seg.total_bytes > 0
                    ? Math.min(100, (seg.downloaded_bytes / seg.total_bytes) * 100)
                    : 0;
                const fillClass =
                  seg.status === "completed"
                    ? "bg-[#10b981]"
                    : seg.status === "downloading"
                    ? "bg-[#38bdf8]"
                    : "bg-[#f59e0b]";
                return (
                  <div
                    key={seg.index}
                    className="h-full bg-[#1e293b] overflow-hidden"
                    style={{ width: `${widthPct}%` }}
                  >
                    <div
                      className={`h-full transition-all duration-200 ${fillClass}`}
                      style={{ width: `${fillPct}%` }}
                    />
                  </div>
                );
              })}
            </div>
          )}

          {item.segments.length > 0 ? (
            <div className="grid grid-cols-2 gap-2">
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
                    className="bg-[#0f172a] border border-[#1e293b] rounded-[10px] p-2 flex flex-col gap-1"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[11px] font-semibold text-[#f1f5f9]">
                        Conn #{seg.index + 1}
                      </span>
                      <span className="text-[10px] text-[#38bdf8] tabular-nums">
                        {seg.status === "downloading" ? formatSpeed(seg.speed) : seg.status}
                      </span>
                    </div>
                    <MobileProgressBar
                      percent={pct}
                      colorClass={
                        seg.status === "completed" ? "bg-[#10b981]" : "bg-[#0ea5e9]"
                      }
                      height={4}
                    />
                    <span className="text-[10px] text-[#64748b] tabular-nums">
                      {formatBytes(seg.downloaded_bytes)} /{" "}
                      {seg.total_bytes > 0 ? formatBytes(seg.total_bytes) : "Stream"}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-[11px] text-[#64748b]">
              Segments will initialize when probing starts.
            </p>
          )}
        </div>
      )}

      <MobileConfirmDialog
        open={deleteDialogOpen}
        title="Remove Download"
        message={`Remove "${item.filename}"?`}
        onClose={() => setDeleteDialogOpen(false)}
        actions={[
          {
            label: "List Only",
            variant: "secondary",
            onPress: () => onDelete(item.id, false),
          },
          {
            label: "Delete File",
            variant: "danger",
            onPress: () => onDelete(item.id, true),
          },
          {
            label: "Cancel",
            variant: "ghost",
            onPress: () => {},
          },
        ]}
      />
    </div>
  );
};
