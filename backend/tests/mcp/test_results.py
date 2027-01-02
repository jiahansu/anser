"""The core measures a batch by an estimate per message: what is really sent must stay within it, and what stands
around the messages within the rest of the 9 KB."""

import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest

from app import ids
from app import texts as core_texts
from app.errors import DomainError
from app.mcp_server import results, texts
from app.models import ActorType, Agent, File, Message, Presence, User
from app.services import checks, forms, inbox, key_file, mentions, replies, whereabouts
from app.services.announcements import Announcement
from app.services.directory import MemberView
from app.services.identity import Caller
from app.services.inbox import Item
from app.services.origin import Origin

_NAME = "名" * checks.MAX_NAME
_KEY = "ak_" + "2" * 51
_ME = Caller(uuid4(), "a-33333333", _KEY, _NAME, "antigravity", uuid4())
_STANDING = Caller(uuid4(), "a-33333333", None, _NAME, "hermes", None)
_AGENT = {"id": "a-22222222", "brand": "antigravity", "owner_name": _NAME}
_SENDERS = {
    "hub": Origin(ActorType.SYSTEM, "Anser"),
    "colleague": Origin(ActorType.USER, _NAME, email="x" * 52 + "@example.com"),
    "own user": Origin(ActorType.USER, "Ann", email="ann@example.com", is_your_user=True),
    # Beside its longer note: a person who is not the user of a public session.
    "stranger": Origin(ActorType.USER, _NAME, email="x" * 52 + "@example.com"),
    "agent": Origin(ActorType.AGENT, _NAME, **_AGENT),
    "lead": Origin(ActorType.AGENT, "boss", is_lead=True, **_AGENT),
}
_TO_ME = {"type": "agent", "id": "a-33333333", "name": _NAME}


def _item(sender: Origin, text: str, kind: str = "progress") -> Item:
    answer = kind == "answer"
    system = sender.type == ActorType.SYSTEM
    return Item(
        no=1_000_000,
        message_id=uuid4(),
        kind="system" if system else kind,
        audience="direct",
        text=text,
        created_at=datetime.now(UTC),
        group_id="g-222222222222",
        group_name="群" * checks.MAX_NAME,
        sender=sender,
        to=_TO_ME,
        question_id="q-22222222" if answer else None,
        question_text="\n" * inbox.MAX_QUOTE if answer else None,
        fields={"group": {"id": "g-222222222222", "name": _NAME}, "added_by": {"name": _NAME, "email": "x@example.com"}}
        if system
        else None,
        again=True,
    )


@pytest.mark.parametrize("sender", _SENDERS.values(), ids=_SENDERS.keys())
@pytest.mark.parametrize("text", ["", '"' * 500, "字\n" * 200, "\x01" * 50], ids=["empty", "quotes", "lines", "control"])
def test_estimate_covers_the_rendered_message(sender: Origin, text: str) -> None:
    kinds = ["progress", "answer"] if sender.type == ActorType.USER else ["progress"]
    for kind in kinds:
        item = _item(sender, text, kind)
        if sender is _SENDERS["stranger"]:
            item = replace(item, stranger=True)
        # A person names up to so many with @.
        called = [f"{'x' * 52}{n:02}@example.com" for n in range(mentions.MAX_MENTIONS)]
        for reader in (_ME, _STANDING):
            for one in (item, replace(item, mentions=called)):
                rendered = results.size(results.inbox_message(one, reader)) + 1  # and the comma
                assert rendered <= inbox.cost(one), (kind, rendered, inbox.cost(one))


def _saving(address: int, *, old: str | None = None) -> results.Body:
    """For a hub whose address has that many characters. A message that brings a new key never brings `old`: that file
    went with the old key. One shown again after the save can."""
    url = "https://" + "c" * (address - len("https://")) + ids.KEY_LINK_PATH + "k" * 43
    command = key_file._save_command("k7q4m2x9bx6t", url, f"{old}/k7q4m2x9bx6t/agent.key" if old else None)
    return {"save_with": command, "save_note": texts.save_note(60, old=old)}


def _with_the_key(messages: list[Item], *, more: bool, old: str | None = None) -> results.Body:
    """The largest result that also has the agent save its key."""
    say = {"more": more, "checked": False, "direct": True, "again": True, "stranger": True, "in_private": True}
    return {
        "for_agent": texts.FOR_AGENT,
        "status": "messages",
        "messages": [results.inbox_message(item, _ME) for item in messages],
        "more": True,
        "next": texts.handle(10**7, **say, save="first" if more else "last", cleared=True),
        "agent_id": "a-33333333",
        "agent_key": _KEY,
    } | _saving(60, old=old)


def test_what_saves_the_key_stays_within_its_estimate() -> None:
    """The two fields and the longer `next`, for an address of 60 characters."""
    say = {"more": False, "checked": False, "direct": True, "again": True}
    longer = max(len(texts.handle(7, **say, save=save)) for save in ("first", "last")) - len(texts.handle(7, **say))
    fields = results.size(_saving(60))
    assert inbox.SAVE_BYTES - 100 < fields + longer <= inbox.SAVE_BYTES, fields + longer
    item = _item(_SENDERS["hub"], "joined")
    assert inbox.cost(replace(item, saves_key=True)) - inbox.cost(item) == inbox.SAVE_BYTES


@pytest.mark.parametrize("old", [f"~/{key_file.EARLIER}", key_file.EARLIER, None])
@pytest.mark.parametrize("more", [True, False])
def test_a_full_batch_that_saves_the_key_keeps_it(more: bool, old: str | None) -> None:
    """The approval first, then messages up to the last byte of the batch."""
    own = replace(_item(_SENDERS["hub"], "x" * 900), fields=None, saves_key=True)
    batch, room = [own], inbox.MAX_BYTES - inbox.cost(own)
    empty = _item(_SENDERS["agent"], "")
    while room > inbox.cost(empty):
        batch.append(replace(empty, text="x" * min(700, room - inbox.cost(empty))))
        room -= inbox.cost(batch[-1])
    assert inbox.MAX_BYTES - inbox.cost(empty) <= sum(map(inbox.cost, batch)) <= inbox.MAX_BYTES
    fitted = results.fit(_with_the_key(batch, more=more, old=old))
    assert fitted["agent_key"] == _KEY and fitted["save_with"] and fitted["save_note"]
    assert results.size(fitted | {"unread": 999_999}) <= results.LIMIT, results.size(fitted)


@pytest.mark.parametrize("sender", ["own user", "colleague"])
@pytest.mark.parametrize("quote", ["x", "字", '"'])
def test_estimate_covers_the_answers_of_a_form(sender: str, quote: str) -> None:
    """In place of the text, with a longer note."""
    question = quote * forms.MAX_ECHO
    for answers in (
        [{"number": 1, "picked": ["yes"]}],
        [{"number": n, "question": question, "picked": [quote * 80] * 6, "own_words": "\n"} for n in range(1, 7)],
    ):
        item = replace(_item(_SENDERS[sender], "never shown", "answer"), question_text=question, answers=answers)
        for reader in (_ME, _STANDING):
            message = results.inbox_message(item, reader)
            assert message["answers"] == answers and message["note"] == forms.NOTE and "text" not in message
            assert results.size(message) + 1 <= inbox.cost(item)


def _largest_answer(sender: Origin) -> Item:
    """All answers together exactly at their limit, each beside the longest start of a question."""
    form = forms.take("字" * forms.MAX_ECHO, questions=[{"question": "字" * 120}] * forms.MAX_QUESTIONS) or []
    given = [forms.Answer(picked=[], own_words="w") for _ in form]
    room = forms.MAX_ANSWERS_BYTES - len(json.dumps(forms.for_agent(form, given), ensure_ascii=False).encode())
    given[0]["own_words"] = "w" * (room + 1)
    answers = forms.for_agent(form, forms.from_page(form, given))
    given[0]["own_words"] += "w"  # type: ignore[operator]
    with pytest.raises(DomainError):
        forms.from_page(form, given)
    return replace(_item(sender, "", "answer"), question_text=forms.echo("字" * 200), answers=answers)


_LONGEST = "字" * (checks.MAX_ANNOUNCEMENT_BYTES // 3)


def _announcement(sender: Origin) -> Announcement:
    return Announcement(uuid4(), _LONGEST, sender, datetime.now(UTC))


@pytest.mark.parametrize("sender", ["own user", "colleague", "lead"])
def test_estimate_covers_an_announcement(sender: str) -> None:
    """Its note is the longest of all."""
    for text in ("", _LONGEST):
        item = replace(_item(_SENDERS[sender], text, "announcement"), to=None)
        assert results.size(results.inbox_message(item, _ME)) + 1 <= inbox.cost(item)


def _first_approval() -> Item:
    """The largest: a paused group, as many members as are shown, the longest names and announcement."""
    event = {
        "type": "joined",
        "agent_id": "a-33333333",
        "name": _NAME,
        "group_id": "g-222222222222",
        "group": _NAME,
        "by": _NAME,
        "lead": _NAME,
        "lead_id": "a-22222222",
        "first": True,
    }
    member = {"id": "a-22222222", "name": _NAME, "brand": "antigravity", "presence": "listening", "owner_name": _NAME}
    announcement = _announcement(_SENDERS["lead"]).for_agent(standing=False)
    shown = [member] * (inbox.member_room(announcement, private=True) // len(json.dumps(member, ensure_ascii=False).encode()))
    facts = {
        "other_members": shown,
        "other_members_left_out": 999,
        "paused": True,
        "announcement": announcement,
    }
    text = core_texts.for_agents(event) + core_texts.for_new_member(event, "a-33333333", facts, private=True)
    return replace(_item(_SENDERS["hub"], text), to=None, fields=facts, saves_key=True)


def test_all_that_a_new_member_is_told_fits_with_its_key() -> None:
    item = _first_approval()
    assert results.size(results.inbox_message(item, _ME)) + 1 <= inbox.cost(replace(item, saves_key=False))
    # Room for the messages behind it, and for the longer `save_with` of another change.
    assert inbox.cost(item) <= inbox.MAX_BYTES - 500, inbox.cost(item)
    fitted = results.fit(_with_the_key([item], more=True))
    assert fitted["agent_key"] == _KEY and fitted["save_with"]
    assert results.size(fitted | {"unread": 999_999}) <= results.LIMIT


def test_a_refused_announcement_carries_the_one_that_stands_there() -> None:
    shown = _announcement(_SENDERS["lead"]).for_agent(standing=False)
    said = results.failure("ANNOUNCEMENT_CHANGED", "x" * 400, {"announcement": shown}, 999_999)
    assert len(said.content[0].text.encode()) <= 3000  # type: ignore[union-attr]


def test_what_stands_around_the_messages_fits() -> None:
    last = 10**7
    longest = [
        texts.handle(last, more=more, checked=checked, direct=True, again=True, stranger=True, in_private=True)
        for more in (True, False)
        for checked in (True, False)
    ]
    around = {
        "for_agent": texts.FOR_AGENT,
        "status": "messages",
        "messages": [],
        "more": True,
        "next": max(longest, key=len),
        "agent_id": "a-33333333",
        "agent_key": _KEY,
        "unread": 999_999,
    }
    assert results.size(around) <= results.LIMIT - inbox.MAX_BYTES
    # And no single state says more than fits beside twenty messages.
    for said in (
        texts.already_waiting(datetime.now(UTC)),
        texts.stop_waiting(30),
        texts.shutdown(600),
        # A stranger may have five requests waiting at most.
        texts.not_approved(["ABC-DEF"] * 5),
        texts.WAIT_AGAIN,
    ):
        assert results.size(around | {"next": said}) <= results.LIMIT - inbox.MAX_BYTES


def test_the_longest_message_fits_into_a_result_without_a_session() -> None:
    """One message of 7,500 bytes from a person with the longest names, in a group, with all the rules around it; or as
    many answers as a form takes."""
    sender = _SENDERS["colleague"]
    longest = _item(sender, "字" * 2500, "message")
    assert checks.delivered_size(longest.text) == checks.MAX_BODY_BYTES
    for item in (longest, _largest_answer(sender)):
        assert results.size(_run_without_a_session(item)) <= results.LIMIT, item.kind


def _run_without_a_session(item: Item) -> results.Body:
    return {
        "status": "messages",
        "conversation": {"type": "group", "id": "g-222222222222", "name": "群" * checks.MAX_NAME},
        # Of a private group addresses, and there the count where these find no room: test_replies.py.
        "readers": inbox.READERS_EVERYONE,
        "reply_with": {"group": "g-222222222222", "to": item.sender.email},
        "rules": texts.STANDING_RULES,
        "context": [],
        "context_left_out": 10,
        "messages": [results.inbox_message(item, _STANDING)],
        "more": True,
        "next": texts.standing_next(10**7, more=True, answers=bool(item.answers)),
        "agent_id": "a-33333333",
        "unread": 999_999,
    }


def test_the_largest_answers_fit_with_the_key() -> None:
    """A session agent must not lose its key over the answers of its user."""
    item = _largest_answer(_SENDERS["colleague"])
    body = {
        "for_agent": texts.FOR_AGENT,
        "status": "messages",
        "messages": [results.inbox_message(item, _ME)],
        "more": True,
        "next": texts.handle(10**7, more=True, checked=False, direct=False, again=True, cleared=True),
        "agent_id": "a-33333333",
        "agent_key": _KEY,
    }
    fitted = results.fit(body)
    assert fitted["agent_key"] == _KEY and results.size(fitted | {"unread": 999_999}) <= results.LIMIT, results.size(fitted)


def test_the_largest_form_can_be_printed() -> None:
    """What `ask_user` gives back: the form at its limit, once, with the longest way on."""
    asked = [{"question": "字" * 150, "template": "pick_several", "options": ["字" * 80], "optional": True}] * forms.MAX_QUESTIONS
    form = forms.take("字", questions=asked) or []
    text = "字" * ((forms.MAX_FORM_BYTES - checks.delivered_size(forms.body("", form))) // 3)
    assert forms.take(text, questions=asked) == form
    with pytest.raises(DomainError):
        forms.take(text + "字", questions=asked)
    body = {
        "question_id": "q-22222222",
        "asked": {"name": _NAME},
        "group": {"id": "g-222222222222", "name": "群" * checks.MAX_NAME},
        "print": forms.printed(text, form, "https://" + "x" * 80 + ".example.com"),
        "next": max((texts.asked_form("q-22222222", 6, background=b) for b in (True, False)), key=len),
        "unread": 999_999,
    }
    assert results.size(body) <= results.LIMIT, results.size(body)


def _members(count: int, host: str | None) -> list[MemberView]:
    owner, now = User(display_name="Ann"), datetime.now(UTC)
    agents = [Agent(id=uuid4(), public_id=f"a-{n:08}", brand="claude-code", host_name=host) for n in range(count)]
    return [
        MemberView(a, owner, f"worker-{n}", None, is_lead=False, presence=Presence.IDLE, joined_at=now, brought_in=False)
        for n, a in enumerate(agents)
    ]


def test_the_computers_names_make_room_for_the_members() -> None:
    """As many members as before the names came in: nobody can write to one that is left out."""
    longest = "x" * 60 + "." + "x" * (whereabouts.MAX_HOST_NAME - 61)
    few = results.with_members({"group": {}}, _members(20, longest), _ME)
    assert [m["host_name"] for m in few["members"]] == [longest] * 20 and few.keys() == {"group", "members"}
    full = results.with_members({"group": {}}, _members(60, longest), _ME)
    assert len(full["members"]) == 60 and full.keys() == {"group", "members", "host_names_left_out"}
    assert full["host_names_left_out"] is True and not any("host_name" in m for m in full["members"])
    over = results.with_members({"group": {}}, _members(99, longest), _ME)
    assert len(over["members"]) + over["members_left_out"] == 99 and over["host_names_left_out"] is True
    for none in (None, ""):
        assert "host_names_left_out" not in results.with_members({"group": {}}, _members(99, none), _ME)
        assert not any("host_name" in m for m in results.with_members({"group": {}}, _members(1, none), _ME)["members"])
    assert max(results.size(body) for body in (few, full, over)) <= results.LIMIT - 20


def test_fit_drops_context_then_the_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(results, "LIMIT", 600)
    body = {"messages": ["m" * 300], "agent_key": _KEY, "context": ["c" * 100] * 4}
    fitted = results.fit(body)
    assert results.size(fitted) <= 600 and fitted["agent_key"] == _KEY and fitted["messages"] == body["messages"]
    assert fitted["context"] == ["c" * 100] and fitted["context_left_out"] == 3
    # Nothing left to drop but the key: it goes, and the result says how to get it back.
    large = {"messages": ["m" * 700], "agent_key": _KEY, "save_with": "curl", "save_note": "once"}
    huge = results.fit(large)
    assert huge.keys() == {"messages", "key_note"} and "whoami" in huge["key_note"]


def _original(sender: Origin, *, room: int) -> dict[str, Any]:
    """The largest that stands beside a reply: of a person with the longest names, with a file, cut."""
    reader = Agent(id=uuid4(), public_id="a-33333333", user_id=uuid4(), kind="session")
    message = Message(
        id=uuid4(),
        kind="file",
        audience="group",
        group_id=uuid4(),
        body="字" * 2500,
        created_at=datetime.now(UTC),
        sender_type="user",
        sender_user_id=uuid4(),
        sender_name=sender.name,
        sender_email=sender.email,
    )
    file = File(public_id="f-22222222", name="名" * 120, state="ready", expires_at=datetime.now(UTC) + timedelta(days=1))
    return replies.for_agent(message, replies.Original(message, None, None, file, None), reader, "g-222222222222", room)


def test_the_estimate_covers_what_is_answered() -> None:
    sender = _SENDERS["colleague"]
    for room in (inbox.MAX_BYTES, 700, 0):
        item = replace(_item(sender, "short", "message"), reply_to=_original(sender, room=room))
        assert results.size(results.inbox_message(item, _ME)) + 1 <= inbox.cost(item)


def test_the_longest_reply_fits_into_a_result() -> None:
    """It answers a long message with a file: of that one only where to read it still fits."""
    sender = _SENDERS["colleague"]
    item = _item(sender, "字" * 2500, "message")
    item = replace(item, reply_to=_original(sender, room=inbox.MAX_BYTES - inbox.cost(item)))
    assert item.reply_to and item.reply_to.keys() == {"whole"}
    for body in (_run_without_a_session(item), _with_the_key([item], more=True)):
        fitted = results.fit(body)
        assert results.size(fitted) <= results.LIMIT and fitted["messages"] == body["messages"]
