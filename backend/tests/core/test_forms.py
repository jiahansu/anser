"""Forms of questions without a database: what an agent may ask, what it prints, and how an answer is read (section 4)."""

import json
import random
import re
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from app.errors import Code, DomainError
from app.services import checks, forms
from app.services.forms import Answer, Option, Question

URL = "https://yanshu.example.com"
# The page's rules stand in lib/forms.ts: both sides read these.
WEB_SAMPLES = Path(__file__).parents[3] / "frontend/tests/unit/form_samples.json"


def refusal(action: Callable[..., object], *args: Any, **kwargs: Any) -> DomainError:
    with pytest.raises(DomainError) as caught:
        action(*args, **kwargs)
    return caught.value


def answer(*picked: str, own: str | None = None) -> Answer:
    return Answer(picked=list(picked), own_words=own)


def one(template: str, *labels: str, about: str | None = None) -> Question:
    """`about`: the description of the first choice."""
    options = [Option(label=label, description=None if n else about) for n, label in enumerate(labels)]
    return Question(question=None, template=template, options=options, optional=False)


def kinds(form: list[Question] | None) -> list[tuple[str, list[str]]]:
    return [(q["template"], [o["label"] for o in q["options"]]) for q in form or []]


def form_of(text: str, questions: Any) -> list[Question]:
    form = forms.take(text, questions=questions)
    assert form is not None
    return form


EN = form_of(
    "Before I deploy 1.4",
    [
        {
            "question": "Which database?",
            "options": [{"label": "PostgreSQL", "description": "Runs here already."}, {"label": "SQLite"}],
        },
        {"question": "Which checks first?", "template": "pick_several", "options": [{"label": "Unit"}, {"label": "Browser"}]},
        {"question": "Deploy tonight?", "template": "yes_no"},
        {"question": "Which port?", "template": "short_answer", "optional": True},
    ],
)
ZH = form_of(
    "部署 1.4 之前要先確認",
    [
        {"question": "用哪個資料庫？", "options": [{"label": "PostgreSQL", "description": "這裡已經有。"}, "SQLite"]},
        {"question": "先跑哪些檢查？", "template": "pick_several", "options": ["單元測試", "瀏覽器測試"]},
        {"question": "今晚部署嗎？", "template": "yes_no"},
        {"question": "用哪個 port？", "optional": True},
    ],
)
CN = form_of(
    "部署 1.4 之前要先确认",
    [
        {"question": "用哪个数据库？", "options": [{"label": "PostgreSQL", "description": "这里已经有。"}, "SQLite"]},
        {"question": "先跑哪些检查？", "template": "pick_several", "options": ["单元测试", "浏览器测试"]},
        {"question": "今晚部署吗？", "template": "yes_no"},
        {"question": "用哪个端口？", "optional": True},
    ],
)


# --- what an agent asks ---


def test_a_plain_question_is_no_form() -> None:
    for more in ({}, {"options": ["a", "b"]}, {"options": [8080]}, {"options": [], "questions": [], "template": ""}):
        assert forms.take("Go?", **more) is None
    assert forms.plain_options(["a", " b  c ", 8080]) == ["a", "b c", "8080"]
    for bad in ([None], [True], [["B", "C"]], "abc", 5):
        assert refusal(forms.plain_options, bad).data["field"] == "options"


def test_the_templates_alone() -> None:
    fixed = {"yes_no": ["yes", "no"], "agree_disagree": ["agree", "disagree"], "short_answer": []}
    assert set(forms.TEMPLATES) == {*fixed, "pick_one", "pick_several"}
    for name in forms.TEMPLATES:
        own = ["A plan", "B plan"] if name.startswith("pick") else []
        form = forms.take("Is this all right?", template=name, options=own)
        assert kinds(form) == [(name, fixed.get(name, own))]
        # The text is the question; it is not said twice.
        assert form and form[0]["question"] is None and not form[0]["optional"]
    # An option that is more than a text makes a form of one.
    (question,) = forms.take("Which?", options=[{"label": "A plan", "description": " Two \n days. "}, "B plan"]) or []
    assert question == one("pick_one", "A plan", "B plan", about="Two days.")


def test_what_an_entry_leaves_out() -> None:
    assert kinds(EN) == [
        ("pick_one", ["PostgreSQL", "SQLite"]),
        ("pick_several", ["Unit", "Browser"]),
        ("yes_no", ["yes", "no"]),
        ("short_answer", []),
    ]
    assert [q["optional"] for q in EN] == [False, False, False, True]
    assert EN[0]["options"][0] == {"label": "PostgreSQL", "description": "Runs here already."}
    # Said once: the only question repeats the text.
    assert form_of("Which?", [{"question": "Which?"}])[0]["question"] is None
    assert form_of("One thing", [{"question": "Which?"}])[0]["question"] == "Which?"
    # The same choice twice is one.
    assert kinds(form_of("x", [{"question": "Which?", "options": ["a1", " a1", "b1"]}])) == [("pick_one", ["a1", "b1"])]


@pytest.mark.parametrize(
    ("template", "options", "becomes"),
    [
        # The template's own two in other words: its codes stay, and so does what the page says beside them.
        ("agree_disagree", ["同意", "不同意"], ("agree_disagree", ["agree", "disagree"])),
        ("agree_disagree", ["核准", "拒絕"], ("agree_disagree", ["agree", "disagree"])),
        ("agree_disagree", ["Disagree", "Agree"], ("agree_disagree", ["agree", "disagree"])),
        ("yes_no", ["是", "否"], ("yes_no", ["yes", "no"])),
        ("yes_no", ["Yes", "No"], ("yes_no", ["yes", "no"])),
        # Others beside `yes_no`: the agent's own list.
        ("yes_no", ["Yes, delete", "No, keep"], ("pick_one", ["Yes, delete", "No, keep"])),
        ("yes_no", ["yes", "no", "later"], ("pick_one", ["yes", "no", "later"])),
        ("yes_no", ["yes", "ok"], ("pick_one", ["yes", "ok"])),
        ("short_answer", ["8080", "9090"], ("pick_one", ["8080", "9090"])),
    ],
)
def test_options_beside_a_template_that_brings_its_own(template: str, options: list[str], becomes: tuple[str, list[str]]) -> None:
    assert kinds(forms.take("Go?", template=template, options=options)) == [becomes]
    assert kinds(form_of("x", [{"question": "Go?", "template": template, "options": options}])) == [becomes]


def test_the_shapes_of_the_clis_own_dialogs() -> None:
    """A model that calls before it has read the schema writes what it knows."""
    claude = {
        "question": "Which?",
        "header": "Framework",
        "options": [{"label": "React", "description": "x"}, {"label": "Vue", "description": "y"}],
        "multiSelect": True,
    }
    antigravity = {
        "question": "Which?",
        "options": [{"id": "1", "text": "Unit"}, {"id": "2", "text": "E2E"}],
        "is_multi_select": True,
    }
    codex = {"id": "db", "header": "DB", "question": "Which?", "options": [{"label": "A1", "description": "x"}]}
    assert [kinds(form_of("x", [shape])) for shape in (claude, antigravity, codex)] == [
        [("pick_several", ["React", "Vue"])],
        [("pick_several", ["Unit", "E2E"])],
        [("pick_one", ["A1"])],
    ]
    for shape in ("Which?", {"question": "Which?"}, ["Which?"], [{"text": "Which?"}]):
        assert form_of("x", shape)[0]["question"] == "Which?"
    # Whatever else they call a text is kept, under the question.
    for more in (
        {"description": "The one for CI."},
        {"text": "The one for CI."},
        {"text": "Which?", "description": "The one for CI."},
    ):
        assert form_of("x", [{"question": "Which?"} | more])[0]["question"] == "Which?\nThe one for CI."


@pytest.mark.parametrize(
    ("entry", "template", "optional"),
    [
        ({"optional": "true"}, "short_answer", True),
        ({"optional": "False"}, "short_answer", False),
        ({"optional": None}, "short_answer", False),
        ({"required": False}, "short_answer", True),
        ({"required": "false"}, "short_answer", True),
        ({"required": True}, "short_answer", False),
        ({"options": ["a1", 2], "multiSelect": "true"}, "pick_several", False),
        ({"options": ["a1", 2], "multi_select": False}, "pick_one", False),
        ({"template": "yes_no", "multiSelect": True}, "yes_no", False),
    ],
)
def test_flags_in_every_spelling(entry: dict[str, Any], template: str, optional: bool) -> None:
    (question,) = form_of("x", [{"question": "Which?"} | entry])
    assert (question["template"], question["optional"]) == (template, optional)


_Q = {"question": "Go?"}


@pytest.mark.parametrize(
    ("given", "facts", "said"),
    [
        ({"questions": [_Q] * 7}, {"field": "questions", "limit": 6}, "7 questions; one form holds 6."),
        ({"questions": [5]}, {"field": "questions", "question": 1}, "Question 1: It must be an object, for example"),
        ({"questions": 5}, {"field": "questions"}, "`questions` must be a list."),
        ({"questions": [_Q, {}]}, {"field": "questions", "question": 2}, "Question 2: `question`, its text, is missing."),
        (
            {"questions": [{"question": " "}]},
            {"field": "questions", "question": 1},
            "Question 1: `question`, its text, is missing.",
        ),
        (
            {"questions": [_Q | {"color": 1}]},
            {"field": "questions", "question": 1},
            "Question 1: It cannot have color. A question has: question, template, options, optional.",
        ),
        (
            {"questions": [_Q | {"optional": "maybe"}]},
            {"field": "questions", "question": 1},
            "Question 1: `optional` must be true or false.",
        ),
        (
            {"questions": [_Q | {"is_multi_select": 1}]},
            {"field": "questions", "question": 1},
            "Question 1: `multiSelect` must be true or false.",
        ),
        ({"questions": [_Q], "options": ["a"]}, {"field": "options"}, "With `questions`, `options` belongs in each question."),
        (
            {"questions": [_Q], "template": "yes_no"},
            {"field": "template"},
            "With `questions`, `template` belongs in each question.",
        ),
        ({"template": "survey"}, {"field": "template"}, f"There is no template survey. Use one of {', '.join(forms.TEMPLATES)}."),
        ({"questions": [_Q | {"template": "survey"}]}, {"field": "template", "question": 1}, "Question 1: There is no template"),
        ({"template": "pick_one"}, {"field": "options"}, "Template pick_one needs `options`, for example [{"),
        (
            {"questions": [_Q, _Q | {"multiSelect": True}]},
            {"field": "options", "question": 2},
            "Question 2: Template pick_several needs `options`",
        ),
        (
            {"template": "agree_disagree", "options": ["Now", "Later"]},
            {"field": "options"},
            "Template agree_disagree brings its own two choices: pass no `options`. For other choices use pick_one.",
        ),
        ({"template": "agree_disagree", "options": ["Agree", "Disagree", "Change it"]}, {"field": "options"}, "Template agree_"),
        ({"template": "agree_disagree", "options": ["Agree"]}, {"field": "options"}, "Template agree_disagree brings"),
        ({"template": "pick_one", "options": "abc"}, {"field": "options"}, "`options` must be a list."),
        ({"template": "pick_one", "options": ["a", None]}, {"field": "options"}, "Every option needs a `label`, a text."),
        ({"template": "pick_one", "options": ["a", True]}, {"field": "options"}, "Every option needs a `label`, a text."),
        ({"template": "pick_one", "options": [["a"]]}, {"field": "options"}, "Every option needs a `label`, a text."),
        ({"template": "pick_one", "options": [{"label": ""}]}, {"field": "options"}, "Every option needs a `label`, a text."),
        (
            {"template": "pick_one", "options": ["z" * 81]},
            {"field": "options", "limit": 80},
            "The label of an option has 81 characters; the limit is 80.",
        ),
        (
            {"template": "pick_one", "options": [{"label": "z", "description": "y" * 201}]},
            {"field": "options", "limit": 200},
            "The description of an option has 201 characters; the limit is 200.",
        ),
        (
            {"template": "pick_one", "options": list("1234567")},
            {"field": "options", "limit": 6},
            "At most 6 options; own words are always possible.",
        ),
    ],
)
def test_bad_forms(given: dict[str, Any], facts: dict[str, Any], said: str) -> None:
    error = refusal(forms.take, "x", **given)
    assert (error.code, error.data) == (Code.INVALID_INPUT, facts) and error.message.startswith(said), error.message


def test_the_size_of_a_form() -> None:
    error = refusal(forms.take, "x", questions=[{"question": "字" * 300}] * 6)
    assert (error.code, error.data["field"], error.data["limit"]) == (Code.TOO_LONG, "questions", 5000) and error.data[
        "size"
    ] > 5400
    # What counts is the text as the message carries it, to the byte.
    around = checks.delivered_size(forms.body("x", form_of("x", [{"question": "y"}]))) - 1
    form_of("x", [{"question": "y" * (5000 - around)}])
    assert refusal(form_of, "x", [{"question": "y" * (5001 - around)}]).data["size"] == 5001
    assert refusal(forms.take, "字" * 1700, template="agree_disagree").data["field"] == "text"


def test_no_key_in_a_form() -> None:
    key = "ak_" + "2" * 51
    for entry in ({"question": key}, _Q | {"description": key}, _Q | {"options": [{"label": key}]}):
        assert refusal(forms.take, "x", questions=[entry]).code == Code.SECRET_IN_MESSAGE
    hidden = [_Q | {"options": [{"label": "a1", "description": key}]}]
    assert refusal(forms.take, "x", questions=hidden).code == Code.SECRET_IN_MESSAGE


# --- as text ---


def test_what_is_printed_in_english() -> None:
    assert forms.printed("Before I deploy 1.4", EN, URL) == (
        """Before I deploy 1.4

1. Which database?
   A) PostgreSQL: Runs here already.
   B) SQLite
2. Which checks first? (one or more)
   A) Unit
   B) Browser
3. Deploy tonight?
   A) yes
   B) no
4. Which port? (optional)

Answer here by number, for example "1 A", or on https://yanshu.example.com/todo. The first complete answer counts."""
    )


def test_what_is_printed_in_chinese() -> None:
    """The hub's few words follow the form's language: the agent has nothing to translate."""
    assert forms.printed("部署 1.4 之前要先確認", ZH, URL) == (
        """部署 1.4 之前要先確認

1. 用哪個資料庫？
   A) PostgreSQL：這裡已經有。
   B) SQLite
2. 先跑哪些檢查？（可以選好幾個）
   A) 單元測試
   B) 瀏覽器測試
3. 今晚部署嗎？
   A) 是
   B) 否
4. 用哪個 port？（選填）

在這裡依題號回答，例如「1 A」，或到 https://yanshu.example.com/todo 回答。先答完的那一邊算數。"""
    )
    # A form in Simplified characters has its words in them. What both writings have alike says nothing: Traditional.
    assert forms.printed("部署 1.4 之前要先确认", CN, URL) == (
        """部署 1.4 之前要先确认

1. 用哪个数据库？
   A) PostgreSQL：这里已经有。
   B) SQLite
2. 先跑哪些检查？（可以多选）
   A) 单元测试
   B) 浏览器测试
3. 今晚部署吗？
   A) 是
   B) 否
4. 用哪个端口？（选填）

在这里按题号回答，例如“1 A”，或到 https://yanshu.example.com/todo 回答。以先答完的为准。"""
    )
    agreed = [one("agree_disagree", "agree", "disagree")]
    assert "（如果不同意，请写原因）" in forms.printed("删除旧表？", agreed, URL)
    for text in ("今天上版？", "把「用户」這個欄位刪掉，好嗎？"):
        assert "（不同意的話，請寫原因）" in forms.printed(text, agreed, URL)
    # A Chinese character among kana is Japanese.
    assert "Answer here" in forms.printed("これでいいですか", [one("short_answer")], URL).splitlines()[-1]
    assert "Answer here" in forms.printed("これで大丈夫", [one("yes_no", "yes", "no")], URL)
    # The dot of a list stands among the kana and is none: Chinese texts have it, too.
    assert "（不同意的話，請寫原因）" in forms.printed("今晚部署嗎？\n・先備份", agreed, URL)
    assert "Answer here" in forms.printed("今夜デプロイしますか\n・バックアップ", [one("yes_no", "yes", "no")], URL)


@pytest.mark.parametrize(
    ("text", "question", "lines"),
    [
        (
            "Deploy 1.4 tonight?",
            one("yes_no", "yes", "no"),
            ["Deploy 1.4 tonight?", "A) yes", "B) no", "", f"Answer here with a letter or in your own words, or on {URL}/todo."],
        ),
        (
            "今晚部署 1.4 嗎？",
            one("yes_no", "yes", "no"),
            ["今晚部署 1.4 嗎？", "A) 是", "B) 否", "", f"在這裡用代號或自己的話回答，或到 {URL}/todo 回答。"],
        ),
        (
            "Is that all right?",
            one("agree_disagree", "agree", "disagree"),
            [
                *("Is that all right? (if you disagree, say why)", "A) agree", "B) disagree", ""),
                f"Answer here with a letter or in your own words, or on {URL}/todo.",
            ],
        ),
        (
            "這樣可以嗎？",
            one("agree_disagree", "agree", "disagree"),
            [
                *("這樣可以嗎？（不同意的話，請寫原因）", "A) 同意", "B) 不同意", ""),
                f"在這裡用代號或自己的話回答，或到 {URL}/todo 回答。",
            ],
        ),
        (
            "Which way?",
            one("pick_one", "Blue-green", "In place", about="No downtime."),
            [
                *("Which way?", "A) Blue-green: No downtime.", "B) In place", ""),
                f"Answer here with a letter or in your own words, or on {URL}/todo.",
            ],
        ),
        (
            "Which checks?",
            one("pick_several", "Unit", "Load") | {"optional": True},
            [
                *("Which checks? (one or more, optional)", "A) Unit", "B) Load", ""),
                f"Answer here with a letter or in your own words, or on {URL}/todo.",
            ],
        ),
        ("Which port?", one("short_answer"), ["Which port?", "", f"Answer here, or on {URL}/todo."]),
        ("用哪個 port？", one("short_answer"), ["用哪個 port？", "", f"在這裡回答，或到 {URL}/todo 回答。"]),
    ],
)
def test_a_single_question_as_printed(text: str, question: Question, lines: list[str]) -> None:
    assert forms.printed(text, [question], URL).split("\n") == lines


def test_no_letters_beside_labels_that_are_letters() -> None:
    """ "B" would be two things."""
    form = form_of("x", [{"question": "Which team?", "options": ["B", "Another"]}, {"question": "When?"}])
    text = forms.printed("x", form, URL)
    assert "   - B\n   - Another\n" in text and "A)" not in text and 'for example "1 your answer"' in text
    assert forms.from_terminal(form, ["b", "now"])[0] == answer("B")
    # "A" is nobody's letter then.
    assert forms.from_terminal(form, ["A", "now"])[0] == answer(own="A")


def test_the_message_that_asks_holds_no_word_of_the_hub() -> None:
    assert forms.body("Before I deploy 1.4", EN) == (
        """Before I deploy 1.4

1. Which database?
   A) PostgreSQL: Runs here already.
   B) SQLite
2. Which checks first?
   A) Unit
   B) Browser
3. Deploy tonight?
4. Which port?"""
    )
    plan = forms.body("這樣可以嗎？", [one("agree_disagree", "agree", "disagree") | {"optional": True}])
    assert plan == "這樣可以嗎？"
    # Further lines of a question are its details, under it.
    assert forms.body("x", form_of("x", ["Which?\nThe one for CI."])) == "x\n\n1. Which?\n   The one for CI."


# --- answers from the page ---


def samples() -> list[dict[str, Any]]:
    found = json.loads(WEB_SAMPLES.read_text())
    for sample in found:
        for question in sample["form"]:
            question["options"] = [Option(label=label, description=None) for label in question["options"]]
    return found


@pytest.mark.parametrize("sample", samples(), ids=lambda sample: sample["say"])
def test_the_page_and_the_hub_agree(sample: dict[str, Any]) -> None:
    form = sample["form"]
    assert [forms.lettered(question) for question in form] == sample["letters"]
    if sample["missing"]:
        error = refusal(forms.from_page, form, sample["answers"])
        assert error.data == {"field": "answers", "missing": sample["missing"]}
    else:
        assert forms.from_page(form, sample["answers"]) == sample["answers"]


COMPLETE = [answer("SQLite", own="but only for now"), answer("Unit", "Browser"), answer("yes"), answer()]


def test_answers_from_the_page() -> None:
    given = [answer("SQLite", own=" but only for now "), answer("Browser", "Unit"), answer("yes"), answer(own="  ")]
    # In the order asked, whatever was tapped first.
    assert forms.from_page(EN, given) == COMPLETE
    for first in (answer("Mongo"), answer("SQLite", "PostgreSQL"), answer("SQLite", "SQLite"), answer("sqlite")):
        error = refusal(forms.from_page, EN, [first, *COMPLETE[1:]])
        assert (error.code, error.data) == (Code.INVALID_INPUT, {"field": "answers"})
    assert refusal(forms.from_page, EN, COMPLETE[:3]).data == {"field": "answers", "questions": 4}
    error = refusal(forms.from_page, EN, [answer("SQLite"), answer(), answer(own=" "), answer()])
    assert error.data == {"field": "answers", "missing": [2, 3]} and "No answer yet to question 2, 3." in error.message
    key = [*COMPLETE[:3], answer(own="ak_" + "2" * 51)]
    assert refusal(forms.from_page, EN, key).code == Code.SECRET_IN_MESSAGE


def test_the_size_of_the_answers() -> None:
    """All together, as the agent gets them; to the byte."""
    form = [one("short_answer")]
    around = len(json.dumps(forms.for_agent(form, [answer(own="x")])).encode()) - 1
    assert forms.from_page(form, [answer(own="x" * (7000 - around))])
    error = refusal(forms.from_page, form, [answer(own="x" * (7001 - around))])
    assert (error.code, error.data) == (Code.TOO_LONG, {"field": "answers", "limit": 7000, "size": 7001})
    assert refusal(forms.from_terminal, form, ["x" * (7001 - around)]).code == Code.TOO_LONG


# --- answers from the terminal ---

_PICK_ONE = one("pick_one", "PostgreSQL", "SQLite", about="Runs here already.")
_SEVERAL = one("pick_several", "Unit", "E2E", "Lint")
_YES_NO = one("yes_no", "yes", "no")
_AGREE = one("agree_disagree", "agree", "disagree")
_TIMES = one("pick_one", "20", "22")
_YES = ("yes", "y", "OK", "okay", "是", "是的", "好", "好的", "可以", "要", "A")
_NO = ("no", "n", "否", "不", "不是", "不好", "不要", "不可以", "不行", "不用", "B")


def _read(number: int, question: Question, *said: str, picked: tuple[str, ...] = (), own: str | None = None) -> list[Any]:
    return [pytest.param(number, question, words, answer(*picked, own=own), id=words) for words in said]


def _as_said(number: int, question: Question, *said: str) -> list[Any]:
    return [pytest.param(number, question, words, answer(own=words), id=f"own words: {words}") for words in said]


@pytest.mark.parametrize(
    ("number", "question", "said", "stored"),
    [
        *_read(1, _PICK_ONE, *("B", "b)", "(B)", "B.", "Ｂ", "<B>", "1 B", "1. B", "第 1 題 B", "第 1 题 B"), picked=("SQLite",)),
        *_read(1, _PICK_ONE, *("SQLite", "sqlite。", "B) SQLite", "SQLite (B)", "「SQLite」"), picked=("SQLite",)),
        *_read(1, _PICK_ONE, "A) PostgreSQL: Runs here already.", picked=("PostgreSQL",)),
        *_read(1, _PICK_ONE, "B: only at night", "B - only at night", picked=("SQLite",), own="only at night"),
        *_read(1, _PICK_ONE, "B，先用就好", "B（先用就好）", "1 B，先用就好", picked=("SQLite",), own="先用就好"),
        *_read(1, _PICK_ONE, "B, but only at night", "B but only at night", picked=("SQLite",), own="but only at night"),
        *_read(1, _PICK_ONE, "SQLite, for now", picked=("SQLite",), own="for now"),
        *_as_said(1, _PICK_ONE, "A new one", "B 先用就好", "SQLite for now", "A or B", "B, no, A", "B, not PostgreSQL", "C"),
        *_as_said(1, _PICK_ONE, "都可以", "你決定", "B 或 A 都可以", "2 B"),
        *_read(2, _SEVERAL, "A, C", "A、C", "A C", "A and C", "A 跟 C", "A和C", "A & C", "2 A C", picked=("Unit", "Lint")),
        *_read(2, _SEVERAL, "A与C", "A 还有 C", picked=("Unit", "Lint")),
        *_read(2, _SEVERAL, "lint, unit", "A) Unit, C) Lint", "A\nC", picked=("Unit", "Lint")),
        *_read(2, _SEVERAL, "A, C: skip the slow ones", picked=("Unit", "Lint"), own="skip the slow ones"),
        *_read(2, _SEVERAL, "A, C，先跑快的", picked=("Unit", "Lint"), own="先跑快的"),
        *_as_said(2, _SEVERAL, "AC", "all of them", "A, C, 先不要 E2E"),
        *_read(3, _YES_NO, *_YES, "3 好", picked=("yes",)),
        *_read(3, _YES_NO, *_NO, picked=("no",)),
        *_read(3, _YES_NO, "好，但先通知 QA", picked=("yes",), own="但先通知 QA"),
        *_read(3, _YES_NO, "好，不过先通知 QA", picked=("yes",), own="不过先通知 QA"),
        *_as_said(3, _YES_NO, "好像不行", "可以嗎", "yes, no problem", "同意"),
        *_read(1, _AGREE, *_YES, "agree", "同意", "核准", "approve", picked=("agree",)),
        *_read(1, _AGREE, *_NO, "disagree", "不同意", "拒絕", "拒绝", "reject", picked=("disagree",)),
        *_read(1, _AGREE, "不同意，舊表先留著", picked=("disagree",), own="舊表先留著"),
        # A mark inside another thing begins no remark: this is a time, not choice 22.
        *_as_said(1, _TIMES, "22:30", "22.5", "20,000"),
        *_read(1, _TIMES, "22", "B", picked=("22",)),
        *_as_said(4, one("short_answer"), "8080", "<h2>", "4 stars", "A"),
        pytest.param(1, _PICK_ONE, "", answer(), id="nothing"),
    ],
)
def test_how_a_terminal_answer_is_read(number: int, question: Question, said: str, stored: Answer) -> None:
    """If every part is understood it is choices and a remark; else all of it stays as it was said."""
    # In its place in a form: the questions before it are optional and left out.
    before = [Question(question="x", template="short_answer", options=[], optional=True)] * (number - 1)
    form = [*before, question | {"optional": True}, Question(question="y", template="short_answer", options=[], optional=False)]
    assert forms.from_terminal(form, [*[""] * (number - 1), said, "z"])[number - 1] == stored


def test_the_hub_numbers_and_letters_by_itself() -> None:
    """Small models wrote "1. 1. 怎麼去？" and "A) A：保留", then "repaired" what they had to print."""
    form = form_of(
        "行程",
        [
            {"question": "1. 怎麼去？", "options": ["A) 高鐵", "B：開車", "(C) 其他（請寫在回覆中）"]},
            {
                "question": "2、看哪些？",
                "template": "pick_several",
                "options": [{"label": "1: 孔廟"}, {"label": "2: 夜市"}, "Other"],
            },
            {"question": "第 3 題：今晚發 1.4.0 嗎？", "template": "yes_no"},
        ],
    )
    assert [q["question"] for q in form] == ["怎麼去？", "看哪些？", "今晚發 1.4.0 嗎？"]
    simplified = form_of("行程", [{"question": "第 1 题：怎么去？"}, {"question": "第 2 题：看哪些？"}])
    assert [q["question"] for q in simplified] == ["怎么去？", "看哪些？"]
    # The last one is "Other" only once its letter is gone; own words are always possible.
    assert kinds(form)[:2] == [("pick_one", ["高鐵", "開車"]), ("pick_several", ["1: 孔廟", "2: 夜市"])]
    # Kept: a mark that not all have or that is out of order, a number of its own, a choice that only begins like that one,
    # and what would leave a single choice or two that are the same.
    kept = [
        {"question": "1. Which?", "options": ["1.5 GB", "2.5 GB"]},
        {"question": "Which?", "options": ["B) one", "A) two"]},
        {"question": "Which?", "options": ["其他版本", "Other dates", "none"]},
        {"question": "Which?", "options": ["Now", "Other"]},
        {"question": "Which?", "options": ["A) same", "B) same"]},
    ]
    form = form_of("x", kept)
    assert [q["question"] for q in form] == [q["question"] for q in kept]
    assert [labels for _, labels in kinds(form)] == [q["options"] for q in kept]


def test_a_form_answered_as_people_type() -> None:
    assert forms.from_terminal(EN, ["1 B, but only for now", "2 A and B", "3 好", None]) == COMPLETE
    assert forms.from_terminal(ZH, ["1 B，先用就好", "2 A 跟 B", "3 好", ""]) == [
        answer("SQLite", own="先用就好"),
        answer("單元測試", "瀏覽器測試"),
        answer("yes"),
        answer(),
    ]


@pytest.mark.parametrize(
    ("given", "last"),
    [
        (["B", "A, B", True, 8080], answer(own="8080")),
        (["B", ["A", "Browser"], True, ""], answer()),
        (["<B>", "<A, B>", "<yes>", None], answer()),
        ([{"picked": ["SQLite"]}, {"number": 2, "picked": ["Unit", "B"]}, {"picked": ["yes"]}, {"skipped": True}], answer()),
        ([{"picked": ["B"], "own_words": None}, "a b", "Y", {"own_words": "8080"}], answer(own="8080")),
    ],
)
def test_the_shapes_models_send(given: list[Any], last: Answer) -> None:
    assert forms.from_terminal(EN, given) == [answer("SQLite"), answer("Unit", "Browser"), answer("yes"), last]


@pytest.mark.parametrize(
    ("given", "facts", "said"),
    [
        (["B"], {"questions": 4}, "The form has 4 questions; this call answers 1. Pass `answers`: one text per question"),
        ("B", {"questions": 4}, "The form has 4 questions; this call answers 1."),
        ({"1": "B"}, {"questions": 4}, "The form has 4 questions; this call answers 1."),
        (["<1>", "<2>", "<3>", "<4>"], {}, "Fill every <place> with what your user said."),
        (["B", "A", "yes", "<4>"], {}, "Fill every <place> with what your user said."),
        (["B", "", "yes", ""], {"missing": [2]}, "No answer yet to question 2. Nothing was recorded and the form is still open."),
        ([None, " ", "", None], {"missing": [1, 2, 3]}, "No answer yet to question 1, 2, 3."),
        (["B", {"x": 1}, "yes", ""], {"question": 2}, 'Answer 2 must be a text, for example "B" or "A, C".'),
        ([["B", ["A"]], "A", "yes", ""], {"question": 1}, "Answer 1 must be a text"),
    ],
)
def test_bad_reports(given: Any, facts: dict[str, Any], said: str) -> None:
    error = refusal(forms.from_terminal, EN, given)
    assert (error.code, error.data) == (Code.INVALID_INPUT, {"field": "answers"} | facts) and error.message.startswith(said)
    if "missing" in facts:
        assert "choose nothing for your user" in error.message and "withdrawn=true" in error.message


def test_only_the_hubs_own_places_are_refused() -> None:
    form = [one("short_answer")]
    assert forms.from_terminal(form, ["<h2>"]) == [answer(own="<h2>")]
    assert forms.from_terminal(form, ["<2>"]) == [answer(own="<2>")]
    assert refusal(forms.from_terminal, form, ["<1>"]).data == {"field": "answers"}


def test_every_printed_line_is_understood() -> None:
    labels = ("Unit, fast", "A plan", "和平公園", "20", "SQLite")
    for template in ("pick_one", "pick_several"):
        question = one(template, *labels, about="One minute: no browser.")
        printed = forms.printed("x", [question], URL).split("\n")[1:6]
        for label, line in zip(labels, printed, strict=True):
            letter = line[0]
            for said in (line, line.split(":")[0], letter, f"{letter.lower()})", f"{letter}: later", f"1 {letter}"):
                assert forms.from_terminal([question], [said])[0]["picked"] == [label], said


def test_whatever_is_typed_is_kept() -> None:
    """Random wordings: a pick is one of the choices, and every own word was said."""
    pick = random.Random(5)
    pieces = [
        *("A", "B", "b)", "SQLite", "好", "不要", "，", ", ", ": ", " and ", "跟", " ", "1", "2 ", "later", "先用就好"),
        *("(", ")", "。", "22:30", "\n", "yes", "no", "Ｂ", "ß", "İ"),
    ]
    for _ in range(20_000):
        question = pick.choice(EN) | {"optional": True}
        said = "".join(pick.choice(pieces) for _ in range(pick.randint(1, 7)))
        other = Question(question="y", template="short_answer", options=[], optional=False)
        read = forms.from_terminal([question, other], [said, "z"])[0]
        assert set(read["picked"]) <= {o["label"] for o in question["options"]}, said
        assert len(read["picked"]) < 2 or question["template"] == "pick_several", said
        assert (read["own_words"] or "") in said and (read["picked"] or read["own_words"] or not said.strip()), said


def test_an_endless_list_of_choices_does_not_hold_up_the_hub() -> None:
    """330,000 of them took the only event loop for half a second. Repeats count once, as before."""
    for given in ([str(n) for n in range(51)], ["same"] * 51, [{"label": "x"}] * 300_000):
        start = time.process_time()
        for ask in (
            lambda given=given: forms.take("Which?", options=given, template="pick_one"),
            lambda given=given: forms.take("Which?", questions=[{"question": "Which?", "options": given}]),
            lambda given=given: forms.plain_options(given),
        ):
            error = refusal(ask)
            assert (error.code, error.data["field"], error.data["limit"]) == (Code.INVALID_INPUT, "options", 6)
            assert "At most 6 options" in error.message
        assert time.process_time() - start < 0.1
    assert kinds(forms.take("Which?", options=["A", "B"] * 5, template="pick_one")) == [("pick_one", ["A", "B"])]
    assert forms.plain_options(["A", "B"] * 5) == ["A", "B"] * 5


def test_a_long_answer_from_the_page_is_measured_before_it_is_read() -> None:
    """Looking for a key in it folds every letter: on a Python before 3.13.12 in the square of a run of marks, here 5 s."""
    form = form_of("Why?", [{"question": "Why?"}])
    start = time.process_time()
    assert refusal(forms.from_page, form, [answer(own="a" + "\u0301\u0316" * 50_000)]).code == Code.TOO_LONG
    assert time.process_time() - start < 0.5


def test_a_long_report_does_not_hold_up_the_hub() -> None:
    """Its size is looked at before anything reads it, and nothing in the reading can be made slow. Time of this process
    only: the machine may be busy."""
    for huge in ("a" + " " * 10**6 + "x", "a," * 500_000):
        start = time.process_time()
        assert refusal(forms.from_terminal, EN, [huge, "A", "A", ""]).code == Code.TOO_LONG
        assert time.process_time() - start < 0.05
    agree = [one("agree_disagree", "agree", "disagree")]
    for unit in ("a ", "a,", "( ", "no ", "yes, no ", "A and ", "SQLite ", "b:", ") ", "好，", "1 "):
        text = unit * (6500 // len(unit.encode()))
        for form in (EN, agree):
            start = time.process_time()
            forms.from_terminal(form, [text, "A", "A", ""][: len(form)])
            assert time.process_time() - start < 0.1, unit


# --- what the agent gets ---


def test_the_answers_as_the_agent_gets_them() -> None:
    assert forms.for_agent(EN, COMPLETE) == [
        {"number": 1, "question": "Which database?", "picked": ["SQLite"], "own_words": "but only for now"},
        {"number": 2, "question": "Which checks first?", "picked": ["Unit", "Browser"]},
        {"number": 3, "question": "Deploy tonight?", "picked": ["yes"]},
        {"number": 4, "question": "Which port?", "skipped": True},
    ]
    assert forms.answer_body(EN, COMPLETE) == (
        "1. Which database?\nSQLite\nbut only for now\n2. Which checks first?\nUnit; Browser\n3. Deploy tonight?\nyes / 是\n"
        "4. Which port?\n-"
    )
    # A single one: the question is the message's own `your_question`.
    single = [one("yes_no", "yes", "no")]
    assert forms.for_agent(single, [answer("yes")]) == [{"number": 1, "picked": ["yes"]}]
    assert forms.answer_body(single, [answer("yes", own="tomorrow")]) == "yes / 是\ntomorrow"
    # A choice that is the hub's own is found by what the page shows for it. An agent's own "yes" is only that.
    assert forms.answer_body([one("agree_disagree", "agree", "disagree")], [answer("disagree")]) == "disagree / 不同意"
    assert forms.answer_body([one("pick_one", "yes", "later")], [answer("yes")]) == "yes"
    assert forms.codes_shown_as("同意") == ["agree", "disagree"] and forms.codes_shown_as("不同意") == ["disagree"]
    assert forms.codes_shown_as("YES") == ["yes"] and forms.codes_shown_as("own_words") == []
    assert forms.echo("a\n b " + "c" * 200) == "a b " + "c" * 95 + "\u2026"


def test_whoever_picks_everything_still_has_room() -> None:
    """The two limits fit each other: any form that is taken can be answered in full, with words beside the picks."""
    pick = random.Random(7)
    taken = 0
    for _ in range(1500):
        sign = pick.choice(["字", "a", '"'])

        def option(n: int, sign: str = sign) -> dict[str, str]:
            about = sign * pick.choice([0, 0, pick.randint(1, 200)])
            return {"label": f"{n}{sign * pick.randint(0, 79)}", "description": about}

        entries = [
            {
                "question": sign * pick.randint(1, 240),
                "template": "pick_several",
                "options": [option(n) for n in range(pick.randint(1, 6))],
            }
            for _ in range(pick.randint(1, 6))
        ]
        try:
            form = form_of(sign * pick.randint(1, 200), entries)
        except DomainError as error:
            assert error.code == Code.TOO_LONG
            continue
        taken += 1
        everything = [answer(*(o["label"] for o in question["options"])) for question in form]
        size = len(json.dumps(forms.for_agent(form, everything), ensure_ascii=False).encode())
        assert forms.MAX_ANSWERS_BYTES - size > 2500
        found = forms.from_page(form, everything)
        # The message that answers takes no more than what the agent gets.
        assert checks.delivered_size(forms.answer_body(form, found)) <= size
    assert taken > 500


def test_no_word_of_the_hub_in_the_other_language() -> None:
    assert not re.search("[\u3400-\u9fff]", forms.printed("Before I deploy 1.4", EN, URL))
    (plan,) = forms.take("要嗎？", template="agree_disagree") or []
    assert not re.search("[A-Za-z]{2,}", forms.printed("要嗎？", [plan], "").replace("/todo", ""))
