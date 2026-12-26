"""
WebSocket Bridge Microservice

Subscribes to Redis pub/sub channels and broadcasts messages to connected WebSocket clients.
- orders:table:{table_id} (for customers)
- orders:tenant:{tenant_id} (for restaurant owners - orders)
- reservations:tenant:{tenant_id} (for restaurant owners - reservations)

JWT verification uses the same SECRET_KEY as pos-back (must match /api/ws-token signing).
Mismatch or a CHANGE_THIS… placeholder on the bridge causes close code 1008
("Invalid authentication token") while HTTP auth still works (#532).
"""
import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
from contextlib import asynccontextmanager
from typing import Mapping, Optional
from urllib.parse import parse_qsl, unquote, urlencode

import httpx
import redis.asyncio as redis
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send
from jose import JWTError, jwt

from secret_key import (
    assert_secret_key_allowed,
    is_placeholder_secret,
    resolve_secret_key,
)

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

_SENSITIVE_QUERY_KEYS = frozenset({"token", "access_token", "refresh_token", "auth", "secret", "api_key", "password"})
_SENSITIVE_HEADER_KEYS = frozenset({"authorization", "cookie", "set-cookie", "x-api-key", "x-ws-bridge-auth"})
_ACCESS_LOG_TOKEN_RE = re.compile(r"([?&](?:token|access_token|refresh_token|auth|secret|api_key|password)=)[^\s&#\"']+", re.IGNORECASE)


def redact_query_string(query_string: str) -> str:
    """Mask sensitive query parameters (such as JWT ?token=...) before logging."""
    if not query_string:
        return ""
    pairs = parse_qsl(query_string, keep_blank_values=True)
    if not pairs:
        return _ACCESS_LOG_TOKEN_RE.sub(r"\1[REDACTED]", query_string)
    redacted = [
        (k, "[REDACTED]" if k.strip().lower() in _SENSITIVE_QUERY_KEYS else v)
        for k, v in pairs
    ]
    return urlencode(redacted)


def redact_mapping(mapping: Mapping[str, str], sensitive_keys: frozenset[str]) -> dict[str, str]:
    """Return a copy of mapping with sensitive values masked."""
    return {
        k: ("[REDACTED]" if str(k).strip().lower() in sensitive_keys else v)
        for k, v in mapping.items()
    }


class _RedactAccessLogFilter(logging.Filter):
    """Strip sensitive query params from uvicorn access & websocket log lines."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str) and "?" in record.msg:
            record.msg = _ACCESS_LOG_TOKEN_RE.sub(r"\1[REDACTED]", record.msg)
        if record.args:
            if isinstance(record.args, tuple):
                record.args = tuple(
                    _ACCESS_LOG_TOKEN_RE.sub(r"\1[REDACTED]", a) if isinstance(a, str) else a
                    for a in record.args
                )
            elif isinstance(record.args, dict):
                record.args = {
                    k: (_ACCESS_LOG_TOKEN_RE.sub(r"\1[REDACTED]", v) if isinstance(v, str) else v)
                    for k, v in record.args.items()
                }
        return True


_REDACT_LOG_FILTER = _RedactAccessLogFilter()


def _install_log_redaction_filters() -> None:
    """Attach token-redaction filter to uvicorn/root loggers and their handlers."""
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access", ""):
        target_logger = logging.getLogger(name)
        if _REDACT_LOG_FILTER not in target_logger.filters:
            target_logger.addFilter(_REDACT_LOG_FILTER)
        for handler in target_logger.handlers:
            if _REDACT_LOG_FILTER not in handler.filters:
                handler.addFilter(_REDACT_LOG_FILTER)


_install_log_redaction_filters()


# Store connected clients
# Key: "table:{table_id}" or "tenant:{tenant_id}"
table_connections: dict[int, set[WebSocket]] = {}  # table_id -> set of WebSockets
tenant_connections: dict[int, set[WebSocket]] = {}  # tenant_id -> set of WebSockets

# Configuration (resolved once at import; PRODUCTION placeholder fails fast)
SECRET_KEY = resolve_secret_key()
assert_secret_key_allowed(SECRET_KEY)
ALGORITHM = os.getenv("ALGORITHM", "HS256")
API_URL = os.getenv("API_URL", "http://localhost:8020")
SECRET_KEY_IS_PLACEHOLDER = is_placeholder_secret(SECRET_KEY)

if SECRET_KEY_IS_PLACEHOLDER:
    logger.warning(
        "ws-bridge SECRET_KEY still uses CHANGE_THIS… placeholder. "
        "Local/dev OK; production compose sets PRODUCTION=true and refuses boot. "
        "Must match pos-back exactly or staff WebSockets close with 1008."
    )
else:
    logger.info("ws-bridge SECRET_KEY loaded (non-placeholder); JWT verify ready")


async def validate_table_token(table_token: str) -> Optional[dict]:
    """Validate table token by calling backend API."""
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            response = await client.get(f"{API_URL}/internal/validate-table/{table_token}")
            if response.status_code == 200:
                return response.json()
            return None
    except Exception as e:
        logger.error(f"Error validating table token {table_token}: {e}", exc_info=True)
        return None


ALLOWED_TENANT_WS_ROLES = frozenset(
    {
        "owner",
        "admin",
        "kitchen",
        "bartender",
        "waiter",
        "receptionist",
        "accountant",
    }
)


def _bridge_internal_signature() -> str:
    return hmac.new(
        SECRET_KEY.encode("utf-8"),
        b"ws-bridge-internal-validate",
        hashlib.sha256,
    ).hexdigest()


def validate_jwt_token(token: str) -> Optional[dict]:
    """Validate JWT token signature, extract tenant_id, and check embedded role if present."""
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        tenant_id = payload.get("tenant_id")
        if tenant_id is None:
            return None
        role = payload.get("role")
        if role is not None and role not in ALLOWED_TENANT_WS_ROLES:
            return None
        return {
            "tenant_id": tenant_id,
            "email": payload.get("sub"),
            "role": role,
            "token_version": payload.get("token_version", 0),
        }
    except JWTError:
        return None


async def validate_tenant_ws_with_backend(
    tenant_id: int, token: str
) -> tuple[bool, int, str]:
    """Verify live user token_version and role with pos-back."""
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            response = await client.post(
                f"{API_URL}/internal/validate-ws-token",
                params={"tenant_id": tenant_id},
                headers={
                    "Authorization": f"Bearer {token}",
                    "X-WS-Bridge-Auth": _bridge_internal_signature(),
                },
            )
            if response.status_code == 200:
                data = response.json()
                if data.get("valid") and data.get("tenant_id") == tenant_id:
                    return True, 0, "ok"
                return False, 1008, "Authentication token rejected"
            if response.status_code in (401, 403, 404):
                return False, 1008, "Authentication token revoked or unauthorized role"
            logger.warning(
                f"Unexpected status {response.status_code} from /internal/validate-ws-token"
            )
            return False, 1013, "Authorization service unavailable"
    except Exception as e:
        logger.error(f"Error validating tenant WS token with backend: {e}")
        return False, 1013, "Authorization service temporarily unavailable"


async def redis_listener():
    """Subscribe to Redis and broadcast to WebSocket clients."""
    redis_url = os.getenv("REDIS_URL", "redis://localhost:6379")
    
    while True:
        try:
            r = redis.from_url(redis_url)
            pubsub = r.pubsub()
            
            # Subscribe to orders and reservations channels
            await pubsub.psubscribe("orders:table:*", "orders:tenant:*", "reservations:tenant:*")

            async for message in pubsub.listen():
                if message["type"] == "pmessage":
                    channel = message["channel"].decode()
                    data = message["data"].decode()

                    # Parse channel: orders:table:{id}, orders:tenant:{id}, or reservations:tenant:{id}
                    parts = channel.split(":")
                    if len(parts) == 3:
                        channel_type = parts[1]  # "table" or "tenant"
                        entity_id = int(parts[2])
                        # orders:tenant:* and reservations:tenant:* both use tenant_connections

                        dead_connections = set()
                        
                        if channel_type == "table":
                            # Broadcast to all clients connected to this table
                            if entity_id in table_connections:
                                for ws in table_connections[entity_id]:
                                    try:
                                        await ws.send_text(data)
                                    except Exception:
                                        dead_connections.add(ws)
                                table_connections[entity_id] -= dead_connections
                        
                        elif channel_type == "tenant":
                            # Broadcast to all clients connected to this tenant
                            if entity_id in tenant_connections:
                                for ws in tenant_connections[entity_id]:
                                    try:
                                        await ws.send_text(data)
                                    except Exception:
                                        dead_connections.add(ws)
                                tenant_connections[entity_id] -= dead_connections
                        
        except Exception as e:
            logger.error(f"Redis connection error: {e}", exc_info=True)
            await asyncio.sleep(5)  # Retry after 5 seconds


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Ensure uvicorn loggers configured prior to/during Server startup redact query tokens.
    _install_log_redaction_filters()
    # Start Redis listener on startup
    task = asyncio.create_task(redis_listener())
    yield
    task.cancel()


app_base = FastAPI(title="WS Bridge", lifespan=lifespan)


class ASGIRequestLoggingMiddleware:
    """
    ASGI middleware to log all requests including malformed ones.
    
    Note: "Invalid HTTP request received" warnings from uvicorn occur when
    uvicorn itself cannot parse the HTTP request (before it reaches this middleware).
    This middleware logs all requests that successfully reach the ASGI layer.
    """
    def __init__(self, app: ASGIApp):
        self.app = app
    
    async def __call__(self, scope: Scope, receive: Receive, send: Send):
        # Log all incoming requests at ASGI level (catches malformed requests too)
        try:
            if scope["type"] == "http":
                client_host = scope.get("client", ("unknown", 0))[0] if scope.get("client") else "unknown"
                method = scope.get("method", "UNKNOWN")
                path = scope.get("path", "UNKNOWN")
                query_string = scope.get("query_string", b"").decode("utf-8", errors="replace")
                headers = {k.decode("utf-8", errors="replace"): v.decode("utf-8", errors="replace") 
                          for k, v in scope.get("headers", [])}
                
                safe_query = redact_query_string(query_string)
                # Filter sensitive headers
                safe_headers = redact_mapping(headers, _SENSITIVE_HEADER_KEYS)

                logger.info(
                    f"HTTP Request: {method} {path} "
                    f"from {client_host} "
                    f"(query: {safe_query or 'none'}, "
                    f"headers: {json.dumps(safe_headers, indent=2)})"
                )
            elif scope["type"] == "websocket":
                client_host = scope.get("client", ("unknown", 0))[0] if scope.get("client") else "unknown"
                path = scope.get("path", "UNKNOWN")
                query_string = scope.get("query_string", b"").decode("utf-8", errors="replace")
                safe_query = redact_query_string(query_string)
                headers = {k.decode("utf-8", errors="replace"): v.decode("utf-8", errors="replace")
                          for k, v in scope.get("headers", [])}

                logger.info(
                    f"WebSocket Request: {path} "
                    f"from {client_host} "
                    f"(query: {safe_query or 'none'}, "
                    f"Upgrade: {headers.get('upgrade', 'N/A')}, "
                    f"Connection: {headers.get('connection', 'N/A')}, "
                    f"Sec-WebSocket-Key: {headers.get('sec-websocket-key', 'N/A')[:20] if headers.get('sec-websocket-key') else 'N/A'}..., "
                    f"Sec-WebSocket-Version: {headers.get('sec-websocket-version', 'N/A')})"
                )
            elif scope["type"] == "lifespan":
                # Lifespan events are normal (startup/shutdown), don't log as warning
                pass
            else:
                logger.warning(f"Unknown scope type: {scope.get('type', 'UNKNOWN')} from {scope.get('client', ('unknown', 0))[0] if scope.get('client') else 'unknown'}")
        except Exception as e:
            logger.error(f"Error logging request details: {e}", exc_info=True)
        
        try:
            await self.app(scope, receive, send)
        except Exception as e:
            logger.error(
                f"Error processing {scope.get('type', 'UNKNOWN')} request "
                f"{scope.get('method', '')} {scope.get('path', 'UNKNOWN')}: {e}",
                exc_info=True
            )
            raise


class RequestLoggingMiddleware(BaseHTTPMiddleware):
    """HTTP middleware to log all incoming requests for debugging."""
    async def dispatch(self, request: Request, call_next):
        # Log request details
        client_host = request.client.host if request.client else "unknown"
        safe_query = redact_mapping(dict(request.query_params), _SENSITIVE_QUERY_KEYS)
        safe_headers = redact_mapping(dict(request.headers), _SENSITIVE_HEADER_KEYS)
        logger.debug(
            f"Request: {request.method} {request.url.path} "
            f"from {client_host} "
            f"(query: {safe_query}, "
            f"headers: {safe_headers})"
        )
        
        try:
            response = await call_next(request)
            return response
        except Exception as e:
            logger.error(f"Error processing request {request.method} {request.url.path}: {e}", exc_info=True)
            raise


# Configure CORS
cors_origins_str = os.getenv("CORS_ORIGINS", "*")
allow_origins = ["*"] if cors_origins_str == "*" else [origin.strip() for origin in cors_origins_str.split(",") if origin.strip()]

# Add HTTP middleware to base app
app_base.add_middleware(RequestLoggingMiddleware)
app_base.add_middleware(
    CORSMiddleware,
    allow_origins=allow_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Wrap with ASGI middleware to catch all requests including malformed ones
# This must be the outermost wrapper to catch everything
app = ASGIRequestLoggingMiddleware(app_base)


@app_base.exception_handler(404)
async def not_found_handler(request: Request, exc):
    """Log 404 errors with full request details (sensitive query params redacted)."""
    client_host = request.client.host if request.client else "unknown"
    safe_query = redact_mapping(dict(request.query_params), _SENSITIVE_QUERY_KEYS)
    logger.warning(
        f"404 Not Found: {request.method} {request.url.path} "
        f"from {client_host} "
        f"(query: {safe_query}, "
        f"headers: Upgrade={request.headers.get('upgrade', 'N/A')}, "
        f"Connection={request.headers.get('connection', 'N/A')}, "
        f"Sec-WebSocket-Key={request.headers.get('sec-websocket-key', 'N/A')})"
    )
    return JSONResponse(
        status_code=404,
        content={"detail": f"Not found: {request.url.path}"}
    )


@app_base.exception_handler(405)
async def method_not_allowed_handler(request: Request, exc):
    """Log 405 errors with full request details (sensitive headers/query redacted)."""
    client_host = request.client.host if request.client else "unknown"
    safe_query = redact_mapping(dict(request.query_params), _SENSITIVE_QUERY_KEYS)
    safe_headers = redact_mapping(dict(request.headers), _SENSITIVE_HEADER_KEYS)
    logger.warning(
        f"405 Method Not Allowed: {request.method} {request.url.path} "
        f"from {client_host} "
        f"(query: {safe_query}, "
        f"headers: {safe_headers})"
    )
    return JSONResponse(
        status_code=405,
        content={"detail": f"Method {request.method} not allowed for {request.url.path}"}
    )


@app_base.get("/health")
def health():
    """Health plus SECRET_KEY readiness.

    Always HTTP 200 so HAProxy Layer7 checks stay up. Placeholder secrets set
    status=degraded and config.secret_key_is_placeholder=true for operators (#532).
    Production refuses placeholder at startup instead.
    """
    table_count = sum(len(c) for c in table_connections.values())
    tenant_count = sum(len(c) for c in tenant_connections.values())
    placeholder = SECRET_KEY_IS_PLACEHOLDER
    return {
        "status": "degraded" if placeholder else "ok",
        "table_connections": table_count,
        "tenant_connections": tenant_count,
        "total_connections": table_count + tenant_count,
        "config": {
            "api_url_configured": bool(API_URL),
            # True only when SECRET_KEY is set and is not a CHANGE_THIS… placeholder.
            "secret_key_configured": bool(SECRET_KEY) and not placeholder,
            "secret_key_is_placeholder": placeholder,
            "algorithm": ALGORITHM,
        },
    }


@app_base.api_route("/{path:path}", methods=["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS", "HEAD"])
async def catch_all(request: Request, path: str):
    """Catch-all route to log unmatched requests."""
    client_host = request.client.host if request.client else "unknown"
    headers_dict = dict(request.headers)
    
    safe_query = redact_mapping(dict(request.query_params), _SENSITIVE_QUERY_KEYS)
    safe_headers = redact_mapping(dict(request.headers), _SENSITIVE_HEADER_KEYS)
    logger.warning(
        f"Unmatched request: {request.method} /{path} "
        f"from {client_host} "
        f"(query: {safe_query}, "
        f"headers: {json.dumps(safe_headers, indent=2)})"
    )
    
    return JSONResponse(
        status_code=404,
        content={
            "detail": f"Endpoint not found: /{path}",
            "available_endpoints": [
                "/health",
                "/ws/table/{table_token}",
                "/ws/tenant/{tenant_id}?token=..."
            ]
        }
    )


@app_base.websocket("/ws/table/{table_token}")
@app_base.websocket("/table/{table_token}")  # Also accept without /ws prefix (for HAProxy)
async def websocket_table_endpoint(websocket: WebSocket, table_token: str):
    """WebSocket endpoint for customers - validates table_token and only sends table-specific updates."""
    client_host = websocket.client.host if websocket.client else "unknown"
    logger.info(f"WebSocket connection attempt: /ws/table/{table_token} from {client_host}")
    
    try:
        await websocket.accept()
    except Exception as e:
        logger.error(f"Failed to accept WebSocket connection for /ws/table/{table_token}: {e}")
        return
    
    # Validate table token
    table_info = await validate_table_token(table_token)
    if not table_info:
        logger.warning(f"Invalid table token: {table_token} from {client_host}")
        await websocket.close(code=1008, reason="Invalid table token")
        return
    
    table_id = table_info["table_id"]
    
    # Add to connections
    if table_id not in table_connections:
        table_connections[table_id] = set()
    table_connections[table_id].add(websocket)
    
    try:
        while True:
            # Keep connection alive, handle any incoming messages
            data = await websocket.receive_text()
            # Could handle client messages here if needed (e.g., ping/pong)
    except WebSocketDisconnect:
        pass
    finally:
        # Remove from connections
        if table_id in table_connections:
            table_connections[table_id].discard(websocket)
            if not table_connections[table_id]:
                del table_connections[table_id]


def _get_ws_token(websocket: WebSocket) -> Optional[str]:
    """Get token from query string or cookie; avoid Query() which can cause 403 before accept()."""
    # Query params from scope (reliable for WebSocket handshake)
    query_string = websocket.scope.get("query_string", b"").decode("utf-8", errors="replace")
    if query_string:
        for part in query_string.split("&"):
            if "=" in part:
                k, v = part.split("=", 1)
                if k.strip().lower() == "token":
                    return unquote(v.strip()) or None
    return websocket.cookies.get("access_token")


@app_base.websocket("/ws/tenant/{tenant_id}")
@app_base.websocket("/tenant/{tenant_id}")  # Also accept without /ws prefix (for HAProxy)
async def websocket_tenant_endpoint(websocket: WebSocket, tenant_id: int):
    """WebSocket endpoint for restaurant owners - requires JWT authentication."""
    client_host = websocket.client.host if websocket.client else "unknown"
    token = _get_ws_token(websocket)
    logger.info(f"WebSocket connection attempt: /ws/tenant/{tenant_id} from {client_host} (token present: {bool(token)})")

    try:
        await websocket.accept()
    except Exception as e:
        logger.error(f"Failed to accept WebSocket connection for /ws/tenant/{tenant_id}: {e}")
        return

    # Validate after accept(); reject with close(1008) so client sees auth failure, not 403
    if not token:
        logger.warning(f"WebSocket /ws/tenant/{tenant_id}: Missing token from {client_host}")
        await websocket.close(code=1008, reason="Missing authentication token")
        return

    token_info = validate_jwt_token(token)
    if not token_info:
        # Avoid SECRET_KEY-derived values in logs (CodeQL py/clear-text-logging-sensitive-data #2).
        logger.warning(
            f"WebSocket /ws/tenant/{tenant_id}: Invalid token from {client_host}. "
            "If HTTP login works but WS fails, SECRET_KEY likely differs from pos-back."
        )
        await websocket.close(code=1008, reason="Invalid authentication token")
        return

    if token_info["tenant_id"] != tenant_id:
        logger.warning(
            f"WebSocket /ws/tenant/{tenant_id}: Tenant ID mismatch from {client_host} "
            f"(token has {token_info['tenant_id']})"
        )
        await websocket.close(code=1008, reason="Tenant ID mismatch")
        return

    ok_live, close_code, close_reason = await validate_tenant_ws_with_backend(tenant_id, token)
    if not ok_live:
        logger.warning(
            f"WebSocket /ws/tenant/{tenant_id}: Backend WS validation rejected connection "
            f"from {client_host} (code={close_code}, reason={close_reason})"
        )
        await websocket.close(code=close_code, reason=close_reason)
        return

    logger.info(f"WebSocket /ws/tenant/{tenant_id}: Successfully authenticated for tenant {tenant_id} from {client_host}")

    # Add to connections
    if tenant_id not in tenant_connections:
        tenant_connections[tenant_id] = set()
    tenant_connections[tenant_id].add(websocket)

    try:
        while True:
            data = await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        if tenant_id in tenant_connections:
            tenant_connections[tenant_id].discard(websocket)
            if not tenant_connections[tenant_id]:
                del tenant_connections[tenant_id]


