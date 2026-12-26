"""India payment helpers: encrypted Razorpay secrets, HMAC webhook verification, and NPCI UPI URI builder.

Note on Manual UPI QR:
    Manual UPI QR codes never provide real-time settlement verification on a zero-cost
    self-hosted setup. Therefore manual UPI initiation always sets status='pending_verification'
    and auto_confirmed=False until restaurant staff explicitly verify and settle in POS.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
from urllib.parse import quote

from cryptography.fernet import Fernet, InvalidToken

from app.settings import settings

_UPI_VPA_RE = re.compile(r"^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,64}$")
ENC_V1_PREFIX = "enc:v1:"


def _payment_fernet() -> Fernet:
    key = base64.urlsafe_b64encode(
        hashlib.sha256((settings.secret_key + ":payment_creds_fernet_v1").encode()).digest()
    )
    return Fernet(key)


def encrypt_payment_secret(secret: str | None) -> str | None:
    plain = (secret or "").strip()
    if not plain:
        return None
    return _payment_fernet().encrypt(plain.encode("utf-8")).decode("ascii")


def decrypt_payment_secret(stored: str | None) -> str | None:
    if not stored or not stored.strip():
        return None
    try:
        return _payment_fernet().decrypt(stored.strip().encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError, UnicodeError):
        return None


def encrypt_tenant_secret(secret: str | None) -> str | None:
    """Encrypt tenant gateway/fiscal secrets using an explicit version prefix (#SEC-004)."""
    plain = (secret or "").strip()
    if not plain:
        return None
    if plain.startswith(ENC_V1_PREFIX):
        return plain
    token = _payment_fernet().encrypt(plain.encode("utf-8")).decode("ascii")
    return f"{ENC_V1_PREFIX}{token}"


def decrypt_tenant_secret(stored: str | None) -> str | None:
    """Decrypt enc:v1: secrets with transparent fallback for legacy plaintext rows."""
    if not stored or not isinstance(stored, str):
        return None
    raw = stored.strip()
    if not raw:
        return None
    if raw.startswith(ENC_V1_PREFIX):
        return decrypt_payment_secret(raw[len(ENC_V1_PREFIX):])
    return raw


def validate_upi_vpa(vpa: str | None) -> str | None:
    clean = (vpa or "").strip()
    if not clean:
        return None
    if not _UPI_VPA_RE.match(clean):
        raise ValueError("Invalid UPI VPA / ID format (expected format like merchant@bank)")
    return clean


def build_upi_deep_link(
    *,
    vpa: str,
    payee_name: str,
    amount_cents: int,
    transaction_ref: str,
    transaction_note: str,
    currency: str = "INR",
) -> str:
    """Build an NPCI-compatible upi://pay deep link URI (decimal rupees / minor units / 100)."""
    amount_str = f"{amount_cents / 100:.2f}"
    pa = quote(vpa.strip(), safe="@._-")
    pn = quote((payee_name or "Merchant").strip()[:60])
    tr = quote(transaction_ref.strip()[:35])
    tn = quote(transaction_note.strip()[:50])
    cu = quote((currency or "INR").strip().upper()[:3])
    return f"upi://pay?pa={pa}&pn={pn}&tr={tr}&tn={tn}&am={amount_str}&cu={cu}"


def verify_razorpay_webhook_signature(
    *,
    payload_bytes: bytes,
    signature_header: str | None,
    webhook_secret: str,
) -> bool:
    """Constant-time HMAC-SHA256 verification for Razorpay webhooks."""
    sig = (signature_header or "").strip().lower()
    if not sig or not webhook_secret:
        return False
    expected = hmac.new(
        webhook_secret.encode("utf-8"),
        payload_bytes,
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(expected, sig)
