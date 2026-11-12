import React, { useEffect, useState } from "react";
import { api } from "../services/api";
import { DownloadItem } from "../types";
import { Button, Input, Modal } from "./ui/primitives";
import { formatBytes } from "../utils/formatters";

interface RefreshUrlModalProps {
  item: DownloadItem | null;
  onClose: () => void;
  onRefreshed: () => void;
}

export const RefreshUrlModal: React.FC<RefreshUrlModalProps> = ({
  item,
  onClose,
  onRefreshed,
}) => {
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
    if (!newUrl.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.refreshDownloadUrl(item.id, newUrl.trim());
      onRefreshed();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to refresh URL");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={Boolean(item)}
      onClose={onClose}
      title="Refresh Expired Download Link"
      subtitle="Resume from already downloaded segments without restarting from zero."
    >
      <div className="space-y-4 text-xs">
        <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
          <div className="font-semibold text-slate-200">{item.filename}</div>
          <div className="text-slate-400">
            Preserved Progress: {formatBytes(item.downloaded_size)} of{" "}
            {formatBytes(item.total_size)} ({item.progress.toFixed(1)}%)
          </div>
        </div>

        <div>
          <label className="block font-medium text-slate-300 mb-1.5">
            New Signed / Refreshed URL
          </label>
          <Input
            value={newUrl}
            onChange={(e) => setNewUrl(e.target.value)}
            placeholder="Paste fresh download URL..."
          />
        </div>

        {error && (
          <div className="p-2.5 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={submitting} onClick={handleRefresh}>
            {submitting ? "Resuming..." : "Update Link & Resume"}
          </Button>
        </div>
      </div>
    </Modal>
  );
};

