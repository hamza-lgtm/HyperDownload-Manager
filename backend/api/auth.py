"""Authentication and CORS middleware for the local Python backend API."""

from __future__ import annotations

import hmac
from typing import Awaitable, Callable

from aiohttp import web

Handler = Callable[[web.Request], Awaitable[web.StreamResponse]]

PUBLIC_PATHS = {
    "/api/health",
    "/api/browser/intercept",
    "/api/browser/extract-media",
    "/api/browser/config",
}


def create_cors_and_auth_middleware(expected_token: str) -> Callable[[web.Request, Handler], Awaitable[web.StreamResponse]]:
    """Create aiohttp middleware enforcing token authentication and localhost CORS headers."""

    @web.middleware
    async def middleware(request: web.Request, handler: Handler) -> web.StreamResponse:
        if request.method == "OPTIONS":
            resp = web.Response(status=204)
            _attach_cors(resp)
            return resp

        if expected_token and request.path not in PUBLIC_PATHS:
            header_token = request.headers.get("X-Auth-Token", "")
            bearer = request.headers.get("Authorization", "")
            if bearer.lower().startswith("bearer "):
                header_token = bearer[7:].strip()
            query_token = request.query.get("token", "")
            provided = header_token or query_token

            if not provided or not hmac.compare_digest(provided, expected_token):
                err_resp = web.json_response(
                    {"ok": False, "error": "Unauthorized: invalid or missing API token."},
                    status=401,
                )
                _attach_cors(err_resp)
                return err_resp

        try:
            response = await handler(request)
        except web.HTTPException as http_exc:
            _attach_cors(http_exc)
            raise
        except ValueError as val_err:
            response = web.json_response({"ok": False, "error": str(val_err)}, status=400)
        except Exception as exc:
            response = web.json_response({"ok": False, "error": str(exc)}, status=500)

        _attach_cors(response)
        return response

    return middleware


def _attach_cors(response: web.StreamResponse) -> None:
    response.headers["Access-Control-Allow-Origin"] = "*"
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, PATCH, DELETE, OPTIONS"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, X-Auth-Token, Authorization"

