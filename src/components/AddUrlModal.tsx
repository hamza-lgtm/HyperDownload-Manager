import React, { useEffect, useState } from "react";
import { Clipboard, FolderOpen, Loader2, Sparkles, CheckCircle2 } from "lucide-react";
import { api } from "../services/api";
import { ProbeResponse, QueueConfig } from "../types";
import { Badge, Button, Input, Modal } from "./ui/primitives";
import { formatBytes } from "../utils/formatters";

interface AddUrlModalProps {
  open: boolean;
  onClose: () => void;
  queues: QueueConfig[];
  defaultConnections: number;
  initialUrl?: string;
  initialFilename?: string;
  initialCategory?: string;
  initialHeaders?: Record<string, string>;
  autoProbe?: boolean;
  onCreated: () => void;
  onSwitchToVideoModal: (url: string) => void;
}

const CATEGORIES = [
  "Auto",
  "Videos",
  "Music",
  "Documents",
  "Archives",
  "Programs",
  "Images",
  "Other",
];

export const AddUrlModal: React.FC<AddUrlModalProps> = ({
  open,
  onClose,
  queues,
  defaultConnections,
  initialUrl = "",
  initialFilename = "",
  initialCategory = "Auto",
  initialHeaders,
  autoProbe = false,
  onCreated,
  onSwitchToVideoModal,
}) => {
  const [url, setUrl] = useState(initialUrl);
  const [filename, setFilename] = useState(initialFilename);
  const [category, setCategory] = useState(initialCategory || "Auto");
  const [customDir, setCustomDir] = useState("");
  const [connections, setConnections] = useState(defaultConnections || 8);
  const [queueId, setQueueId] = useState("main");
  const [checksum, setChecksum] = useState("");
  const [scheduledAt, setScheduledAt] = useState("");
  const [probing, setProbing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [probeInfo, setProbeInfo] = useState<ProbeResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setUrl(initialUrl);
      setFilename(initialFilename || "");
      setCategory(
        initialCategory && CATEGORIES.includes(initialCategory)
          ? initialCategory
          : "Auto"
      );
      setProbeInfo(null);
      setError(null);
      setConnections(defaultConnections || 8);
      if (autoProbe && initialUrl.trim()) {
        setProbing(true);
        api
          .probeUrl(initialUrl.trim(), initialHeaders)
          .then((res) => {
            setProbeInfo(res);
            if (res.filename && !initialFilename) {
              setFilename(res.filename);
            }
            if (res.category && (!initialCategory || initialCategory === "Auto")) {
              setCategory(res.category);
            }
          })
          .catch(() => {})
          .finally(() => setProbing(false));
      } else if (!initialUrl && window.electronAPI) {
        window.electronAPI.readClipboardText().then((clip) => {
          const trimmed = clip ? clip.trim() : "";
          if (
            trimmed &&
            (trimmed.startsWith("http://") ||
              trimmed.startsWith("https://") ||
              trimmed.toLowerCase().startsWith("magnet:?"))
          ) {
            setUrl(trimmed);
            if (trimmed.toLowerCase().startsWith("magnet:?")) {
              api
                .probeUrl(trimmed)
                .then((res) => {
                  setProbeInfo(res);
                  if (res.filename) setFilename(res.filename);
                  if (res.category) setCategory(res.category);
                })
                .catch(() => {});
            }
          }
        });
      }
    }
  }, [
    open,
    initialUrl,
    initialFilename,
    initialCategory,
    initialHeaders,
    autoProbe,
    defaultConnections,
  ]);

  const handleProbe = async () => {
    if (!url.trim()) return;
    setProbing(true);
    setError(null);
    try {
      const res = await api.probeUrl(url.trim(), initialHeaders);
      setProbeInfo(res);
      if (res.filename && !filename) {
        setFilename(res.filename);
      }
      if (res.category && category === "Auto") {
        setCategory(res.category);
      }
      if (res.is_media && res.media_info) {
        onClose();
        onSwitchToVideoModal(url.trim());
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to inspect URL");
    } finally {
      setProbing(false);
    }
  };

  const handleBrowseFolder = async () => {
    if (!window.electronAPI) return;
    const picked = await window.electronAPI.selectDirectory(customDir || undefined);
    if (picked) {
      setCustomDir(picked);
    }
  };

  const handleSubmit = async (startImmediately: boolean) => {
    if (!url.trim()) {
      setError("Please enter a valid http://, https://, or magnet:? download link.");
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
        headers: initialHeaders,
        checksum_sha256: checksum.trim() || undefined,
        scheduled_at: scheduledAt.trim() || undefined,
      });
      onCreated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create download");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add New Download"
      subtitle="Configure multi-connection acceleration, category routing, or schedule."
      maxWidth="max-w-2xl"
    >
      <div className="space-y-4">
        {/* URL Input + Paste / Probe */}
        <div>
          <label className="block text-xs font-medium text-slate-300 mb-1.5">
            Download URL or Magnet Link
          </label>
          <div className="flex gap-2">
            <Input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/file.zip or magnet:?xt=urn:btih:..."
              autoFocus
            />
            <Button
              variant="secondary"
              size="sm"
              type="button"
              onClick={async () => {
                if (window.electronAPI) {
                  const text = await window.electronAPI.readClipboardText();
                  if (text) setUrl(text.trim());
                }
              }}
              title="Paste from Clipboard"
            >
              <Clipboard className="w-4 h-4" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={handleProbe}
              disabled={probing || !url.trim()}
            >
              {probing ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4 text-sky-400" />
              )}
              Inspect
            </Button>
          </div>
        </div>

        {/* Probe Info Banner */}
        {probeInfo && (
          <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <div>
                <span className="font-medium text-slate-200">{probeInfo.filename}</span>
                <span className="text-slate-400 ml-2">
                  ({probeInfo.total_size > 0 ? formatBytes(probeInfo.total_size) : "Stream"})
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {probeInfo.is_torrent || probeInfo.mime_type === "application/x-bittorrent" ? (
                <Badge variant="purple">
                  BitTorrent / Magnet ({probeInfo.tracker_count || 0} Trackers + DHT)
                </Badge>
              ) : probeInfo.supports_range ? (
                <Badge variant="emerald">Multi-Connection Supported (206)</Badge>
              ) : (
                <Badge variant="amber">Single Stream Fallback</Badge>
              )}
            </div>
          </div>
        )}

        {/* Filename & Category */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Save File Name (optional)
            </label>
            <Input
              value={filename}
              onChange={(e) => setFilename(e.target.value)}
              placeholder="Auto-detected from server headers"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Category
            </label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded-lg bg-slate-900/90 border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500/50"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Custom Destination Directory */}
        <div>
          <label className="block text-xs font-medium text-slate-300 mb-1.5">
            Save Directory Override (leave blank for automatic category folder)
          </label>
          <div className="flex gap-2">
            <Input
              value={customDir}
              onChange={(e) => setCustomDir(e.target.value)}
              placeholder="Default category directory"
            />
            {window.electronAPI && (
              <Button variant="secondary" size="sm" type="button" onClick={handleBrowseFolder}>
                <FolderOpen className="w-4 h-4" />
                Browse
              </Button>
            )}
          </div>
        </div>

        {/* Connections & Queue */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <div className="flex justify-between text-xs font-medium text-slate-300 mb-1.5">
              <span>Parallel Connections (Segments)</span>
              <span className="font-mono text-sky-400">{connections} connections</span>
            </div>
            <input
              type="range"
              min={1}
              max={32}
              value={connections}
              onChange={(e) => setConnections(Number(e.target.value))}
              className="w-full accent-sky-500 cursor-pointer"
            />
            <div className="flex justify-between text-[10px] text-slate-500 mt-0.5">
              <span>1 (Single)</span>
              <span>8 (Recommended)</span>
              <span>16</span>
              <span>32 (Max)</span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Target Queue
            </label>
            <select
              value={queueId}
              onChange={(e) => setQueueId(e.target.value)}
              className="w-full rounded-lg bg-slate-900/90 border border-slate-700/80 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500/50"
            >
              {queues.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.name} (Max {q.max_concurrent} concurrent)
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Optional Checksum & Schedule Time */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Expected SHA-256 Checksum (optional)
            </label>
            <Input
              value={checksum}
              onChange={(e) => setChecksum(e.target.value)}
              placeholder="Verify integrity after assembly"
              className="font-mono text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              Schedule Start Time (optional HH:MM)
            </label>
            <Input
              type="time"
              value={scheduledAt}
              onChange={(e) => setScheduledAt(e.target.value)}
            />
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-800">
          <Button variant="ghost" size="md" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            size="md"
            disabled={submitting}
            onClick={() => handleSubmit(false)}
          >
            Add Paused / Later
          </Button>
          <Button
            variant="primary"
            size="md"
            disabled={submitting}
            onClick={() => handleSubmit(true)}
          >
            {submitting ? "Adding..." : scheduledAt ? "Schedule Download" : "Start Download Now"}
          </Button>
        </div>
      </div>
    </Modal>
  );
};

