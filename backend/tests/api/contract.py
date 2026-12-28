"""The web UI's own declarations as the measure of the API's answers (doc/architecture.md, section 8).

`frontend/src/api/types.ts` is the source of field shapes and `frontend/src/api/index.ts` lists every route the page
calls with the type it expects. Both files are read as they are, so a change on either side fails a test here.
Only the small part of TypeScript that those two files use is understood; anything else raises `Unsupported`.
"""

import re
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import datetime
from functools import cache
from pathlib import Path
from typing import Any

FRONTEND_API = Path(__file__).parents[3] / "frontend/src/api"
# The page's texts: <language>/<namespace>.json (section 15).
CATALOGUES = FRONTEND_API.parent / "locales"

_TOKEN = re.compile(
    r"\s*(?:(?P<name>[A-Za-z_$][\w$]*)|'(?P<single>[^']*)'|\"(?P<double>[^\"]*)\"|(?P<mark>[{}\[\]()<>|,;:?=&.]))"
)
_COMMENT = re.compile(r"/\*.*?\*/|//[^\n]*", re.DOTALL)
_PRIMITIVES = {"string": str, "boolean": bool}
# Rule of types.ts that no type carries: instants are ISO 8601 with an offset.
_INSTANT_FIELD = re.compile(r"(^|_)at$")
_OFFSET = re.compile(r"(Z|[+-]\d\d:\d\d)$")


class Unsupported(Exception):
    """TypeScript this reader does not know: teach it, do not skip the check."""


@dataclass(frozen=True)
class Field:
    type: Any
    optional: bool


@dataclass(frozen=True)
class Interface:
    params: tuple[str, ...]
    bases: tuple[Any, ...]
    fields: dict[str, Field] = field(hash=False)


class _Parser:
    def __init__(self, source: str) -> None:
        text = _COMMENT.sub(" ", source)
        self.tokens: list[tuple[str, str]] = []
        position = 0
        while position < len(text.rstrip()):
            match = _TOKEN.match(text, position)
            if not match:
                raise Unsupported(f"cannot read: {text[position : position + 40]!r}")
            kind = match.lastgroup or ""
            self.tokens.append(("text" if kind in ("single", "double") else kind, match[kind]))
            position = match.end()
        self.at = 0

    def peek(self, offset: int = 0) -> tuple[str, str]:
        return self.tokens[self.at + offset] if self.at + offset < len(self.tokens) else ("end", "")

    def take(self, value: str | None = None) -> str:
        kind, found = self.peek()
        if value is not None and (kind == "text" or found != value):
            raise Unsupported(f"expected {value!r}, found {found!r}")
        self.at += 1
        return found

    def has(self, value: str) -> bool:
        kind, found = self.peek()
        if kind != "text" and found == value:
            self.at += 1
            return True
        return False

    def union(self) -> Any:
        self.has("|")
        parts = [self.postfix()]
        while self.has("|"):
            parts.append(self.postfix())
        return parts[0] if len(parts) == 1 else ("union", tuple(parts))

    def postfix(self) -> Any:
        found = self.primary()
        while self.peek() == ("mark", "["):
            self.take("[")
            if self.has("]"):
                found = ("array", found)
            elif self.has("keyof"):
                # `(typeof TABLE)[keyof typeof TABLE]`: any of the table's lists.
                self.take("typeof")
                if found != ("typeof", self.take()):
                    raise Unsupported("keyof of another constant than the one it indexes")
                self.take("]")
                found = ("lists", found[1])
            else:
                self.take("number")
                self.take("]")
                found = ("element", found)
        return found

    def primary(self) -> Any:
        kind, value = self.peek()
        self.at += 1
        if kind == "text":
            return ("literal", value)
        if value == "(":
            inner = self.union()
            self.take(")")
            return inner
        if value == "{":
            return ("object", self.fields())
        if kind != "name":
            raise Unsupported(f"a type cannot start with {value!r}")
        if value == "typeof":
            return ("typeof", self.take())
        arguments: list[Any] = []
        if self.has("<"):
            arguments.append(self.union())
            while self.has(","):
                arguments.append(self.union())
            self.take(">")
        return ("named", value, tuple(arguments))

    def fields(self) -> dict[str, Field]:
        """After the opening brace, through the closing one."""
        found: dict[str, Field] = {}
        while not self.has("}"):
            name = self.take()
            optional = self.has("?")
            self.take(":")
            found[name] = Field(self.union(), optional)
            while self.has(";") or self.has(","):
                pass
        return found


class Types:
    """`problems("GroupOut", value)` lists what differs from that type: missing, unknown and wrongly typed fields."""

    def __init__(self, source: str) -> None:
        self.aliases: dict[str, Any] = {}
        self.interfaces: dict[str, Interface] = {}
        self.constants: dict[str, tuple[str, ...]] = {}
        # `const NAME = { key: [...], ... } as const`: a list per key.
        self.tables: dict[str, dict[str, tuple[str, ...]]] = {}
        parser = _Parser(source)
        while parser.peek()[0] != "end":
            self._declaration(parser)

    def _declaration(self, parser: _Parser) -> None:
        parser.has("export")
        keyword = parser.take()
        name = parser.take()
        if keyword == "type":
            parser.take("=")
            self.aliases[name] = parser.union()
        elif keyword == "interface":
            params: list[str] = []
            if parser.has("<"):
                params.append(parser.take())
                while parser.has(","):
                    params.append(parser.take())
                parser.take(">")
            bases: list[Any] = []
            if parser.has("extends"):
                bases.append(parser.postfix())
                while parser.has(","):
                    bases.append(parser.postfix())
            parser.take("{")
            self.interfaces[name] = Interface(tuple(params), tuple(bases), parser.fields())
        elif keyword == "const":
            parser.take("=")
            if parser.has("{"):
                table: dict[str, tuple[str, ...]] = {}
                while not parser.has("}"):
                    key = parser.take()
                    parser.take(":")
                    table[key] = self._list(parser)
                    parser.has(",")
                self.tables[name] = table
            else:
                self.constants[name] = self._list(parser)
            parser.take("as")
            parser.take("const")
        else:
            raise Unsupported(f"declaration {keyword} {name}")
        parser.has(";")

    @staticmethod
    def _list(parser: _Parser) -> tuple[str, ...]:
        parser.take("[")
        values: list[str] = []
        while not parser.has("]"):
            values.append(parser.take())
            parser.has(",")
        return tuple(values)

    def parse(self, expression: str) -> Any:
        return _Parser(expression).union()

    def problems(self, expression: str, value: object) -> list[str]:
        return list(self._check(self.parse(expression), value, "$", {}))

    def fields_of(self, name: str, bound: dict[str, Any] | None = None) -> dict[str, Field]:
        """Its own and inherited fields, with the type parameters filled in."""
        return dict(self._fields(("named", name, ()), bound or {}))

    def _fields(self, kind: Any, bound: dict[str, Any]) -> Iterator[tuple[str, Field]]:
        if kind[0] == "object":
            for name, declared in kind[1].items():
                yield name, Field(self._bind(declared.type, bound), declared.optional)
            return
        _, name, arguments = kind
        found = self.interfaces.get(name)
        if found is None:
            raise Unsupported(f"{name} is not an interface")
        inner = dict(zip(found.params, (self._bind(a, bound) for a in arguments), strict=True))
        for base in found.bases:
            yield from self._fields(self._bind(base, inner), {})
        for field_name, declared in found.fields.items():
            yield field_name, Field(self._bind(declared.type, inner), declared.optional)

    def _bind(self, kind: Any, bound: dict[str, Any]) -> Any:
        """Replaces type parameters by what they stand for."""
        if not bound:
            return kind
        match kind:
            case ("named", name, ()) if name in bound:
                return bound[name]
            case ("named", name, arguments):
                return ("named", name, tuple(self._bind(a, bound) for a in arguments))
            case ("union", parts):
                return ("union", tuple(self._bind(p, bound) for p in parts))
            case ("array" | "element", inner):
                return (kind[0], self._bind(inner, bound))
            case ("object", fields):
                return ("object", {n: Field(self._bind(f.type, bound), f.optional) for n, f in fields.items()})
        return kind

    def _check(self, kind: Any, value: object, where: str, bound: dict[str, Any]) -> Iterator[str]:
        match kind:
            case ("literal", wanted):
                if value != wanted:
                    yield f"{where}: {value!r} is not {wanted!r}"
            case ("union", parts):
                tries = [list(self._check(part, value, where, bound)) for part in parts]
                if all(tries):
                    closest = min(tries, key=lambda found: len(found))
                    yield f"{where}: fits no alternative ({'; '.join(closest)})"
            case ("array", inner):
                if not isinstance(value, list):
                    yield f"{where}: {_kind(value)} is not a list"
                    return
                for number, item in enumerate(value):
                    yield from self._check(inner, item, f"{where}[{number}]", bound)
            case ("element", ("typeof", name)):
                if value not in self.constants[name]:
                    yield f"{where}: {value!r} is none of {name}"
            case ("element", ("lists", name)):
                if not any(value in entries for entries in self.tables[name].values()):
                    yield f"{where}: {value!r} is in no list of {name}"
            case ("object", _):
                yield from self._object(dict(self._fields(kind, bound)), value, where)
            case ("named", name, arguments):
                yield from self._named(name, arguments, value, where, bound)
            case _:
                raise Unsupported(str(kind))

    def _named(self, name: str, arguments: tuple[Any, ...], value: object, where: str, bound: dict[str, Any]) -> Iterator[str]:
        if name in bound:
            yield from self._check(bound[name], value, where, {})
        elif name == "null":
            if value is not None:
                yield f"{where}: {_kind(value)} is not null"
        elif name == "unknown":
            return
        elif name == "number":
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                yield f"{where}: {_kind(value)} is not a number"
        elif name in _PRIMITIVES:
            if not isinstance(value, _PRIMITIVES[name]):
                yield f"{where}: {_kind(value)} is not a {name}"
        elif name == "Record":
            if not isinstance(value, dict):
                yield f"{where}: {_kind(value)} is not an object"
                return
            for key, item in value.items():
                yield from self._check(arguments[1], item, f"{where}.{key}", bound)
        elif name in self.aliases:
            yield from self._check(self.aliases[name], value, where, {})
        elif name in self.interfaces:
            yield from self._object(dict(self._fields(("named", name, arguments), bound)), value, where)
        else:
            raise Unsupported(f"unknown type {name}")

    def _object(self, fields: dict[str, Field], value: object, where: str) -> Iterator[str]:
        if not isinstance(value, dict):
            yield f"{where}: {_kind(value)} is not an object"
            return
        for name in value.keys() - fields.keys():
            yield f"{where}.{name}: not in the type"
        for name, declared in fields.items():
            if name not in value:
                if not declared.optional:
                    yield f"{where}.{name}: missing"
                continue
            yield from self._check(declared.type, value[name], f"{where}.{name}", {})
            if _INSTANT_FIELD.search(name) and isinstance(value[name], str):
                yield from _instant(value[name], f"{where}.{name}")


def _instant(value: str, where: str) -> Iterator[str]:
    try:
        datetime.fromisoformat(value)
    except ValueError:
        yield f"{where}: {value!r} is not an ISO 8601 instant"
        return
    if not _OFFSET.search(value):
        yield f"{where}: {value!r} has no offset"


def _kind(value: object) -> str:
    return "null" if value is None else type(value).__name__


@cache
def types() -> Types:
    return Types((FRONTEND_API / "types.ts").read_text())


# --- the routes the page calls ---

_CALL = re.compile(
    r"http\.(?P<method>get|post|put|patch|delete)(?:<(?P<type>(?:[^<>]|<[^<>]*>)*)>)?\(\s*(?P<quote>['`])(?P<path>.*?)(?P=quote)"
)
_PLACEHOLDER = re.compile(r"\$\{[^}]*\}")


@dataclass(frozen=True)
class ClientRoute:
    method: str
    template: str  # as index.ts writes it
    type: str | None  # None: the page expects no content

    @property
    def pattern(self) -> re.Pattern[str]:
        parts = _PLACEHOLDER.split(self.template)
        return re.compile("[^/]+".join(re.escape(part) for part in parts))

    def sample(self, value: str = "x") -> str:
        return _PLACEHOLDER.sub(value, self.template)


@cache
def client_routes() -> tuple[ClientRoute, ...]:
    """Every `http.<method>` call of index.ts."""
    source = _COMMENT.sub(" ", (FRONTEND_API / "index.ts").read_text())
    return tuple(ClientRoute(m["method"].upper(), m["path"], m["type"]) for m in _CALL.finditer(source))


def expected(method: str, path: str) -> ClientRoute | None:
    """What the page expects of this call; None if the page never makes it."""
    return next((r for r in client_routes() if r.method == method and r.pattern.fullmatch(path)), None)
