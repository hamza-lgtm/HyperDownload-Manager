"""Structured logging utility for the download manager backend."""

from __future__ import annotations

import json
import logging
import sys
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path
from typing import Any


class StructuredFormatter(logging.Formatter):
    """Formats log records as readable structured lines with optional JSON context."""

    def format(self, record: logging.LogRecord) -> str:
        ts = datetime.fromtimestamp(record.created, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"
        base = f"[{ts}] [{record.levelname:<7}] [{record.name}] {record.getMessage()}"
        extra_data: dict[str, Any] | None = getattr(record, "structured_data", None)
        if extra_data:
            base += f" | {json.dumps(extra_data, default=str)}"
        if record.exc_info:
            base += "\n" + self.formatException(record.exc_info)
        return base


def setup_logging(log_dir: Path | None = None, level: int = logging.INFO) -> logging.Logger:
    """Configure root backend logger with console and optional rotating file handlers."""
    logger = logging.getLogger("idm_clone")
    logger.setLevel(level)
    if logger.handlers:
        return logger

    formatter = StructuredFormatter()

    console_handler = logging.StreamHandler(sys.stdout)
    console_handler.setLevel(level)
    console_handler.setFormatter(formatter)
    logger.addHandler(console_handler)

    if log_dir is not None:
        try:
            log_dir.mkdir(parents=True, exist_ok=True)
            file_handler = RotatingFileHandler(
                log_dir / "backend.log",
                maxBytes=5 * 1024 * 1024,
                backupCount=3,
                encoding="utf-8",
            )
            file_handler.setLevel(level)
            file_handler.setFormatter(formatter)
            logger.addHandler(file_handler)
        except OSError:
            logger.warning("Could not initialize file logging in %s", log_dir)

    return logger


def get_logger(name: str) -> logging.Logger:
    """Return a child logger under the idm_clone namespace."""
    return logging.getLogger(f"idm_clone.{name}")

