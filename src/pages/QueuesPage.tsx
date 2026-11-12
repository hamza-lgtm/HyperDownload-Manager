import React, { useState } from "react";
import {
  Layers,
  Plus,
  Play,
  Square,
  Trash2,
  ArrowUp,
  ArrowDown,
} from "lucide-react";
import { api } from "../services/api";
import { DownloadItem, QueueConfig } from "../types";
import { Badge, Button, Input } from "../components/ui/primitives";
import { formatBytes } from "../utils/formatters";

interface QueuesPageProps {
  queues: QueueConfig[];
  downloads: DownloadItem[];
  onRefresh: () => void;
  onNotify: (title: string, msg: string, variant?: "info" | "success" | "error") => void;
}

export const QueuesPage: React.FC<QueuesPageProps> = ({
  queues,
  downloads,
  onRefresh,
  onNotify,
}) => {
  const [selectedQueueId, setSelectedQueueId] = useState<string>(
    queues[0]?.id || "main"
  );
  const [newName, setNewName] = useState("");
  const [newMaxConc, setNewMaxConc] = useState(2);

  const activeQueue =
    queues.find((q) => q.id === selectedQueueId) || queues[0] || null;
  const queueItems = downloads
    .filter((d) => d.queue_id === (activeQueue?.id || "main"))
    .sort((a, b) => a.queue_order - b.queue_order);

  const handleCreateQueue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    try {
      const created = await api.createQueue({
        name: newName.trim(),
        max_concurrent: newMaxConc,
        is_active: true,
      });
      setNewName("");
      setSelectedQueueId(created.id);
      onRefresh();
      onNotify("Queue Created", created.name, "success");
    } catch (err) {
      onNotify("Error", err instanceof Error ? err.message : "Failed", "error");
    }
  };

  const handleToggleQueue = async (q: QueueConfig) => {
    try {
      if (q.is_active) {
        await api.stopQueue(q.id);
        onNotify("Queue Stopped", `${q.name} paused`, "info");
      } else {
        await api.startQueue(q.id);
        onNotify("Queue Started", `${q.name} processing items`, "success");
      }
      onRefresh();
    } catch (err) {
      onNotify("Error", err instanceof Error ? err.message : "Failed", "error");
    }
  };

  const handleMoveItem = async (index: number, direction: -1 | 1) => {
    if (!activeQueue) return;
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= queueItems.length) return;
    const ids = queueItems.map((i) => i.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(targetIdx, 0, moved);
    await api.reorderQueue(activeQueue.id, ids);
    onRefresh();
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold text-white">Download Queue Management</h2>
          <p className="text-xs text-slate-400">
            Configure sequential or concurrent download queues and reorder queue priority.
          </p>
        </div>

        <form onSubmit={handleCreateQueue} className="flex items-center gap-2">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New queue name..."
            className="w-48 py-1.5 text-xs"
          />
          <select
            value={newMaxConc}
            onChange={(e) => setNewMaxConc(Number(e.target.value))}
            className="rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-slate-200"
          >
            {[1, 2, 3, 4, 6, 8].map((n) => (
              <option key={n} value={n}>
                {n} simultaneous
              </option>
            ))}
          </select>
          <Button type="submit" variant="primary" size="sm">
            <Plus className="w-4 h-4" />
            Create Queue
          </Button>
        </form>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Queue List */}
        <div className="space-y-3">
          {queues.map((q) => {
            const count = downloads.filter((d) => d.queue_id === q.id).length;
            const isSelected = activeQueue?.id === q.id;
            return (
              <div
                key={q.id}
                onClick={() => setSelectedQueueId(q.id)}
                className={`p-4 rounded-2xl border cursor-pointer transition-all ${
                  isSelected
                    ? "bg-sky-500/10 border-sky-500/40"
                    : "bg-[#0d1526] border-slate-800 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Layers className="w-4 h-4 text-sky-400" />
                    <span className="font-semibold text-sm text-white">{q.name}</span>
                  </div>
                  <Badge variant={q.is_active ? "emerald" : "amber"}>
                    {q.is_active ? "Active" : "Stopped"}
                  </Badge>
                </div>
                <div className="flex items-center justify-between mt-3 text-xs text-slate-400">
                  <span>
                    Max Concurrent: <strong className="text-slate-200">{q.max_concurrent}</strong>
                  </span>
                  <span>{count} item(s)</span>
                </div>
                <div className="flex items-center gap-2 mt-3 pt-3 border-t border-slate-800/80">
                  <Button
                    variant={q.is_active ? "outline" : "primary"}
                    size="xs"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleToggleQueue(q);
                    }}
                  >
                    {q.is_active ? (
                      <>
                        <Square className="w-3 h-3" /> Stop Queue
                      </>
                    ) : (
                      <>
                        <Play className="w-3 h-3" /> Start Queue
                      </>
                    )}
                  </Button>
                  {q.id !== "main" && (
                    <Button
                      variant="danger"
                      size="xs"
                      onClick={async (e) => {
                        e.stopPropagation();
                        await api.deleteQueue(q.id);
                        setSelectedQueueId("main");
                        onRefresh();
                      }}
                    >
                      <Trash2 className="w-3 h-3" />
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Selected Queue Items & Reordering */}
        <div className="lg:col-span-2 rounded-2xl bg-[#0d1526] border border-slate-800 p-5">
          {activeQueue ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    {activeQueue.name} — Queue Order
                  </h3>
                  <p className="text-xs text-slate-400">
                    Items are processed top-to-bottom up to {activeQueue.max_concurrent} simultaneous downloads.
                  </p>
                </div>
                <select
                  value={activeQueue.max_concurrent}
                  onChange={async (e) => {
                    await api.updateQueue(activeQueue.id, {
                      max_concurrent: Number(e.target.value),
                    });
                    onRefresh();
                  }}
                  className="rounded-lg bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs text-slate-200"
                >
                  {[1, 2, 3, 4, 6, 8, 12].map((n) => (
                    <option key={n} value={n}>
                      Max Simultaneous: {n}
                    </option>
                  ))}
                </select>
              </div>

              {queueItems.length === 0 ? (
                <p className="text-xs text-slate-500 py-10 text-center">
                  No downloads assigned to this queue yet.
                </p>
              ) : (
                <div className="divide-y divide-slate-800/70">
                  {queueItems.map((item, idx) => (
                    <div
                      key={item.id}
                      className="py-2.5 flex items-center justify-between text-xs"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-6 text-center font-mono text-slate-500">
                          #{idx + 1}
                        </span>
                        <div className="min-w-0">
                          <div className="font-medium text-slate-200 truncate">
                            {item.filename}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {formatBytes(item.downloaded_size)} /{" "}
                            {formatBytes(item.total_size)} • {item.status}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={idx === 0}
                          onClick={() => handleMoveItem(idx, -1)}
                          title="Move Up in Queue"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={idx === queueItems.length - 1}
                          onClick={() => handleMoveItem(idx, 1)}
                          title="Move Down in Queue"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};

