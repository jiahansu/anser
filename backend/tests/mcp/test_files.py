"""Section 13 through the tools: `share_file` and `get_file` hand out links, a shell moves the bytes."""

import asyncio
import hashlib
import json
import shutil
from pathlib import Path
from typing import Any

import httpx2
import pytest

from app.mcp_server import dump, results, texts
from app.models import Group, User
from app.services import attachments, file_facts, files, groups, members, messages
from app.settings import Settings
from tests.mcp import clients
from tests.mcp.clients import at
from tests.mcp.conftest import Process
from tests.support import MEDIA, FakeClock, TestAgent, World

FILE_KEYS = {"file_id", "name", "size", "sha256", "expires_at"}


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


async def test_share_and_fetch_through_the_tools(
    world: World,
    url: str,
    http: httpx2.AsyncClient,
    settings: Settings,
    fake_clock: FakeClock,
    ann: User,
    group: Group,
    agent: TestAgent,
    peer: TestAgent,
) -> None:
    sender, receiver = clients.claude(url, http, tasks=False), clients.codex(url, http, "peer-session")
    data = b"col_a,col_b\n1,2\n" * 300
    place = {"id": group.public_id, "name": "Alpha"}

    shared = await sender.call(
        "share_file",
        agent_key=agent.key,
        name="/tmp/out/table.csv",
        size=len(data),
        to="all",
        group="Alpha",
        note="Rows of today.",
    )
    assert shared.body.keys() == {
        "file_id", "upload_url", "upload_expires_at", "upload_with", "name", "size", "group", "kept_hours", "next", "unread",
    }  # fmt: skip
    assert (shared["name"], shared["size"], shared["group"], shared["kept_hours"]) == ("table.csv", len(data), place, 24)
    assert shared["upload_url"].startswith("http://localhost:8000/files/up/") and shared["upload_with"] == (
        f'curl -sS -T "PATH_OF_YOUR_FILE" "{shared["upload_url"]}"'
    )
    # What to do next stands in the result: where the bytes go, how many, until when, and that the link is a secret.
    for word in ("upload_with", "PATH_OF_YOUR_FILE", f"exactly {len(data)} bytes", "15 minutes", "get_file", "never put it in a"):
        assert word in shared["next"], word
    assert agent.key not in json.dumps(shared.raw)
    # Nothing is shared before the bytes are there.
    assert (await receiver.call("check_messages", agent_key=peer.key))["status"] == "nothing"

    put = await http.put(at(url, shared["upload_url"]), content=data)
    assert put.status_code == 201 and put.json()["shared"] is True and put.json()["agents_reached"] == 1

    got = await receiver.call("check_messages", agent_key=peer.key)
    (message,) = got["messages"]
    assert (message["kind"], message["audience"], message["to"], message["group"]) == ("file", "group", "all", place)
    assert message["text"] == "Rows of today." and message["from"]["id"] == agent.public_id
    assert message["note"] == file_facts.UNTRUSTED and "untrusted" in message["note"] and "get_file(file_id)" in message["note"]
    assert message["file"].keys() == FILE_KEYS
    assert (message["file"]["file_id"], message["file"]["name"], message["file"]["size"], message["file"]["sha256"]) == (
        shared["file_id"],
        "table.csv",
        len(data),
        digest(data),
    )

    found = await receiver.call("get_file", agent_key=peer.key, last_seen=message["no"], file_id=shared["file_id"])
    assert found.body.keys() == {
        "download_url", "name", "size", "sha256", "expires_at", "download_expires_at", "download_with", "next", "unread",
    }  # fmt: skip
    assert (found["name"], found["size"], found["sha256"], found["unread"]) == ("table.csv", len(data), digest(data), 0)
    assert found["expires_at"] == message["file"]["expires_at"]
    assert found["download_with"] == f'curl -sS -f -o "PATH_TO_SAVE_IT" "{found["download_url"]}"'
    # The warning of the contract comes with the link: untrusted, check the hash, do not run it.
    for word in (
        "PATH_TO_SAVE_IT",
        "call get_file again",
        "shasum -a 256",
        "untrusted",
        "do not run it",
        "unless your own user says so",
        "never pass it",
    ):
        assert word in found["next"], word
    assert (await http.get(at(url, found["download_url"]))).content == data
    # The sender reads it back in the history, as its own; so does the receiver, as a colleague's.
    mine = (await sender.call("read_history", agent_key=agent.key, group="Alpha"))["messages"][-1]
    assert mine["from_you"] is True and mine["file"]["file_id"] == shared["file_id"] and "note" not in mine
    theirs = (await receiver.call("read_history", agent_key=peer.key, group="Alpha"))["messages"][-1]
    assert theirs["note"] == file_facts.UNTRUSTED and theirs["file"] == message["file"] and theirs["text"] == "Rows of today."

    # A day later it is gone: said by the tool, and by the message when it is read again.
    fake_clock.advance(hours=24, seconds=1)
    expired = await receiver.refused("FILE_EXPIRED", "get_file", agent_key=peer.key, file_id=shared["file_id"])
    assert "ask the sender to share it again" in expired["message"] and expired["unread"] == 0
    again = (await receiver.call("read_history", agent_key=peer.key, group="Alpha"))["messages"][-1]
    assert again["file"]["gone"] == "expired" and again["file"]["file_id"] == shared["file_id"]


async def test_refusals_say_what_to_do(
    world: World,
    url: str,
    http: httpx2.AsyncClient,
    settings: Settings,
    ann: User,
    group: Group,
    agent: TestAgent,
    peer: TestAgent,
) -> None:
    cli = clients.claude(url, http, tasks=False)
    key = {"agent_key": agent.key}
    fine = {"name": "a.txt", "size": 10, "to": "all", "group": "Alpha"}
    secret = await cli.refused("LOOKS_LIKE_SECRET", "share_file", **key, **(fine | {"name": "prod/.env"}))
    assert "ask your user" in secret["message"] and "Do not rename" in secret["message"]
    large = await cli.refused("FILE_TOO_LARGE", "share_file", **key, **(fine | {"size": 50 * 1024 * 1024 + 1}))
    assert "50 MB" in large["message"] and large["limit"] == 50 * 1024 * 1024
    for wrong in ({"sha256": "abc"}, {"ttl_hours": 48}, {"size": 0}, {"name": " "}, {"to": " "}):
        await cli.refused("INVALID_INPUT", "share_file", **key, **(fine | wrong))
    await cli.refused("TARGET_NOT_FOUND", "share_file", **key, **(fine | {"to": "nobody"}))
    await cli.refused("GROUP_NOT_FOUND", "share_file", **key, **(fine | {"group": "No such group"}))
    await cli.refused("KEY_REQUIRED", "share_file", **fine)
    for unknown in ("f-22222222", "table.csv", ""):
        missing = await cli.refused("FILE_NOT_FOUND", "get_file", **key, file_id=unknown)
        assert "file_id (f-...)" in missing["message"]
    # A paused group: no file to agents, as no message; to the user it still goes.
    await world.do(groups.set_paused, ann.id, group.public_id, True)
    paused = await cli.refused("GROUP_PAUSED", "share_file", **key, **fine)
    assert "Only a user can resume it" in paused["message"]
    assert not (await cli.call("share_file", **key, **(fine | {"to": "user"}))).error
    await world.do(groups.set_paused, ann.id, group.public_id, False)
    # A link is refused in a text like a key, wherever it is typed.
    shared = await cli.call("share_file", **key, **fine)
    leaked = await cli.refused("SECRET_IN_MESSAGE", "send_message", **key, group="Alpha", to="all", text=shared["upload_url"])
    assert "get_file" in leaked["message"]
    await cli.refused("SECRET_IN_MESSAGE", "share_file", **key, **(fine | {"note": f"or take {shared['upload_url']}"}))
    await cli.refused("SECRET_IN_MESSAGE", "ask_user", **key, text=f"May I send {shared['upload_url']} on?")
    # Only an agent that is in a group shares files.
    await world.do(members.leave, agent.id, group.public_id)
    outside = await cli.refused("NOT_A_MEMBER", "share_file", **key, **(fine | {"to": "user", "group": None}))
    assert "join_group" in outside["message"]
    asked = await cli.call("join_group", group="Alpha", user_email="ann@example.com", agent_name="new")
    await cli.refused("JOIN_PENDING", "share_file", agent_key=asked["agent_key"], **fine)


async def test_a_full_quota_is_told_as_such(url: str, http: httpx2.AsyncClient, group: Group, agent: TestAgent) -> None:
    """Through the tool: PostgreSQL sums sizes as a decimal, and a result must be able to carry the numbers."""
    cli = clients.claude(url, http, tasks=False)
    big = {"agent_key": agent.key, "size": 50 * 1024 * 1024, "to": "user", "group": "Alpha"}
    for number in range(4):
        assert not (await cli.call("share_file", name=f"part-{number}.bin", **big)).error
    full = await cli.refused("FILE_QUOTA", "share_file", name="one-more.bin", **(big | {"size": 1}))
    assert (full["limit"], full["used"]) == (200 * 1024 * 1024, 200 * 1024 * 1024)


async def test_many_files_fit_one_result(
    world: World, url: str, http: httpx2.AsyncClient, settings: Settings, monkeypatch: pytest.MonkeyPatch, group: Group,
    agent: TestAgent, peer: TestAgent,
) -> None:  # fmt: skip
    monkeypatch.setattr(settings, "file_uploads_per_hour", 100)
    monkeypatch.setattr(settings, "messages_per_minute", 100)
    for number in range(22):
        await world.file(agent, group, b"x" * (number + 1), name=f"部分-{number:02}.bin", note="說明 " * 40)
    cli = clients.claude(url, http, tasks=False)
    seen: list[str] = []
    last = None
    while len(seen) < 22:
        got = await cli.call("check_messages", agent_key=peer.key, **({"last_seen": last} if last else {}))
        assert got.size <= results.LIMIT and got["messages"], got.size
        seen += [m["file"]["name"] for m in got["messages"]]
        last = got["messages"][-1]["no"]
        assert got.get("more", False) == (len(seen) < 22)
    assert seen == [f"部分-{number:02}.bin" for number in range(22)]
    # The same through the history.
    page = await cli.call("read_history", agent_key=peer.key, group="Alpha")
    assert page.size <= results.LIMIT and all(m["file"] for m in page["messages"]) and page["before"]


async def test_a_public_agent_and_files(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    boss = await world.user("boss", admin=True)
    helper = await world.standing(boss, group)
    run = clients.hermes(url, http, helper.key)
    # A file for everybody in the group is not for it; one addressed to it is its conversation.
    for_all = await world.file(agent, group, b"for the agents")
    assert (await run.call("check_messages"))["status"] == "nothing"
    await run.refused("FILE_NOT_FOUND", "get_file", file_id=for_all.public_id)
    for_it = await world.file(agent, group, b"numbers", to=helper.public_id, note="please check", name="numbers.csv")
    got = await run.call("check_messages")
    (message,) = got["messages"]
    assert (message["kind"], message["text"], message["to"]) == ("file", "please check", "you")
    assert message["file"]["file_id"] == for_it.public_id and message["note"] == file_facts.UNTRUSTED
    assert got["reply_with"] == {"group": group.public_id, "to": agent.public_id} and helper.key not in json.dumps(got.raw)
    found = await run.call("get_file", file_id=for_it.public_id)
    assert (await http.get(at(url, found["download_url"]))).content == b"numbers" and "agent_key" not in found.body
    # Its answer is a file to the agent that asked: that confirms what the run was given.
    shared = await run.call("share_file", **got["reply_with"], name="checked.csv", size=7, note="done")
    assert (await http.put(at(url, shared["upload_url"]), content=b"checked")).status_code == 201
    assert (await run.call("check_messages"))["status"] == "nothing"
    assert [i.kind for i in (await world.take(agent)).items] == ["file"]
    # To a person who wrote to it, in the private chat: only that person can fetch it on the web page.
    await world.do(messages.send_directly, ann.id, helper.public_id, "send me the list")
    asked = await run.call("check_messages")
    private = await run.call("share_file", **asked["reply_with"], name="list.txt", size=4)
    assert asked["reply_with"] == {"to": "ann@example.com"} and "group" not in private.body
    assert (await http.put(at(url, private["upload_url"]), content=b"list")).json()["shared"] is True
    await run.refused("INVALID_TARGET", "share_file", to="user", name="x.txt", size=1)


@pytest.mark.skipif(shutil.which("curl") is None or shutil.which("shasum") is None, reason="needs curl and shasum")
async def test_the_texts_are_enough_for_a_shell(
    world: World, http: httpx2.AsyncClient, tmp_path: Path, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    """The running application, a real shell, and nothing but what the tools say: the commands of the results are run as
    they stand, with the two placeholders replaced as `next` tells."""
    process = Process(YANSHU_DUMP_MCP="1")
    origin = process.url.removesuffix("/mcp")
    process.env["YANSHU_PUBLIC_URL"] = origin
    await process.start()

    async def shell(command: str) -> tuple[int, str]:
        run = await asyncio.create_subprocess_exec(
            "/bin/sh", "-c", command, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT, cwd=tmp_path
        )
        out, _ = await run.communicate()
        return run.returncode or 0, out.decode()

    try:
        sender, receiver = clients.claude(process.url, http, tasks=False), clients.claude(process.url, http, tasks=False)
        source = tmp_path / "my report (final).pdf"
        source.write_bytes(bytes(range(256)) * 9000)  # 2.3 MB: curl asks "Expect: 100-continue" first
        size = source.stat().st_size
        code, counted = await shell(f"wc -c < '{source}'")
        assert code == 0 and int(counted) == size

        shared = await sender.call(
            "share_file", agent_key=agent.key, name=source.name, size=int(counted), to="peer", group="Alpha", note="As promised."
        )
        assert shared["upload_url"].startswith(f"{origin}/files/up/") and "PATH_OF_YOUR_FILE" in shared["next"]
        code, said = await shell(shared["upload_with"].replace("PATH_OF_YOUR_FILE", str(source)))
        assert code == 0, said
        answer: dict[str, Any] = json.loads(said)
        assert answer["shared"] is True and answer["size"] == size and "get_file" in answer["message"]

        got = await receiver.call("wait_for_messages", agent_key=peer.key)
        (message,) = got["messages"]
        assert (message["kind"], message["text"], message["file"]["name"]) == ("file", "As promised.", source.name)
        found = await receiver.call("get_file", agent_key=peer.key, last_seen=message["no"], file_id=message["file"]["file_id"])
        assert "PATH_TO_SAVE_IT" in found["next"]
        code, said = await shell(found["download_with"].replace("PATH_TO_SAVE_IT", "fetched.bin"))
        assert (code, said) == (0, "")
        code, summed = await shell("shasum -a 256 fetched.bin")
        assert code == 0 and summed.split()[0] == found["sha256"] == answer["sha256"] == digest(source.read_bytes())
        assert (tmp_path / "fetched.bin").read_bytes() == source.read_bytes()

        # What goes wrong is said in the shell too, in words that tell the next step.
        code, said = await shell(shared["upload_with"].replace("PATH_OF_YOUR_FILE", str(source)))
        assert code == 0 and json.loads(said)["error"]["code"] == "LINK_INVALID" and "share_file again" in said
        # A download that the hub refuses saves nothing that could be taken for the file, and curl says so.
        refused = found["download_with"].replace("PATH_TO_SAVE_IT", "never.bin").replace("/files/dl/", "/files/dl/x")
        code, said = await shell(refused)
        assert code == 22 and "404" in said and not (tmp_path / "never.bin").exists()
        other = tmp_path / "other.bin"
        other.write_bytes(b"not what was announced")
        second = await sender.call("share_file", agent_key=agent.key, name="x.bin", size=size, to="all", group="Alpha")
        code, said = await shell(second["upload_with"].replace("PATH_OF_YOUR_FILE", str(other)))
        assert code == 0 and json.loads(said)["error"]["code"] == "SIZE_MISMATCH" and str(size) in said.replace(",", "")
    finally:
        await process.stop()
    # The process ran with YANSHU_DUMP_MCP=1: the log shows the calls, not the links.
    assert '"name":"share_file"' in process.log and "/files/up/[removed]" in process.log and "/files/dl/[removed]" in process.log
    for link in (shared["upload_url"], found["download_url"], second["upload_url"]):
        assert link.rsplit("/", 1)[1] not in process.log
    assert agent.key not in process.log and "Traceback" not in process.log


def test_dump_removes_links() -> None:
    token = "u8Jt2-aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789_"
    for kind in ("up", "dl"):
        dirty = {"content": [{"text": json.dumps({"url": f"https://hub.example.com/files/{kind}/{token}", "next": "curl it"})}]}
        clean = dump.clean(json.dumps(dump.redact(dirty)))
        assert token not in clean and f"/files/{kind}/[removed]" in clean and "curl it" in clean
    assert files.MAX_NAME == 120


async def test_a_file_from_the_web_page(
    world: World, url: str, http: httpx2.AsyncClient, ann: User, group: Group, agent: TestAgent, peer: TestAgent
) -> None:
    """What a person attached: the same message, with who it is from; of a picture, that it can be looked at."""
    bob = await world.user("bob")
    colleague = await world.agent(bob, group, name="bobs")
    png = b"\x89PNG\r\n\x1a\n" + bytes(50)
    ids = [await world.hold(ann, png, "shot.png"), await world.hold(ann, b"a,b", "table.csv")]
    sent = await world.do(attachments.send_to_group, ann, group.public_id, ids, "The button is cut off.")
    assert [m.kind for m in sent] == ["file", "file"]

    own, other = clients.claude(url, http, tasks=False), clients.codex(url, http, "bobs-session")
    got = await own.call("check_messages", agent_key=agent.key)
    picture, table = got["messages"]
    assert (picture["kind"], picture["to"], picture["text"], table["text"]) == ("file", "all", "The button is cut off.", "")
    assert picture["from"] == {"type": "user", "name": "Ann", "email": "ann@example.com", "is_your_user": True}
    assert picture["note"] == file_facts.FROM_YOUR_USER + file_facts.PICTURE and table["note"] == file_facts.FROM_YOUR_USER
    assert picture["file"].keys() == FILE_KEYS | {"type"} and picture["file"]["type"] == "image/png"
    assert table["file"].keys() == FILE_KEYS and "get_file(file_id)" in table["note"]
    # To the agent of somebody else it is a colleague's file.
    theirs = (await other.call("check_messages", agent_key=colleague.key))["messages"]
    assert [m["note"] for m in theirs] == [file_facts.UNTRUSTED + file_facts.PICTURE, file_facts.UNTRUSTED]
    assert theirs[0]["from"]["is_your_user"] is False

    found = await own.call("get_file", agent_key=agent.key, file_id=ids[0])
    assert found["type"] == "image/png" and (await http.get(at(url, found["download_url"]))).content == png
    for word in ("end in .png", "file-reading tool", "Your own user sent it", "shasum -a 256", "never pass it on"):
        assert word in found["next"], word
    assert "untrusted" not in found["next"]
    plain = await other.call("get_file", agent_key=colleague.key, file_id=ids[1])
    assert "type" not in plain.body and "It is a picture" not in plain["next"] and "untrusted" in plain["next"]
    # Read again later, and once it is gone: nothing to look at any more.
    entry = (await own.call("read_history", agent_key=agent.key, group="Alpha"))["messages"][-2]
    assert (entry["note"], entry["file"]) == (picture["note"], picture["file"])
    await world.do(files.delete_by_user, ann, ids[0])
    entry = (await own.call("read_history", agent_key=agent.key, group="Alpha"))["messages"][-2]
    assert entry["file"]["gone"] == "deleted" and entry["note"] == file_facts.FROM_YOUR_USER


@pytest.mark.parametrize(("sample", "kind"), [("hevc.mp4", "video/mp4"), ("photo.heic", "image/heic")])
async def test_what_only_people_see_among_the_messages(
    world: World,
    url: str,
    http: httpx2.AsyncClient,
    group: Group,
    agent: TestAgent,
    peer: TestAgent,
    sample: str,
    kind: str,
) -> None:
    """Its type by its bytes, without the codecs that only a browser asks for; nothing about looking at it, which no agent can."""
    shared = await world.file(agent, group, (MEDIA / sample).read_bytes(), name="demo.bin")
    cli = clients.claude(url, http, tasks=False)
    (message,) = (await cli.call("check_messages", agent_key=peer.key))["messages"]
    assert message["file"].keys() == FILE_KEYS | {"type"} and message["file"]["type"] == kind
    assert message["note"] == file_facts.UNTRUSTED
    found = await cli.call("get_file", agent_key=peer.key, file_id=shared.public_id)
    assert found["type"] == kind and "picture" not in found["next"]
    # What a model reads before it shares one.
    described = texts.DESCRIPTIONS["share_file"]
    assert all(word in described for word in ("any kind", "people see pictures", "play video and sound", "MP4", "MP3"))


async def test_a_public_agent_gets_a_file_from_a_person(world: World, url: str, http: httpx2.AsyncClient, ann: User) -> None:
    helper = await world.standing(await world.user("boss", admin=True))
    run = clients.hermes(url, http, helper.key)
    fid = await world.hold(ann, b"a,b", "table.csv")
    await world.do(attachments.send_to_agent, ann, helper.public_id, [fid], "Which row is wrong?")
    got = await run.call("check_messages")
    (message,) = got["messages"]
    assert (message["kind"], message["text"], message["to"], message["note"]) == (
        "file", "Which row is wrong?", "you", file_facts.UNTRUSTED,
    )  # fmt: skip
    assert got["conversation"] == {"type": "private", "with": "ann@example.com"} and got["reply_with"] == {
        "to": "ann@example.com"
    }
    found = await run.call("get_file", file_id=fid)
    assert (await http.get(at(url, found["download_url"]))).content == b"a,b"
