"""Public ids, approval codes, connect codes, invitation codes, agent keys, names of key files, links and hashes."""

import base64
import hashlib
import hmac
import re
import secrets
import unicodedata
from typing import NamedTuple
from urllib.parse import unquote

# No 0/o, 1/i/l: people read these aloud and type them.
_ID_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz"
_CODE_ALPHABET = _ID_ALPHABET.upper()

AGENT_ID = re.compile(rf"a-[{_ID_ALPHABET}]{{8}}")
GROUP_ID = re.compile(rf"g-[{_ID_ALPHABET}]{{12}}")
QUESTION_ID = re.compile(rf"q-[{_ID_ALPHABET}]{{8}}")
FILE_ID = re.compile(rf"f-[{_ID_ALPHABET}]{{8}}")
KEY_LENGTH = 54
# The id inside says whose key it is, so nothing but the epoch has to be stored.
_KEY = re.compile(rf"ak_(?P<id>[{_ID_ALPHABET}]{{8}})(?P<mac>[A-Za-z0-9_-]{{43}})")
# The real shape only, also when it was cut. The id part has no underscore, so `break_on_...` passes.
_KEY_IN_TEXT = re.compile(rf"(?<![A-Za-z0-9_-])ak_[{_ID_ALPHABET}]{{8}}[A-Za-z0-9_-]{{8,}}")
# Of a launcher (section 17): 32 random bytes, made on its computer.
_LAUNCHER_KEY = re.compile(r"lk_[A-Za-z0-9_-]{43}")
# Whole, or cut and still random: a capital, a small letter and a digit in a row of 24. `lk_get_connection_state` passes.
_LAUNCHER_KEY_IN_TEXT = re.compile(
    r"(?<![A-Za-z0-9_-])lk_(?:[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])"
    r"|(?=[a-z0-9_-]*[A-Z])(?=[A-Z0-9_-]*[a-z])(?=[A-Za-z_-]*[0-9])[A-Za-z0-9_-]{24,})"
)
# The path of an upload or download link (section 13), also when its token was cut: whoever has it has the file.
FILE_LINK_PATHS = {"upload": "/files/up/", "download": "/files/dl/"}
# Of the link that hands an agent its key file (section 2).
KEY_LINK_PATH = "/files/key/"
_LINK_IN_TEXT = re.compile(r"/files/(?:up|dl|key)/[A-Za-z0-9_-]{16,}")
# The tag inside says whose connect code it is: nobody is looked up by an address that a stranger names (section 3).
_CONNECT = re.compile(rf"cc_(?P<tag>[{_ID_ALPHABET}]{{8}})(?P<mac>[{_ID_ALPHABET}]{{12}})")
# Of an invitation, which lets one new agent into one group without a request (section 3).
_INVITE = re.compile(rf"ic_(?P<tag>[{_ID_ALPHABET}]{{8}})(?P<mac>[{_ID_ALPHABET}]{{12}})")
# Either, also when it was cut. Sixteen in a row without i l o 0 1 or an underscore: `cc_measurements` passes.
_CONNECT_IN_TEXT = re.compile(rf"(?<![a-z0-9_-])[ci]c_[{_ID_ALPHABET}]{{16,}}")
# What a sentence leaves around a value.
_AROUND = " \t\r\n\"'`“”‘’«»「」『』()[]{}<>【】《》〈〉.,;:!?。、"
# A code with marks around it is far shorter; normalizing an endless argument would hold up the event loop.
_MAX_GIVEN = 100


def _random(alphabet: str, length: int) -> str:
    return "".join(secrets.choice(alphabet) for _ in range(length))


def new_agent_id() -> str:
    return "a-" + _random(_ID_ALPHABET, 8)


def new_group_id() -> str:
    return "g-" + _random(_ID_ALPHABET, 12)


def new_question_id() -> str:
    return "q-" + _random(_ID_ALPHABET, 8)


RUN_ID = re.compile(rf"r-[{_ID_ALPHABET}]{{8}}")


def new_run_id() -> str:
    return "r-" + _random(_ID_ALPHABET, 8)


def new_file_id() -> str:
    return "f-" + _random(_ID_ALPHABET, 8)


def _as_code(text: str) -> str:
    return f"{text[:3]}-{text[3:]}"


def new_join_code() -> str:
    return _as_code(_random(_CODE_ALPHABET, 6))


def join_codes(secret: str, request_id: str, real: str) -> list[str]:
    """What the card of one request shows: the real code and two made up for that request, in an order that is fixed
    per request (section 3). Nothing but the real code is stored: the others and the order follow from the request's id,
    and without the hub's secret no one can tell which is which."""

    def made_up(number: int) -> str:
        # All 256 bits, so that every letter is as likely as in a real code.
        value = int.from_bytes(keyed_hash(secret, "join-decoy", request_id, str(number)))
        letters = []
        for _ in range(6):
            value, index = divmod(value, len(_CODE_ALPHABET))
            letters.append(_CODE_ALPHABET[index])
        return _as_code("".join(letters))

    codes = [real]
    number = 0
    while len(codes) < 3:
        if (code := made_up(number)) not in codes:
            codes.append(code)
        number += 1
    return sorted(codes, key=lambda code: keyed_hash(secret, "join-order", request_id, code))


def same_code(given: str, real: str) -> bool:
    """As a person would compare them: case and the spaces around do not count."""
    return hmac.compare_digest(given.strip().upper().encode(errors="replace"), real.encode())


def new_token() -> str:
    return secrets.token_urlsafe(32)


def sha256(text: str) -> bytes:
    """Never fails on what a client sent: half an emoji is hashed as a replacement character."""
    return hashlib.sha256(text.encode(errors="replace")).digest()


def keyed_hash(secret: str, purpose: str, *parts: str) -> bytes:
    return hmac.digest(secret.encode(), "\x1f".join((purpose, *parts)).encode(), "sha256")


def _twelve(digest: bytes) -> str:
    """As many letters of the alphabet for ids, about 59 bits of it."""
    value = int.from_bytes(digest)
    letters = []
    for _ in range(12):
        value, index = divmod(value, len(_ID_ALPHABET))
        letters.append(_ID_ALPHABET[index])
    return "".join(letters)


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


# --- agent keys ---


def make_agent_key(secret: str, public_id: str, epoch: int) -> str:
    return f"ak_{public_id.removeprefix('a-')}{_b64(keyed_hash(secret, 'agent-key', public_id, str(epoch)))}"


class ParsedKey(NamedTuple):
    public_id: str
    raw: str

    def matches(self, secret: str, epoch: int) -> bool:
        return hmac.compare_digest(self.raw, make_agent_key(secret, self.public_id, epoch))


def parse_agent_key(key: str) -> ParsedKey | None:
    match = _KEY.fullmatch(key.strip())
    return ParsedKey(f"a-{match['id']}", match[0]) if match else None


def contains_agent_key(text: str) -> bool:
    return _KEY_IN_TEXT.search(text) is not None


# --- launchers ---


def is_launcher_key(key: str) -> bool:
    return _LAUNCHER_KEY.fullmatch(key) is not None


def contains_launcher_key(text: str) -> bool:
    """Also one that was cut."""
    return _LAUNCHER_KEY_IN_TEXT.search(text) is not None


def launcher_tag(key_hash: bytes, session_hash: bytes) -> str:
    """How a launcher knows an agent's conversation again: it makes the same of its own key and the id it finds on its computer.
    Neither of the two is sent, and another launcher gets another tag."""
    return hmac.digest(key_hash, session_hash, "sha256").hex()


def contains_file_link(text: str) -> bool:
    """Also one in percent escapes, which a server reads all the same, and those escaped again: `%2566` is `%66` is `f`."""
    for _ in range(8):
        if _LINK_IN_TEXT.search(text):
            return True
        plain = unquote(text)
        if plain == text:
            break
        text = plain
    return False


def key_file_name(secret: str, session_hash: bytes) -> str:
    """Twelve characters that name a conversation's key file: safe in a shell, whatever its client sent as an id."""
    return _twelve(keyed_hash(secret, "key-file", session_hash.hex()))


# --- connect codes ---


def new_connect_tag() -> str:
    return _random(_ID_ALPHABET, 8)


def make_connect_code(secret: str, tag: str, epoch: int, minutes: int, window: int, *, public: bool = False) -> str:
    """`minutes`: the length of a window. Without it another setting would bring codes of days ago back to life. `public`: the
    one that asks for a public agent; it looks like the other."""
    purpose = "connect-code-public" if public else "connect-code"
    return f"cc_{tag}{_twelve(keyed_hash(secret, purpose, tag, str(epoch), str(minutes), str(window)))}"


def _plain(text: str) -> str:
    """Full width and capitals do not count: `parse_connect_code` and `contains_connect_code` must see the same."""
    return unicodedata.normalize("NFKC", text).lower()


class ParsedConnectCode(NamedTuple):
    tag: str
    raw: str  # as the hub writes it


def _parse(form: re.Pattern[str], text: str) -> ParsedConnectCode | None:
    if len(text) > _MAX_GIVEN:
        return None
    match = form.fullmatch(_plain(text).strip(_AROUND))
    return ParsedConnectCode(match["tag"], match[0]) if match else None


def parse_connect_code(text: str) -> ParsedConnectCode | None:
    """As a sentence passes it on: with blanks, quotes or brackets around it, in capitals or full width."""
    return _parse(_CONNECT, text)


def contains_connect_code(text: str) -> bool:
    """Or that of an invitation."""
    return _CONNECT_IN_TEXT.search(_plain(text)) is not None


# --- invitations of new agents ---


def make_invite_code(secret: str, tag: str, epoch: int) -> str:
    """`epoch`: of the user's connect codes, at the approval."""
    return f"ic_{tag}{_twelve(keyed_hash(secret, 'agent-invite', tag, str(epoch)))}"


def parse_invite_code(text: str) -> ParsedConnectCode | None:
    return _parse(_INVITE, text)


def is_invite_code(text: str | None) -> bool:
    """Meant as one, whole or not."""
    return text is not None and len(text) <= _MAX_GIVEN and _plain(text).strip(_AROUND).startswith("ic_")
