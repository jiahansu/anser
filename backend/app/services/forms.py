"""What a form of questions is (section 4): what an agent may pass, the text it prints, the text its messages carry, and
what counts as an answer. Pure: no database.

A plain question (`text`, `options`) is no form: `take` gives None and nothing here touches it.
"""

import json
import re
from collections.abc import Mapping, Sequence
from typing import Any, TypedDict

from app.errors import Code, DomainError
from app.services import checks

MAX_QUESTIONS = 6
MAX_OPTIONS = 6
MAX_OPTION = 80
_MAX_GIVEN_OPTIONS = 50
# Of a form as its message carries it: whoever picks everything still has room to write within one result.
MAX_FORM_BYTES = 5000
# Of all answers together, as the agent gets them. Less than a message: the questions' own text travels with them.
MAX_ANSWERS_BYTES = 7000
# Of a question, repeated beside its answer: a run of a standing agent starts with an empty context.
MAX_ECHO = 100
# Choices that are the hub's own travel as these codes; the page words them. `FIXED_CHOICES` in types.ts.
FIXED = {"yes_no": ("yes", "no"), "agree_disagree": ("agree", "disagree")}
TEMPLATES = (*FIXED, "pick_one", "pick_several", "short_answer")
SKIPPED = "-"
# Beside the answers of a form, where a plain answer has `texts.NOTE_ANSWER`. `inbox.cost` counts it.
NOTE = (
    "From the person you asked, signed in. Closed: no resolve_question. `own_words` adds to what was picked; "
    "without `picked` it is the whole answer. `skipped`: left out, assume nothing."
)

# What a question's parts may be called; the CLIs' own dialogs among them. Anything else is refused by name.
_NAMES = {
    "question": "question", "text": "text", "description": "details", "template": "template", "options": "options",
    "optional": "optional", "required": "required",
    "multiSelect": "several", "multi_select": "several", "is_multi_select": "several",
}  # fmt: skip
# Decoration of those dialogs: nothing is lost without it.
_IGNORED = ("header", "id")

# How people say a fixed choice: in a terminal, and agents that write a template's own two out as `options`. A closed list.
_YES = ("yes", "y", "ok", "okay", "是", "是的", "好", "好的", "可以", "要")
_NO = ("no", "n", "否", "不", "不是", "不好", "不要", "不可以", "不行", "不用")
_SAID = {
    "yes": _YES,
    "no": _NO,
    "agree": ("agree", "agreed", "同意", "approve", "核准", "批准", *_YES),
    "disagree": ("disagree", "不同意", "reject", "拒絕", "拒绝", *_NO),
}


class Option(TypedDict):
    label: str
    description: str | None


class Question(TypedDict):
    question: str | None  # None: the row's `text` is it, and this is the only one
    template: str
    options: list[Option]
    optional: bool


class Answer(TypedDict):
    picked: list[str]  # labels, in the order asked
    own_words: str | None  # the whole answer when nothing is picked, else a remark


# --- what an agent asks ---


def take(text: str, *, template: str | None = None, options: Any = (), questions: Any = ()) -> list[Question] | None:
    """None: a plain question. `text` has been checked. The three others are looked at here, as they were sent."""
    if questions:
        for name, given in (("template", template), ("options", options)):
            if given:
                raise _wrong(f"With `questions`, `{name}` belongs in each question.", field=name)
        if isinstance(questions, (str, Mapping)):
            questions = [questions]
        if not isinstance(questions, Sequence):
            raise _wrong("`questions` must be a list.")
        if len(questions) > MAX_QUESTIONS:
            raise _wrong(
                f"{len(questions)} questions; one form holds {MAX_QUESTIONS}. Ask first what you cannot decide yourself.",
                limit=MAX_QUESTIONS,
            )
        form = _unmarked([_question(number, given) for number, given in enumerate(questions, 1)])
        if len(form) == 1 and form[0]["question"] == text:
            form[0]["question"] = None
    elif template or (isinstance(options, Sequence) and any(isinstance(o, Mapping) for o in options)):
        form = _unmarked([_made(None, None, template, options, several=False, optional=False)])
    else:
        return None
    if (size := checks.delivered_size(body(text, form))) > MAX_FORM_BYTES:
        raise DomainError(
            Code.TOO_LONG,
            f"The form takes {size} bytes; the limit is {MAX_FORM_BYTES} (about 1,600 Chinese characters). Send the background "
            "with send_message first, or ask the rest later.",
            field="questions" if questions else "text",
            limit=MAX_FORM_BYTES,
            size=size,
        )
    choices = [s for q in form for o in q["options"] for s in (o["label"], o["description"])]
    checks.refuse_key(*(q["question"] for q in form), *choices)
    return form


def plain_options(given: Any) -> list[str]:
    """Of a plain question: texts, and numbers as their digits."""
    if not isinstance(given, Sequence) or isinstance(given, str):
        raise _wrong("`options` must be a list.", field="options")
    _not_endless(given, None)
    return [_words(one, None) for one in given]


# "1. Which way?", "A) Train", "2: Bus": the hub numbers and letters by itself. Before a digit it is no mark: "1.4.0".
_OWN_NUMBER = re.compile(r"(?:第\s*)?[(（]?Q?(\d)(?:\s*[題题])?\s*[.)）、:：](?!\d)\s*", re.IGNORECASE)
_OWN_LETTER = re.compile(r"[(（]?([A-F1-6])\s*[.)）、:：](?!\d)\s*")
_ELSE = re.compile(r"(?:others?|其他|其它)\s*(?:[(（:：,，].*)?", re.IGNORECASE | re.DOTALL)


def _unmarked(form: list[Question]) -> list[Question]:
    """Without the numbers and letters an agent wrote itself, where all are there and in order, and without its own "Other":
    own words are always possible."""
    asked = _without(_OWN_NUMBER, [question["question"] or "" for question in form])
    for question, text in zip(form, asked, strict=True):
        question["question"] = text or None
        if question["template"] in FIXED:
            continue
        labels = _without(_OWN_LETTER, [option["label"] for option in question["options"]])
        options = [Option(label=s, description=o["description"]) for s, o in zip(labels, question["options"], strict=True)]
        kept = [option for option in options if not _ELSE.fullmatch(option["label"])]
        question["options"] = kept if len(kept) > 1 else options
    return form


def _without(mark: re.Pattern[str], given: list[str]) -> list[str]:
    """The texts without their marks: only when each has the one of its place, and they stay apart without them."""
    found = [mark.match(text) for text in given]
    bare = [text[m.end() :] if m else "" for text, m in zip(given, found, strict=True)]
    places = [m and (int(m[1]) if m[1].isdigit() else ord(m[1]) - 64) for m in found]
    return bare if all(bare) and len(set(bare)) == len(bare) and places == list(range(1, len(given) + 1)) else given


def _question(number: int, given: Any) -> Question:
    given = {"question": given} if isinstance(given, str) else given
    if not isinstance(given, Mapping):
        raise _wrong('It must be an object, for example {"question": "Which port?"}.', number)
    if unknown := [str(key) for key in given if key not in _NAMES and key not in _IGNORED]:
        raise _wrong(f"It cannot have {unknown[0][:40]}. A question has: question, template, options, optional.", number)
    known = {_NAMES[key]: value for key, value in given.items() if key in _NAMES and value is not None}
    asked, also, details = (checks.repair(str(known.get(key) or "")).strip() for key in ("question", "text", "details"))
    if not asked and not also:
        raise _wrong("`question`, its text, is missing.", number)
    text = "\n".join(dict.fromkeys(part for part in (asked, also, details) if part))
    flags = {name: _flag(name, known.get(name), number) for name in ("several", "optional", "required")}
    return _made(
        number,
        text,
        known.get("template"),
        known.get("options") or (),
        several=flags["several"] is True,
        optional=flags["optional"] is True or flags["required"] is False,
    )


def _flag(name: str, given: Any, number: int) -> bool | None:
    """True and false also as text: a flag that is dropped in silence asks something else than was meant."""
    if given is None or isinstance(given, bool):
        return given
    if isinstance(given, str) and given.strip().lower() in ("true", "false"):
        return given.strip().lower() == "true"
    called = {"several": "multiSelect"}.get(name, name)
    raise _wrong(f"`{called}` must be true or false.", number)


def _made(number: int | None, text: str | None, template: Any, given: Any, *, several: bool, optional: bool) -> Question:
    template = str(template or "").strip()
    if template and template not in TEMPLATES:
        raise _wrong(f"There is no template {template[:40]}. Use one of {', '.join(TEMPLATES)}.", number, field="template")
    options = _options(given, number)
    if template in FIXED:
        if not options or _written_out(template, options):
            options, several = [], False
        elif template == "agree_disagree":
            # Never a list of its own: the page says beside these two that they approve nothing.
            raise _wrong(
                "Template agree_disagree brings its own two choices: pass no `options`. For other choices use pick_one.",
                number,
                field="options",
            )
    if options:
        template = "pick_several" if several or template == "pick_several" else "pick_one"
    elif several or template in ("pick_one", "pick_several"):
        raise _wrong(
            f'Template {template or "pick_several"} needs `options`, for example [{{"label": "Unit"}}, {{"label": "Browser"}}].',
            number,
            field="options",
        )
    template = template or "short_answer"
    options = options or [Option(label=code, description=None) for code in FIXED.get(template, ())]
    return Question(question=text, template=template, options=options, optional=optional)


def _written_out(template: str, options: Sequence[Option]) -> bool:
    """The template's own two, in the agent's words: nothing but them, and both."""
    codes = {
        code for o in options for code in FIXED[template] if not o["description"] and _plain(o["label"]).strip() in _SAID[code]
    }
    return len(options) == 2 and codes == set(FIXED[template])


def _options(given: Any, number: int | None) -> list[Option]:
    if not isinstance(given, Sequence) or isinstance(given, str):
        raise _wrong("`options` must be a list.", number, field="options")
    _not_endless(given, number)
    found: dict[str, Option] = {}
    for one in given:
        one = one if isinstance(one, Mapping) else {"label": one}
        label = _words(one.get("label", one.get("text")), number)
        about = _words(one.get("description") or "", number)
        if not label:
            raise _wrong("Every option needs a `label`, a text.", number, field="options")
        for what, value, limit in (("label", label, MAX_OPTION), ("description", about, checks.MAX_SHORT)):
            if len(value) > limit:
                raise _wrong(
                    f"The {what} of an option has {len(value)} characters; the limit is {limit}.",
                    number,
                    field="options",
                    limit=limit,
                )
        found.setdefault(label, Option(label=label, description=about or None))
    if len(found) > MAX_OPTIONS:
        raise _too_many_options(number)
    return list(found.values())


def _not_endless(given: Sequence[Any], number: int | None) -> None:
    """Before each is looked at. Repeats count once, so more than MAX_OPTIONS may come."""
    if len(given) > _MAX_GIVEN_OPTIONS:
        raise _too_many_options(number)


def _too_many_options(number: int | None) -> DomainError:
    return _wrong(f"At most {MAX_OPTIONS} options; own words are always possible.", number, field="options", limit=MAX_OPTIONS)


def _words(given: Any, number: int | None) -> str:
    """A text on one line. A number is its digits; null, true or a list is no choice."""
    if isinstance(given, bool) or not isinstance(given, (str, int, float)):
        raise _wrong("Every option needs a `label`, a text.", number, field="options")
    return " ".join(checks.repair(str(given)).split())


# --- as text ---

# The hub's own words in what an agent prints for its user. In Chinese when the form is, and in its writing: the user reads
# one language, and the agent has nothing to translate. Fixed choices as on the page (`question.fixed.*`).
_PRINTED = {
    "en": {
        "yes": "yes", "no": "no", "agree": "agree", "disagree": "disagree",
        "marks": " ({})", "comma": ", ", "colon": ": ",
        "several": "one or more", "why": "if you disagree, say why", "optional": "optional",
        "one": "Answer here with a letter or in your own words, or on {url}.",
        "words": "Answer here, or on {url}.",
        "many": 'Answer here by number, for example "{example}", or on {url}. The first complete answer counts.',
        "text": "your answer",
    },
    "zh": {
        "yes": "是", "no": "否", "agree": "同意", "disagree": "不同意",
        "marks": "（{}）", "comma": "，", "colon": "：",
        "several": "可以選好幾個", "why": "不同意的話，請寫原因", "optional": "選填",
        "one": "在這裡用代號或自己的話回答，或到 {url} 回答。",
        "words": "在這裡回答，或到 {url} 回答。",
        "many": "在這裡依題號回答，例如「{example}」，或到 {url} 回答。先答完的那一邊算數。",
        "text": "你的回答",
    },
    "zh-hans": {
        "yes": "是", "no": "否", "agree": "同意", "disagree": "不同意",
        "marks": "（{}）", "comma": "，", "colon": "：",
        "several": "可以多选", "why": "如果不同意，请写原因", "optional": "选填",
        "one": "在这里用代号或自己的话回答，或到 {url} 回答。",
        "words": "在这里回答，或到 {url} 回答。",
        "many": "在这里按题号回答，例如“{example}”，或到 {url} 回答。以先答完的为准。",
        "text": "你的回答",
    },
}  # fmt: skip
_HAN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")
# Letters only: the dot of a list, "・", stands among them, and Chinese texts have it, too.
_KANA = re.compile(r"[\u3041-\u3096\u30a1-\u30fa]")


def _language(whole: str) -> str:
    """Which writing: by the characters that only one of the two old national sets has. As many of each, or none: Traditional."""
    han = set() if _KANA.search(whole) else set(_HAN.findall(whole))
    if not han:
        return "en"

    def written_in(charset: str) -> set[str]:
        return {c for c in han if c.encode(charset, "ignore")}

    simplified, traditional = written_in("gb2312"), written_in("big5")
    return "zh-hans" if len(simplified - traditional) > len(traditional - simplified) else "zh"


def body(text: str, form: Sequence[Question]) -> str:
    """Of the message that asks: for the search, history and other clients. No word of the hub's own, but the letters that the
    terminal showed: an answer may name one."""
    return "\n".join(_lines(text, form, None))


def printed(text: str, form: Sequence[Question], url: str) -> str:
    """What the agent writes to its user, numbered as on the page."""
    whole = body(text, form)
    ours = _PRINTED[_language(whole)]
    if len(form) == 1:
        how = ours["one" if form[0]["options"] else "words"]
    else:
        example = next((f"{n} A" for n, question in enumerate(form, 1) if lettered(question)), f"1 {ours['text']}")
        how = ours["many"].replace("{example}", example)
    return "\n".join([*_lines(text, form, ours), "", how.replace("{url}", f"{url}/todo")])


def _lines(text: str, form: Sequence[Question], ours: Mapping[str, str] | None) -> list[str]:
    """`ours`: the hub's words, for the terminal."""
    lines = [text]
    alone = form[0]["question"] is None
    if not alone:
        lines.append("")
    for number, question in enumerate(form, 1):
        kind = question["template"]
        about = ""
        if ours:
            asks = (("several", kind == "pick_several"), ("why", kind == "agree_disagree"), ("optional", question["optional"]))
            if marks := [ours[mark] for mark, on in asks if on]:
                about = ours["marks"].format(ours["comma"].join(marks))
        if alone:
            lines[0] += about
        else:
            first, *more = question["question"].split("\n")  # type: ignore[union-attr]
            lines += [f"{number}. {first}{about}", *(f"   {line}" for line in more)]
        if kind in FIXED and not ours:
            continue
        for n, option in enumerate(question["options"]):
            mark = f"{chr(65 + n)})" if lettered(question) else "-"
            label = ours[option["label"]] if ours and kind in FIXED else option["label"]
            about = f"{ours['colon'] if ours else ': '}{option['description']}" if option["description"] else ""
            lines.append(f"{'' if alone else '   '}{mark} {label}{about}")
    return lines


def lettered(question: Question) -> bool:
    """No letters where a label is a letter itself: "B" would be two things. The same rule: `lettered` in lib/forms.ts."""
    return bool(question["options"]) and not any(re.fullmatch("[A-Za-z]", o["label"]) for o in question["options"])


# --- answers ---


def from_page(form: Sequence[Question], given: Sequence[Answer]) -> list[Answer]:
    """The page offers only what is there: what it could not have sent is a broken request."""
    _same_number(form, given)
    found = []
    for question, answer in zip(form, given, strict=True):
        picked = [o["label"] for o in question["options"] if o["label"] in answer["picked"]]
        if len(picked) != len(answer["picked"]) or (len(picked) > 1 and question["template"] != "pick_several"):
            raise _bad_answers("An answer picks what its question does not offer.")
        found.append(Answer(picked=picked, own_words=checks.repair(answer["own_words"] or "").strip() or None))
    return _complete(form, found)


def from_terminal(form: Sequence[Question], given: Any) -> list[Answer]:
    """As the agent reports it, one text per question, in the shapes models send. What was said stays as it was said unless
    every part of it is understood."""
    given = given if isinstance(given, Sequence) and not isinstance(given, str) else [given]
    _same_number(form, given)
    said = [checks.repair(_text(number, one)).strip() for number, one in enumerate(given, 1)]
    refuse_places(said, len(form))
    # Before anything reads them: whoever sends a megabyte must not hold up everybody.
    _fits(sum(map(checks.delivered_size, said)))
    return _complete(form, [_understood(number, *one) for number, one in enumerate(zip(form, said, strict=True), 1)])


def refuse_places(said: Sequence[str], count: int = 1) -> None:
    """The call that the hub wrote out for the agent, sent as it stood."""
    if any(re.fullmatch(rf"<([1-{count}]|their words)>", text.strip()) for text in said):
        raise _bad_answers("Fill every <place> with what your user said. If your user has not answered yet, wait.")


def _text(number: int, given: Any) -> str:
    """Also null, a number, a list of choices, and the shape in which the hub itself gives answers."""
    if isinstance(given, str):
        return given
    if given is None:
        return ""
    if isinstance(given, bool):
        return "yes" if given else "no"
    if isinstance(given, (int, float)):
        return str(given)
    if isinstance(given, Sequence) and not any(isinstance(one, (Mapping, list)) for one in given):
        return ", ".join(_text(number, one) for one in given)
    if isinstance(given, Mapping) and given.keys() & {"picked", "own_words", "skipped"}:
        parts = [_text(number, given.get(name)) for name in ("picked", "own_words")]
        return ": ".join(part for part in parts if part)
    raise _bad_answers(f'Answer {number} must be a text, for example "B" or "A, C".', question=number)


# A choice in what somebody typed: a letter the hub printed, a label or its printed line, or a word for a fixed choice.
# Around it may stand marks, between two of them a comma or "and", after it a remark. A blank alone begins no remark:
# "A new one" is not choice A. Read from left to right, once: nothing in here can be made slow.
_OPENS, _CLOSES = " \t\n([<{\"'*`「『【《“‘", ")]>}\"'*`」』】》”’"
_BETWEEN = " ,;/&+\n、"
_AND = ("and", "和", "跟", "與", "与", "及", "以及", "還有", "还有")
_BUT = ("but", "但", "不過", "不过")
_DASHES = "-\u2013\u2014"
_NUMBER = re.compile(r"(?:第 ?)?(\d)(?!\d) ?[題题]?[.):,、]? *")
# Full width to ASCII, one character for one: a place in this text is the same place in what was typed.
_NARROW = {n: n - 0xFEE0 for n in range(0xFF01, 0xFF5F)} | {0x3000: 0x20}


def _plain(text: str) -> str:
    text = text.translate(_NARROW)
    return "".join(" " if c.isspace() and c != "\n" else low if len(low := c.lower()) == 1 else c for c in text)


def _understood(number: int, question: Question, said: str) -> Answer:
    found = _read(question, said)
    # "1 B": the question's own number in front. Not when only own words follow: those stay whole.
    if not found and (m := _NUMBER.match(said.translate(_NARROW))) and int(m[1]) == number:
        found = _read(question, said[m.end() :])
    return found or Answer(picked=[], own_words=said or None)


def _read(question: Question, said: str) -> Answer | None:
    """None: the words are the person's own, as a whole."""
    plain = _plain(said)
    found: list[int] = []
    at = 0
    while hit := _choice_at(question, plain, _next(plain, at) if found else at):
        found.append(hit[0])
        at = hit[1]
        if question["template"] != "pick_several":
            break
    if not found or (remark := _remark(said, plain, at)) is None:
        return None
    if _only_choice(question, remark) in found:
        remark = ""  # "SQLite (B)"
    if remark and _names_another(question, remark, found):
        return None
    return Answer(picked=[o["label"] for n, o in enumerate(question["options"]) if n in found], own_words=remark or None)


def _choice_at(question: Question, plain: str, at: int) -> tuple[int, int] | None:
    """Which option stands there, and where it ends."""
    while at < len(plain) and plain[at] in _OPENS:
        at += 1
    hit = _name_at(question, plain, at) or _letter_at(question, plain, at)
    if hit is None:
        return None
    n, end = hit
    while end < len(plain) and plain[end] in _CLOSES:
        end += 1
    return n, end


def _name_at(question: Question, plain: str, at: int, only: int | None = None) -> tuple[int, int] | None:
    """Longest first: "A plan" before the letter, "Unit, fast" before "Unit"."""
    for name, n in _names(question):
        if (only is None or n == only) and plain.startswith(name, at) and _ends(plain, at + len(name)):
            return n, at + len(name)
    return None


def _letter_at(question: Question, plain: str, at: int) -> tuple[int, int] | None:
    n = ord(plain[at]) - 97 if at < len(plain) else -1
    if not lettered(question) or not 0 <= n < len(question["options"]) or not _ends(plain, at + 1):
        return None
    # "B) SQLite" as it was printed, else the letter alone.
    after = at + 1
    while after < len(plain) and plain[after] in ").: ":
        after += 1
    return _name_at(question, plain, after, only=n) or (n, at + 1)


def _only_choice(question: Question, words: str) -> int | None:
    plain = _plain(words)
    hit = _choice_at(question, plain, 0)
    return hit[0] if hit and not plain[hit[1] :].strip(" .!") else None


def _names(question: Question) -> list[tuple[str, int]]:
    names = []
    for n, option in enumerate(question["options"]):
        names.append((_plain(option["label"]), n))
        if option["description"]:
            # As printed: in English with a blank after the colon, in Chinese without.
            names += [(_plain(f"{option['label']}{colon}{option['description']}"), n) for colon in (": ", "：")]
        if question["template"] in FIXED:
            names += [(word, n) for word in _SAID[option["label"]]]
    return sorted(names, key=lambda name: -len(name[0]))


def _ends(plain: str, at: int) -> bool:
    """A word ends there. Chinese has no blanks: a word for "and" may follow at once."""
    return (
        at >= len(plain)
        or not (plain[at].isalnum() or plain[at] == "_")
        or plain.startswith(("和", "跟", "與", "与", "及", "但"), at)
    )


def _next(plain: str, at: int) -> int:
    """Over what stands between two choices."""
    while at < len(plain):
        if plain[at] in _BETWEEN:
            at += 1
        elif word := next((w for w in _AND if plain.startswith(w, at) and (w != "and" or _ends(plain, at + 3))), ""):
            at += len(word)
        else:
            break
    return at


def _remark(said: str, plain: str, at: int) -> str | None:
    """What follows the choices, "" for nothing; None when it makes other words of them."""
    if not plain[at:].strip(" .!。\n,;"):
        return ""
    start = at
    while plain[start] == " ":
        start += 1
    if plain.startswith(_BUT, start):
        return said[start:].strip()
    mark, following = plain[start], plain[start + 1 : start + 2]
    if start > at:
        # After a blank only what cannot belong to the words before it.
        begins = mark in "(:" or (mark in _DASHES and following == " ")
    elif mark in ",;:.!" and said[start] == mark:
        # ASCII marks stand inside other things too: 22:30, main.py, 1,000. After a letter of ours a colon is one of ours.
        begins = following in ("", " ", "\n") or not following.isascii() or (mark == ":" and start == 1 and following.isalnum())
    else:
        begins = mark in ",;:.!(\n。\u2013\u2014"
    # A bracket that closed the choice may have been the mark: "B) only at night".
    if not begins and not (at and plain[at - 1] == ")"):
        return None
    remark = said[start:].strip().lstrip(f",;:.!，；：．！。{_DASHES} ").strip()
    return remark[1:-1].strip() if mark == "(" and remark[-1:] in (")", "）") else remark


def _names_another(question: Question, remark: str, found: Sequence[int]) -> bool:
    """ "B, no, A": which one counts is not for the hub to say."""
    plain = _plain(remark)
    for name, n in _names(question):
        at = plain.find(name) if n not in found else -1
        while at >= 0:
            if not (at and plain[at - 1].isascii() and plain[at - 1].isalnum()) and _ends(plain, at + len(name)):
                return True
            at = plain.find(name, at + 1)
    if not lettered(question):
        return False
    others = {chr(65 + n) for n in range(len(question["options"])) if n not in found}
    return any(m[0] in others for m in re.finditer(r"(?<![A-Za-z0-9_])[A-F](?![A-Za-z0-9_])", remark.translate(_NARROW)))


def _same_number(form: Sequence[Question], given: Sequence[Any]) -> None:
    if len(given) != len(form):
        raise _bad_answers(
            f"The form has {len(form)} questions; this call answers {len(given)}. Pass `answers`: one text per question, in "
            'their order; "" for an optional one your user left out.',
            questions=len(form),
        )


def _complete(form: Sequence[Question], found: list[Answer]) -> list[Answer]:
    empty = [n for n, a in enumerate(found, 1) if not a["picked"] and not a["own_words"]]
    missing = [n for n in empty if not form[n - 1]["optional"]] or (empty if len(empty) == len(form) else [])
    if missing:
        raise _bad_answers(
            f"No answer yet to question {', '.join(map(str, missing))}. Nothing was recorded and the form is still open. Ask "
            "your user for these only, then call again with all answers. If your user leaves one to you, pass those words: "
            "choose nothing for your user. If your user does not want to answer, pass withdrawn=true.",
            missing=missing,
        )
    # Before anything reads the words, as in `from_terminal`.
    _fits(len(json.dumps(for_agent(form, found), ensure_ascii=False).encode()))
    checks.refuse_key(*(a["own_words"] for a in found))
    return found


def _fits(size: int) -> None:
    if size > MAX_ANSWERS_BYTES:
        raise DomainError(
            Code.TOO_LONG,
            f"The answers take {size} bytes together; the limit is {MAX_ANSWERS_BYTES}.",
            field="answers",
            limit=MAX_ANSWERS_BYTES,
            size=size,
        )


def for_agent(form: Sequence[Question], answers: Sequence[Answer]) -> list[dict[str, Any]]:
    """`answers` of an `answer` message, of ALREADY_ANSWERED and of resolve_question. Not `no`: that one confirms."""
    return [
        {"number": number}
        | ({"question": echo(question["question"])} if question["question"] else {})
        | ({"picked": answer["picked"]} if answer["picked"] else {})
        | ({"own_words": answer["own_words"]} if answer["own_words"] else {})
        | ({} if answer["picked"] or answer["own_words"] else {"skipped": True})
        for number, (question, answer) in enumerate(zip(form, answers, strict=True), 1)
    ]


def _words_of(code: str) -> tuple[str, str]:
    """What the page shows for one of the hub's own choices."""
    return _PRINTED["en"][code], _PRINTED["zh"][code]


def codes_shown_as(text: str) -> list[str]:
    """For a search: the hub's own choices whose words on the page, in either language, hold this text."""
    return [code for codes in FIXED.values() for code in codes if any(text.lower() in word for word in _words_of(code))]


def answer_body(form: Sequence[Question], answers: Sequence[Answer]) -> str:
    """Of the message that answers: for the search and history. The page draws the answers from the data. A choice of the
    hub's own stands there as the page shows it, in both languages, or nobody who looks for the word finds the answer."""
    lines = []
    for number, (question, answer) in enumerate(zip(form, answers, strict=True), 1):
        if question["question"]:
            lines.append(f"{number}. {echo(question['question'])}")
        fixed = question["template"] in FIXED
        picked = "; ".join(" / ".join(_words_of(label)) if fixed else label for label in answer["picked"])
        lines += [s for s in (picked, answer["own_words"]) if s] or [SKIPPED]
    return "\n".join(lines)


def echo(text: str) -> str:
    """So much of a text that it is known again."""
    line = " ".join(text.split())
    return line if len(line) <= MAX_ECHO else line[: MAX_ECHO - 1] + "\u2026"


def _wrong(message: str, number: int | None = None, *, field: str = "questions", **facts: Any) -> DomainError:
    if number:
        message, facts = f"Question {number}: {message}", {"question": number, **facts}
    return DomainError(Code.INVALID_INPUT, message, field=field, **facts)


def _bad_answers(message: str, **facts: Any) -> DomainError:
    return DomainError(Code.INVALID_INPUT, message, field="answers", **facts)
