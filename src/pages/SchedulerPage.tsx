import React, { useState } from "react";
import { CalendarClock, Plus, Trash2, Power } from "lucide-react";
import { api } from "../services/api";
import { DownloadItem, QueueConfig, ScheduleTask } from "../types";
import { Badge, Button, Input, cn } from "../components/ui/primitives";

interface SchedulerPageProps {
  schedules: ScheduleTask[];
  queues: QueueConfig[];
  downloads: DownloadItem[];
  onRefresh: () => void;
  onNotify: (title: string, msg: string, variant?: "info" | "success" | "error") => void;
}

const WEEKDAYS = [
  { id: 0, label: "Mon" },
  { id: 1, label: "Tue" },
  { id: 2, label: "Wed" },
  { id: 3, label: "Thu" },
  { id: 4, label: "Fri" },
  { id: 5, label: "Sat" },
  { id: 6, label: "Sun" },
];

export const SchedulerPage: React.FC<SchedulerPageProps> = ({
  schedules,
  queues,
  downloads,
  onRefresh,
  onNotify,
}) => {
  const [name, setName] = useState("");
  const [targetType, setTargetType] = useState<"queue" | "download">("queue");
  const [targetId, setTargetId] = useState("main");
  const [startTime, setStartTime] = useState("01:00");
  const [stopTime, setStopTime] = useState("06:00");
  const [oneTimeDate, setOneTimeDate] = useState("");
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);
  const [postAction, setPostAction] = useState<"none" | "pause_all" | "exit_app">("none");

  const toggleDay = (d: number) => {
    setDaysOfWeek((prev) =>
      prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort()
    );
  };

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createSchedule({
        name: name.trim() || "Scheduled Download Window",
        target_type: targetType,
        target_id: targetId,
        start_time: startTime,
        stop_time: stopTime || null,
        days_of_week: oneTimeDate ? [] : daysOfWeek,
        one_time_date: oneTimeDate || null,
        enabled: true,
        post_action: postAction,
      });
      setName("");
      onRefresh();
      onNotify("Schedule Created", `Scheduled at ${startTime}`, "success");
    } catch (err) {
      onNotify("Error", err instanceof Error ? err.message : "Failed", "error");
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-white">Download Scheduler</h2>
        <p className="text-xs text-slate-400">
          Schedule queues or individual downloads for specific dates, off-peak hours, or recurring download windows.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* New Schedule Form */}
        <form
          onSubmit={handleCreateSchedule}
          className="p-5 rounded-2xl bg-[#0d1526] border border-slate-800 space-y-4"
        >
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-sky-400" />
            New Scheduled Task
          </h3>

          <div>
            <label className="block text-xs text-slate-300 mb-1">Task Name</label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Off-Peak Night Queue"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs text-slate-300 mb-1">Target Type</label>
              <select
                value={targetType}
                onChange={(e) => {
                  const t = e.target.value as "queue" | "download";
                  setTargetType(t);
                  setTargetId(t === "queue" ? queues[0]?.id || "main" : downloads[0]?.id || "");
                }}
                className="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-slate-100"
              >
                <option value="queue">Queue</option>
                <option value="download">Single Download</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-300 mb-1">Target Item</label>
              <select
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                className="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-slate-100"
              >
                {targetType === "queue"
                  ? queues.map((q) => (
                      <option key={q.id} value={q.id}>
                        {q.name}
                      </option>
                    ))
                  : downloads.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.filename}
                      </option>
                    ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs text-slate-300 mb-1">Start Time</label>
              <Input
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-slate-300 mb-1">
                Stop Window (optional)
              </label>
              <Input
                type="time"
                value={stopTime}
                onChange={(e) => setStopTime(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Specific Date (leave empty for recurring days)
            </label>
            <Input
              type="date"
              value={oneTimeDate}
              onChange={(e) => setOneTimeDate(e.target.value)}
            />
          </div>

          {!oneTimeDate && (
            <div>
              <label className="block text-xs text-slate-300 mb-1.5">
                Recurring Days of Week
              </label>
              <div className="flex gap-1">
                {WEEKDAYS.map((day) => {
                  const active = daysOfWeek.includes(day.id);
                  return (
                    <button
                      type="button"
                      key={day.id}
                      onClick={() => toggleDay(day.id)}
                      className={cn(
                        "flex-1 py-1.5 rounded-lg text-[11px] font-medium border transition-colors",
                        active
                          ? "bg-sky-500/20 border-sky-500 text-sky-300"
                          : "bg-slate-900 border-slate-800 text-slate-500"
                      )}
                    >
                      {day.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              Action After Window / Completion
            </label>
            <select
              value={postAction}
              onChange={(e) =>
                setPostAction(e.target.value as "none" | "pause_all" | "exit_app")
              }
              className="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-xs text-slate-100"
            >
              <option value="none">Keep Application Running</option>
              <option value="pause_all">Pause All Active Downloads</option>
              <option value="exit_app">Exit HyperDownload Manager</option>
            </select>
          </div>

          <Button type="submit" variant="primary" className="w-full">
            <Plus className="w-4 h-4" />
            Save Schedule
          </Button>
        </form>

        {/* Active Schedules List */}
        <div className="lg:col-span-2 rounded-2xl bg-[#0d1526] border border-slate-800 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white">Configured Schedules</h3>
          {schedules.length === 0 ? (
            <p className="text-xs text-slate-500 py-12 text-center">
              No scheduled tasks configured yet.
            </p>
          ) : (
            <div className="space-y-2.5">
              {schedules.map((s) => (
                <div
                  key={s.id}
                  className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 flex items-center justify-between text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm text-white">{s.name}</span>
                      <Badge variant={s.enabled ? "emerald" : "default"}>
                        {s.enabled ? "Enabled" : "Disabled"}
                      </Badge>
                      <Badge variant="sky">
                        {s.target_type}: {s.target_id}
                      </Badge>
                    </div>
                    <div className="text-slate-400">
                      Start: <strong className="text-slate-200 font-mono">{s.start_time}</strong>
                      {s.stop_time && (
                        <>
                          {" "}
                          → Stop:{" "}
                          <strong className="text-slate-200 font-mono">{s.stop_time}</strong>
                        </>
                      )}
                      {" • "}
                      {s.one_time_date
                        ? `Date: ${s.one_time_date}`
                        : `Days: ${
                            s.days_of_week.length === 7
                              ? "Every day"
                              : s.days_of_week
                                  .map((d) => WEEKDAYS.find((w) => w.id === d)?.label)
                                  .join(", ")
                          }`}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={async () => {
                        await api.updateSchedule(s.id, { enabled: !s.enabled });
                        onRefresh();
                      }}
                      title="Toggle Schedule"
                    >
                      <Power className="w-3.5 h-3.5" />
                    </Button>
                    <Button
                      variant="danger"
                      size="xs"
                      onClick={async () => {
                        await api.deleteSchedule(s.id);
                        onRefresh();
                      }}
                      title="Delete Schedule"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

