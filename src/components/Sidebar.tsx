import React from "react";
import {
  LayoutDashboard,
  Download,
  Layers,
  CalendarClock,
  History,
  Globe,
  Settings,
  Film,
  Music,
  FileText,
  Archive,
  Cpu,
  Image as ImageIcon,
  FolderOpen,
} from "lucide-react";
import { AppScreen, DownloadItem } from "../types";
import { cn } from "./ui/primitives";

interface SidebarProps {
  activeScreen: AppScreen;
  selectedCategory: string | null;
  onSelectScreen: (screen: AppScreen, category?: string | null) => void;
  downloads: DownloadItem[];
  backendConnected: boolean;
}

const CATEGORIES = [
  { name: "Videos", icon: Film, color: "text-purple-400" },
  { name: "Music", icon: Music, color: "text-pink-400" },
  { name: "Documents", icon: FileText, color: "text-sky-400" },
  { name: "Archives", icon: Archive, color: "text-amber-400" },
  { name: "Programs", icon: Cpu, color: "text-emerald-400" },
  { name: "Images", icon: ImageIcon, color: "text-teal-400" },
  { name: "Other", icon: FolderOpen, color: "text-slate-400" },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeScreen,
  selectedCategory,
  onSelectScreen,
  downloads,
  backendConnected,
}) => {
  const activeCount = downloads.filter(
    (d) => d.status === "downloading" || d.status === "probing"
  ).length;

  const navItems: {
    id: AppScreen;
    label: string;
    icon: React.ElementType;
    badge?: number;
  }[] = [
    { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
    {
      id: "downloads",
      label: "All Downloads",
      icon: Download,
      badge: activeCount > 0 ? activeCount : downloads.length,
    },
    { id: "queues", label: "Queues", icon: Layers },
    { id: "scheduler", label: "Scheduler", icon: CalendarClock },
    {
      id: "history",
      label: "History",
      icon: History,
      badge: downloads.filter((d) => d.status === "completed").length,
    },
    { id: "browser", label: "Browser Integration", icon: Globe },
    { id: "settings", label: "Settings", icon: Settings },
  ];

  return (
    <aside className="w-64 shrink-0 h-screen bg-[#0c1322] border-r border-slate-800/80 flex flex-col select-none">
      {/* App Brand */}
      <div className="px-5 py-4 border-b border-slate-800/80 flex items-center gap-3">
        <img
          src="./icon.svg"
          alt="HyperDownload Manager"
          className="w-9 h-9 rounded-xl shadow-lg shadow-sky-500/20"
        />
        <div>
          <h1 className="text-sm font-bold tracking-tight text-white">
            HyperDownload
          </h1>
          <p className="text-[11px] text-slate-400">Multi-Segment Engine</p>
        </div>
      </div>

      {/* Primary Navigation */}
      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        <div className="space-y-1">
          <p className="px-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
            Workspace
          </p>
          {navItems.map((item) => {
            const Icon = item.icon;
            const isSelected =
              activeScreen === item.id &&
              (item.id !== "downloads" || selectedCategory === null);
            return (
              <button
                key={item.id}
                onClick={() => onSelectScreen(item.id, null)}
                className={cn(
                  "w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition-all",
                  isSelected
                    ? "bg-sky-500/15 text-sky-300 border border-sky-500/30 shadow-xs"
                    : "text-slate-400 hover:text-slate-100 hover:bg-slate-800/50 border border-transparent"
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="w-4 h-4" />
                  {item.label}
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span
                    className={cn(
                      "px-1.5 py-0.5 text-[10px] rounded-full font-semibold",
                      isSelected
                        ? "bg-sky-500 text-slate-950"
                        : "bg-slate-800 text-slate-300"
                    )}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Categories */}
        <div className="space-y-1">
          <p className="px-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
            Categories
          </p>
          {CATEGORIES.map((cat) => {
            const Icon = cat.icon;
            const count = downloads.filter((d) => d.category === cat.name).length;
            const isSelected =
              activeScreen === "downloads" && selectedCategory === cat.name;
            return (
              <button
                key={cat.name}
                onClick={() => onSelectScreen("downloads", cat.name)}
                className={cn(
                  "w-full flex items-center justify-between px-3 py-1.5 rounded-lg text-xs transition-all",
                  isSelected
                    ? "bg-slate-800 text-white font-medium"
                    : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/40"
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className={cn("w-3.5 h-3.5", cat.color)} />
                  {cat.name}
                </span>
                {count > 0 && (
                  <span className="text-[11px] text-slate-500">{count}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Engine Status Footer */}
      <div className="p-3.5 border-t border-slate-800/80 bg-slate-900/40">
        <div className="flex items-center justify-between text-xs">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "w-2 h-2 rounded-full",
                backendConnected
                  ? "bg-emerald-400 shadow-xs shadow-emerald-400"
                  : "bg-rose-500 animate-pulse"
              )}
            />
            <span className="text-slate-300 font-medium">
              {backendConnected ? "Python Engine Online" : "Connecting Engine..."}
            </span>
          </div>
          <span className="text-[10px] text-slate-500 font-mono">v1.0</span>
        </div>
      </div>
    </aside>
  );
};

