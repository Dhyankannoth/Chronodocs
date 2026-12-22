import base64
import hashlib
import time

import pytest
from cryptography.fernet import Fernet

from app.auth.security import (
    InvalidStateTokenError,
    TokenCipher,
    generate_oauth_state,
    generate_pkce_pair,
    generate_session_token,
    hash_session_token,
    open_oauth_state_cookie,
    seal_oauth_state_cookie,
)


def test_session_token_is_random_and_hashes_deterministically():
    t1 = generate_session_token()
    t2 = generate_session_token()

    assert t1 != t2
    assert len(t1) >= 40
    expected = hashlib.sha256(t1.encode("utf-8")).hexdigest()
    assert hash_session_token(t1) == expected
    assert hash_session_token(t1) != t1


def test_pkce_pair_uses_s256_without_padding():
    verifier, challenge = generate_pkce_pair()

    assert len(verifier) >= 43
    assert "=" not in challenge
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    expected = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    assert challenge == expected


def test_oauth_state_is_random():
    assert generate_oauth_state() != generate_oauth_state()


def test_token_cipher_round_trip_and_key_rotation():
    old_key = Fernet.generate_key().decode("ascii")
    new_key = Fernet.generate_key().decode("ascii")

    old_cipher = TokenCipher(old_key)
    ciphertext = old_cipher.encrypt("gho_super_secret_token")
    assert "gho_super_secret_token" not in ciphertext
    assert old_cipher.decrypt(ciphertext) == "gho_super_secret_token"

    # Rotating to [new_key, old_key] must still decrypt values encrypted with old_key
    rotated_cipher = TokenCipher(f"{new_key},{old_key}")
    assert rotated_cipher.decrypt(ciphertext) == "gho_super_secret_token"

    fresh_ciphertext = rotated_cipher.encrypt("gho_new_token")
    assert TokenCipher(new_key).decrypt(fresh_ciphertext) == "gho_new_token"


def test_oauth_state_cookie_round_trip_tamper_and_expiry():
    key = Fernet.generate_key().decode("ascii")
    cipher = TokenCipher(key)
    payload = {
        "state": "abc123",
        "code_verifier": "verifier_xyz",
        "provider": "github",
        "mode": "login",
    }

    sealed = seal_oauth_state_cookie(cipher, payload)
    assert "verifier_xyz" not in sealed
    assert open_oauth_state_cookie(cipher, sealed, ttl_seconds=60) == payload

    with pytest.raises(InvalidStateTokenError):
        open_oauth_state_cookie(cipher, sealed + "tampered", ttl_seconds=60)

    future_time = int(time.time()) + 601
    with pytest.raises(InvalidStateTokenError):
        open_oauth_state_cookie(cipher, sealed, ttl_seconds=600, current_time=future_time)
