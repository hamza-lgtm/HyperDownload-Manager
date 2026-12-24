"""Unit tests for mobile auth, session rotation, SSRF/path/format guards, and rate limiting.

Uses only Python stdlib (`unittest`, `tempfile`, `sqlite3`, etc.) so it runs in any
Python 3.11+ environment without third-party test packages.
"""

from __future__ import annotations

import hashlib
import sqlite3
import tempfile
import unittest
from pathlib import Path

from backend.api.mobile_auth import MobileAuthManager
from backend.api.security import (
    RateLimiter,
    is_path_within_roots,
    sanitize_error_message,
    validate_external_url,
    validate_format_id,
)
from backend.database.db import Database
from backend.utils.organizer import sanitize_filename


class TestSecurityGuards(unittest.TestCase):
    def test_ssrf_blocks_metadata_and_private_ips(self) -> None:
        # Cloud metadata MUST always be blocked even when allow_private_network=True
        for meta_url in (
            "http://169.254.169.254/latest/meta-data/",
            "http://169.254.170.2/v2/credentials",
            "http://[fd00:ec2::254]/latest/meta-data/",
            "http://metadata.google.internal/computeMetadata/v1/",
            "http://[::ffff:169.254.169.254]/latest/meta-data/",
        ):
            ok, reason = validate_external_url(meta_url, allow_private_network=True, resolve_dns=False)
            self.assertFalse(ok, f"Expected metadata URL to be blocked: {meta_url}")
            self.assertIsNotNone(reason)

        # Private / loopback / mapped IPv6 blocked when allow_private_network=False
        for private_url in (
            "http://10.0.0.1/admin",
            "http://172.16.0.5/secret",
            "http://192.168.1.1/router",
            "http://127.0.0.1:8080/internal",
            "http://[::1]:8080/internal",
            "http://[::ffff:127.0.0.1]/secret",
            "http://localhost/admin",
        ):
            ok, _ = validate_external_url(private_url, allow_private_network=False, resolve_dns=False)
            self.assertFalse(ok, f"Expected private URL to be blocked: {private_url}")

        # Dangerous schemes always blocked
        for bad_scheme in (
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "ftp://example.com/file.bin",
            "https://example.com/file\r\nInjected: yes",
        ):
            ok, _ = validate_external_url(bad_scheme, allow_private_network=True, resolve_dns=False)
            self.assertFalse(ok, f"Expected unsafe scheme/char URL to be blocked: {bad_scheme}")

        # Valid external HTTPS and magnet URLs allowed
        ok_https, _ = validate_external_url("https://example.com/archive.zip", allow_private_network=False, resolve_dns=False)
        self.assertTrue(ok_https)
        ok_mag, _ = validate_external_url(
            "magnet:?xt=urn:btih:2A9353C5ED9DB8FA301396F8B86A39BF98C4B09B&dn=Test",
            allow_private_network=False,
            resolve_dns=False,
        )
        self.assertTrue(ok_mag)

    def test_path_traversal_and_filename_sanitization(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "downloads"
            root.mkdir()
            inside = root / "Videos" / "clip.mp4"
            outside = Path(tmp) / "outside.txt"
            traversal = root / ".." / "outside.txt"

            self.assertTrue(is_path_within_roots(inside, [root]))
            self.assertFalse(is_path_within_roots(outside, [root]))
            self.assertFalse(is_path_within_roots(traversal, [root]))

        # Windows reserved names, ADS, traversal, and Arabic preservation
        self.assertEqual(sanitize_filename("CON.txt"), "_CON.txt")
        self.assertEqual(sanitize_filename("../../../etc/passwd"), "passwd")
        self.assertEqual(sanitize_filename("movie.mp4:hidden_stream"), "movie.mp4")
        arabic = "فيديو اختبار .. هل يعمل ؟.mp4"
        cleaned_arabic = sanitize_filename(arabic)
        self.assertTrue(cleaned_arabic.endswith(".mp4"))
        self.assertNotIn("؟", cleaned_arabic)

    def test_format_id_allowlist(self) -> None:
        for valid in (None, "", "best", "137", "bestvideo+bestaudio/best", "137+140", "bv*[height<=1080]+ba"):
            self.assertTrue(validate_format_id(valid), f"Expected valid format_id: {valid}")
        for invalid in ("137; rm -rf /", "../../../evil", "best | sh", "137 && whoami", "$(id)", "best`ls`"):
            self.assertFalse(validate_format_id(invalid), f"Expected invalid format_id: {invalid}")

    def test_rate_limiter_enforces_threshold(self) -> None:
        limiter = RateLimiter({"auth": (3, 60.0)})
        for _ in range(3):
            allowed, retry = limiter.check("1.2.3.4", "auth")
            self.assertTrue(allowed)
            self.assertEqual(retry, 0)
        allowed, retry = limiter.check("1.2.3.4", "auth")
        self.assertFalse(allowed)
        self.assertGreaterEqual(retry, 1)
        # Different client is unaffected
        allowed_other, _ = limiter.check("5.6.7.8", "auth")
        self.assertTrue(allowed_other)

    def test_sanitize_error_message(self) -> None:
        self.assertEqual(sanitize_error_message(RuntimeError("sqlite C:\\Users\\bob\\db"), 500), "Internal server error")
        msg = sanitize_error_message(ValueError("Cannot open C:\\Users\\bob\\secret.txt"), 400)
        self.assertNotIn("bob", msg)
        self.assertIn("[path]", msg)


class TestMobileAuthAndSessions(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.tmp_dir.name)
        self.db_path = self.data_dir / "test.sqlite3"
        self.db = Database(self.db_path)
        self.auth = MobileAuthManager(db=self.db, data_dir=self.data_dir)

    def tearDown(self) -> None:
        self.db.close()
        self.tmp_dir.cleanup()

    def test_pairing_code_single_use_and_token_hashing(self) -> None:
        pairing = self.auth.generate_pairing_code(scopes=["downloads:read", "downloads:write"])
        code = pairing["code"]
        self.assertIn("-", code)

        # Pair successfully once
        paired = self.auth.pair_with_code(code, device_name="Pixel 9", platform="android")
        self.assertIn("access_token", paired)
        self.assertIn("refresh_token", paired)
        self.assertEqual(paired["device"]["scopes"], ["downloads:read", "downloads:write"])

        # Second use of the same pairing code MUST fail
        with self.assertRaises(PermissionError):
            self.auth.pair_with_code(code, device_name="Evil", platform="android")

        # Verify plaintext refresh token is NEVER stored in SQLite
        conn = sqlite3.connect(str(self.db_path))
        row = conn.execute("SELECT refresh_token_hash FROM mobile_sessions WHERE id = ?", (paired["session_id"],)).fetchone()
        conn.close()
        self.assertIsNotNone(row)
        self.assertNotEqual(row[0], paired["refresh_token"])
        self.assertEqual(row[0], hashlib.sha256(paired["refresh_token"].encode("utf-8")).hexdigest())

    def test_access_token_verification_and_tamper_rejection(self) -> None:
        pairing = self.auth.generate_pairing_code()
        paired = self.auth.pair_with_code(pairing["code"], "iPhone 16", "ios")
        token = paired["access_token"]

        claims = self.auth.verify_access_token(token)
        self.assertIsNotNone(claims)
        assert claims is not None
        self.assertEqual(claims["sid"], paired["session_id"])

        # Tampered signature rejected
        parts = token.split(".")
        tampered = f"{parts[0]}.{parts[1]}.{'A' * len(parts[2])}"
        self.assertIsNone(self.auth.verify_access_token(tampered))

        # alg=none forgery rejected
        import base64, json
        fake_hdr = base64.urlsafe_b64encode(json.dumps({"alg": "none", "typ": "JWT"}).encode()).rstrip(b"=").decode()
        self.assertIsNone(self.auth.verify_access_token(f"{fake_hdr}.{parts[1]}."))

        # Expired token rejected
        expired = self.auth.sign_access_token(
            device_id=paired["device"]["id"],
            session_id=paired["session_id"],
            family_id="fam_x",
            scopes=["downloads:read"],
            ttl_seconds=-10,
        )
        self.assertIsNone(self.auth.verify_access_token(expired))

    def test_refresh_rotation_and_reuse_detection_revokes_family(self) -> None:
        pairing = self.auth.generate_pairing_code()
        paired = self.auth.pair_with_code(pairing["code"], "iPad", "ios")
        old_refresh = paired["refresh_token"]

        # Rotate once -> succeeds and yields new pair
        rotated = self.auth.refresh_tokens(old_refresh)
        self.assertNotEqual(rotated["refresh_token"], old_refresh)
        self.assertIsNotNone(self.auth.verify_access_token(rotated["access_token"]))

        # Replay OLD rotated refresh token -> MUST fail AND revoke the entire session family!
        with self.assertRaises(PermissionError):
            self.auth.refresh_tokens(old_refresh)

        # Even the newest rotated access & refresh tokens are now revoked
        self.assertIsNone(self.auth.verify_access_token(rotated["access_token"]))
        with self.assertRaises(PermissionError):
            self.auth.refresh_tokens(rotated["refresh_token"])

    def test_ws_ticket_single_use_and_revocation(self) -> None:
        pairing = self.auth.generate_pairing_code()
        paired = self.auth.pair_with_code(pairing["code"], "Phone", "android")

        issued = self.auth.issue_ws_ticket(paired["session_id"], paired["device"]["id"])
        ticket = issued["ticket"]

        # First consume succeeds
        info = self.auth.consume_ws_ticket(ticket)
        self.assertIsNotNone(info)
        assert info is not None
        self.assertEqual(info["session_id"], paired["session_id"])

        # Replay fails
        self.assertIsNone(self.auth.consume_ws_ticket(ticket))

        # Ticket issued right before revocation fails after revoke
        ticket2 = self.auth.issue_ws_ticket(paired["session_id"], paired["device"]["id"])["ticket"]
        self.assertTrue(self.auth.revoke_session(paired["session_id"]))
        self.assertIsNone(self.auth.consume_ws_ticket(ticket2))
        self.assertIsNone(self.auth.verify_access_token(paired["access_token"]))

    def test_admin_token_login_and_list_revoke_all(self) -> None:
        with self.assertRaises(PermissionError):
            self.auth.login_with_api_token("wrong", "expected-secret", "Phone", "ios")

        s1 = self.auth.login_with_api_token("expected-secret", "expected-secret", "Phone 1", "ios")
        s2 = self.auth.login_with_api_token("expected-secret", "expected-secret", "Phone 2", "android")
        active = self.auth.list_sessions(current_session_id=s1["session_id"])
        self.assertEqual(len(active), 2)
        self.assertTrue(any(s["is_current"] for s in active))

        revoked_count = self.auth.revoke_all_sessions()
        self.assertEqual(revoked_count, 2)
        self.assertEqual(len(self.auth.list_sessions()), 0)
        self.assertIsNone(self.auth.verify_access_token(s2["access_token"]))


if __name__ == "__main__":
    unittest.main()
