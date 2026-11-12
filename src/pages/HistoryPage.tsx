import React from "react";
import { FolderOpen, ShieldCheck, Trash2, CheckCircle2 } from "lucide-react";
import { DownloadItem } from "../types";
import { Badge, Button } from "../components/ui/primitives";
import { formatBytes } from "../utils/formatters";

interface HistoryPageProps {
  downloads: DownloadItem[];
  onShowInFolder: (path: string) => void;
  onDelete: (id: string, deleteFile: boolean) => void;
  onClearCompleted: () => void;
}

export const HistoryPage: React.FC<HistoryPageProps> = ({
  downloads,
  onShowInFolder,
  onDelete,
  onClearCompleted,
}) => {
  const completed = downloads.filter((d) => d.status === "completed");

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold text-white">Download History</h2>
          <p className="text-xs text-slate-400">
            Completed downloads persisted in SQLite with verified SHA-256 digests.
          </p>
        </div>
        {completed.length > 0 && (
          <Button variant="secondary" size="sm" onClick={onClearCompleted}>
            <Trash2 className="w-3.5 h-3.5" />
            Clear Completed History
          </Button>
        )}
      </div>

      {completed.length === 0 ? (
        <div className="py-16 text-center rounded-2xl border border-dashed border-slate-800 bg-slate-900/20">
          <CheckCircle2 className="w-9 h-9 text-slate-600 mx-auto mb-2" />
          <p className="text-sm text-slate-300 font-medium">No completed downloads yet</p>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-800 bg-[#0d1526] divide-y divide-slate-800/70">
          {completed.map((item) => (
            <div
              key={item.id}
              className="p-4 flex items-center justify-between gap-4 text-xs"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-sm text-white truncate">
                    {item.filename}
                  </span>
                  <Badge variant="emerald">{item.category}</Badge>
                  <span className="font-mono text-slate-400">
                    {formatBytes(item.total_size || item.downloaded_size)}
                  </span>
                </div>
                <div className="text-slate-400 truncate font-mono text-[11px]">
                  Saved to: {item.destination}
                </div>
                {item.checksum_sha256 && (
                  <div className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-mono">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    SHA-256: {item.checksum_sha256}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => onShowInFolder(item.destination)}
                >
                  <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
                  Show in Folder
                </Button>
                <Button
                  variant="danger"
                  size="xs"
                  onClick={() => onDelete(item.id, false)}
                  title="Remove from History"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

