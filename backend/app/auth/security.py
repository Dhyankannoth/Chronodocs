import base64
import hashlib
import json
import secrets
from typing import Any

from cryptography.fernet import Fernet, InvalidToken, MultiFernet


class InvalidStateTokenError(ValueError):
    """Raised when an OAuth state cookie is missing, tampered with, or expired."""


def generate_session_token() -> str:
    return secrets.token_urlsafe(32)


def hash_session_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def generate_oauth_state() -> str:
    return secrets.token_urlsafe(24)


def generate_pkce_pair() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


class TokenCipher:
    def __init__(self, comma_separated_keys: str) -> None:
        raw_keys = [k.strip() for k in comma_separated_keys.split(",") if k.strip()]
        if not raw_keys:
            raise ValueError("ENCRYPTION_KEYS must contain at least one Fernet key")
        self._fernet = MultiFernet([Fernet(k.encode("ascii")) for k in raw_keys])

    def encrypt(self, plaintext: str) -> str:
        return self._fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")

    def decrypt(
        self, ciphertext: str, ttl: int | None = None, current_time: int | None = None
    ) -> str:
        try:
            raw = ciphertext.encode("ascii")
            if current_time is not None and ttl is not None:
                data = self._fernet.decrypt_at_time(raw, ttl=ttl, current_time=current_time)
            else:
                data = self._fernet.decrypt(raw, ttl=ttl)
        except InvalidToken as exc:
            raise InvalidStateTokenError("Invalid or expired encrypted token") from exc
        return data.decode("utf-8")


def seal_oauth_state_cookie(cipher: TokenCipher, payload: dict[str, Any]) -> str:
    return cipher.encrypt(json.dumps(payload, separators=(",", ":")))


def open_oauth_state_cookie(
    cipher: TokenCipher,
    sealed_token: str,
    ttl_seconds: int = 600,
    current_time: int | None = None,
) -> dict[str, Any]:
    raw = cipher.decrypt(sealed_token, ttl=ttl_seconds, current_time=current_time)
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise InvalidStateTokenError("Malformed OAuth state payload") from exc
    if not isinstance(data, dict):
        raise InvalidStateTokenError("OAuth state payload must be a JSON object")
    return data
