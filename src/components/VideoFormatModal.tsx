import React, { useEffect, useState } from "react";
import { Film, Music, Loader2, Sparkles, Download } from "lucide-react";
import { api } from "../services/api";
import { MediaFormatItem, MediaInfo, QueueConfig } from "../types";
import { Badge, Button, Input, Modal, cn } from "./ui/primitives";
import { formatBytes, formatDuration } from "../utils/formatters";

interface VideoFormatModalProps {
  open: boolean;
  onClose: () => void;
  initialUrl?: string;
  initialFormatId?: string;
  initialHeaders?: Record<string, string>;
  queues: QueueConfig[];
  onCreated: () => void;
}

export const VideoFormatModal: React.FC<VideoFormatModalProps> = ({
  open,
  onClose,
  initialUrl = "",
  initialFormatId = "best",
  initialHeaders,
  queues,
  onCreated,
}) => {
  const [url, setUrl] = useState(initialUrl);
  const [loading, setLoading] = useState(false);
  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [selectedFormatId, setSelectedFormatId] = useState(initialFormatId || "best");
  const [streamFilter, setStreamFilter] = useState<"all" | "combined" | "video_only" | "audio_only">("all");
  const [queueId, setQueueId] = useState("media");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setUrl(initialUrl);
      setMediaInfo(null);
      setError(null);
      setSelectedFormatId(initialFormatId || "best");
      if (initialUrl) {
        fetchFormats(initialUrl, initialFormatId || "best");
      }
    }
  }, [open, initialUrl, initialFormatId]);

  const fetchFormats = async (targetUrl: string, preferredFormatId = "best") => {
    if (!targetUrl.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const info = await api.extractMedia(targetUrl.trim());
      setMediaInfo(info);
      const exists = info.formats.some((f) => f.format_id === preferredFormatId);
      setSelectedFormatId(exists ? preferredFormatId : "best");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to extract media streams via yt-dlp");
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadMedia = async () => {
    if (!url.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const chosenFmt: MediaFormatItem | undefined = mediaInfo?.formats.find(
        (f) => f.format_id === selectedFormatId
      );
      const isAudioOnly = chosenFmt?.stream_type === "audio_only";
      // Always output .mp4 for video streams so FFmpeg merges video + AAC audio with universal playback
      const ext = isAudioOnly ? (chosenFmt?.ext || "m4a") : "mp4";
      const rawTitle = mediaInfo?.title || "media_stream";
      const resTag =
        chosenFmt &&
        selectedFormatId !== "best" &&
        selectedFormatId !== "bestaudio/best" &&
        chosenFmt.resolution &&
        chosenFmt.resolution !== "unknown"
          ? ` [${chosenFmt.resolution}]`
          : "";

      await api.createDownload({
        url: url.trim(),
        filename: `${rawTitle}${resTag}.${ext}`,
        category: isAudioOnly ? "Music" : "Videos",
        queue_id: queueId,
        is_media: true,
        format_id: selectedFormatId,
        headers: initialHeaders,
        start_immediately: true,
      });
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to queue media download");
    } finally {
      setSubmitting(false);
    }
  };

  const filteredFormats =
    mediaInfo?.formats.filter(
      (f) => streamFilter === "all" || f.stream_type === streamFilter
    ) || [];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="yt-dlp Video & Audio Stream Extractor"
      subtitle="Inspect available resolutions, codecs, and audio tracks and merge automatically via FFmpeg."
      maxWidth="max-w-3xl"
    >
      <div className="space-y-4">
        <div className="flex gap-2">
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="Paste YouTube, Vimeo, Twitch, TikTok, or HLS (.m3u8) URL..."
          />
          <Button
            variant="primary"
            size="sm"
            onClick={() => fetchFormats(url)}
            disabled={loading || !url.trim()}
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            Analyze Streams
          </Button>
        </div>

        {mediaInfo && (
          <div className="space-y-4">
            {/* Media Metadata Card */}
            <div className="p-3.5 rounded-xl bg-slate-900/90 border border-slate-800 flex items-center gap-4">
              {mediaInfo.thumbnail ? (
                <img
                  src={mediaInfo.thumbnail}
                  alt={mediaInfo.title}
                  className="w-28 h-16 object-cover rounded-lg border border-slate-700 shrink-0"
                />
              ) : (
                <div className="w-28 h-16 rounded-lg bg-slate-800 flex items-center justify-center shrink-0">
                  <Film className="w-6 h-6 text-purple-400" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-white truncate">
                  {mediaInfo.title}
                </h3>
                <div className="flex flex-wrap items-center gap-2 mt-1 text-xs text-slate-400">
                  <Badge variant="purple">{mediaInfo.extractor}</Badge>
                  {mediaInfo.uploader && <span>By {mediaInfo.uploader}</span>}
                  <span>•</span>
                  <span>Duration: {formatDuration(mediaInfo.duration)}</span>
                </div>
              </div>
            </div>

            {/* Stream Filter Tabs */}
            <div className="flex items-center justify-between">
              <div className="flex gap-1.5">
                {(
                  [
                    ["all", "All Formats"],
                    ["combined", "Video + Audio"],
                    ["video_only", "Video (FFmpeg Merge)"],
                    ["audio_only", "Audio Only"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setStreamFilter(key)}
                    className={cn(
                      "px-2.5 py-1 rounded-lg text-xs font-medium transition-colors",
                      streamFilter === key
                        ? "bg-sky-500 text-slate-950 font-semibold"
                        : "bg-slate-800/80 text-slate-300 hover:bg-slate-700"
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <select
                value={queueId}
                onChange={(e) => setQueueId(e.target.value)}
                className="rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1 text-xs text-slate-200"
              >
                {queues.map((q) => (
                  <option key={q.id} value={q.id}>
                    Queue: {q.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Format Table */}
            <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-800 bg-slate-950/60 divide-y divide-slate-800/70">
              {filteredFormats.map((fmt) => {
                const isSelected = selectedFormatId === fmt.format_id;
                return (
                  <label
                    key={fmt.format_id}
                    className={cn(
                      "flex items-center justify-between px-4 py-2.5 text-xs cursor-pointer transition-colors",
                      isSelected ? "bg-sky-500/15" : "hover:bg-slate-800/40"
                    )}
                  >
                    <div className="flex items-center gap-3">
                      <input
                        type="radio"
                        name="mediaFormat"
                        checked={isSelected}
                        onChange={() => setSelectedFormatId(fmt.format_id)}
                        className="accent-sky-500"
                      />
                      {fmt.stream_type === "audio_only" ? (
                        <Music className="w-4 h-4 text-pink-400" />
                      ) : (
                        <Film className="w-4 h-4 text-purple-400" />
                      )}
                      <div>
                        <span className="font-semibold text-slate-100">
                          {fmt.resolution}
                        </span>
                        <span className="ml-2 uppercase text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                          {fmt.ext}
                        </span>
                        {fmt.fps && (
                          <span className="ml-1.5 text-slate-400">{fmt.fps}fps</span>
                        )}
                        {fmt.format_note && (
                          <span className="ml-2 text-slate-400">({fmt.format_note})</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-3 font-mono text-[11px] text-slate-400">
                      <span>
                        {fmt.vcodec !== "none" ? fmt.vcodec.split(".")[0] : ""}{" "}
                        {fmt.acodec !== "none"
                          ? `+ ${fmt.acodec.split(".")[0]}`
                          : fmt.stream_type === "video_only"
                          ? "+ AAC audio (FFmpeg merge)"
                          : ""}
                      </span>
                      <span className="text-slate-200 w-20 text-right">
                        {fmt.filesize ? formatBytes(fmt.filesize) : "Auto"}
                      </span>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-3 border-t border-slate-800">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={submitting || !url.trim()}
            onClick={handleDownloadMedia}
          >
            <Download className="w-4 h-4" />
            {submitting ? "Starting..." : "Download Selected Stream"}
          </Button>
        </div>
      </div>
    </Modal>
  );
};

