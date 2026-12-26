"""Unit tests for ws-bridge SEC-002 tenant authorization and backend verification."""
from __future__ import annotations

import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

os.environ.setdefault("SECRET_KEY", "unit-test-ws-secret-key-not-placeholder-1234")

_WS_DIR = str(Path(__file__).resolve().parent)
if _WS_DIR not in sys.path:
    sys.path.insert(0, _WS_DIR)

from jose import jwt  # noqa: E402
import main as ws_main  # noqa: E402


def _make_token(payload: dict) -> str:
    claims = {"exp": datetime.now(timezone.utc) + timedelta(minutes=15), **payload}
    return jwt.encode(claims, ws_main.SECRET_KEY, algorithm=ws_main.ALGORITHM)


class TestWsBridgeTenantAuth(unittest.IsolatedAsyncioTestCase):
    def test_validate_jwt_accepts_staff_and_blocks_courier(self) -> None:
        staff_tok = _make_token({"sub": "w@test.local", "tenant_id": 7, "role": "waiter"})
        info = ws_main.validate_jwt_token(staff_tok)
        self.assertIsNotNone(info)
        self.assertEqual(info["tenant_id"], 7)

        courier_tok = _make_token({"sub": "c@test.local", "tenant_id": 7, "role": "courier"})
        self.assertIsNone(ws_main.validate_jwt_token(courier_tok))

        provider_tok = _make_token({"sub": "p@test.local", "tenant_id": 7, "role": "provider"})
        self.assertIsNone(ws_main.validate_jwt_token(provider_tok))

    async def test_backend_verification_handles_revoked_and_unavailable(self) -> None:
        tok = _make_token({"sub": "w@test.local", "tenant_id": 3, "token_version": 2})

        mock_resp_ok = MagicMock()
        mock_resp_ok.status_code = 200
        mock_resp_ok.json.return_value = {"valid": True, "tenant_id": 3, "role": "waiter"}

        mock_client = AsyncMock()
        mock_client.__aenter__.return_value = mock_client
        mock_client.__aexit__.return_value = None
        mock_client.post.return_value = mock_resp_ok

        with patch.object(ws_main.httpx, "AsyncClient", return_value=mock_client):
            ok, code, _ = await ws_main.validate_tenant_ws_with_backend(3, tok)
            self.assertTrue(ok)
            self.assertEqual(code, 0)
            sent_headers = mock_client.post.call_args.kwargs["headers"]
            self.assertEqual(
                sent_headers["X-WS-Bridge-Auth"],
                ws_main._bridge_internal_signature(),
            )

        mock_resp_revoked = MagicMock()
        mock_resp_revoked.status_code = 401
        mock_client.post.return_value = mock_resp_revoked
        with patch.object(ws_main.httpx, "AsyncClient", return_value=mock_client):
            ok, code, _ = await ws_main.validate_tenant_ws_with_backend(3, tok)
            self.assertFalse(ok)
            self.assertEqual(code, 1008)

        mock_resp_forbidden = MagicMock()
        mock_resp_forbidden.status_code = 403
        mock_client.post.return_value = mock_resp_forbidden
        with patch.object(ws_main.httpx, "AsyncClient", return_value=mock_client):
            ok, code, _ = await ws_main.validate_tenant_ws_with_backend(3, tok)
            self.assertFalse(ok)
            self.assertEqual(code, 1008)

        mock_resp_503 = MagicMock()
        mock_resp_503.status_code = 503
        mock_client.post.return_value = mock_resp_503
        with patch.object(ws_main.httpx, "AsyncClient", return_value=mock_client):
            ok, code, _ = await ws_main.validate_tenant_ws_with_backend(3, tok)
            self.assertFalse(ok)
            self.assertEqual(code, 1013)

    def test_sensitive_ws_tokens_and_headers_are_redacted_in_logs(self) -> None:
        secret_tok = "eyJhbGciOiJIUzI1NiJ9.supersecret.signature123"
        safe_qs = ws_main.redact_query_string(f"foo=bar&token={secret_tok}&lang=en")
        self.assertNotIn(secret_tok, safe_qs)
        self.assertIn("foo=bar", safe_qs)
        self.assertIn("REDACTED", safe_qs)

        safe_headers = ws_main.redact_mapping(
            {"authorization": f"Bearer {secret_tok}", "host": "localhost:8021"},
            ws_main._SENSITIVE_HEADER_KEYS,
        )
        self.assertEqual(safe_headers["authorization"], "[REDACTED]")
        self.assertEqual(safe_headers["host"], "localhost:8021")

        import logging

        record = logging.LogRecord(
            name="uvicorn.access",
            level=logging.INFO,
            pathname=__file__,
            lineno=1,
            msg='%s - "%s %s HTTP/%s" %d',
            args=("127.0.0.1:1234", "GET", f"/tenant/1?token={secret_tok}", "1.1", 101),
            exc_info=None,
        )
        ws_main._RedactAccessLogFilter().filter(record)
        rendered = record.getMessage()
        self.assertNotIn(secret_tok, rendered)
        self.assertIn("[REDACTED]", rendered)


        ws_main._install_log_redaction_filters()
        ws_err_record = logging.LogRecord(
            name="uvicorn.error",
            level=logging.INFO,
            pathname=__file__,
            lineno=1,
            msg='%s - "WebSocket %s" [accepted]',
            args=("127.0.0.1:1234", f"/tenant/1?token={secret_tok}"),
            exc_info=None,
        )
        self.assertTrue(logging.getLogger("uvicorn.error").filter(ws_err_record))
        self.assertNotIn(secret_tok, ws_err_record.getMessage())
        self.assertIn("[REDACTED]", ws_err_record.getMessage())


if __name__ == "__main__":
    unittest.main()
