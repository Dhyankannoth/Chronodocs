import hashlib
import hmac
import secrets

MAX_WEBHOOK_BODY_BYTES = 1 * 1024 * 1024  # 1 MB raw body cap
_SIG_PREFIX = "sha256="


def generate_webhook_secret() -> str:
    return secrets.token_urlsafe(32)


def compute_github_signature(secret: str, raw_body: bytes) -> str:
    digest = hmac.new(secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
    return f"{_SIG_PREFIX}{digest}"


def verify_github_signature(
    secret: str,
    raw_body: bytes,
    signature_header: str | None,
) -> bool:
    if not secret or not signature_header:
        return False
    if not signature_header.startswith(_SIG_PREFIX):
        return False
    expected = compute_github_signature(secret, raw_body)
    return hmac.compare_digest(expected, signature_header.strip())
