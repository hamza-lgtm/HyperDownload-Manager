"""Mobile authentication, device pairing, HS256 JWT tokens, refresh rotation, and WS tickets.

Implemented with pure Python standard library primitives (`hmac`, `hashlib`, `secrets`,
`base64`, `json`, `datetime`) so it requires zero external crypto dependencies.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from backend.database.db import Database

ACCESS_TOKEN_TTL_SECONDS = 900  # 15 minutes
REFRESH_TOKEN_TTL_DAYS = 30
PAIRING_CODE_TTL_SECONDS = 300  # 5 minutes
WS_TICKET_TTL_SECONDS = 30

# Unambiguous alphanumeric alphabet (excludes 0/O, 1/I/L)
_PAIRING_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"

ALL_MOBILE_SCOPES: tuple[str, ...] = (
    "downloads:read",
    "downloads:write",
    "queues:write",
    "schedules:write",
    "settings:read",
    "settings:write",
    "files:read",
    "browser:read",
    "browser:write",
    "sessions:manage",
)


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(value: str) -> bytes:
    padding = "=" * (-len(value) % 4)
    return base64.urlsafe_b64decode((value + padding).encode("ascii"))


def _sha256_hex(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _normalize_pairing_code(code: str) -> str:
    return "".join(ch for ch in (code or "").upper() if ch.isalnum())


class MobileAuthManager:
    """Manages mobile device pairing, short-lived JWT access tokens, rotating refresh tokens, and WS tickets."""

    def __init__(self, db: Database, data_dir: Path) -> None:
        self.db = db
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self._secret = self._load_or_create_secret()
        self._ws_tickets: dict[str, dict[str, Any]] = {}
        self._ticket_lock = threading.Lock()

    def _load_or_create_secret(self) -> bytes:
        secret_path = self.data_dir / ".jwt_secret"
        if secret_path.exists():
            try:
                raw = secret_path.read_text(encoding="utf-8").strip()
                if len(raw) >= 64:
                    return bytes.fromhex(raw)
            except (OSError, ValueError):
                pass
        new_secret = secrets.token_bytes(32)
        try:
            secret_path.write_text(new_secret.hex(), encoding="utf-8")
            if os.name != "nt":
                os.chmod(secret_path, 0o600)
        except OSError:
            pass
        return new_secret

    # -------------------- JWT Signing & Verification --------------------

    def sign_access_token(
        self,
        device_id: str,
        session_id: str,
        family_id: str,
        scopes: list[str],
        ttl_seconds: int = ACCESS_TOKEN_TTL_SECONDS,
    ) -> str:
        """Issue a compact HS256 JWT access token."""
        now = int(time.time())
        header = {"alg": "HS256", "typ": "JWT"}
        payload = {
            "sub": device_id,
            "sid": session_id,
            "fam": family_id,
            "scopes": list(scopes),
            "iat": now,
            "exp": now + int(ttl_seconds),
            "jti": secrets.token_hex(8),
        }
        header_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
        payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
        signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
        sig = hmac.new(self._secret, signing_input, hashlib.sha256).digest()
        return f"{header_b64}.{payload_b64}.{_b64url_encode(sig)}"

    def verify_access_token(self, token: str) -> dict[str, Any] | None:
        """Verify HS256 signature, algorithm, expiration, and active non-revoked session state."""
        if not token or not isinstance(token, str):
            return None
        parts = token.split(".")
        if len(parts) != 3:
            return None
        header_b64, payload_b64, sig_b64 = parts
        try:
            header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
            if not isinstance(header, dict) or header.get("alg") != "HS256":
                return None
            signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
            expected_sig = hmac.new(self._secret, signing_input, hashlib.sha256).digest()
            provided_sig = _b64url_decode(sig_b64)
            if not hmac.compare_digest(expected_sig, provided_sig):
                return None
            payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
            if not isinstance(payload, dict):
                return None
        except Exception:
            return None

        now = int(time.time())
        exp = payload.get("exp")
        if not isinstance(exp, (int, float)) or exp <= now:
            return None

        session_id = payload.get("sid")
        device_id = payload.get("sub")
        if not isinstance(session_id, str) or not isinstance(device_id, str):
            return None

        session = self.db.get_session(session_id)
        if not session or session.get("revoked_at") is not None:
            return None
        if session.get("device_id") != device_id:
            return None

        # Ensure DB session expiration hasn't elapsed
        try:
            sess_exp = datetime.fromisoformat(str(session["expires_at"]).replace("Z", "+00:00"))
            if sess_exp <= datetime.now(tz=timezone.utc):
                return None
        except Exception:
            return None

        return payload

    # -------------------- Pairing Codes --------------------

    def generate_pairing_code(self, scopes: list[str] | None = None) -> dict[str, Any]:
        """Generate a short-lived single-use 8-character pairing code (`XXXX-XXXX`)."""
        raw_chars = "".join(secrets.choice(_PAIRING_ALPHABET) for _ in range(8))
        formatted = f"{raw_chars[:4]}-{raw_chars[4:]}"
        code_hash = _sha256_hex(raw_chars)
        resolved_scopes = (
            [s for s in scopes if s in ALL_MOBILE_SCOPES]
            if scopes
            else list(ALL_MOBILE_SCOPES)
        )
        if not resolved_scopes:
            resolved_scopes = list(ALL_MOBILE_SCOPES)

        expires_at = (datetime.now(tz=timezone.utc) + timedelta(seconds=PAIRING_CODE_TTL_SECONDS)).isoformat()
        self.db.create_pairing_code(code_hash=code_hash, scopes=resolved_scopes, expires_at=expires_at)
        return {
            "code": formatted,
            "expires_in": PAIRING_CODE_TTL_SECONDS,
            "expires_at": expires_at,
            "scopes": resolved_scopes,
        }

    def pair_with_code(self, code: str, device_name: str, platform: str = "mobile") -> dict[str, Any]:
        """Exchange a valid single-use pairing code for a mobile device session and token pair."""
        normalized = _normalize_pairing_code(code)
        if len(normalized) < 6:
            raise ValueError("Invalid pairing code format.")

        code_hash = _sha256_hex(normalized)
        record = self.db.consume_pairing_code(code_hash)
        if not record:
            raise PermissionError("Pairing code is invalid, already used, or expired.")

        scopes = list(record.get("scopes") or ALL_MOBILE_SCOPES)
        return self._create_session_response(device_name=device_name, platform=platform, scopes=scopes)

    def login_with_api_token(
        self,
        provided_token: str,
        expected_token: str,
        device_name: str,
        platform: str = "mobile",
    ) -> dict[str, Any]:
        """Exchange the desktop admin API token for a revocable scoped mobile session."""
        if not expected_token or not provided_token:
            raise PermissionError("Invalid API token.")
        if not hmac.compare_digest(provided_token, expected_token):
            raise PermissionError("Invalid API token.")
        return self._create_session_response(
            device_name=device_name,
            platform=platform,
            scopes=list(ALL_MOBILE_SCOPES),
        )

    def _create_session_response(
        self,
        device_name: str,
        platform: str,
        scopes: list[str],
    ) -> dict[str, Any]:
        clean_name = (device_name or "Mobile Device").strip()[:80] or "Mobile Device"
        clean_platform = (platform or "mobile").strip()[:32] or "mobile"
        device_id = f"dev_{uuid.uuid4().hex[:12]}"
        session_id = f"sess_{uuid.uuid4().hex[:12]}"
        family_id = f"fam_{uuid.uuid4().hex[:12]}"
        refresh_token = secrets.token_urlsafe(48)
        refresh_hash = _sha256_hex(refresh_token)
        expires_at = (datetime.now(tz=timezone.utc) + timedelta(days=REFRESH_TOKEN_TTL_DAYS)).isoformat()

        device = self.db.create_mobile_device_and_session(
            device_id=device_id,
            device_name=clean_name,
            platform=clean_platform,
            scopes=scopes,
            session_id=session_id,
            family_id=family_id,
            refresh_token_hash=refresh_hash,
            expires_at=expires_at,
        )
        access_token = self.sign_access_token(
            device_id=device_id,
            session_id=session_id,
            family_id=family_id,
            scopes=scopes,
        )
        return {
            "access_token": access_token,
            "refresh_token": refresh_token,
            "expires_in": ACCESS_TOKEN_TTL_SECONDS,
            "session_id": session_id,
            "device": device,
        }

    # -------------------- Refresh Rotation & Reuse Detection --------------------

    def refresh_tokens(self, refresh_token: str) -> dict[str, Any]:
        """Rotate a refresh token atomically; revoke the entire session family on reuse."""
        if not refresh_token or not isinstance(refresh_token, str):
            raise PermissionError("Refresh token is required.")

        token_hash = _sha256_hex(refresh_token)

        # 1. Reuse detection: if this hash was already rotated, revoke the entire token family immediately!
        rotated = self.db.find_rotated_refresh_token(token_hash)
        if rotated:
            self.db.revoke_session_family(str(rotated["family_id"]))
            raise PermissionError("Session revoked due to refresh token reuse detection.")

        # 2. Look up active session by current refresh hash
        session = self.db.get_session_by_refresh_hash(token_hash)
        if not session or session.get("revoked_at") is not None:
            raise PermissionError("Invalid or revoked refresh token.")

        try:
            sess_exp = datetime.fromisoformat(str(session["expires_at"]).replace("Z", "+00:00"))
            if sess_exp <= datetime.now(tz=timezone.utc):
                self.db.revoke_session(str(session["id"]))
                raise PermissionError("Refresh token has expired.")
        except PermissionError:
            raise
        except Exception:
            raise PermissionError("Invalid session expiration.")

        new_refresh_token = secrets.token_urlsafe(48)
        new_refresh_hash = _sha256_hex(new_refresh_token)
        new_expires_at = (datetime.now(tz=timezone.utc) + timedelta(days=REFRESH_TOKEN_TTL_DAYS)).isoformat()

        ok = self.db.rotate_session_refresh_token(
            session_id=str(session["id"]),
            family_id=str(session["family_id"]),
            old_token_hash=token_hash,
            new_token_hash=new_refresh_hash,
            new_expires_at=new_expires_at,
        )
        if not ok:
            raise PermissionError("Refresh token rotation failed; session may be revoked.")

        scopes = list(session.get("scopes") or ALL_MOBILE_SCOPES)
        access_token = self.sign_access_token(
            device_id=str(session["device_id"]),
            session_id=str(session["id"]),
            family_id=str(session["family_id"]),
            scopes=scopes,
        )
        device = {
            "id": session["device_id"],
            "name": session["device_name"],
            "platform": session["platform"],
            "scopes": scopes,
            "created_at": session["device_created_at"],
            "last_seen_at": session["last_used_at"],
        }
        return {
            "access_token": access_token,
            "refresh_token": new_refresh_token,
            "expires_in": ACCESS_TOKEN_TTL_SECONDS,
            "session_id": session["id"],
            "device": device,
        }

    # -------------------- Single-Use WebSocket Tickets --------------------

    def issue_ws_ticket(self, session_id: str, device_id: str) -> dict[str, Any]:
        """Issue a 30-second single-use ticket for authenticating WebSocket handshakes."""
        ticket = secrets.token_urlsafe(32)
        now = time.monotonic()
        expires_mono = now + WS_TICKET_TTL_SECONDS
        with self._ticket_lock:
            # Prune expired tickets
            expired = [k for k, v in self._ws_tickets.items() if v["exp"] <= now]
            for k in expired:
                self._ws_tickets.pop(k, None)
            self._ws_tickets[ticket] = {
                "session_id": session_id,
                "device_id": device_id,
                "exp": expires_mono,
            }
        return {"ticket": ticket, "expires_in": WS_TICKET_TTL_SECONDS}

    def consume_ws_ticket(self, ticket: str) -> dict[str, Any] | None:
        """Atomically consume a WebSocket ticket and verify its session is still active."""
        if not ticket or not isinstance(ticket, str):
            return None
        with self._ticket_lock:
            entry = self._ws_tickets.pop(ticket, None)
        if not entry:
            return None
        if entry["exp"] <= time.monotonic():
            return None
        session_id = str(entry["session_id"])
        if session_id != "admin":
            session = self.db.get_session(session_id)
            if not session or session.get("revoked_at") is not None:
                return None
        return {"session_id": session_id, "device_id": str(entry["device_id"])}

    # -------------------- Session Listing & Revocation --------------------

    def list_sessions(self, current_session_id: str | None = None) -> list[dict[str, Any]]:
        sessions = self.db.list_active_mobile_sessions()
        for sess in sessions:
            sess["is_current"] = bool(current_session_id and sess["id"] == current_session_id)
        return sessions

    def revoke_session(self, session_id: str) -> bool:
        return self.db.revoke_session(session_id)

    def revoke_all_sessions(self) -> int:
        return self.db.revoke_all_mobile_sessions()
