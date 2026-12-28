"""An agent's session id at rest: found by its hash, sealed only to be shown (section 2). In a dump alone it is worth nothing."""

import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app import ids
from app.settings import get_settings

_NONCE = 12


def _box() -> AESGCM:
    return AESGCM(ids.keyed_hash(get_settings().key_secret.get_secret_value(), "session-id"))


def seal(public_id: str, value: str) -> bytes:
    """For the agent with this id only."""
    nonce = os.urandom(_NONCE)
    return nonce + _box().encrypt(nonce, value.encode(), public_id.encode())


def unseal(public_id: str, sealed: bytes | None) -> str | None:
    """None: nothing there, or sealed for another agent or under another key secret."""
    if not sealed:
        return None
    try:
        return _box().decrypt(sealed[:_NONCE], sealed[_NONCE:], public_id.encode()).decode()
    except (InvalidTag, ValueError):
        return None
