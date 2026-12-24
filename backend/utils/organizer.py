"""Automatic file categorization and safe destination path resolution."""

from __future__ import annotations

import glob
import mimetypes
import re
import unicodedata
from pathlib import Path
from typing import Mapping

DEFAULT_CATEGORY_RULES: dict[str, list[str]] = {
    "Videos": [
        ".mp4", ".mkv", ".webm", ".avi", ".mov", ".flv", ".wmv",
        ".m4v", ".mpeg", ".mpg", ".ts", ".3gp", ".ogv",
    ],
    "Music": [
        ".mp3", ".flac", ".wav", ".aac", ".ogg", ".m4a", ".wma",
        ".opus", ".alac", ".aiff",
    ],
    "Documents": [
        ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
        ".txt", ".rtf", ".odt", ".ods", ".csv", ".md", ".epub",
    ],
    "Archives": [
        ".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz",
        ".tgz", ".tbz2", ".zst", ".cab",
    ],
    "Programs": [
        ".exe", ".msi", ".msix", ".appx", ".dmg", ".pkg", ".deb",
        ".rpm", ".appimage", ".apk", ".bat", ".sh", ".iso",
    ],
    "Images": [
        ".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".bmp",
        ".ico", ".tiff", ".tif", ".avif", ".heic",
    ],
}

MIME_PREFIX_MAP: dict[str, str] = {
    "video/": "Videos",
    "audio/": "Music",
    "image/": "Images",
    "text/": "Documents",
    "application/pdf": "Documents",
    "application/msword": "Documents",
    "application/vnd.ms-excel": "Documents",
    "application/vnd.openxmlformats": "Documents",
    "application/zip": "Archives",
    "application/x-rar": "Archives",
    "application/x-7z": "Archives",
    "application/gzip": "Archives",
    "application/x-tar": "Archives",
    "application/x-msdownload": "Programs",
    "application/x-msi": "Programs",
    "application/vnd.android.package-archive": "Programs",
}

INVALID_FILENAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f؟]')
VALID_EXT_RE = re.compile(r"^\.[A-Za-z0-9]{1,10}$")


def sanitize_filename(filename: str, fallback: str = "download.bin") -> str:
    """Strip unsafe path characters, NTFS ADS, Unicode tricks, and Windows reserved names."""
    normalized = unicodedata.normalize("NFKC", str(filename or ""))
    cleaned = normalized.strip().replace("\r", "").replace("\n", "").replace("\x00", "")
    cleaned = cleaned.replace("\\", "/")
    cleaned = Path(cleaned).name
    # Strip NTFS alternate data streams (e.g. "file.txt:stream" -> "file.txt")
    if ":" in cleaned:
        cleaned = cleaned.split(":", 1)[0]
    cleaned = cleaned.strip()
    if not cleaned:
        return fallback

    raw_path = Path(cleaned)
    raw_suffix = raw_path.suffix if VALID_EXT_RE.match(raw_path.suffix) else ""
    raw_stem = cleaned[: len(cleaned) - len(raw_suffix)] if raw_suffix else cleaned

    # Clean invalid characters and trailing dots/spaces on stem (Windows forbids trailing dots/spaces)
    clean_stem = INVALID_FILENAME_CHARS.sub("_", raw_stem)
    clean_stem = re.sub(r"\.{2,}", ".", clean_stem)
    clean_stem = re.sub(r"\s+", " ", clean_stem).strip(" ._")

    if not clean_stem:
        clean_stem = Path(fallback).stem or "download"

    # Truncate stem to 180 chars so the extension is never cut off
    clean_stem = clean_stem[:180].strip(" ._")

    reserved = {
        "CON", "PRN", "AUX", "NUL",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    }
    if clean_stem.upper() in reserved:
        clean_stem = f"_{clean_stem}"

    return f"{clean_stem}{raw_suffix}"


class FileOrganizer:
    """Categorizes downloaded files and resolves collision-free output paths."""

    def __init__(
        self,
        base_download_dir: Path,
        category_rules: Mapping[str, list[str]] | None = None,
        category_dirs: Mapping[str, str] | None = None,
        organize_by_category: bool = True,
    ) -> None:
        self.base_download_dir = Path(base_download_dir)
        self.organize_by_category = organize_by_category
        self.category_rules: dict[str, list[str]] = {
            k: [ext.lower() if ext.startswith(".") else f".{ext.lower()}" for ext in v]
            for k, v in (category_rules or DEFAULT_CATEGORY_RULES).items()
        }
        self.category_dirs: dict[str, str] = dict(category_dirs or {})

    def detect_category(self, filename: str, mime_type: str | None = None) -> str:
        """Classify a file into Videos, Music, Documents, Archives, Programs, Images, or Other."""
        ext = Path(filename).suffix.lower()
        if ext:
            for category, extensions in self.category_rules.items():
                if ext in extensions:
                    return category

        if mime_type:
            normalized_mime = mime_type.split(";")[0].strip().lower()
            for prefix, category in MIME_PREFIX_MAP.items():
                if normalized_mime.startswith(prefix):
                    return category

        guessed_mime, _ = mimetypes.guess_type(filename)
        if guessed_mime:
            for prefix, category in MIME_PREFIX_MAP.items():
                if guessed_mime.startswith(prefix):
                    return category

        return "Other"

    def get_category_directory(self, category: str) -> Path:
        """Return the directory path for a given category."""
        custom_dir = self.category_dirs.get(category)
        if custom_dir:
            return Path(custom_dir)
        if not self.organize_by_category:
            return self.base_download_dir
        return self.base_download_dir / category

    @staticmethod
    def _has_existing_or_partial(candidate: Path) -> bool:
        """Return True if candidate or any yt-dlp/HDM partial file for candidate exists."""
        if candidate.exists():
            return True
        if Path(f"{candidate}.part").exists() or Path(f"{candidate}.ytdl").exists():
            return True
        escaped_stem = glob.escape(candidate.stem)
        if any(candidate.parent.glob(f"{escaped_stem}.f*{candidate.suffix}*")):
            return True
        if any(candidate.parent.glob(f"{escaped_stem}{candidate.suffix}.*")):
            return True
        return False

    def resolve_destination_path(
        self,
        filename: str,
        category: str | None = None,
        mime_type: str | None = None,
        custom_dir: str | Path | None = None,
        avoid_collisions: bool = True,
    ) -> tuple[Path, str]:
        """Compute safe destination path and resolved category."""
        safe_name = sanitize_filename(filename)
        resolved_category = category or self.detect_category(safe_name, mime_type)
        target_dir = Path(custom_dir) if custom_dir else self.get_category_directory(resolved_category)
        target_dir.mkdir(parents=True, exist_ok=True)

        candidate = target_dir / safe_name
        if not avoid_collisions or not self._has_existing_or_partial(candidate):
            return candidate, resolved_category

        stem = candidate.stem
        suffix = candidate.suffix
        counter = 1
        while True:
            numbered = target_dir / f"{stem} ({counter}){suffix}"
            if not self._has_existing_or_partial(numbered):
                return numbered, resolved_category
            counter += 1
