import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clipboard as ClipboardIcon,
  Download,
  Film,
  Fingerprint,
  Info,
  Lock,
  Music,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import type {
  DownloadItem,
  MediaFormatItem,
  MediaInfo,
  ProbeResponse,
  QueueConfig,
  ToastNotification,
} from "@shared/types";
import { DOWNLOAD_CATEGORIES } from "@shared/theme/tokens";
import { formatBytes, formatDuration } from "@shared/utils/formatters";
import { validateDownloadUrl, validateSha256 } from "@shared/utils/validators";
import { api } from "../../services/api";
import {
  MobileBadge,
  MobileBottomSheet,
  MobileButton,
  MobileInput,
} from "./MobilePrimitives";

// -------------------- Add Download Sheet --------------------

const CATEGORIES = ["Auto", ...DOWNLOAD_CATEGORIES];
const CONNECTION_PRESETS = [1, 4, 8, 16, 32];

export const MobileAddDownloadSheet: React.FC<{
  visible: boolean;
  onClose: () => void;
  queues: QueueConfig[];
  defaultConnections: number;
  initialUrl?: string;
  onCreated: () => void;
  onSwitchToVideo: (url: string) => void;
}> = ({
  visible,
  onClose,
  queues,
  defaultConnections,
  initialUrl = "",
  onCreated,
  onSwitchToVideo,
}) => {
  const [url, setUrl] = useState(initialUrl);
  const [filename, setFilename] = useState("");
  const [category, setCategory] = useState("Auto");
  const [customDir, setCustomDir] = useState("");
  const [connections, setConnections] = useState(defaultConnections || 8);
  const [queueId, setQueueId] = useState(queues[0]?.id || "main");
  const [checksum, setChecksum] = useState("");
  const [scheduledAt, setScheduledAt] = useState("");
  const [probing, setProbing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [probeInfo, setProbeInfo] = useState<ProbeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setUrl(initialUrl);
      setFilename("");
      setCategory("Auto");
      setCustomDir("");
      setChecksum("");
      setScheduledAt("");
      setConnections(defaultConnections || 8);
      setQueueId(queues[0]?.id || "main");
      setProbeInfo(null);
      setError(null);
    }
  }, [visible, initialUrl, defaultConnections, queues]);

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setUrl(text.trim());
        setError(null);
      }
    } catch {
      setError("Clipboard access denied by browser. Paste directly into the URL field.");
    }
  };

  const handleProbe = async () => {
    const check = validateDownloadUrl(url);
    if (!check.valid) {
      setError(check.reason || "Invalid URL.");
      return;
    }
    setProbing(true);
    setError(null);
    try {
      const res = await api.probeUrl(url.trim());
      setProbeInfo(res);
      if (res.filename && !filename) setFilename(res.filename);
      if (res.category && category === "Auto") setCategory(res.category);
      if (res.is_media && res.media_info) {
        onClose();
        onSwitchToVideo(url.trim());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to inspect URL.");
    } finally {
      setProbing(false);
    }
  };

  const handleSubmit = async (startImmediately: boolean) => {
    const urlCheck = validateDownloadUrl(url);
    if (!urlCheck.valid) {
      setError(urlCheck.reason || "Please enter a valid download URL.");
      return;
    }
    if (!validateSha256(checksum)) {
      setError("SHA-256 checksum must be exactly 64 hexadecimal characters.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.createDownload({
        url: url.trim(),
        filename: filename.trim() || undefined,
        category: category === "Auto" ? undefined : category,
        custom_dir: customDir.trim() || undefined,
        connections,
        queue_id: queueId,
        start_immediately: startImmediately,
        checksum_sha256: checksum.trim() || undefined,
        scheduled_at: scheduledAt.trim() || undefined,
      });
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add download.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      title="Add New Download"
      subtitle="Multi-connection HTTP, Magnet links, or scheduled transfers."
    >
      <MobileInput
        label="Download URL or Magnet Link"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="https://example.com/file.zip or magnet:?xt=urn:btih:..."
      />

      <div className="flex gap-2">
        <MobileButton
          variant="secondary"
          size="sm"
          label="Paste"
          icon={<ClipboardIcon className="w-3.5 h-3.5 text-[#f1f5f9]" />}
          onPress={() => void handlePaste()}
        />
        <MobileButton
          variant="outline"
          size="sm"
          label="Inspect URL"
          loading={probing}
          icon={<Sparkles className="w-3.5 h-3.5 text-[#38bdf8]" />}
          onPress={() => void handleProbe()}
        />
      </div>

      {probeInfo && (
        <div className="flex items-center gap-2 p-2.5 rounded-[10px] bg-[#0d1526] border border-[#1e293b]">
          <CheckCircle2 className="w-4 h-4 text-[#34d399] shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-semibold text-[#f1f5f9] truncate">
              {probeInfo.filename}
            </div>
            <div className="text-[11px] text-[#64748b]">
              {probeInfo.total_size > 0 ? formatBytes(probeInfo.total_size) : "Stream"}
            </div>
          </div>
          <MobileBadge
            label={
              probeInfo.is_torrent
                ? `BT (${probeInfo.tracker_count || 0})`
                : probeInfo.supports_range
                ? "Range 206"
                : "Single"
            }
            variant={
              probeInfo.is_torrent
                ? "purple"
                : probeInfo.supports_range
                ? "emerald"
                : "amber"
            }
          />
        </div>
      )}

      <MobileInput
        label="Save File Name (optional)"
        value={filename}
        onChange={(e) => setFilename(e.target.value)}
        placeholder="Auto-detected from server"
      />

      <div className="flex flex-col gap-1.5">
        <span className="text-[12px] font-semibold text-[#94a3b8]">Category</span>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {CATEGORIES.map((c) => {
            const selected = category === c;
            return (
              <button
                key={c}
                type="button"
                onClick={() => setCategory(c)}
                className={`px-3 py-1.5 rounded-full border text-[12px] whitespace-nowrap cursor-pointer transition-colors ${
                  selected
                    ? "bg-[#0ea5e9]/15 border-[#0ea5e9] text-[#38bdf8] font-bold"
                    : "bg-[#0b1220] border-[#334155] text-[#94a3b8] font-medium"
                }`}
              >
                {c}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[12px] font-semibold text-[#94a3b8]">
          Parallel Connections ({connections})
        </span>
        <div className="flex gap-2">
          {CONNECTION_PRESETS.map((n) => {
            const selected = connections === n;
            return (
              <button
                key={n}
                type="button"
                onClick={() => setConnections(n)}
                className={`px-3 py-1.5 rounded-full border text-[12px] cursor-pointer transition-colors ${
                  selected
                    ? "bg-[#0ea5e9]/15 border-[#0ea5e9] text-[#38bdf8] font-bold"
                    : "bg-[#0b1220] border-[#334155] text-[#94a3b8] font-medium"
                }`}
              >
                {n}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[12px] font-semibold text-[#94a3b8]">Target Queue</span>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {queues.map((q) => {
            const selected = queueId === q.id;
            return (
              <button
                key={q.id}
                type="button"
                onClick={() => setQueueId(q.id)}
                className={`px-3 py-1.5 rounded-full border text-[12px] whitespace-nowrap cursor-pointer transition-colors ${
                  selected
                    ? "bg-[#0ea5e9]/15 border-[#0ea5e9] text-[#38bdf8] font-bold"
                    : "bg-[#0b1220] border-[#334155] text-[#94a3b8] font-medium"
                }`}
              >
                {q.name}
              </button>
            );
          })}
        </div>
      </div>

      <MobileInput
        label="Custom Subfolder (optional)"
        value={customDir}
        onChange={(e) => setCustomDir(e.target.value)}
        placeholder="Must stay inside configured download dir"
      />

      <MobileInput
        label="Expected SHA-256 Checksum (optional)"
        value={checksum}
        onChange={(e) => setChecksum(e.target.value)}
        placeholder="64 hex characters"
      />

      <MobileInput
        label="Schedule Start Time (optional HH:MM)"
        value={scheduledAt}
        onChange={(e) => setScheduledAt(e.target.value)}
        placeholder="e.g. 02:30"
      />

      {error ? (
        <div className="text-[12px] text-[#fb7185] bg-[#f43f5e]/15 border border-[#f43f5e]/35 rounded-[10px] p-2.5">
          {error}
        </div>
      ) : null}

      <div className="flex gap-2.5 pt-1">
        <MobileButton
          variant="secondary"
          label="Add Paused"
          className="flex-1"
          disabled={submitting}
          onPress={() => void handleSubmit(false)}
        />
        <MobileButton
          variant="primary"
          label={scheduledAt ? "Schedule" : "Start Now"}
          className="flex-1"
          loading={submitting}
          onPress={() => void handleSubmit(true)}
        />
      </div>
    </MobileBottomSheet>
  );
};

// -------------------- Video Format Sheet --------------------

const VIDEO_FILTERS = [
  { id: "all", label: "All" },
  { id: "combined", label: "Video + Audio" },
  { id: "video_only", label: "Video (FFmpeg)" },
  { id: "audio_only", label: "Audio Only" },
] as const;

export const MobileVideoFormatSheet: React.FC<{
  visible: boolean;
  onClose: () => void;
  queues: QueueConfig[];
  initialUrl?: string;
  onCreated: () => void;
}> = ({ visible, onClose, queues, initialUrl = "", onCreated }) => {
  const [url, setUrl] = useState(initialUrl);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [selectedFormatId, setSelectedFormatId] = useState("best");
  const [filter, setFilter] =
    useState<(typeof VIDEO_FILTERS)[number]["id"]>("all");
  const [queueId, setQueueId] = useState("media");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setUrl(initialUrl);
      setMediaInfo(null);
      setError(null);
      setSelectedFormatId("best");
      setQueueId(queues.find((q) => q.id === "media")?.id || queues[0]?.id || "main");
      if (initialUrl) {
        void analyze(initialUrl);
      }
    }
  }, [visible, initialUrl, queues]);

  const analyze = async (target: string) => {
    const check = validateDownloadUrl(target);
    if (!check.valid) {
      setError(check.reason || "Invalid URL.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const info = await api.extractMedia(target.trim());
      setMediaInfo(info);
      setSelectedFormatId(info.formats[0]?.format_id || "best");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to extract media streams.");
    } finally {
      setLoading(false);
    }
  };

  const handleDownload = async () => {
    const check = validateDownloadUrl(url);
    if (!check.valid) {
      setError(check.reason || "Invalid URL.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const chosen: MediaFormatItem | undefined = mediaInfo?.formats.find(
        (f) => f.format_id === selectedFormatId
      );
      const isAudioOnly = chosen?.stream_type === "audio_only";
      const ext = isAudioOnly ? chosen?.ext || "m4a" : "mp4";
      const title = mediaInfo?.title || "media_stream";
      const resTag =
        chosen && chosen.resolution && chosen.resolution !== "unknown"
          ? ` [${chosen.resolution}]`
          : "";

      await api.createDownload({
        url: url.trim(),
        filename: `${title}${resTag}.${ext}`,
        category: isAudioOnly ? "Music" : "Videos",
        queue_id: queueId,
        is_media: true,
        format_id: selectedFormatId,
        start_immediately: true,
      });
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start media download.");
    } finally {
      setSubmitting(false);
    }
  };

  const formats =
    mediaInfo?.formats.filter(
      (f) => filter === "all" || f.stream_type === filter
    ) || [];

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      title="Video & Audio Extractor"
      subtitle="yt-dlp + FFmpeg stream selection and automatic track merging."
    >
      <MobileInput
        label="Media URL"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="YouTube, Vimeo, Twitch, TikTok, or .m3u8 URL"
      />

      <MobileButton
        variant="secondary"
        label="Analyze Streams"
        loading={loading}
        icon={<Sparkles className="w-3.5 h-3.5 text-[#c084fc]" />}
        onPress={() => void analyze(url)}
      />

      {mediaInfo && (
        <div className="flex flex-col gap-3">
          <div className="flex gap-2.5 bg-[#0d1526] rounded-xl border border-[#1e293b] p-2.5">
            {mediaInfo.thumbnail ? (
              <img
                src={mediaInfo.thumbnail}
                alt={mediaInfo.title}
                className="w-24 h-[60px] rounded-lg object-cover bg-[#1e293b] shrink-0"
              />
            ) : (
              <div className="w-24 h-[60px] rounded-lg bg-[#1e293b] flex items-center justify-center shrink-0">
                <Film className="w-6 h-6 text-[#c084fc]" />
              </div>
            )}
            <div className="min-w-0 flex-1 flex flex-col gap-1">
              <div className="text-[13px] font-semibold text-[#f1f5f9] line-clamp-2">
                {mediaInfo.title}
              </div>
              <div className="flex items-center gap-2">
                <MobileBadge label={mediaInfo.extractor} variant="purple" />
                <span className="text-[11px] text-[#64748b]">
                  {formatDuration(mediaInfo.duration)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {VIDEO_FILTERS.map((f) => {
              const active = filter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFilter(f.id)}
                  className={`px-3 py-1.5 rounded-full border text-[12px] whitespace-nowrap cursor-pointer ${
                    active
                      ? "bg-[#0ea5e9]/15 border-[#0ea5e9] text-[#38bdf8] font-bold"
                      : "bg-[#0b1220] border-[#334155] text-[#94a3b8]"
                  }`}
                >
                  {f.label}
                </button>
              );
            })}
          </div>

          <div className="rounded-xl border border-[#1e293b] bg-[#0b1220] overflow-hidden divide-y divide-[#1e293b]/70">
            {formats.map((fmt) => {
              const selected = selectedFormatId === fmt.format_id;
              return (
                <button
                  key={fmt.format_id}
                  type="button"
                  onClick={() => setSelectedFormatId(fmt.format_id)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-left cursor-pointer transition-colors ${
                    selected ? "bg-[#0ea5e9]/15" : "hover:bg-[#1e293b]/40"
                  }`}
                >
                  {fmt.stream_type === "audio_only" ? (
                    <Music className="w-[15px] h-[15px] text-pink-400 shrink-0" />
                  ) : (
                    <Film className="w-[15px] h-[15px] text-[#c084fc] shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-[12px] font-semibold text-[#f1f5f9]">
                      {fmt.resolution}{" "}
                      <span className="text-[10px] text-[#94a3b8]">
                        {fmt.ext.toUpperCase()}
                      </span>
                      {fmt.fps ? ` • ${fmt.fps}fps` : ""}
                    </div>
                    <div className="text-[10px] text-[#64748b] truncate mt-0.5">
                      {fmt.vcodec !== "none" ? fmt.vcodec.split(".")[0] : "audio"}
                      {fmt.acodec !== "none"
                        ? ` + ${fmt.acodec.split(".")[0]}`
                        : fmt.stream_type === "video_only"
                        ? " + AAC merge"
                        : ""}
                    </div>
                  </div>
                  <span className="text-[11px] text-[#f1f5f9] tabular-nums shrink-0">
                    {fmt.filesize ? formatBytes(fmt.filesize) : "Auto"}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {error ? (
        <div className="text-[12px] text-[#fb7185] bg-[#f43f5e]/15 border border-[#f43f5e]/35 rounded-[10px] p-2.5">
          {error}
        </div>
      ) : null}

      <MobileButton
        variant="primary"
        size="lg"
        label="Download Selected Stream"
        loading={submitting}
        disabled={!url.trim()}
        icon={<Download className="w-4 h-4 text-[#020617]" />}
        onPress={() => void handleDownload()}
      />
    </MobileBottomSheet>
  );
};

// -------------------- Refresh URL Sheet --------------------

export const MobileRefreshUrlSheet: React.FC<{
  item: DownloadItem | null;
  onClose: () => void;
  onRefreshed: () => void;
}> = ({ item, onClose, onRefreshed }) => {
  const [newUrl, setNewUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (item) {
      setNewUrl(item.url);
      setError(null);
    }
  }, [item]);

  if (!item) return null;

  const handleRefresh = async () => {
    const check = validateDownloadUrl(newUrl);
    if (!check.valid) {
      setError(check.reason || "Invalid URL.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.refreshDownloadUrl(item.id, newUrl.trim());
      onRefreshed();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to refresh URL.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MobileBottomSheet
      visible={Boolean(item)}
      onClose={onClose}
      title="Refresh Expired Link"
      subtitle="Resume from preserved byte offsets without restarting."
    >
      <div className="p-3 rounded-[10px] bg-[#0d1526] border border-[#1e293b] flex flex-col gap-1">
        <div className="text-[13px] font-semibold text-[#f1f5f9]">{item.filename}</div>
        <div className="text-[12px] text-[#94a3b8]">
          Preserved: {formatBytes(item.downloaded_size)} / {formatBytes(item.total_size)} (
          {item.progress.toFixed(1)}%)
        </div>
      </div>

      <MobileInput
        label="New Signed / Refreshed URL"
        value={newUrl}
        onChange={(e) => setNewUrl(e.target.value)}
        placeholder="Paste refreshed URL..."
      />

      {error ? (
        <div className="text-[12px] text-[#fb7185] bg-[#f43f5e]/15 rounded-[10px] p-2.5">
          {error}
        </div>
      ) : null}

      <div className="flex justify-end gap-2.5">
        <MobileButton variant="ghost" label="Cancel" onPress={onClose} />
        <MobileButton
          variant="primary"
          label="Update & Resume"
          loading={submitting}
          onPress={() => void handleRefresh()}
        />
      </div>
    </MobileBottomSheet>
  );
};

// -------------------- Toast Banner --------------------

export const MobileToastBanner: React.FC<{
  toasts: ToastNotification[];
  onDismiss: (id: string) => void;
}> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;
  const latest = toasts[toasts.length - 1];

  const borderClass =
    latest.variant === "success"
      ? "border-[#10b981]/35"
      : latest.variant === "warning"
      ? "border-[#f59e0b]/35"
      : latest.variant === "error"
      ? "border-[#f43f5e]/35"
      : "border-[#1e293b]";

  const renderIcon = () => {
    switch (latest.variant) {
      case "success":
        return <CheckCircle2 className="w-[18px] h-[18px] text-[#34d399] shrink-0" />;
      case "warning":
        return <AlertTriangle className="w-[18px] h-[18px] text-[#fbbf24] shrink-0" />;
      case "error":
        return <XCircle className="w-[18px] h-[18px] text-[#fb7185] shrink-0" />;
      default:
        return <Info className="w-[18px] h-[18px] text-[#38bdf8] shrink-0" />;
    }
  };

  return (
    <div
      className={`absolute top-12 left-4 right-4 z-[60] bg-[#0f172a] border ${borderClass} rounded-xl p-3 flex items-center gap-2.5 shadow-2xl`}
    >
      {renderIcon()}
      <div className="min-w-0 flex-1">
        <div className="text-[12px] font-bold text-[#f1f5f9]">{latest.title}</div>
        <div className="text-[11px] text-[#94a3b8] line-clamp-2 mt-0.5">
          {latest.message}
        </div>
      </div>
      <button
        type="button"
        onClick={() => onDismiss(latest.id)}
        className="p-1 text-[#94a3b8] hover:text-white cursor-pointer"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
};

// -------------------- Biometric Lock Screen --------------------

export const MobileBiometricLockScreen: React.FC<{
  label: string;
  error: string | null;
  onUnlock: () => void;
}> = ({ label, error, onUnlock }) => (
  <div className="absolute inset-0 z-[80] bg-[#090d16] flex flex-col items-center justify-center p-8 gap-3 text-center">
    <div className="w-[72px] h-[72px] rounded-full bg-[#0ea5e9]/15 border border-[#0ea5e9]/35 flex items-center justify-center mb-2">
      <Lock className="w-[34px] h-[34px] text-[#0ea5e9]" />
    </div>
    <h2 className="text-[22px] font-bold text-[#f1f5f9]">HyperDownload Locked</h2>
    <p className="text-[13px] text-[#94a3b8] leading-relaxed max-w-[260px]">
      Verify your identity with {label} or device passcode to continue.
    </p>
    {error ? <p className="text-[12px] text-[#fb7185]">{error}</p> : null}
    <MobileButton
      variant="primary"
      size="lg"
      label={`Unlock with ${label}`}
      icon={<Fingerprint className="w-[18px] h-[18px] text-[#020617]" />}
      onPress={onUnlock}
      className="min-w-[240px] mt-2"
    />
  </div>
);
