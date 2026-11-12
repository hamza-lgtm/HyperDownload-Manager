"""Background download scheduler supporting specific dates/times, recurring days, and download windows."""

from __future__ import annotations

import asyncio
import uuid
from datetime import datetime
from typing import Awaitable, Callable

from backend.core.models import ScheduleTask, utc_now_iso
from backend.database.db import Database
from backend.utils.logger import get_logger

logger = get_logger("scheduler")


class DownloadScheduler:
    """Evaluates scheduled tasks and triggers download or queue start/stop actions."""

    def __init__(
        self,
        db: Database,
        on_trigger_start: Callable[[str, str], Awaitable[None]],
        on_trigger_stop: Callable[[str, str, str], Awaitable[None]],
    ) -> None:
        self.db = db
        self._on_trigger_start = on_trigger_start
        self._on_trigger_stop = on_trigger_stop
        self._task: asyncio.Task[None] | None = None
        self._running = False
        self._triggered_windows: set[str] = set()

    def start(self) -> None:
        if self._running:
            return
        self._running = True
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        self._running = False
        if self._task:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
            self._task = None

    def list_schedules(self) -> list[ScheduleTask]:
        return self.db.list_schedules()

    def create_schedule(
        self,
        name: str,
        target_type: str,
        target_id: str,
        start_time: str,
        stop_time: str | None = None,
        days_of_week: list[int] | None = None,
        one_time_date: str | None = None,
        enabled: bool = True,
        post_action: str = "none",
    ) -> ScheduleTask:
        if target_type not in ("queue", "download"):
            raise ValueError("target_type must be 'queue' or 'download'")
        task = ScheduleTask(
            id=f"sched_{uuid.uuid4().hex[:8]}",
            name=name.strip() or "Scheduled Task",
            target_type=target_type,
            target_id=target_id,
            start_time=start_time.strip(),
            stop_time=stop_time.strip() if stop_time else None,
            days_of_week=list(days_of_week or []),
            one_time_date=one_time_date.strip() if one_time_date else None,
            enabled=bool(enabled),
            post_action=post_action,
        )
        self.db.upsert_schedule(task)
        return task

    def update_schedule(self, schedule_id: str, updates: dict[str, object]) -> ScheduleTask:
        tasks = {t.id: t for t in self.db.list_schedules()}
        task = tasks.get(schedule_id)
        if not task:
            raise ValueError(f"Schedule '{schedule_id}' not found.")

        if "name" in updates and updates["name"] is not None:
            task.name = str(updates["name"]).strip() or task.name
        if "target_type" in updates and updates["target_type"] in ("queue", "download"):
            task.target_type = str(updates["target_type"])
        if "target_id" in updates and updates["target_id"] is not None:
            task.target_id = str(updates["target_id"])
        if "start_time" in updates and updates["start_time"] is not None:
            task.start_time = str(updates["start_time"]).strip()
        if "stop_time" in updates:
            task.stop_time = str(updates["stop_time"]).strip() if updates["stop_time"] else None
        if "days_of_week" in updates and isinstance(updates["days_of_week"], list):
            task.days_of_week = [int(d) for d in updates["days_of_week"]]
        if "one_time_date" in updates:
            task.one_time_date = str(updates["one_time_date"]).strip() if updates["one_time_date"] else None
        if "enabled" in updates and updates["enabled"] is not None:
            task.enabled = bool(updates["enabled"])
        if "post_action" in updates and updates["post_action"] is not None:
            task.post_action = str(updates["post_action"])

        self.db.upsert_schedule(task)
        return task

    def delete_schedule(self, schedule_id: str) -> bool:
        self._triggered_windows.discard(schedule_id)
        return self.db.delete_schedule(schedule_id)

    async def evaluate_now(self, now: datetime | None = None) -> None:
        """Evaluate all enabled schedule tasks against the given local datetime."""
        current = now or datetime.now()
        current_date = current.strftime("%Y-%m-%d")
        current_hm = current.strftime("%H:%M")
        current_weekday = current.weekday()  # 0=Mon .. 6=Sun

        for task in self.db.list_schedules():
            if not task.enabled:
                continue

            # Check date / day-of-week eligibility
            if task.one_time_date:
                if task.one_time_date != current_date:
                    continue
            elif task.days_of_week:
                if current_weekday not in task.days_of_week:
                    continue

            start_key = f"{task.id}:start:{current_date}:{task.start_time}"
            if self._matches_time(task.start_time, current, current_hm) and start_key not in self._triggered_windows:
                self._triggered_windows.add(start_key)
                task.last_triggered_at = utc_now_iso()
                if task.one_time_date and not task.stop_time:
                    task.enabled = False
                self.db.upsert_schedule(task)
                logger.info("Scheduler starting %s '%s' (schedule %s)", task.target_type, task.target_id, task.name)
                await self._on_trigger_start(task.target_type, task.target_id)

            if task.stop_time:
                stop_key = f"{task.id}:stop:{current_date}:{task.stop_time}"
                if self._matches_time(task.stop_time, current, current_hm) and stop_key not in self._triggered_windows:
                    self._triggered_windows.add(stop_key)
                    if task.one_time_date:
                        task.enabled = False
                        self.db.upsert_schedule(task)
                    logger.info("Scheduler stopping %s '%s' (schedule %s)", task.target_type, task.target_id, task.name)
                    await self._on_trigger_stop(task.target_type, task.target_id, task.post_action)

    @staticmethod
    def _matches_time(spec: str, current: datetime, current_hm: str) -> bool:
        """Match either 'HH:MM' or full ISO timestamp up to minute precision."""
        spec = spec.strip()
        if len(spec) == 5 and ":" in spec:
            return spec == current_hm
        try:
            parsed = datetime.fromisoformat(spec.replace("Z", "+00:00"))
            local_parsed = parsed.astimezone() if parsed.tzinfo else parsed
            return (
                local_parsed.strftime("%Y-%m-%d %H:%M") == current.strftime("%Y-%m-%d %H:%M")
            )
        except ValueError:
            return False

    async def _loop(self) -> None:
        while self._running:
            try:
                await self.evaluate_now()
            except Exception as exc:
                logger.error("Scheduler evaluation error: %s", exc)
            await asyncio.sleep(5.0)

