import React from "react";
import {
  Plus,
  Video,
  Play,
  Pause,
  Trash2,
  Search,
  Gauge,
} from "lucide-react";
import { Button, Input } from "./ui/primitives";
import { formatSpeed } from "../utils/formatters";

interface TopToolbarProps {
  onOpenAddUrl: () => void;
  onOpenVideoExtract: () => void;
  onResumeAll: () => void;
  onPauseAll: () => void;
  onClearCompleted: () => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  totalSpeed: number;
  speedLimitKbps: number;
}

export const TopToolbar: React.FC<TopToolbarProps> = ({
  onOpenAddUrl,
  onOpenVideoExtract,
  onResumeAll,
  onPauseAll,
  onClearCompleted,
  searchQuery,
  onSearchChange,
  totalSpeed,
  speedLimitKbps,
}) => {
  return (
    <header className="h-16 shrink-0 px-6 border-b border-slate-800/80 bg-[#0c1322]/90 backdrop-blur-md flex items-center justify-between gap-4">
      <div className="flex items-center gap-2">
        <Button variant="primary" size="sm" onClick={onOpenAddUrl}>
          <Plus className="w-4 h-4" />
          Add URL
        </Button>
        <Button variant="secondary" size="sm" onClick={onOpenVideoExtract}>
          <Video className="w-4 h-4 text-purple-400" />
          Extract Video / Audio
        </Button>

        <div className="h-5 w-px bg-slate-800 mx-1" />

        <Button variant="ghost" size="sm" onClick={onResumeAll} title="Resume All">
          <Play className="w-3.5 h-3.5 text-emerald-400" />
          Resume All
        </Button>
        <Button variant="ghost" size="sm" onClick={onPauseAll} title="Pause All">
          <Pause className="w-3.5 h-3.5 text-amber-400" />
          Pause All
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={onClearCompleted}
          title="Remove Completed Downloads from List"
        >
          <Trash2 className="w-3.5 h-3.5 text-slate-400" />
          Clear Done
        </Button>
      </div>

      <div className="flex items-center gap-4">
        <div className="relative w-64">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter downloads by name or URL..."
            className="pl-8 py-1.5 text-xs bg-slate-900/80"
          />
        </div>

        <div className="flex items-center gap-2.5 px-3 py-1.5 rounded-xl bg-slate-900 border border-slate-800">
          <Gauge className="w-4 h-4 text-sky-400" />
          <div className="text-right">
            <div className="text-xs font-semibold text-white font-mono">
              {formatSpeed(totalSpeed)}
            </div>
            <div className="text-[10px] text-slate-400">
              {speedLimitKbps > 0 ? `Limit: ${speedLimitKbps} KB/s` : "Unlimited Speed"}
            </div>
          </div>
        </div>
      </div>
    </header>
  );
};

