"""Input rules shared by the services."""

import json
import re
import unicodedata

import idna

from app import ids
from app.errors import Code, DomainError

# Of a message as an agent gets it (in JSON): Antigravity hides results over 10 KB from its model.
MAX_BODY_BYTES = 7500
# Of a group's announcement: it stands beside the first messages of every agent that joins.
MAX_ANNOUNCEMENT_BYTES = 1500
MAX_SHORT = 200  # ids chosen by clients
MAX_NAME = 40
MAX_PURPOSE = 200
# Of a name, an id or an address as it comes, a file's whole path included. Its own limit is checked after normalizing.
MAX_GIVEN = 2000
_EMAIL = re.compile(r"[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}")
MAX_DOMAIN = 253
_HOST_NAME = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
# What a group may wear, in the order of the picker: the lists of frontend/src/api/types.ts (section 15), whose drawings and
# names only the page has.
GROUP_ICONS = (
    *("code", "terminal", "branch", "bug", "flask", "wrench", "chip", "server", "database", "cloud", "globe", "screen"),
    *("rocket", "box", "loop", "bolt", "moon", "bar_chart", "bulb", "book", "pen", "palette", "video", "megaphone"),
    *("calendar", "briefcase", "building", "flag"),
)
GROUP_COLORS = ("slate", "graphite", "navy", "white")
# Words that mean something as a message target, or in the short form "anser everyone: ...".
_RESERVED = {"all", "everyone", "全群", "lead", "群主", "user", "system", "me", "you"}
_RESERVED |= {"全群組", "全群组", "大家", "所有人", "使用者", "用户", "我", "你"}
# A person: whom a lead reports to.
_RESERVED |= {"owner", "擁有者", "所有者"}
# The hub's own names: under a question the page says "this agent asks, not Anser". Also the English one until
# 2026-12-29, 雁 and 書 in their other forms, and two names together, as the sign-in page has them.
_OFFICE = "平[台臺]|系[統统]|admin(?:istrator)?|(?:系[統统]|平[台臺])?管理[員员]"
_OURS = re.compile(f"(?:anser|yanshu|[雁鴈][書书])+(?:hub|system|platform|support|{_OFFICE})?|{_OFFICE}")
# They draw nothing, and are of categories that a name may have otherwise.
_BLANK = set("\u034f\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0")
# They choose how the character before them is drawn (an emoji in color, a variant of a Han character), or do nothing.
# Or they join two of them (`_JOINED`).
_SELECTORS = re.compile("[\u200c\u200d\u180b-\u180d\u180f\ufe00-\ufe0f\U000e0100-\U000e01ef]")
# Greek, Cyrillic, Armenian and phonetic letters that are drawn like Latin ones: whoever reads a name in them reads the
# Latin name.
_ALIKE = str.maketrans(
    dict(zip("ΑΒΕΖΗΙΚΜΝΟΡΤΥΧϹͿ", "ABEZHIKMNOPTYXCJ", strict=True))
    | dict(zip("αγεηικνορυχϲϳ", "ayenikvopuxcj", strict=True))
    | dict(zip("АВЕКМНОРСТУҮХІЈЅӀԀԌԚԜ", "ABEKMHOPCTYYXIJSIDGQW", strict=True))
    | dict(zip("агекмортусүхіјѕєһӏԁԛԝ", "arekmoptycyxijsehldqw", strict=True))
    | dict(zip("ՍՕհոսօ", "UOhnuo", strict=True))
    | dict(zip("ɑᴀʙᴅᴇʜɪᴍɴᴘʀꜱᴛᴜʏ", "aabdehimnprstuy", strict=True))
)
_BREAKS = re.compile("\r\n|[\r\v\f\x85\u2028\u2029]")
# They take the room of a blank and draw nothing.
_WIDE_BLANKS = re.compile("[\u115f\u2800\u3164\uffa0]")
# They draw nothing at all, or nobody can say what: control and format characters, private use.
_UNSEEN = re.compile(
    "[\x00-\x08\x0e-\x1f\x7f-\x9f\xad\u034f\u061c\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f"
    "\ue000-\uf8ff\ufe00-\ufe0f\ufeff\ufff0-\ufffb\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a"
    "\U000e0000-\U000e0fff\U000f0000-\U0010ffff]+"
)
# What a sign needs of them: the choice between its colored and its plain form, and a joiner to the sign behind it.
_NEEDED = re.compile("[\ufe0e\ufe0f]?[\u200c\u200d]?")
# The flags of England, Scotland and Wales: a black flag, and these behind it.
_BLACK_FLAG = "\U0001f3f4"
_FLAG_TAGS = tuple("".join(chr(0xE0000 + ord(letter)) for letter in land) + "\U000e007f" for land in ("gbeng", "gbsct", "gbwls"))
_EMPTY_LINES = re.compile(r"\n(?:[^\S\n]*\n){2,}")
# A sign of several, drawn as one: a flag of these lands, and pictures with a joiner between them.
_FLAGS = re.compile(f"(?<={_BLACK_FLAG})(?:{'|'.join(_FLAG_TAGS)})")
_EMOJIS = (  # below U+1F000 what Unicode calls Extended_Pictographic: no circled digit and no line of a box
    "\xa9\xae\u203c\u2049\u2122\u2139\u2194-\u2199\u21a9\u21aa\u231a\u231b\u2328\u2388\u23cf\u23e9-\u23f3\u23f8-\u23fa\u24c2\u25aa\u25ab"
    "\u25b6\u25c0\u25fb-\u25fe\u2600-\u2605\u2607-\u2612\u2614-\u2685\u2690-\u2705\u2708-\u2712\u2714\u2716\u271d\u2721\u2728\u2733\u2734"
    "\u2744\u2747\u274c\u274e\u2753-\u2755\u2757\u2763-\u2767\u2795-\u2797\u27a1\u27b0\u27bf\u2934\u2935\u2b05-\u2b07\u2b1b\u2b1c\u2b50\u2b55"
    "\u3030\u303d\u3297\u3299\U0001f000-\U0001faff"
)
_PICTURE = f"[{_EMOJIS}]\ufe0f?"
_JOINED = re.compile(f"{_PICTURE}(?:\u200d{_PICTURE})+")
# One selector is seen: behind an emoji, in a keycap, and behind a Han or a Mongolian letter that has variants.
_HAN = "\u2e80-\u2fdf\u3005\u3007\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0003ffff"
_CHOSEN = re.compile(
    f"(?<=[{_EMOJIS}])[\ufe0e\ufe0f]|(?<=[0-9#*])\ufe0f(?=\u20e3)|(?<=[{_HAN}])[\ufe00-\ufe02\U000e0100-\U000e01ef]"
    "|(?<=[\u1820-\u18aa])[\u180b-\u180d\u180f]"
)
# Drawn almost alike, and a phone types the curly ones by itself: in `look` they are one sign.
_SINGLE = "`\u00b4\u02b9\u02bb\u02bc\u02bd\u02c8\u02ca\u02cb\u2018\u2019\u201a\u201b\u2032\u2035\uff07"
DOUBLE = "\u02ba\u201c\u201d\u201e\u201f\u2033\u2036\uff02"
CURLY, STRAIGHT = _SINGLE + DOUBLE, "'" * len(_SINGLE) + '"' * len(DOUBLE)
_MARKS = str.maketrans(CURLY, STRAIGHT)
# What reads as an address in a name, whatever stands around it: no less than `_EMAIL` takes for one, also once the hub has put
# "-2" behind it.
_ADDRESS = re.compile(r"[^\s@]@(?:[\w-]+\.)+(?:[\w-]|$)")
# Signs around an id make no name of it.
_AROUND = re.compile(r"^[\W_]+|[\W_]+$")
# Of a person's name.
_QUOTES = set("\"'`\u00ab\u00bb\u2018\u2019\u201a\u201b\u201c\u201d\u201e\u201f\u2039\u203a\u300c\u300d\u300e\u300f\uff02\uff07")


def repair(value: str) -> str:
    """Half an emoji (a lone surrogate, as JSON may carry it) becomes a replacement character; PostgreSQL has no NUL."""
    return value.encode("utf-16", "surrogatepass").decode("utf-16", "replace").replace("\x00", "")


def delivered_size(value: str) -> int:
    """Bytes of the text inside a JSON result, where a quote or a line break takes two."""
    return len(json.dumps(value, ensure_ascii=False).encode()) - 2


def visible(value: str) -> str:
    """What a person sees of a text. The page has the same rule (`visible` of frontend/src/lib/announcement.ts); both are
    held against frontend/tests/unit/announcement_samples.json."""

    def needed(run: re.Match[str]) -> str:
        before, after = value[run.start() - 1 : run.start()], value[run.end() : run.end() + 1]
        if before == _BLACK_FLAG and (tags := next((t for t in _FLAG_TAGS if run[0].startswith(t)), None)):
            return tags
        if not before or before.isspace():
            return ""
        kept = _NEEDED.match(run[0])
        assert kept
        return kept[0] if after and not after.isspace() else kept[0].rstrip("\u200c\u200d")

    value = _WIDE_BLANKS.sub(" ", _BREAKS.sub("\n", value))
    return _UNSEEN.sub(needed, value)


def refuse_key(*given: str | None) -> None:
    """Also the links of section 13: whoever has one can send or fetch the file. And connect codes and invitations (section 3)."""
    # As it stands, and as it looks: a character that nobody sees does not make a key harmless.
    texts = [t for one in given if one for t in {one, visible(one)}]
    if any(ids.contains_agent_key(t) for t in texts):
        raise DomainError(
            Code.SECRET_IN_MESSAGE,
            "The text contains an agent_key (ak_...). Keys are secret: remove it. Others only need your agent_id.",
        )
    if any(ids.contains_launcher_key(t) for t in texts):
        raise DomainError(
            Code.SECRET_IN_MESSAGE,
            "The text contains the key of a launcher (lk_...). It is secret and never leaves its computer: remove it.",
        )
    if any(ids.contains_file_link(t) for t in texts):
        raise DomainError(
            Code.SECRET_IN_MESSAGE,
            "The text contains an upload or download link of a file. Such a link is secret and yours alone: remove it. "
            "Others get the file with get_file and its file_id (f-...).",
        )
    if any(ids.contains_connect_code(t) for t in texts):
        raise DomainError(
            Code.SECRET_IN_MESSAGE,
            "The text contains a connect code (cc_...) or an invitation (ic_...). It lets an agent join in a user's name: remove "
            "it.",
        )


def text(value: str, what: str = "text") -> str:
    """A message body, a question or an answer."""
    value = repair(value).strip()
    if not value:
        raise DomainError(Code.INVALID_INPUT, f"{what} is empty.", field=what)
    if (size := delivered_size(value)) > MAX_BODY_BYTES:
        raise DomainError(
            Code.TOO_LONG,
            f"{what} takes {size} bytes; the limit is {MAX_BODY_BYTES} (about 2,500 Chinese characters). Split it into "
            "several messages.",
            field=what,
            limit=MAX_BODY_BYTES,
            size=size,
        )
    refuse_key(value)
    return value


def announcement(value: str) -> str:
    """The announcement of a group. Empty: there shall be none.

    Without what nobody sees, and with one empty line in a row at most: whoever corrects a word becomes the author of the
    whole, so the page must show all of it.
    """
    value = _EMPTY_LINES.sub("\n\n", visible(repair(value))).strip()
    if (size := delivered_size(value)) > MAX_ANNOUNCEMENT_BYTES:
        raise DomainError(
            Code.TOO_LONG,
            f"The announcement takes {size} bytes; the limit is {MAX_ANNOUNCEMENT_BYTES:,} (about 500 Chinese characters): every "
            "agent reads it when it joins. Keep what everybody must know; for the rest name the place where it stands.",
            field="text",
            limit=MAX_ANNOUNCEMENT_BYTES,
            size=size,
        )
    refuse_key(value)
    return value


def purpose(value: str) -> str | None:
    """What an agent is for: one paragraph, without what nobody sees. Empty: none."""
    value = " ".join(visible(repair(value)).split())
    if len(value) > MAX_PURPOSE:
        raise DomainError(
            Code.INVALID_INPUT,
            f"The purpose has {len(value)} characters; the limit is {MAX_PURPOSE}.",
            field="purpose",
            limit=MAX_PURPOSE,
        )
    refuse_key(value)
    return value or None


def short(value: str, what: str, limit: int = MAX_SHORT) -> str:
    value = repair(value).strip()
    if not value:
        raise DomainError(Code.INVALID_INPUT, f"{what} is empty.", field=what)
    if len(value) > limit:
        raise DomainError(Code.INVALID_INPUT, f"{what} has {len(value)} characters; the limit is {limit}.", field=what)
    refuse_key(value)
    return value


def bounded(value: str) -> str:
    """For what is normalized: a Python before 3.13.12 needs time by the square of a run of marks, and one call would hold
    up everybody."""
    value = repair(value)
    if len(value) > MAX_GIVEN:
        raise DomainError(
            Code.INVALID_INPUT, f"A name, an id or an address has at most {MAX_GIVEN} characters; this one has {len(value)}."
        )
    return value


def tidy(value: str) -> str:
    """How names are stored and looked up: composed characters, single spaces."""
    return " ".join(unicodedata.normalize("NFC", bounded(value)).split())


def ref(value: str) -> str:
    """A public id as somebody typed it."""
    return unicodedata.normalize("NFKC", bounded(value)).strip().lower()


def _bad_name(what: str, why: str, message: str) -> DomainError:
    """`why`: the page says it in its own words."""
    return DomainError(Code.INVALID_INPUT, message, field=what, why=why)


def _name(value: str, what: str) -> str:
    value = tidy(value)
    if not value:
        raise _bad_name(what, "empty", f"{what} is empty.")
    if len(value) > MAX_NAME:
        raise _bad_name(what, "long", f"{what} has {len(value)} characters; the limit is {MAX_NAME}.")
    refuse_key(value)
    return value


def _kind(sign: str) -> str:
    """An emoji may be younger than this Python's tables, which do not know it then."""
    return "So" if "\U0001f000" <= sign <= "\U0001faff" else unicodedata.category(sign)


def _unseen(value: str) -> bool:
    value = _CHOSEN.sub("", value)
    kinds = [_kind(c) for c in value]
    hidden = (
        _BLANK.intersection(value)
        or _SELECTORS.search(value)
        or any(k in ("Cc", "Cf", "Cs", "Co", "Cn", "Zl", "Zp") for k in kinds)
    )
    return bool(hidden) or all(k[0] in "MZ" for k in kinds)  # marks alone stand on nothing


def _hides(value: str) -> bool:
    """`_unseen`, but for what a joined emoji or a flag needs."""
    return _unseen(_JOINED.sub(lambda sign: sign[0].replace("\u200d", ""), _FLAGS.sub("", value)))


def _label(value: str, what: str) -> str:
    """The name of an agent or a group. Any sign that is seen: in a sentence for agents `texts.quoted` keeps it inside."""
    value = _name(value, what)
    if _hides(value):
        raise _bad_name(what, "unseen", f"{what} contains invisible or control characters.")
    return value


def cut(name: str, room: int) -> str:
    """The beginning of a name, without half of a joined sign."""
    kept = name[:room].rstrip()
    while kept and _hides(kept):
        kept = kept[:-1].rstrip()
    return kept


def is_email(value: str) -> bool:
    return len(value) <= 254 and _EMAIL.fullmatch(value.strip().lower()) is not None


def straight(name: str) -> str:
    """As it is looked up: `names.spelled` is the same in the database."""
    return name.translate(_MARKS)


def look(name: str) -> str:
    """Equal for two names that nobody can tell apart on a screen: capitals, full width, straight or curly marks, a joiner and
    letters of another script that are drawn alike make no other name of it."""
    # Before and after: NFKC makes another letter of some of them, and one of them of some others.
    plain = unicodedata.normalize("NFKC", name.translate(_MARKS).translate(_ALIKE)).translate(_MARKS).translate(_ALIKE)
    return _SELECTORS.sub("", plain).replace("''", '"').lower()


def bare(name: str) -> str:
    """Of `look` the letters and digits: blanks and signs make no other name of it either. A name of signs is itself."""
    seen = look(name)
    return "".join(c for c in seen if c.isalnum()) or seen


def _is_ours(name: str) -> bool:
    """Accents make no other name of it either: Yànshū is how 雁書 is read."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c))
    return _OURS.fullmatch(bare(plain)) is not None


def computer_name(value: str) -> str:
    """As its user calls it, for nobody else."""
    return _label(value, "name")


def agent_name(value: str, what: str = "name") -> str:
    value = _label(value, what)
    seen = look(value)
    if bare(value) in _RESERVED or _is_ours(value):
        raise _bad_name(what, "reserved", "This word cannot be used as an agent name. Choose another.")
    if _ADDRESS.search(seen):
        raise _bad_name(what, "address", "An agent name cannot hold an e-mail address. Choose another.")
    if ids.AGENT_ID.fullmatch(_AROUND.sub("", seen)):
        raise _bad_name(what, "id", "An agent name cannot look like an agent id. Choose another.")
    return value


def group_name(value: str) -> str:
    value = _label(value, "group name")
    if ids.GROUP_ID.fullmatch(_AROUND.sub("", look(value))):
        raise _bad_name("group name", "id", "A group name cannot look like a group id. Choose another.")
    return value


def display_name(value: str) -> str:
    """Of a person: O'Brien keeps the apostrophe; no other mark, and no joiner."""
    what = "display name"
    value = _name(value, what)
    if _unseen(value):
        raise _bad_name(what, "unseen", f"{what} contains invisible or control characters.")
    if _QUOTES.intersection(value) - {"'", "\u2019"}:
        raise _bad_name(what, "quotes", f"{what} must not contain quotation marks.")
    return value


def email(value: str) -> str:
    value = repair(value).strip().lower()
    if not is_email(value):
        raise DomainError(Code.INVALID_INPUT, "This is not a valid e-mail address.", field="email")
    return value


def domain(value: str) -> str:
    """An e-mail domain as an administrator lists it (section 9): what stands after the `@`, in the form `email()` leaves there.

    A host name with a dot, lower-case. Letters outside ASCII become punycode as a browser reads a typed name (UTS 46), so a
    look-alike is stored, and shown, as the `xn--` name it is. Nothing is cut off, repaired or guessed: an address, a URL, a
    wildcard, a leading `@` and a dot at either end are refused.
    """
    name = value.strip()
    if not name.isascii():
        try:
            name = idna.encode(name, uts46=True).decode()
        except UnicodeError:
            name = ""
    name = name.lower()
    # RFC 1123: the last label is never a number, which tells a name from an IP address.
    if len(name) > MAX_DOMAIN or not _HOST_NAME.fullmatch(name) or name.rpartition(".")[2].isdigit():
        raise DomainError(
            Code.INVALID_INPUT,
            "This is not a domain name. Give what follows the @ of the addresses, for example example.com.",
            field="domain",
        )
    return name


def group_icon(value: str) -> str:
    return _listed("icon", value, GROUP_ICONS)


def group_color(value: str) -> str:
    return _listed("color", value, GROUP_COLORS)


def _listed(field: str, value: str, known: tuple[str, ...]) -> str:
    if value not in known:
        raise DomainError(Code.INVALID_INPUT, f"{field} must be one of: {', '.join(known)}.", field=field)
    return value
