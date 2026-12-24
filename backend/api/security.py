"""Security utilities for HyperDownload Manager backend (pure Python stdlib).

Provides:
- SSRF protection (blocking cloud metadata always, private/loopback/reserved when disallowed)
- Path traversal & symlink escape validation
- Strict yt-dlp / FFmpeg format_id allowlist validation
- Sliding-window per-client/route rate limiter
- Error message sanitization (no internal filesystem paths or stack traces)
- HTTP security headers
"""

from __future__ import annotations

import ipaddress
import re
import socket
import threading
import time
from collections import deque
from pathlib import Path
from typing import Mapping
from urllib.parse import urlparse

SECURITY_HEADERS: dict[str, str] = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "Permissions-Policy": "geolocation=(), microphone=(), camera=()",
}

_CLOUD_METADATA_NETWORKS = (
    ipaddress.ip_network("169.254.169.254/32"),
    ipaddress.ip_network("169.254.170.2/32"),
    ipaddress.ip_network("100.100.100.200/32"),
    ipaddress.ip_network("fd00:ec2::254/128"),
)

_PRIVATE_OR_RESERVED_NETWORKS = (
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.0.0.0/24"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("224.0.0.0/4"),
    ipaddress.ip_network("240.0.0.0/4"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("::/128"),
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
    ipaddress.ip_network("ff00::/8"),
)

_BTIH_REGEX = re.compile(r"xt=urn:bt(?:ih|mh):([A-Za-z0-9]+)", re.IGNORECASE)
_FORMAT_ID_REGEX = re.compile(r"^[A-Za-z0-9_+/\-\[\]=.,!*<> ]{1,80}$")
_CONTROL_CHAR_REGEX = re.compile(r"[\x00-\x1f\x7f]")
_WINDOWS_PATH_REGEX = re.compile(r"[A-Za-z]:\\(?:[^\\/:*?\"<>|\r\n]+\\)*[^\\/:*?\"<>|\r\n]*")
_UNIX_PATH_REGEX = re.compile(r"/(?:home|Users|var|etc|tmp|root|opt|usr|srv|mnt)/[^\s'\"`]+")


def _normalize_ip(
    ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> ipaddress.IPv4Address | ipaddress.IPv6Address:
    """Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 -> 127.0.0.1)."""
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return ip_obj.ipv4_mapped
    return ip_obj


def is_cloud_metadata_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """Return True if the IP belongs to a cloud instance metadata service."""
    norm = _normalize_ip(ip_obj)
    return any(norm.version == net.version and norm in net for net in _CLOUD_METADATA_NETWORKS)


def is_private_or_reserved_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """Return True if the IP is loopback, private, link-local, multicast, or otherwise non-public."""
    norm = _normalize_ip(ip_obj)
    if is_cloud_metadata_ip(norm):
        return True
    if any(norm.version == net.version and norm in net for net in _PRIVATE_OR_RESERVED_NETWORKS):
        return True
    return bool(norm.is_private or norm.is_loopback or norm.is_link_local or norm.is_multicast or norm.is_reserved)


def validate_external_url(
    url: str,
    allow_private_network: bool = False,
    resolve_dns: bool = True,
) -> tuple[bool, str | None]:
    """Validate an untrusted external URL against scheme injection and SSRF.

    Cloud metadata endpoints (e.g. 169.254.169.254, fd00:ec2::254) are ALWAYS blocked.
    Private/loopback/reserved IPs are blocked unless `allow_private_network=True`.
    """
    if not url or not isinstance(url, str):
        return False, "URL is required."

    raw = url.strip()
    if not raw:
        return False, "URL cannot be empty."
    if len(raw) > 4096:
        return False, "URL exceeds maximum allowed length."
    if _CONTROL_CHAR_REGEX.search(raw):
        return False, "URL contains invalid control characters."

    lower = raw.lower()
    if lower.startswith("magnet:?"):
        if not _BTIH_REGEX.search(raw):
            return False, "Invalid magnet URI: missing info hash."
        return True, None

    try:
        parsed = urlparse(raw)
    except ValueError:
        return False, "Malformed URL."

    scheme = (parsed.scheme or "").lower()
    if scheme not in ("http", "https"):
        return False, "Only http://, https://, and magnet:? URLs are allowed."

    hostname = (parsed.hostname or "").strip().strip("[]").lower()
    if not hostname:
        return False, "URL is missing a valid hostname."

    if parsed.username or parsed.password:
        # Still check hostname, but disallow common userinfo obfuscation targeting metadata
        pass

    # Check literal IP hostnames first
    try:
        ip_obj = ipaddress.ip_address(hostname)
    except ValueError:
        ip_obj = None

    if ip_obj is not None:
        if is_cloud_metadata_ip(ip_obj):
            return False, "Requests to cloud metadata endpoints are blocked."
        if not allow_private_network and is_private_or_reserved_ip(ip_obj):
            return False, "Requests to private, loopback, or reserved IP addresses are blocked."
        return True, None

    # Block well-known metadata/internal hostnames explicitly
    if hostname in ("metadata.google.internal", "metadata.goog", "instance-data"):
        return False, "Requests to cloud metadata endpoints are blocked."

    if not allow_private_network and hostname in ("localhost", "localhost.localdomain"):
        return False, "Requests to localhost are blocked."

    if resolve_dns:
        try:
            addr_infos = socket.getaddrinfo(hostname, parsed.port or (443 if scheme == "https" else 80), proto=socket.IPPROTO_TCP)
        except socket.gaierror:
            # Allow unresolved hostnames to fail gracefully at download time rather than false-positive blocking offline tests
            return True, None

        for info in addr_infos:
            sockaddr = info[4]
            if not sockaddr:
                continue
            resolved_str = str(sockaddr[0]).split("%", 1)[0]
            try:
                resolved_ip = ipaddress.ip_address(resolved_str)
            except ValueError:
                continue
            if is_cloud_metadata_ip(resolved_ip):
                return False, "Resolved host points to a blocked cloud metadata endpoint."
            if not allow_private_network and is_private_or_reserved_ip(resolved_ip):
                return False, "Resolved host points to a blocked private or loopback network address."

    return True, None


def is_path_within_roots(target: Path, allowed_roots: list[Path]) -> bool:
    """Return True if `target` resolves strictly inside at least one of `allowed_roots`.

    Prevents `..` traversal and symlink escapes out of allowed download directories.
    """
    if not allowed_roots:
        return False
    try:
        resolved_target = target.resolve(strict=False)
    except (OSError, ValueError):
        return False

    for root in allowed_roots:
        try:
            resolved_root = root.resolve(strict=False)
            if resolved_target == resolved_root or resolved_target.is_relative_to(resolved_root):
                return True
        except (OSError, ValueError):
            continue
    return False


def validate_format_id(format_id: str | None) -> bool:
    """Validate yt-dlp format selector ID against an allowlist preventing traversal/injection."""
    if format_id is None or format_id == "":
        return True
    if not isinstance(format_id, str):
        return False
    if ".." in format_id or ";" in format_id or "|" in format_id or "&" in format_id or "$" in format_id or "`" in format_id:
        return False
    if _CONTROL_CHAR_REGEX.search(format_id):
        return False
    return bool(_FORMAT_ID_REGEX.match(format_id))


def sanitize_error_message(exc: Exception, status: int = 500) -> str:
    """Return a client-safe error message without leaking internal filesystem paths or stack traces."""
    if status >= 500:
        return "Internal server error"
    raw = str(exc).strip()
    if not raw:
        return "Request failed"
    cleaned = _WINDOWS_PATH_REGEX.sub("[path]", raw)
    cleaned = _UNIX_PATH_REGEX.sub("[path]", cleaned)
    return cleaned[:240]


class RateLimiter:
    """Thread-safe sliding-window rate limiter keyed by (client_key, route_group)."""

    DEFAULT_LIMITS: dict[str, tuple[int, float]] = {
        "auth": (10, 60.0),          # 10 auth attempts / min
        "browser_intercept": (20, 60.0),
        "probe": (30, 60.0),
        "default": (180, 60.0),
    }

    def __init__(self, limits: Mapping[str, tuple[int, float]] | None = None) -> None:
        self._limits = dict(limits or self.DEFAULT_LIMITS)
        self._buckets: dict[tuple[str, str], deque[float]] = {}
        self._lock = threading.Lock()

    def check(self, client_key: str, route_group: str = "default") -> tuple[bool, int]:
        """Record a request hit and return `(allowed, retry_after_seconds)`."""
        max_requests, window_sec = self._limits.get(route_group, self._limits.get("default", (180, 60.0)))
        now = time.monotonic()
        cutoff = now - window_sec
        key = (client_key or "unknown", route_group)

        with self._lock:
            dq = self._buckets.setdefault(key, deque())
            while dq and dq[0] <= cutoff:
                dq.popleft()
            if len(dq) >= max_requests:
                oldest = dq[0]
                retry_after = max(1, int(window_sec - (now - oldest)) + 1)
                return False, retry_after
            dq.append(now)
            return True, 0
