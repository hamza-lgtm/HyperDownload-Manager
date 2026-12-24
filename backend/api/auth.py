"""Authentication, RBAC scope enforcement, rate limiting, security headers, and CORS middleware."""

from __future__ import annotations

import hmac
from typing import Awaitable, Callable

from aiohttp import web

from backend.api.mobile_auth import ALL_MOBILE_SCOPES, MobileAuthManager
from backend.api.security import SECURITY_HEADERS, RateLimiter, sanitize_error_message

Handler = Callable[[web.Request], Awaitable[web.StreamResponse]]

PUBLIC_PATHS = {
    "/api/health",
    "/api/auth/pair",
    "/api/auth/login",
    "/api/auth/refresh",
    "/api/browser/intercept",
    "/api/browser/extract-media",
    "/api/browser/config",
}

_AUTH_RATE_PATHS = {
    "/api/auth/pair",
    "/api/auth/login",
    "/api/auth/refresh",
}

_PROBE_RATE_PATHS = {
    "/api/downloads/probe",
    "/api/downloads/extract-media",
    "/api/browser/extract-media",
}

_DEFAULT_ALLOWED_ORIGINS = (
    "http://localhost",
    "https://localhost",
    "http://127.0.0.1",
    "https://127.0.0.1",
    "capacitor://localhost",
    "exp://",
)


def _required_scope(method: str, path: str) -> str | None:
    """Return the RBAC scope required for a mobile JWT request, or None if authenticated-only."""
    m = method.upper()
    if path in ("/api/auth/me", "/api/auth/logout", "/api/auth/ws-ticket"):
        return None
    if path in ("/api/auth/pairing-code", "/api/auth/logout-all") or path.startswith("/api/auth/sessions"):
        return "sessions:manage"
    if path == "/api/stats":
        return "downloads:read"
    if path.startswith("/api/downloads"):
        if path.endswith("/file") and m == "GET":
            return "files:read"
        if m == "GET":
            return "downloads:read"
        return "downloads:write"
    if path.startswith("/api/queues"):
        return "downloads:read" if m == "GET" else "queues:write"
    if path.startswith("/api/schedules"):
        return "downloads:read" if m == "GET" else "schedules:write"
    if path.startswith("/api/settings"):
        return "settings:read" if m == "GET" else "settings:write"
    if path.startswith("/api/browser"):
        return "browser:read" if m == "GET" else "browser:write"
    return None


def _rate_limit_group(path: str) -> str:
    if path in _AUTH_RATE_PATHS:
        return "auth"
    if path == "/api/browser/intercept":
        return "browser_intercept"
    if path in _PROBE_RATE_PATHS:
        return "probe"
    return "default"


def _is_origin_allowed(origin: str, configured_origins: list[str] | None) -> bool:
    if not origin:
        return False
    lower = origin.lower()
    if configured_origins:
        return any(origin == allowed or lower.startswith(allowed.lower()) for allowed in configured_origins)
    return any(lower.startswith(prefix) for prefix in _DEFAULT_ALLOWED_ORIGINS)


def create_cors_and_auth_middleware(
    expected_token: str,
    auth_manager: MobileAuthManager | None = None,
    rate_limiter: RateLimiter | None = None,
    cors_origins: list[str] | None = None,
) -> Callable[[web.Request, Handler], Awaitable[web.StreamResponse]]:
    """Create aiohttp middleware enforcing auth (mobile JWT + desktop token), RBAC, rate limits, and security headers."""

    limiter = rate_limiter or RateLimiter()

    @web.middleware
    async def middleware(request: web.Request, handler: Handler) -> web.StreamResponse:
        origin = request.headers.get("Origin", "")

        if request.method == "OPTIONS":
            resp = web.Response(status=204)
            _attach_security_and_cors(resp, origin, cors_origins)
            return resp

        client_key = request.remote or "unknown"
        if request.path != "/api/health" and request.path != "/ws":
            group = _rate_limit_group(request.path)
            allowed, retry_after = limiter.check(client_key, group)
            if not allowed:
                err_resp = web.json_response(
                    {"ok": False, "error": "Too many requests. Please slow down."},
                    status=429,
                    headers={"Retry-After": str(retry_after)},
                )
                _attach_security_and_cors(err_resp, origin, cors_origins)
                return err_resp

        # Authenticate WebSocket upgrade using single-use ticket (mobile) or desktop token
        if request.path == "/ws":
            ticket = request.query.get("ticket", "")
            if ticket and auth_manager is not None:
                ticket_info = auth_manager.consume_ws_ticket(ticket)
                if not ticket_info:
                    err_resp = web.json_response(
                        {"ok": False, "error": "Unauthorized: invalid or expired WebSocket ticket."},
                        status=401,
                    )
                    _attach_security_and_cors(err_resp, origin, cors_origins)
                    return err_resp
                request["auth_context"] = {
                    "mode": "mobile",
                    "device_id": ticket_info["device_id"],
                    "session_id": ticket_info["session_id"],
                    "scopes": list(ALL_MOBILE_SCOPES),
                }
            elif expected_token:
                provided = request.headers.get("X-Auth-Token", "") or request.query.get("token", "")
                bearer = request.headers.get("Authorization", "")
                if bearer.lower().startswith("bearer "):
                    provided = bearer[7:].strip()
                if not provided or not hmac.compare_digest(provided, expected_token):
                    err_resp = web.json_response(
                        {"ok": False, "error": "Unauthorized: missing WebSocket ticket or API token."},
                        status=401,
                    )
                    _attach_security_and_cors(err_resp, origin, cors_origins)
                    return err_resp
                request["auth_context"] = {
                    "mode": "admin",
                    "device_id": None,
                    "session_id": "admin",
                    "scopes": list(ALL_MOBILE_SCOPES),
                }
        elif request.path not in PUBLIC_PATHS:
            auth_context = _authenticate_http_request(request, expected_token, auth_manager)
            if auth_context is None:
                err_resp = web.json_response(
                    {"ok": False, "error": "Unauthorized: invalid or missing credentials."},
                    status=401,
                )
                _attach_security_and_cors(err_resp, origin, cors_origins)
                return err_resp

            if auth_context["mode"] == "mobile":
                needed = _required_scope(request.method, request.path)
                if needed and needed not in auth_context["scopes"]:
                    err_resp = web.json_response(
                        {"ok": False, "error": f"Forbidden: missing required scope '{needed}'."},
                        status=403,
                    )
                    _attach_security_and_cors(err_resp, origin, cors_origins)
                    return err_resp

            request["auth_context"] = auth_context

        try:
            response = await handler(request)
        except web.HTTPException as http_exc:
            _attach_security_and_cors(http_exc, origin, cors_origins)
            raise
        except PermissionError as perm_err:
            response = web.json_response(
                {"ok": False, "error": sanitize_error_message(perm_err, status=401)},
                status=401,
            )
        except ValueError as val_err:
            response = web.json_response(
                {"ok": False, "error": sanitize_error_message(val_err, status=400)},
                status=400,
            )
        except Exception as exc:
            response = web.json_response(
                {"ok": False, "error": sanitize_error_message(exc, status=500)},
                status=500,
            )

        _attach_security_and_cors(response, origin, cors_origins)
        return response

    return middleware


def _authenticate_http_request(
    request: web.Request,
    expected_token: str,
    auth_manager: MobileAuthManager | None,
) -> dict | None:
    """Authenticate request via mobile Bearer JWT or desktop static token."""
    bearer = request.headers.get("Authorization", "")
    bearer_token = bearer[7:].strip() if bearer.lower().startswith("bearer ") else ""
    header_token = request.headers.get("X-Auth-Token", "")
    query_token = request.query.get("token", "")

    # 1. Try mobile JWT first when bearer token looks like a JWT (three dot-separated parts)
    if bearer_token and bearer_token.count(".") == 2 and auth_manager is not None:
        claims = auth_manager.verify_access_token(bearer_token)
        if claims is None:
            return None
        return {
            "mode": "mobile",
            "device_id": str(claims["sub"]),
            "session_id": str(claims["sid"]),
            "scopes": list(claims.get("scopes") or []),
        }

    # 2. Fallback to desktop static token
    if expected_token:
        provided = header_token or bearer_token or query_token
        if provided and hmac.compare_digest(provided, expected_token):
            return {
                "mode": "admin",
                "device_id": None,
                "session_id": "admin",
                "scopes": list(ALL_MOBILE_SCOPES),
            }
        return None

    # 3. Unauthenticated localhost mode (when no expected_token was configured, e.g. dev/stdio IPC)
    return {
        "mode": "admin",
        "device_id": None,
        "session_id": "admin",
        "scopes": list(ALL_MOBILE_SCOPES),
    }


def _attach_security_and_cors(
    response: web.StreamResponse,
    origin: str,
    cors_origins: list[str] | None,
) -> None:
    for header_name, header_val in SECURITY_HEADERS.items():
        if header_name not in response.headers:
            response.headers[header_name] = header_val

    if origin and _is_origin_allowed(origin, cors_origins):
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Vary"] = "Origin"
    elif not origin:
        # Native mobile apps and non-browser clients send no Origin header
        pass

    response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, X-Auth-Token, Authorization"
    response.headers["Access-Control-Expose-Headers"] = "Content-Length, Content-Range, Content-Disposition, X-Checksum-SHA256, Retry-After"
