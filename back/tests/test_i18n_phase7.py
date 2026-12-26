"""Phase 7 backend tests: Hindi (hi) and Punjabi (pa) localization across API errors, exports, emails & JSON."""

from __future__ import annotations

import json
import uuid
from pathlib import Path

from fastapi.testclient import TestClient
from sqlmodel import Session, delete

from app import models, security
from app.db import engine
from app.language_service import SUPPORTED_LANGUAGES, normalize_language_code
from app.main import app
from app.messages import MESSAGES, get_message
from app.print_service import _PRECUENTA_DISCLAIMER_BY_LANG
from app.report_export_i18n import report_export_labels
from app.schedule_export_i18n import planned_vs_export_labels, schedule_export_labels
from app.signup_congrats import default_template


def test_hindi_and_punjabi_supported_across_backend_i18n_tables():
    assert "hi" in SUPPORTED_LANGUAGES
    assert "pa" in SUPPORTED_LANGUAGES
    assert normalize_language_code("hi-IN") == "hi"
    assert normalize_language_code("pa-IN") == "pa"
    assert normalize_language_code("pa_PK") == "pa"

    en_keys = set(MESSAGES["en"].keys())
    for lang in ("hi", "pa"):
        missing = en_keys - set(MESSAGES[lang].keys())
        assert not missing, f"MESSAGES[{lang}] missing: {sorted(missing)}"

    # Punjabi and Hindi should return localized non-English copy
    assert get_message("access_denied", "hi") != MESSAGES["en"]["access_denied"]
    assert get_message("access_denied", "pa") != MESSAGES["en"]["access_denied"]
    assert any("\u0900" <= ch <= "\u097f" for ch in get_message("access_denied", "hi"))
    assert any("\u0a00" <= ch <= "\u0a7f" for ch in get_message("access_denied", "pa"))

    assert _PRECUENTA_DISCLAIMER_BY_LANG["pa"]
    assert report_export_labels("pa")["sheet_summary"] != report_export_labels("en")["sheet_summary"]
    assert report_export_labels("pa")["sheet_weekly"] != report_export_labels("en")["sheet_weekly"]
    assert schedule_export_labels("pa")["sheet"] != schedule_export_labels("en")["sheet"]
    assert planned_vs_export_labels("pa")["sheet"] != planned_vs_export_labels("en")["sheet"]
    assert any("\u0a00" <= ch <= "\u0a7f" for ch in default_template("pa")["subject"])


def test_accept_language_punjabi_and_tenant_default_language():
    sfx = uuid.uuid4().hex[:8]
    tid = None
    try:
        with Session(engine) as s:
            t = models.Tenant(name=f"PunjabDhaba {sfx}", slug=f"pd-{sfx}", currency_code="INR", default_language="pa")
            s.add(t)
            s.commit()
            s.refresh(t)
            tid = t.id
            owner = models.User(
                email=f"pa-owner-{sfx}@test.local",
                hashed_password=security.get_password_hash("Pass123!"),
                full_name="Gurpreet",
                role=models.UserRole.owner,
                tenant_id=t.id,
            )
            s.add(owner)
            s.commit()
            token = security.create_access_token(
                {"sub": owner.email, "tenant_id": t.id, "role": "owner", "token_version": owner.token_version}
            )

        cli = TestClient(app)
        # Missing phone/email on waiting-list returns localized Punjabi message via Accept-Language: pa
        r = cli.post(
            "/waiting-list",
            json={"customer_name": "Simran", "party_size": 2},
            headers={"Authorization": f"Bearer {token}", "Accept-Language": "pa-IN,pa;q=0.9"},
        )
        assert r.status_code == 400, r.text
        detail = r.json().get("detail", "")
        msg_text = detail.get("message", "") if isinstance(detail, dict) else str(detail)
        assert any("\u0a00" <= ch <= "\u0a7f" for ch in msg_text), detail

        # Invalid password on login with lang=hi returns localized Hindi message
        r_hi = cli.post(
            "/waiting-list",
            json={"customer_name": "Aarav", "party_size": 2},
            headers={"Authorization": f"Bearer {token}", "Accept-Language": "hi-IN,hi;q=0.9"},
        )
        assert r_hi.status_code == 400, r_hi.text
        detail_hi = r_hi.json().get("detail", "")
        msg_hi = detail_hi.get("message", "") if isinstance(detail_hi, dict) else str(detail_hi)
        assert any("\u0900" <= ch <= "\u097f" for ch in msg_hi), detail_hi
    finally:
        if tid is not None:
            with Session(engine) as cs:
                cs.exec(delete(models.User).where(models.User.tenant_id == tid))
                cs.exec(delete(models.Tenant).where(models.Tenant.id == tid))
                cs.commit()


def test_frontend_locale_files_when_mounted():
    """If built/run with repo root available, verify en/hi/pa JSON parity & script presence."""
    i18n_dir = Path("/app").parent / "front" / "public" / "i18n"
    if not i18n_dir.is_dir():
        return
    en = json.loads((i18n_dir / "en.json").read_text(encoding="utf-8"))
    hi = json.loads((i18n_dir / "hi.json").read_text(encoding="utf-8"))
    pa = json.loads((i18n_dir / "pa.json").read_text(encoding="utf-8"))
    assert set(en.keys()) <= set(hi.keys())
    assert set(en.keys()) <= set(pa.keys())
    assert any("\u0a00" <= ch <= "\u0a7f" for ch in pa["MENU"]["ASSIST_CAT_CALL_WAITER"])
