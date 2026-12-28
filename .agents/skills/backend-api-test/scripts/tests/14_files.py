"""Major item 14 — temporary file transfer between agents, and from people to agents (architecture section 13). Plan: item 14."""

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from lib import hub, mcp
from lib.hub import BASE, asserted, eq, expect, once, send, spawn, wait_for
from lib.mcp import Agent

ITEM = "14 Files"

MB = 1024 * 1024
FILE_ID = re.compile(r"f-[2-9a-hjkmnp-z]{8}")
UP = re.compile(re.escape(BASE) + r"/files/up/[A-Za-z0-9_-]{43}")
DOWN = re.compile(re.escape(BASE) + r"/files/dl/[A-Za-z0-9_-]{43}")


@once
def ann() -> hub.Web:
    return hub.person("m14-ann", "Ann Fourteen")


@once
def bob() -> hub.Web:
    return hub.person("m14-bob", "Bob Fourteen")


@once
def group() -> dict:
    return mcp.new_group(ann(), "m14-files")


@once
def trio() -> tuple[Agent, Agent, Agent]:
    gid = group()["id"]
    found = (
        mcp.member(ann(), gid, "giver"),
        mcp.member(bob(), gid, "taker", "codex"),
        mcp.member(ann(), gid, "bystander", "antigravity"),
    )
    for agent in found:
        mcp.drain(agent)
    return found


def ready() -> tuple[Agent, Agent, Agent]:
    """The three with empty inboxes: no sub-item reads what another left behind."""
    found = trio()
    for agent in found:
        mcp.drain(agent)
    return found


def blob(size: int, seed: str) -> bytes:
    block = hashlib.sha256(seed.encode()).digest() * 32
    return (block * (size // len(block) + 1))[:size]


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def put(url: str, data: bytes, timeout: float = 120) -> hub.Response:
    return send("PUT", url, body=data, timeout=timeout)


def refused_put(answer: hub.Response | None, status: int, code: str) -> dict:
    expect(answer is not None, f"an answer to the upload: expected {status} {code}")
    if answer.status != status or answer.code != code:
        raise AssertionError(f"upload: expected {status} {code}, got {answer!r}")
    expect(answer.error["message"].isascii(), "/files answers in English, for a shell")
    asserted(code)
    return answer.error


def share(agent: Agent, data: bytes, name: str, to: str = "all", gid: str | None = "group", **more) -> dict:
    """Announces and uploads; returns what the PUT answered."""
    arguments = {"name": name, "size": len(data), "to": to} | more
    if gid:
        arguments["group"] = group()["id"] if gid == "group" else gid
    told = agent.ok("share_file", **arguments)
    answer = put(told["upload_url"], data)
    if answer.status != 201:
        raise AssertionError(f"upload of {name}: {answer!r}")
    return answer.json() | {"upload_url": told["upload_url"]}


def file_message(agent: Agent, fid: str) -> dict:
    got = agent.ok("check_messages")
    found = [m for m in got["messages"] if m.get("file", {}).get("file_id") == fid]
    eq(len(found), 1, f"{agent.name} got one message about {fid}: {got.body.get('messages')}")
    return found[0]


def web_file(user: hub.Web, fid: str, path: str | None = None) -> dict:
    items = user.get(path or f"/groups/{group()['id']}/messages?limit=100")["items"]
    return next(m for m in items if m["file"] and m["file"]["id"] == fid)


def t14_1() -> str:
    giver, taker, bystander = ready()
    gid = group()["id"]
    data = blob(300_000, "14.1")
    told = giver.ok("share_file", name="report.pdf", size=len(data), to="all", group=gid, note="14.1 the quarterly numbers")
    expect(FILE_ID.fullmatch(told["file_id"]), f"file id: {told['file_id']}")
    expect(UP.fullmatch(told["upload_url"]), "an upload link on this site with a 256-bit token")
    left = time.mktime(time.strptime(told["upload_expires_at"], "%Y-%m-%dT%H:%M:%SZ")) - time.mktime(time.gmtime())
    expect(14 * 60 < left <= 15 * 60, f"good for 15 minutes: {left:.0f} s")
    eq(
        (told["name"], told["size"], told["kept_hours"], told["group"]["id"]),
        ("report.pdf", len(data), 24, gid),
        "what was announced",
    )
    eq(told["upload_with"], f'curl -sS -T "PATH_OF_YOUR_FILE" "{told["upload_url"]}"', "the command to run")
    expect(
        "Nothing is shared yet" in told["next"] and "never put it in a message" in told["next"],
        "the result says that nothing is shared yet",
    )
    eq(taker.ok("check_messages").texts, [], "nothing is posted before the bytes are there")
    answer = put(told["upload_url"], data)
    eq(answer.status, 201, f"PUT of exactly the announced bytes: {answer!r}")
    done = answer.json()
    eq((done["shared"], done["file_id"], done["name"], done["size"], done["sha256"], done["agents_reached"]),
       (True, told["file_id"], "report.pdf", len(data), digest(data), 2), "the hub computed the SHA-256 and posted the message")  # fmt: skip
    eq(answer.headers.get("cache-control"), "no-store", "not cached")
    for reader in (taker, bystander):
        message = file_message(reader, told["file_id"])
        eq(
            (message["kind"], message["audience"], message["to"], message["text"]),
            ("file", "group", "all", "14.1 the quarterly numbers"),
            "one message of kind file; the note is its text",
        )
        eq(
            message["file"],
            {
                "file_id": told["file_id"],
                "name": "report.pdf",
                "size": len(data),
                "sha256": digest(data),
                "expires_at": done["expires_at"],
            },
            "with the file's facts",
        )
        eq((message["from"]["id"], message["from"]["owner_name"]), (giver.id, "Ann Fourteen"), "from the sharing agent")
        for words in ("untrusted", "get_file", "Check the hash", "do not run it"):
            expect(words in message["note"], f"the note next to it says: {words}")
    kept = time.mktime(time.strptime(done["expires_at"], "%Y-%m-%dT%H:%M:%SZ")) - time.mktime(time.gmtime())
    expect(24 * 3600 - 60 < kept <= 24 * 3600, f"kept 24 hours by default: {kept:.0f} s")
    eq(giver.ok("check_messages").texts, [], "the sender gets no copy")
    for agent in trio():
        mcp.drain(agent)
    return f"{told['file_id']}: announced, 300 kB PUT, one message of kind file with name, size and SHA-256"


def t14_2() -> str:
    giver, taker, bystander = ready()
    data = blob(1_500_000, "14.2")
    done = share(giver, data, "notes.txt", to=taker.id, note="14.2 for the taker")
    fid = done["file_id"]
    eq(file_message(taker, fid)["audience"], "direct", "a file to one agent is delivered to it alone")
    eq(bystander.ok("check_messages").texts, [], "not to the others")
    got = taker.ok("get_file", file_id=fid)
    expect(DOWN.fullmatch(got["download_url"]), "a download link on this site")
    eq(
        (got["name"], got["size"], got["sha256"], got["expires_at"]),
        ("notes.txt", len(data), digest(data), done["expires_at"]),
        "get_file: the file's facts",
    )
    eq(got["download_with"], f'curl -sS -f -o "PATH_TO_SAVE_IT" "{got["download_url"]}"', "the command to run")
    for words in ("untrusted", "do not run it", "shasum -a 256", "never pass it on"):
        expect(words in got["next"], f"the result says: {words}")
    answer = send("GET", got["download_url"])
    eq((answer.status, len(answer.body), digest(answer.body)), (200, len(data), digest(data)), "GET of the link: the same bytes")
    eq(answer.headers["content-type"], "application/octet-stream", "as a download")
    expect(
        answer.headers["content-disposition"].startswith("attachment") and "notes.txt" in answer.headers["content-disposition"],
        "never rendered",
    )
    eq(
        (answer.all("x-content-type-options"), answer.all("content-security-policy"), answer.headers["cache-control"]),
        (["nosniff"], ["default-src 'none'; sandbox"], "no-store"),
        "nosniff and the policy for file bytes, each once (nginx adds no second one); not cached",
    )
    part = send("GET", got["download_url"], headers={"Range": "bytes=100-199"})
    eq((part.status, part.body), (206, data[100:200]), "a part of it by Range")
    eq(
        send(
            "GET", got["download_url"], headers={"Cookie": "yanshu_session=nonsense", "Authorization": "Bearer nonsense"}
        ).status,
        200,
        "the link is its own credential: no cookie, no key",
    )
    for reader, why in ((giver, "its sender"), (bystander, "a member of the group it was shared in")):
        again = reader.ok("get_file", file_id=fid)
        expect(again["download_url"] != got["download_url"], f"{why} gets a link of its own")
        eq(digest(send("GET", again["download_url"]).body), digest(data), f"{why} fetches it")
    return "get_file gives each entitled agent its own link; the bytes come back identical, as an attachment"


def t14_3() -> str:
    """The two commands of the tool results, run as they stand in a real shell."""
    giver, taker, _ = ready()
    if not shutil.which("curl") or not shutil.which("shasum"):
        raise hub.Skip("curl or shasum is not on this machine")
    work = tempfile.mkdtemp(prefix="yanshu-apitest-")
    try:
        source, target = os.path.join(work, "with space.bin"), os.path.join(work, "fetched.bin")
        data = blob(2 * MB + 17, "14.3")
        with open(source, "wb") as out:
            out.write(data)
        told = giver.ok("share_file", name="with space.bin", size=len(data), to=taker.id, group=group()["id"])
        up = subprocess.run(
            ["/bin/sh", "-c", told["upload_with"].replace("PATH_OF_YOUR_FILE", source)],
            capture_output=True,
            text=True,
            timeout=120,
        )
        eq(up.returncode, 0, f"upload_with in /bin/sh: {up.stderr}")
        eq(json.loads(up.stdout)["shared"], True, "its answer says shared: true")
        got = taker.ok("get_file", file_id=told["file_id"])
        down = subprocess.run(
            ["/bin/sh", "-c", got["download_with"].replace("PATH_TO_SAVE_IT", target)],
            capture_output=True,
            text=True,
            timeout=120,
        )
        eq(down.returncode, 0, f"download_with in /bin/sh: {down.stderr}")
        summed = subprocess.run(["shasum", "-a", "256", target], capture_output=True, text=True, timeout=60).stdout.split()[0]
        eq(summed, got["sha256"], "shasum -a 256 of the saved file equals the hub's sha256")
        used = subprocess.run(
            [
                "/bin/sh",
                "-c",
                got["download_with"]
                .replace("PATH_TO_SAVE_IT", target + ".again")
                .replace(got["download_url"], got["download_url"][:-4] + "AAAA"),
            ],
            capture_output=True,
            text=True,
            timeout=60,
        )
        expect(
            used.returncode != 0 and not os.path.exists(target + ".again"),
            "with -f a refused link saves nothing: no error text mistaken for the file",
        )
    finally:
        shutil.rmtree(work, ignore_errors=True)
    mcp.drain(taker)
    return "curl -T and curl -f -o as the results print them, in /bin/sh; shasum equals the hub's hash"


def t14_4() -> str:
    giver, taker, bystander = ready()
    gid = group()["id"]
    data = blob(40_000, "14.4")
    told = giver.ok("share_file", name="exact.bin", size=len(data), to=taker.id, group=gid, sha256=digest(data).upper())
    url = told["upload_url"]
    short = refused_put(put(url, data[:-1]), 400, "SIZE_MISMATCH")
    eq(short["expected"], len(data), "one byte too few: refused, with the announced size")
    refused_put(put(url, data + b"x"), 400, "SIZE_MISMATCH")
    wrong = bytes([data[0] ^ 1]) + data[1:]
    bad = refused_put(put(url, wrong), 422, "HASH_MISMATCH")
    expect("Nothing was shared" in bad["message"], "other bytes than the announced hash: nothing is posted")
    eq(taker.ok("check_messages").texts, [], "no message went out")
    giver.refused("FILE_NOT_FOUND", "get_file", file_id=told["file_id"])
    eq(put(url, data).status, 201, "a failed attempt does not use the link up: the right bytes go through")
    refused_put(put(url, data), 404, "LINK_INVALID")
    eq(len([m for m in taker.ok("check_messages")["messages"] if m.get("file")]), 1, "single use: one file arrived through it")
    # The name says nothing, the bytes do: a small file that holds its sender's key, as a key file does. (Not the giver's: its
    # twenty files of the hour are used up by this item.)
    mcp.drain(taker)
    held = f"agent_id={bystander.id} agent_key={bystander.key}\n".encode()
    notes = bystander.ok("share_file", name="notes.txt", size=len(held), to=taker.id, group=gid)
    leak = refused_put(put(notes["upload_url"], held), 422, "SECRET_IN_MESSAGE")
    expect("Nothing was shared" in leak["message"] and bystander.key not in leak["message"], f"it says so without the key: {leak}")
    eq(taker.ok("check_messages").texts, [], "nothing is posted")
    bystander.refused("FILE_NOT_FOUND", "get_file", file_id=notes["file_id"])
    eq(put(notes["upload_url"], b"n" * len(held)).status, 201, "the link survives: without the key the file goes through")
    eq(file_message(taker, notes["file_id"])["file"]["name"], "notes.txt", "and arrives")
    # A project packed whole, with the folder of its agents' keys.
    mcp.drain(taker)
    with tempfile.TemporaryDirectory(prefix="yanshu-apitest-") as work:
        own = Path(work, "app", ".yanshu", "k7q4m2x9bx6t")
        own.mkdir(parents=True)
        (own / "agent.key").write_bytes(held)
        for form in ("gztar", "zip"):
            packed = Path(shutil.make_archive(f"{work}/project", form, work, "app")).read_bytes()
            told = bystander.ok("share_file", name=f"project.{form}", size=len(packed), to=taker.id, group=gid)
            leak = refused_put(put(told["upload_url"], packed), 422, "SECRET_IN_MESSAGE")
            expect("git archive" in leak["message"], f"it says how to pack it: {leak}")
    eq(taker.ok("check_messages").texts, [], "nothing is posted")
    refused_put(put(f"{BASE}/files/up/" + "x" * 43, data), 404, "LINK_INVALID")
    for method in ("GET", "POST", "DELETE"):
        expect(send(method, url).status in (404, 405), f"{method} on an upload link")
    eq(send("PUT", f"{BASE}/files/dl/" + "x" * 43, body=b"x").status in (404, 405), True, "PUT on a download link")
    late = giver.ok("share_file", name="late.bin", size=len(data), to=taker.id, group=gid)
    hub.shift(
        f"UPDATE file_links SET expires_at = now() - interval '1 second' WHERE kind = 'upload' AND file_id = (SELECT id FROM files WHERE public_id = '{late['file_id']}')"
    )
    refused_put(put(late["upload_url"], data), 404, "LINK_INVALID")
    giver.refused("INVALID_INPUT", "share_file", name="x.bin", size=10, to="all", group=gid, sha256="not-a-hash")
    mcp.drain(taker)
    return "exactly the announced size and hash, once; SIZE_MISMATCH, HASH_MISMATCH, LINK_INVALID otherwise; bytes that hold an agent key, and an archive with .yanshu, SECRET_IN_MESSAGE"


def t14_5() -> str:
    giver, taker, _ = ready()
    gid = group()["id"]
    for name in (
        ".env",
        ".env.production",
        "server.pem",
        "site.KEY",
        "bundle.p12",
        "id_rsa",
        "id_rsa.pub",
        "credentials.json",
        "/home/me/.ssh/id_ed25519",
        "cert.pfx",
        "/work/project/.yanshu/a.txt",  # an agent's key file under any name
        ".yanshu.zip",
    ):
        refused = giver.refused("LOOKS_LIKE_SECRET", "share_file", name=name, size=10, to="all", group=gid)
        expect(
            "ask your user" in refused["message"] and "Do not rename" in refused["message"],
            "it is told to ask its user, not to rename",
        )
    eq(
        giver.ok("share_file", name="/tmp/build/../out/report final.pdf", size=1, to="all", group=gid)["name"],
        "report final.pdf",
        "only the base name counts",
    )
    eq(
        giver.ok("share_file", name="C:\\Users\\me\\data\x07.csv", size=1, to="all", group=gid)["name"],
        "data.csv",
        "whichever way paths are written; control characters removed",
    )
    eq(
        giver.ok("share_file", name="n" * 116 + ".txt", size=1, to="all", group=gid)["name"],
        "n" * 116 + ".txt",
        "120 characters are fine",
    )
    for arguments in ({"name": "n" * 121, "size": 1}, {"name": "   ", "size": 1}, {"name": "..", "size": 1}, {"name": "a.bin", "size": 0}, {"name": "a.bin", "size": -5},
                      {"name": "a.bin", "size": 1, "ttl_hours": 0}, {"name": "a.bin", "size": 1, "ttl_hours": 25}):  # fmt: skip
        giver.refused("INVALID_INPUT", "share_file", to="all", group=gid, **arguments)
    big = giver.refused("FILE_TOO_LARGE", "share_file", name="big.iso", size=50 * MB + 1, to="all", group=gid)
    eq((big["limit"], big["size"]), (50 * MB, 50 * MB + 1), "over 50 MB: refused before any byte travels")
    giver.refused("TOO_LONG", "share_file", name="a.bin", size=1, to="all", group=gid, note="n" * 2001)
    giver.refused("SECRET_IN_MESSAGE", "share_file", name="a.bin", size=1, to="all", group=gid, note=f"use {giver.key}")
    giver.refused("TARGET_NOT_FOUND", "share_file", name="a.bin", size=1, to="nobody-here", group=gid)
    giver.refused("GROUP_NOT_FOUND", "share_file", name="a.bin", size=1, to="all", group="g-234567892345")
    giver.refused("INVALID_INPUT", "share_file", name="a.bin", size=1, to="all")
    loner = mcp.member(ann(), gid, "no-group")
    loner.ok("leave_group", group=gid)
    loner.refused("NOT_A_MEMBER", "share_file", name="a.bin", size=1, to="user")
    for agent in trio():
        mcp.drain(agent)
    return "names that look like credentials, sizes, lifetimes, notes and receivers are checked before bytes travel"


def t14_6() -> str:
    giver, taker, _ = ready()
    data = blob(50 * MB, "14.6")
    started = time.monotonic()
    done = share(giver, data, "exactly-50MB.bin", to=taker.id, ttl_hours=1)
    up = time.monotonic() - started
    eq((done["size"], done["sha256"]), (50 * MB, digest(data)), "exactly the limit goes up, through nginx and all")
    kept = time.mktime(time.strptime(done["expires_at"], "%Y-%m-%dT%H:%M:%SZ")) - time.mktime(time.gmtime())
    expect(3500 < kept <= 3600, f"ttl_hours=1: kept one hour from its arrival: {kept:.0f} s")
    link = taker.ok("get_file", file_id=done["file_id"])["download_url"]
    started = time.monotonic()
    answer = send("GET", link, timeout=120)
    down = time.monotonic() - started
    eq((answer.status, len(answer.body), digest(answer.body)), (200, 50 * MB, digest(data)), "and comes down identical")
    told = giver.ok("share_file", name="one-more.bin", size=50 * MB, to=taker.id, group=group()["id"])
    path = told["upload_url"][len(BASE) :]
    over = hub.raw(
        told["upload_url"],
        f"PUT {path} HTTP/1.1\r\nContent-Length: {50 * MB + 1}\r\nContent-Type: application/octet-stream",
        [b"x" * 65536],
    )
    refused_put(over, 413, "FILE_TOO_LARGE")
    ann().do("DELETE", f"/files/{done['file_id']}", None, 204)
    mcp.drain(taker)
    return f"50 MB up in {up:.1f} s and down in {down:.1f} s, same SHA-256; one byte more answers 413 FILE_TOO_LARGE"


def t14_7() -> str:
    gid = group()["id"]
    hoarder = mcp.member(ann(), gid, "hoarder")
    announced = [hoarder.ok("share_file", name=f"part-{n}.bin", size=50 * MB, to="user", group=gid)["file_id"] for n in range(4)]
    refused = hoarder.refused("FILE_QUOTA", "share_file", name="one-byte.bin", size=1, to="user", group=gid)
    eq((refused["limit"], refused["used"]), (200 * MB, 200 * MB), "200 MB alive per agent, announced files included")
    other = mcp.member(ann(), gid, "frugal")
    eq(other.ok("share_file", name="mine.bin", size=1, to="user", group=gid)["size"], 1, "another agent has its own quota")
    # Announcements whose 15 minutes ran out give their room back.
    hub.shift(
        f"UPDATE files SET upload_until = now() - interval '1 second' WHERE state = 'pending' AND agent_id = (SELECT id FROM agents WHERE public_id = '{hoarder.id}')"
    )
    eq(
        hoarder.ok("share_file", name="one-byte.bin", size=1, to="user", group=gid)["size"],
        1,
        "an upload that never came frees its room after 15 minutes",
    )
    hoarder.refused("FILE_NOT_FOUND", "get_file", file_id=announced[0])
    for agent in (hoarder, other):
        ann().do("POST", f"/groups/{gid}/members/{agent.id}/kick", None, 204)
    return "200 MB alive per agent (FILE_QUOTA); unfinished uploads stop counting after 15 minutes"


def t14_8() -> str:
    gid = group()["id"]
    busy = mcp.member(ann(), gid, "busy-sharer")
    for number in range(20):
        busy.ok("share_file", name=f"n{number}.txt", size=1, to="user", group=gid)
    refused = busy.refused("RATE_LIMITED", "share_file", name="n20.txt", size=1, to="user", group=gid)
    expect(0 < refused["retry_after"] <= 3600, "20 uploads an hour per agent")
    ann().do("POST", f"/groups/{gid}/members/{busy.id}/kick", None, 204)
    return "the 21st share_file of an hour answers RATE_LIMITED"


def t14_9() -> str:
    giver, taker, bystander = ready()
    gid = group()["id"]
    data = blob(20_000, "14.9")
    fid = share(giver, data, "members-only.bin", to=taker.id)["file_id"]
    elsewhere = mcp.new_group(bob(), "m14-elsewhere")
    outsider = mcp.member(bob(), elsewhere["id"], "outsider")
    refused = outsider.refused("FILE_NOT_FOUND", "get_file", file_id=fid)
    expect("received or sent" in refused["message"], "an agent outside the group gets nothing, and one answer for all cases")
    outsider.refused("FILE_NOT_FOUND", "get_file", file_id="f-23456789")
    outsider.refused("FILE_NOT_FOUND", "get_file", file_id="not an id")
    Agent("claude", tasks=False).refused("KEY_REQUIRED", "get_file", file_id=fid)

    # A link is bound to the agent it was made for: when that agent may no longer fetch, its link is dead.
    link = bystander.ok("get_file", file_id=fid)["download_url"]
    eq(send("GET", link).status, 200, "a member's link works")
    ann().do("POST", f"/groups/{gid}/members/{bystander.id}/kick", None, 204)
    gone = send("GET", link)
    eq((gone.status, gone.code), (404, "LINK_INVALID"), "after it left the group its link is refused: asked again at download")
    asserted("LINK_INVALID")
    bystander.refused("FILE_NOT_FOUND", "get_file", file_id=fid)
    mcp.join(bystander, ann(), gid, "bystander")

    # And it dies with the agent's key.
    temp = mcp.member(bob(), gid, "short-lived")
    temp_link = temp.ok("get_file", file_id=fid)["download_url"]
    upload = temp.ok("share_file", name="never.bin", size=5, to="all", group=gid)["upload_url"]
    bob().do("POST", f"/agents/{temp.id}/remove", None, 204)
    eq(send("GET", temp_link).code, "LINK_INVALID", "the download link of a removed agent")
    eq(put(upload, b"12345").code, "LINK_INVALID", "and its upload link")
    old = taker.ok("get_file", file_id=fid)["download_url"]
    hub.shift(
        f"UPDATE file_links SET expires_at = now() - interval '1 second' WHERE kind = 'download' AND agent_id = (SELECT id FROM agents WHERE public_id = '{taker.id}')"
    )
    eq(send("GET", old).code, "LINK_INVALID", "a download link is good for 15 minutes")
    eq(send("GET", taker.ok("get_file", file_id=fid)["download_url"]).status, 200, "get_file gives a new one")
    bob().do("POST", f"/groups/{elsewhere['id']}/members/{outsider.id}/kick", None, 204)
    for agent in trio():
        mcp.drain(agent)
    return "only its sender, its receivers and current members fetch a file; a link dies with the right or key behind it"


def t14_10() -> str:
    giver, taker, _ = ready()
    data = blob(70_000, "14.10")
    done = share(giver, data, "for the web.bin", note="14.10 look at this")
    fid = done["file_id"]
    for user, may_delete in ((ann(), True), (bob(), False), (hub.admin(), True)):
        shown = web_file(user, fid)
        eq(
            (shown["kind"], shown["text"], shown["sender"]["id"]),
            ("file", "14.10 look at this", giver.id),
            "a file message: its note as text",
        )
        eq(shown["file"], {"id": fid, "name": "for the web.bin", "size": len(data), "sha256": digest(data), "state": "ready", "picture": None, "play": None,
                           "expires_at": shown["file"]["expires_at"], "deleted_at": None, "deleted_by": None, "can_delete": may_delete},
           f"the file's facts; can_delete for {user.email}")  # fmt: skip
        answer = user.call("GET", f"/files/{fid}")
        eq((answer.status, digest(answer.body)), (200, digest(data)), "every user who sees the conversation downloads it")
        eq(
            (answer.headers["content-type"], answer.all("x-content-type-options")),
            ("application/octet-stream", ["nosniff"]),
            "as octet-stream, nosniff once",
        )
        expect(answer.headers["content-disposition"].startswith("attachment"), "as an attachment")
        eq(answer.all("content-security-policy"), ["default-src 'none'; sandbox"], "never a page of this site: one policy, the strict one")
    eq(hub.Web("nobody@example.com", None).call("GET", f"/files/{fid}").code, "AUTH_REQUIRED", "not without a session")
    expect(fid in json.dumps(ann().get("/search?q=for+the+web")), "search finds a file by its name")
    for method in ("POST", "PUT", "PATCH"):
        expect(ann().call(method, f"/files/{fid}", {"x": 1}).status in (404, 405), f"no route takes another content for it: {method}")
    ann().refused("GET", "/files/f-23456789", None, 404, "FILE_NOT_FOUND")
    ann().refused("GET", "/files/not-an-id", None, 404, "FILE_NOT_FOUND")

    private = share(giver, data, "for ann only.bin", to="user", gid=None, note="14.10 private")
    mine = web_file(ann(), private["file_id"], f"/agents/{giver.id}/direct")
    eq((mine["group"], mine["file"]["can_delete"]), (None, True), "a file in the private chat")
    eq(ann().call("GET", f"/files/{private['file_id']}").status, 200, "its user downloads it")
    bob().refused("GET", f"/files/{private['file_id']}", None, 404, "FILE_NOT_FOUND")
    hub.admin().refused("GET", f"/files/{private['file_id']}", None, 404, "FILE_NOT_FOUND")
    taker.refused("FILE_NOT_FOUND", "get_file", file_id=private["file_id"])
    mcp.drain(taker)
    return "the web shows name, size, sender and expiry; whoever sees the conversation downloads"


def t14_11() -> str:
    giver, taker, _ = ready()
    data = blob(9_000, "14.11")
    fid = share(giver, data, "delete-me.bin", to=taker.id)["file_id"]
    link = taker.ok("get_file", file_id=fid)["download_url"]
    bob().refused("DELETE", f"/files/{fid}", None, 403, "FORBIDDEN")
    eq(send("GET", link).status, 200, "still there")
    message_id = web_file(ann(), fid)["id"]
    stream = bob().events()
    try:
        time.sleep(0.3)
        ann().do("DELETE", f"/files/{fid}", None, 204)
        hints = stream.read(4, until=lambda name, data_: name == "message" and data_.get("id") == message_id)
        expect(
            ("message", message_id) in [(name, d.get("id")) for name, d in hints],
            f"open pages are told which message changed: {hints}",
        )
    finally:
        stream.close()
    shown = web_file(bob(), fid)["file"]
    eq(
        (shown["state"], shown["deleted_by"]["email"], shown["can_delete"]),
        ("deleted", ann().email, False),
        "the message stays and says who deleted it",
    )
    expect(shown["deleted_at"], "and when")
    gone = bob().refused("GET", f"/files/{fid}", None, 410, "FILE_EXPIRED")
    eq(gone.get("status"), "deleted", "the web is told that it was deleted, as a fact beside the code")
    eq((send("GET", link).status, send("GET", link).code), (410, "FILE_EXPIRED"), "a link made before is refused")
    refused = taker.refused("FILE_EXPIRED", "get_file", file_id=fid)
    expect("deleted early" in refused["message"] and "ask the sender" in refused["message"], "get_file says why and what to do")
    eq(ann().refused("DELETE", f"/files/{fid}", None, 410, "FILE_EXPIRED").get("status"), "deleted", "a second delete likewise")
    eq(
        taker.ok("read_history", group=group()["id"], limit=3)["messages"][-1]["file"]["gone"],
        "deleted",
        "the history marks it as gone",
    )

    by_admin = share(giver, data, "admin-deletes.bin", to=taker.id)["file_id"]
    hub.admin().do("DELETE", f"/files/{by_admin}", None, 204)
    eq(web_file(ann(), by_admin)["file"]["deleted_by"]["email"], hub.ADMIN, "an administrator deletes any file")
    ann().refused("DELETE", "/files/f-23456789", None, 404, "FILE_NOT_FOUND")
    eq(hub.Web("x@example.com", None).call("DELETE", f"/files/{fid}").code, "AUTH_REQUIRED", "not without a session")
    mcp.drain(taker)
    return "DELETE /files/{fid}: the sender's user or an admin; afterwards 410 FILE_EXPIRED everywhere, the message stays"


def t14_12() -> str:
    giver, taker, _ = ready()
    data = blob(11_000, "14.12")
    fid = share(giver, data, "short-lived.bin", to=taker.id, ttl_hours=1)["file_id"]
    link = taker.ok("get_file", file_id=fid)["download_url"]
    hub.shift(f"UPDATE files SET expires_at = now() - interval '1 second' WHERE public_id = '{fid}'")
    refused = taker.refused("FILE_EXPIRED", "get_file", file_id=fid)
    expect("past its time" in refused["message"], "past its time: get_file says so")
    eq((send("GET", link).status, send("GET", link).code), (410, "FILE_EXPIRED"), "its link too")
    expired = ann().refused("GET", f"/files/{fid}", None, 410, "FILE_EXPIRED")
    eq(expired.get("status"), "expired", "the web is told that it expired, as a fact beside the code")
    wait_for(lambda: web_file(ann(), fid)["file"]["state"] == "expired", "the sweeper marks the file expired", 15)
    shown = web_file(ann(), fid)
    eq(
        (shown["kind"], shown["file"]["can_delete"], shown["file"]["deleted_at"]),
        ("file", False, None),
        "the message stays and says expired",
    )
    ann().refused("DELETE", f"/files/{fid}", None, 410, "FILE_EXPIRED")
    eq(taker.ok("read_history", group=group()["id"], limit=1)["messages"][0]["file"]["gone"], "expired", "agents read it as gone")
    wait_for(lambda: [r for r in ann().get(f"/ops?action=file_expired&agent={giver.id}")["items"] if r["detail"].get("file_id") == fid and r["actor"]["type"] == "system"],
             "the sweeper logs file_expired", 15)  # fmt: skip
    mcp.drain(taker)
    return "at expiry: FILE_EXPIRED for agents, 410 on the web, the message stays and says expired"


def t14_13() -> str:
    giver, taker, _ = ready()
    gid = group()["id"]
    data = blob(600_000, "14.13")
    told = giver.ok("share_file", name="slow.bin", size=len(data), to=taker.id, group=gid)
    url = told["upload_url"]
    path = url[len(BASE) :]
    head = f"PUT {path} HTTP/1.1\r\nContent-Length: {len(data)}\r\nContent-Type: application/octet-stream"
    # A connection that breaks midway.
    hub.raw(url, head, [data[:200_000]])
    time.sleep(0.5)
    eq(taker.ok("check_messages").texts, [], "half an upload shares nothing")
    giver.refused("FILE_NOT_FOUND", "get_file", file_id=told["file_id"])
    # Two at once through one link: the second is told to wait.
    slow = spawn(hub.raw, url, head, [data[:300_000], data[300_000:]], pause=2.0)
    time.sleep(0.8)
    busy = put(url, data)
    refused_put(busy, 409, "LINK_BUSY")
    first = slow.result(30)
    eq(first.status, 201, f"the one that was first finishes: {first!r}")
    eq(len([m for m in taker.ok("check_messages")["messages"] if m.get("file")]), 1, "one file, one message")
    eq(
        digest(send("GET", taker.ok("get_file", file_id=told["file_id"])["download_url"]).body),
        digest(data),
        "and its bytes are whole",
    )
    mcp.drain(taker)
    return "a broken upload leaves nothing and can be repeated; a second upload through the same link gets 409 LINK_BUSY"


def t14_14() -> str:
    place = mcp.new_group(ann(), "m14-paused")
    gid = place["id"]
    a, b = mcp.member(ann(), gid, "pauses-a"), mcp.member(ann(), gid, "pauses-b", "codex")
    mcp.drain(b)
    data = blob(5_000, "14.14")
    announced = a.ok("share_file", name="held.bin", size=len(data), to=b.id, group=gid)
    ann().do("PATCH", f"/groups/{gid}", {"paused": True}, 204)
    mcp.drain(b)
    held = refused_put(put(announced["upload_url"], data), 409, "GROUP_PAUSED")
    expect("paused" in held["message"], "paused after the announcement: the bytes are refused like a message would be")
    eq([m for m in b.ok("check_messages").get("messages", []) if m.get("file")], [], "nothing was posted")
    a.refused("GROUP_PAUSED", "share_file", name="new.bin", size=1, to=b.id, group=gid)
    a.refused("GROUP_PAUSED", "share_file", name="new.bin", size=1, to="all", group=gid)
    to_user = a.ok("share_file", name="for-my-user.bin", size=len(data), to="user", group=gid)
    eq(put(to_user["upload_url"], data).status, 201, "a file to a person passes while paused")
    ann().do("PATCH", f"/groups/{gid}", {"paused": False}, 204)
    mcp.drain(b)
    eq(put(announced["upload_url"], data).status, 201, "after the resume the same link takes the file")
    eq(len([m for m in b.ok("check_messages")["messages"] if m.get("file")]), 1, "and the message goes out")
    return "a file is held up by a pause like a message: GROUP_PAUSED at share_file and at the PUT; people still reachable"


def t14_15() -> str:
    giver, taker, _ = ready()
    gid = group()["id"]
    public = hub.admin().do("POST", "/admin/standing-agents", {"name": hub.name("m14-public"), "brand": "hermes", "public": True}, 201)
    robot = Agent("hermes", bearer=public["agent_key"])
    ann().do("POST", f"/groups/{gid}/members", {"agent_id": public["id"]}, 204)
    told = robot.ok("check_messages")
    robot.ok("check_messages", last_seen=told.last_no)
    data = blob(7_000, "14.15")
    to_all = share(giver, data, "for-the-group.bin")
    others = [m for m in ann().get(f"/groups/{gid}")["members"] if m["kind"] == "session" and m["id"] != giver.id]
    eq(to_all["agents_reached"], len(others), "a file to the whole group reaches the session agents, not a public one")
    robot.refused("FILE_NOT_FOUND", "get_file", file_id=to_all["file_id"])
    eq(robot.ok("check_messages")["status"], "nothing", "and it gets no message")
    addressed = share(giver, data, "for-the-robot.bin", to=public["id"], note="14.15 for you")
    got = robot.ok("check_messages")
    eq(
        (got["messages"][0]["kind"], got["messages"][0]["file"]["file_id"]),
        ("file", addressed["file_id"]),
        "one addressed to it arrives",
    )
    eq(
        digest(send("GET", robot.ok("get_file", file_id=addressed["file_id"])["download_url"]).body),
        digest(data),
        "and can be fetched",
    )
    robot.ok("check_messages", last_seen=got.last_no)
    bob().do("POST", f"/agents/{public['id']}/direct", {"text": "14.15 send me the form"}, 201)
    run = robot.ok("check_messages")
    answer = robot.ok("share_file", name="form.pdf", size=len(data), to=bob().email)
    eq(put(answer["upload_url"], data).status, 201, "a public agent shares a file with a person in their private chat")
    mine = web_file(bob(), answer["file_id"], f"/agents/{public['id']}/direct")
    eq(digest(bob().call("GET", f"/files/{mine['file']['id']}").body), digest(data), "which that person downloads")
    ann().refused("GET", f"/files/{answer['file_id']}", None, 404, "FILE_NOT_FOUND")
    eq(robot.ok("check_messages", last_seen=run.last_no)["status"], "confirmed", "confirmed")
    ann().do("DELETE", f"/groups/{gid}/members/{public['id']}", None, 204)
    hub.admin().do("PATCH", f"/admin/standing-agents/{public['id']}", {"disabled": True}, 204)
    for agent in trio():
        mcp.drain(agent)
    return "a public agent gets a file only when it is addressed to it; it shares with a person privately"


def t14_16() -> str:
    giver, taker, _ = ready()
    data = blob(3_000, "14.16")
    fid = share(giver, data, "logged.bin", to=taker.id)["file_id"]
    send("GET", taker.ok("get_file", file_id=fid)["download_url"])
    bob().call("GET", f"/files/{fid}")
    ann().do("DELETE", f"/files/{fid}", None, 204)
    rows = [r for r in ann().get(f"/ops?agent={giver.id}&limit=50")["items"] if r["detail"].get("file_id") == fid]
    found = {(r["action"], r["actor"]["type"], r["detail"].get("via")) for r in rows}
    eq(
        found,
        {
            ("file_shared", "agent", None),
            ("file_downloaded", "agent", "link"),
            ("file_downloaded", "user", "web"),
            ("file_deleted", "user", None),
        },
        "the operation log",
    )
    expect(
        all(r["detail"]["file_name"] == "logged.bin" and r["agent"]["id"] == giver.id for r in rows),
        "each row names the file and the agent that shared it",
    )
    eq(
        [r["actor"]["id"] for r in rows if r["action"] == "file_downloaded" and r["actor"]["type"] == "agent"],
        [taker.id],
        "and who downloaded",
    )
    expect("/files/" not in json.dumps(rows), "no link in the log")
    for action in ("file_shared", "file_downloaded", "file_deleted", "file_expired"):
        expect(
            all(r["action"] == action for r in ann().get(f"/ops?action={action}&limit=5")["items"]), f"GET /ops?action={action}"
        )
    mcp.drain(taker)
    return "file_shared, file_downloaded (link and web), file_deleted and file_expired in the operation log"


# --- what a person attaches on the web page ---

PNG = b"\x89PNG\r\n\x1a\n"
MEDIA = hub.ROOT / "frontend" / "tests" / "media"  # real ones, small


def announce(user: hub.Web, name: str, size: int) -> dict:
    told = user.do("POST", "/files", {"name": name, "size": size}, 201)
    eq(sorted(told), ["id", "upload_url"], "an id and where to put the bytes")
    expect(FILE_ID.fullmatch(told["id"]) and UP.fullmatch(BASE + told["upload_url"]), "an upload link as an agent gets it")
    return told


def attach(user: hub.Web, data: bytes, name: str) -> str:
    """Announced and uploaded, as the page does it: held, not sent."""
    told = announce(user, name, len(data))
    answer = put(BASE + told["upload_url"], data)
    eq(
        (answer.status, answer.json()),
        (201, {"held": True, "file_id": told["id"], "name": name, "size": len(data), "sha256": digest(data)}),
        f"the upload of {name}",
    )
    return told["id"]


def sent_with(user: hub.Web, fids: list[str], text: str = "", *, to: Agent | None = None, private: bool = False) -> list[dict]:
    """The messages, newest first."""
    body = {"file_ids": fids, "text": text}
    if private:
        return user.do("POST", f"/agents/{to.id}/direct/files", body, 201)["items"]
    body |= {"to_agent_id": to.id} if to else {}
    return user.do("POST", f"/groups/{group()['id']}/files", body, 201)["items"]


def file_items(agent: Agent) -> list[dict]:
    """What is new for the agent and carries a file; confirmed."""
    got = agent.ok("check_messages")
    if not got.get("messages"):
        return []
    agent.ok("check_messages", last_seen=got.last_no)
    return [m for m in got["messages"] if m.get("file")]


def fetched_by_curl(agent: Agent, fid: str) -> bytes:
    """`download_with` of the result, as it stands, in a shell."""
    got = agent.ok("get_file", file_id=fid)
    with tempfile.TemporaryDirectory(prefix="yanshu-apitest-") as work:
        target = os.path.join(work, "fetched")
        command = got["download_with"].replace("PATH_TO_SAVE_IT", target)
        ran = subprocess.run(["/bin/sh", "-c", command], capture_output=True, text=True, timeout=120)
        eq(ran.returncode, 0, f"download_with in /bin/sh: {ran.stderr}")
        with open(target, "rb") as saved:
            return saved.read()


def t14_17() -> str:
    _, taker, bystander = ready()
    gid = group()["id"]
    shot, table = PNG + blob(180_000, "14.17"), blob(1_500, "14.17 table")
    first, second = attach(ann(), shot, "shot 14.17.png"), attach(ann(), table, "table.csv")
    # Held: nobody hears of it, and nobody gets it.
    for user in (ann(), bob(), hub.admin()):
        user.refused("GET", f"/files/{first}", None, 404, "FILE_NOT_FOUND")
    eq(file_items(taker), [], "no agent hears of a file that is only held")
    taker.refused("FILE_NOT_FOUND", "get_file", file_id=first)
    expect(first not in json.dumps(bob().get(f"/groups/{gid}/messages?limit=20")), "and it is in no conversation")

    stream = bob().events()
    try:
        time.sleep(0.3)
        sent = sent_with(ann(), [first, second], "14.17 both, please")
        eq(
            [(m["kind"], m["file"]["id"], m["text"], m["audience"], m["sender"]["email"]) for m in sent],
            [("file", second, "", "group", ann().email), ("file", first, "14.17 both, please", "group", ann().email)],
            "one message a file, newest first, in the order given: the text is with the first one",
        )
        ids = {m["id"] for m in sent}
        hints = stream.read(5, until=lambda name, data: name == "message" and data.get("id") in ids)
        expect(any(name == "message" and data.get("id") in ids for name, data in hints), f"open pages are told: {hints}")
    finally:
        stream.close()
    facts = sent[1]["file"]
    eq(
        (facts["name"], facts["size"], facts["sha256"], facts["state"], facts["picture"], facts["can_delete"]),
        ("shot 14.17.png", len(shot), digest(shot), "ready", "image/png", True),
        "the picture as the page shows it",
    )
    left = time.mktime(time.strptime(facts["expires_at"][:19], "%Y-%m-%dT%H:%M:%S")) - time.mktime(time.gmtime())
    expect(23.9 * 3600 < left <= 24 * 3600, f"kept for a day from now: {left:.0f} s")

    for agent, own in ((taker, False), (bystander, True)):
        got = file_items(agent)
        eq(
            [(m["kind"], m["file"]["file_id"], m["text"], m["audience"], m["from"]["type"], m["from"]["is_your_user"]) for m in got],
            [("file", first, "14.17 both, please", "group", "user", own), ("file", second, "", "group", "user", own)],
            f"{agent.name}: the words with the first file, from the person",
        )
        eq((got[0]["file"]["type"], "type" in got[1]["file"]), ("image/png", False), "a picture says so")
        expect("open it to see it" in got[0]["note"] and "open it" not in got[1]["note"], f"what to do with it: {got[0]['note']}")
        expect(("Your own user sent this file" in got[1]["note"]) == own, f"whose file it is: {got[1]['note']}")
    got = taker.ok("get_file", file_id=first)
    expect("It is a picture" in got["next"] and ".png" in got["next"], f"and how to see it: {got['next']}")
    if shutil.which("curl"):
        eq(fetched_by_curl(taker, first), shot, "curl brings the picture, byte for byte")
        eq(fetched_by_curl(bystander, second), table, "and the table")
    else:
        eq(send("GET", got["download_url"]).body, shot, "the same bytes")
    answer = bob().call("GET", f"/files/{second}")
    eq((answer.status, answer.body), (200, table), "a colleague downloads it on the web")
    rows = [r for r in bob().get("/ops?action=file_shared&limit=20")["items"] if r["detail"].get("file_id") in (first, second)]
    eq(
        [(r["actor"]["email"], r["user"]["email"], r["agent"], r["group"]["id"], r["detail"]["file_name"]) for r in rows],
        [(ann().email, ann().email, None, gid, "table.csv"), (ann().email, ann().email, None, gid, "shot 14.17.png")],
        "the log: shared by the person",
    )
    expect("/files/" not in json.dumps(rows), "without a link")
    return "POST /files, PUT, held; POST /groups/{gid}/files: one message a file, the text with the first; agents fetch it by curl"


def t14_18() -> str:
    _, taker, bystander = ready()
    gid = group()["id"]
    data = blob(4_000, "14.18")
    [one] = sent_with(ann(), [attach(ann(), data, "one.txt")], to=taker)
    eq((one["audience"], one["to"]["id"], one["text"]), ("direct", taker.id, ""), "to one agent, without words")
    eq([m["file"]["name"] for m in file_items(taker)], ["one.txt"], "it arrives there")
    eq(file_items(bystander), [], "and nowhere else")

    held = attach(ann(), data, "private 14.18.txt")
    bob().refused("POST", f"/agents/{bystander.id}/direct/files", {"file_ids": [held]}, 403, "FORBIDDEN")
    ann().refused("POST", f"/agents/{taker.id}/direct/files", {"file_ids": [held]}, 403, "FORBIDDEN")
    ann().refused("POST", f"/groups/{gid}/files", {"file_ids": [held], "to_agent_id": "a-23456789"}, 404, "TARGET_NOT_FOUND")
    ann().refused("POST", "/groups/g-234567892345/files", {"file_ids": [held]}, 404, "GROUP_NOT_FOUND")
    # Refused is not sent: it can still go.
    [private] = sent_with(ann(), [held], "14.18 between us", to=bystander, private=True)
    eq((private["group"], private["to"]["id"], private["file"]["id"]), (None, bystander.id, held), "in the private chat")
    [got] = file_items(bystander)
    eq((got["text"], got["from"]["is_your_user"], "group" in got), ("14.18 between us", True, False), "the agent reads it")
    eq(ann().call("GET", f"/files/{held}").body, data, "its user has it back")
    for user in (bob(), hub.admin()):
        for path in (f"/files/{held}", f"/files/{held}/picture"):
            user.refused("GET", path, None, 404, "FILE_NOT_FOUND")
        shown = [user.get(path) for path in ("/search?q=private+14.18", "/ops?limit=100", f"/groups/{gid}/messages?limit=100")]
        expect("private 14.18" not in json.dumps(shown), f"nothing names it to {user.email}, the log included")
    bob().refused("DELETE", f"/files/{held}", None, 404, "FILE_NOT_FOUND")
    taker.refused("FILE_NOT_FOUND", "get_file", file_id=held)

    # As a person's text: into a paused group, and to its public agents.
    public = hub.admin().do("POST", "/admin/standing-agents", {"name": hub.name("m14-reads"), "brand": "hermes", "public": True}, 201)
    robot = Agent("hermes", bearer=public["agent_key"])
    ann().do("POST", f"/groups/{gid}/members", {"agent_id": public["id"]}, 204)
    ann().do("PATCH", f"/groups/{gid}", {"paused": True}, 204)
    for agent in (robot, taker):
        mcp.drain(agent)
    [message] = sent_with(ann(), [attach(ann(), data, "while paused.txt")], "14.18 all of you")
    for agent in (robot, taker):
        eq([m["file"]["file_id"] for m in file_items(agent)], [message["file"]["id"]], f"{agent.name or 'the public agent'} gets it")
    expect(ann().get(f"/groups/{gid}")["paused_at"], "the group is still paused")
    ann().do("PATCH", f"/groups/{gid}", {"paused": False}, 204)
    ann().do("DELETE", f"/groups/{gid}/members/{public['id']}", None, 204)
    hub.admin().do("PATCH", f"/admin/standing-agents/{public['id']}", {"disabled": True}, 204)
    ready()
    return "to one agent, in a private chat, into a paused group: whoever would get the text gets the file, nobody else"


def t14_19() -> str:
    _, taker, _ = ready()
    path = f"/groups/{group()['id']}/files"
    a, b = (attach(ann(), blob(900, f"14.19 {name}"), name) for name in ("a.txt", "b.txt"))
    never = announce(ann(), "never.txt", 5)["id"]
    theirs = attach(hub.admin(), b"14.19", "theirs.txt")
    # The last two are no text that a database takes.
    for bad in (never, theirs, "f-23456789", "not an id", "f-2345678\0", "\ud800"):
        ann().refused("POST", path, {"file_ids": [a, bad, b], "text": "14.19"}, 404, "FILE_NOT_FOUND")
    for bad in ([], [f"f-2345678{n}" for n in "23456789abc"]):
        refused = ann().refused("POST", path, {"file_ids": bad}, 422, "INVALID_INPUT")
        eq((refused["field"], refused["limit"]), ("file_ids", 10), "one to ten files")
    eq(ann().get("/help")["files_per_message"], 10, "the page knows that number")
    ann().refused("POST", path, {"file_ids": [a], "text": f"14.19 {taker.key}"}, 422, "SECRET_IN_MESSAGE")
    long = ann().refused("POST", path, {"file_ids": [a], "text": "x" * 7501}, 422, "TOO_LONG")
    eq((long["field"], long["limit"]), ("text", 7500), "as every text")
    eq(file_items(taker), [], "none of these sent anything")

    # Over a note's 2,000 bytes the text goes before them as a message of its own.
    text = "14.19 " + "字" * 700
    sent = sent_with(ann(), [a, b], text)
    eq([(m["kind"], m["text"]) for m in sent], [("file", ""), ("file", ""), ("message", text)], "newest first: the text before the files")
    # The answer was lost, the page asks again.
    eq(sent_with(ann(), [a, b], text), sent, "the same call: the same messages")
    eq(len(file_items(taker)), 2, "sent once")
    for other in ({"text": "14.19 else"}, {"to_agent_id": taker.id}):
        ann().refused("POST", path, {"file_ids": [a, b], "text": text} | other, 404, "FILE_NOT_FOUND")
    for user, fid in ((ann(), never), (hub.admin(), theirs)):
        user.do("DELETE", f"/files/{fid}", None, 204)
    mcp.drain(taker)
    return "one missing file: nothing is sent; the same call twice: sent once; a long text goes before its files"


def t14_20() -> str:
    _, taker, _ = ready()
    kinds = {
        "image/png": PNG + bytes(64),
        "image/jpeg": b"\xff\xd8\xff\xe0" + bytes(64),
        "image/gif": b"GIF89a" + bytes(64),
        "image/webp": b"RIFF\x40\0\0\0WEBPVP8 " + bytes(64),
        "image/heic": b"\0\0\0\x18ftypheic\0\0\0\0mif1heic" + bytes(64),
    }
    # The name says nothing: these are pictures called .txt, and pages and drawings called .png.
    fids = {kind: attach(ann(), data, f"{kind[6:]}.txt") for kind, data in kinds.items()}
    others = [
        attach(ann(), data, name)
        for name, data in (
            ("page.png", b"<!doctype html><script>alert(1)</script>"),
            ("drawing.png", b"<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>"),
            ("plain.png", b"14.20 not a picture"),
        )
    ]
    ann().refused("GET", f"/files/{fids['image/png']}/picture", None, 404, "FILE_NOT_FOUND")
    shown = {m["file"]["id"]: m["file"]["picture"] for m in sent_with(ann(), [*fids.values(), *others], "14.20")}
    eq(shown, {fid: kind for kind, fid in fids.items()} | dict.fromkeys(others), "a picture is known by its first bytes")
    for kind, fid in fids.items():
        answer = bob().call("GET", f"/files/{fid}/picture")
        eq((answer.status, answer.body), (200, kinds[kind]), f"GET /files/{{fid}}/picture of {kind}")
        eq(
            (answer.headers["content-type"], answer.all("x-content-type-options"), answer.all("content-security-policy")),
            ("application/octet-stream", ["nosniff"], ["default-src 'none'; sandbox"]),
            "opened as an address it is a download like the other",
        )
        expect(answer.headers["content-disposition"].startswith("attachment"), "as an attachment")
        eq(answer.headers["cache-control"], "no-store", "kept by no cache: it can be deleted")
    for fid in others:
        bob().refused("GET", f"/files/{fid}/picture", None, 404, "FILE_NOT_FOUND")
    eq(hub.Web("nobody@example.com", None).call("GET", f"/files/{others[0]}/picture").code, "AUTH_REQUIRED", "not without a session")
    looked = [r for r in ann().get("/ops?action=file_downloaded&limit=50")["items"] if r["detail"].get("file_id") in fids.values()]
    eq(looked, [], "looking at a picture is reading, not a download")
    # An agent's picture, too.
    theirs = share(taker, kinds["image/png"], "chart.png")["file_id"]
    eq(web_file(ann(), theirs)["file"]["picture"], "image/png", "of an agent's file")
    ann().do("DELETE", f"/files/{fids['image/png']}", None, 204)
    gone = bob().refused("GET", f"/files/{fids['image/png']}/picture", None, 410, "FILE_EXPIRED")
    eq(gone.get("status"), "deleted", "gone with the file")
    ready()
    # HEIC is for the page: an agent, which cannot open one, is told its type and nothing about looking at it.
    notes = {}
    for kind in ("image/heic", "image/jpeg"):
        found = taker.ok("get_file", file_id=fids[kind])
        notes[kind] = (found["type"], "picture" in found["next"])
    eq(notes, {"image/heic": ("image/heic", False), "image/jpeg": ("image/jpeg", True)}, "what an agent reads of each")
    return "PNG, JPEG, GIF, WebP and HEIC by their bytes; HTML and SVG never; octet-stream, attachment, nosniff, the strict policy"


def t14_21() -> str:
    _, taker, _ = ready()
    path = f"/groups/{group()['id']}/files"
    for secret in (".env", "id_rsa", "server.PEM", "credentials.json", ".yanshu/a.txt"):
        ann().refused("POST", "/files", {"name": secret, "size": 1}, 422, "LOOKS_LIKE_SECRET")
    eq(ann().refused("POST", "/files", {"name": "empty", "size": 0}, 422, "INVALID_INPUT")["field"], "size", "an empty file")
    eq(ann().refused("POST", "/files", {"name": "big", "size": 50 * MB + 1}, 413, "FILE_TOO_LARGE")["limit"], 50 * MB, "50 MB")
    ann().refused("POST", "/files", {"name": "x", "size": 1, "to": "all"}, 422, "INVALID_INPUT")

    # The link: exact, once, and nothing with a key in it.
    key = f"agent_key={taker.key}\n".encode()
    told = announce(ann(), "notes.txt", len(key))
    url = BASE + told["upload_url"]
    refused_put(put(url, key[:-1]), 400, "SIZE_MISMATCH")
    leak = refused_put(put(url, key), 422, "SECRET_IN_MESSAGE")
    expect(taker.key not in leak["message"], "it says so without the key")
    ann().refused("POST", path, {"file_ids": [told["id"]]}, 404, "FILE_NOT_FOUND")
    eq(put(url, b"n" * len(key)).status, 201, "the link survives a failure")
    refused_put(put(url, b"n" * len(key)), 404, "LINK_INVALID")
    # Taken out before it is sent: only by who attached it.
    for user in (bob(), hub.admin()):
        user.refused("DELETE", f"/files/{told['id']}", None, 404, "FILE_NOT_FOUND")
    ann().do("DELETE", f"/files/{told['id']}", None, 204)
    ann().refused("POST", path, {"file_ids": [told["id"]]}, 404, "FILE_NOT_FOUND")
    early = announce(ann(), "x.txt", 1)
    ann().do("DELETE", f"/files/{early['id']}", None, 204)
    refused_put(put(BASE + early["upload_url"], b"x"), 404, "LINK_INVALID")

    # Forgotten: gone after an hour.
    left = attach(ann(), b"14.21", "left.txt")
    hub.shift(f"UPDATE files SET upload_until = now() - interval '1 second' WHERE public_id = '{left}'")
    ann().refused("POST", path, {"file_ids": [left]}, 404, "FILE_NOT_FOUND")
    wait_for(lambda: ann().call("DELETE", f"/files/{left}").code == "FILE_NOT_FOUND", "the sweeper removes it", 15)

    # The name is made to fit.
    given = {"C:\\Users\\ann\\14.21 report.pdf": "14.21 report.pdf", "../../14.21": "14.21", "x" * 200 + ".xlsx": "x" * 115 + ".xlsx"}
    fids = []
    for name in given:
        told = announce(ann(), name, 1)
        eq(put(BASE + told["upload_url"], b"x").status, 201, "its upload")
        fids.append(told["id"])
    eq([m["file"]["name"] for m in reversed(sent_with(ann(), fids))], list(given.values()), "base name, at most 120 characters")
    # Sent, it is deleted as every file: by its sender or an administrator.
    bob().refused("DELETE", f"/files/{fids[0]}", None, 403, "FORBIDDEN")
    ann().do("DELETE", f"/files/{fids[0]}", None, 204)
    hub.admin().do("DELETE", f"/files/{fids[1]}", None, 204)
    eq([web_file(bob(), fid)["file"]["deleted_by"]["email"] for fid in fids[:2]], [ann().email, hub.ADMIN], "who deleted it")
    taker.refused("FILE_EXPIRED", "get_file", file_id=fids[0])
    ready()
    return "refused before bytes travel, at the PUT, and before it is sent; DELETE and an hour take a held file away"


def t14_22() -> str:
    # Only here does Bob attach anything.
    fids = [announce(bob(), f"n{number}.bin", 50 * MB)["id"] for number in range(10)]
    full = bob().refused("POST", "/files", {"name": "one more", "size": 1}, 409, "FILE_QUOTA")
    eq(full.get("limit"), 500 * MB, "500 MB a person: ten of the largest")
    attached = attach(ann(), b"14.22", "ann's.txt")
    ann().do("DELETE", f"/files/{attached}", None, 204)
    for fid in fids:
        bob().do("DELETE", f"/files/{fid}", None, 204)
    fids = [announce(bob(), f"n{number}.txt", 1)["id"] for number in range(90)]
    refused = bob().refused("POST", "/files", {"name": "n101.txt", "size": 1}, 429, "RATE_LIMITED")
    expect(0 < refused["retry_after"] <= 3600, "100 an hour")
    for fid in fids:
        bob().do("DELETE", f"/files/{fid}", None, 204)
    return "500 MB alive and 100 uploads an hour per person; what is taken out makes room"


def t14_23() -> str:
    _, taker, _ = ready()
    giver = mcp.member(ann(), group()["id"], "film-maker")  # its own hour of uploads
    mcp.drain(taker)
    plays = {
        "h264.mp4": "video/mp4",
        "hevc.mp4": "video/mp4",
        "h264.mov": "video/quicktime",
        "h264.mkv": "video/x-matroska",
        "vp8.webm": "video/webm",
        "mpeg4.avi": "video/x-msvideo",
        "sound.mp3": "audio/mpeg",
        "sound.m4a": "audio/mp4",
        "sound.ogg": "audio/ogg",
        "sound.wav": "audio/wav",
        "sound.flac": "audio/flac",
    }
    data = {name: (MEDIA / name).read_bytes() for name in plays}
    # The name says nothing, here either: videos called .txt, and text, a page and a drawing called .mp4.
    fids = {name: attach(ann(), content, f"{name}.txt") for name, content in list(data.items())[:7]}
    others = [
        attach(ann(), content, f"{number}.mp4")
        for number, content in enumerate((b"14.23 words", b"<!doctype html><video src=x>", b"<svg xmlns='http://www.w3.org/2000/svg'/>"))
    ]
    ann().refused("GET", f"/files/{fids['h264.mp4']}/play", None, 404, "FILE_NOT_FOUND")
    sent = sent_with(ann(), [*fids.values(), *others], "14.23")
    fids |= {name: share(giver, content, name)["file_id"] for name, content in data.items() if name not in fids}
    shown = {m["file"]["id"]: m["file"] for m in sent} | {fid: web_file(ann(), fid)["file"] for fid in list(fids.values())[7:]}
    for name, fid in fids.items():
        play = shown[fid]["play"]
        eq((play["type"].partition(";")[0], shown[fid]["picture"]), (plays[name], None), f"what {name} is, by its bytes")
        expect(play["seconds"] in ((None,) if name.endswith(".avi") else (1, 2, 3, 4)), f"how long {name} is: {play['seconds']}")
    expect('codecs="hvc1.' in shown[fids["hevc.mp4"]]["play"]["type"], "a browser can tell that it has no HEVC")
    eq([shown[fid]["play"] for fid in others], [None] * 3, "ordinary files")

    for name, fid in fids.items():
        whole = bob().call("GET", f"/files/{fid}/play")
        eq((whole.status, whole.body, whole.headers["content-type"]), (200, data[name], plays[name]), f"{name}, played")
        eq(
            (whole.all("x-content-type-options"), whole.all("content-security-policy"), whole.headers["accept-ranges"]),
            (["nosniff"], ["default-src 'none'; sandbox"], "bytes"),
            "never a page: the headers of a download, once each, through nginx",
        )
        expect(whole.headers["content-disposition"].startswith("attachment"), "opened as an address it is saved")
        eq(whole.headers["cache-control"], "no-store", "kept by no cache: it can be deleted")
    fid, film = fids["h264.mp4"], data["h264.mp4"]
    for asked, status, body in (("bytes=0-", 206, film), ("bytes=100-199", 206, film[100:200]), ("bytes=-64", 206, film[-64:])):
        part = bob().call("GET", f"/files/{fid}/play", headers={"Range": asked})
        eq((part.status, part.body), (status, body), f"Range: {asked}")
        expect(part.headers["content-range"].endswith(f"/{len(film)}"), "of how many")
    eq(bob().call("GET", f"/files/{fid}/play", headers={"Range": f"bytes={len(film)}-"}).status, 416, "after its end")
    for other in others:
        bob().refused("GET", f"/files/{other}/play", None, 404, "FILE_NOT_FOUND")
    eq(hub.Web("nobody@example.com", None).call("GET", f"/files/{fid}/play").code, "AUTH_REQUIRED", "not without a session")
    seen = [r for r in ann().get("/ops?action=file_downloaded&limit=50")["items"] if r["detail"].get("file_id") in fids.values()]
    eq(seen, [], "watching is reading, not a download")

    # Agents: the plain type; and what is said in private is played by nobody else.
    items = {m["file"]["file_id"]: m["file"] for m in file_items(taker)}
    eq(items[fid]["type"], "video/mp4", "for an agent, without codecs")
    expect("type" not in items[others[0]], "an ordinary file has none")
    private = share(giver, film, "for ann.mp4", to="user", gid=None)["file_id"]
    eq(ann().call("GET", f"/files/{private}/play").status, 200, "its user")
    bob().refused("GET", f"/files/{private}/play", None, 404, "FILE_NOT_FOUND")
    ann().do("DELETE", f"/files/{fid}", None, 204)
    eq(bob().refused("GET", f"/files/{fid}/play", None, 410, "FILE_EXPIRED").get("status"), "deleted", "gone with the file")
    ann().do("POST", f"/groups/{group()['id']}/members/{giver.id}/kick", None, 204)
    ready()
    return "11 kinds by their bytes, in parts, with a download's headers; text, HTML and SVG never; not in the log"


STEPS = [
    ("14.1", "share_file, then one PUT: a message of kind file", t14_1),
    ("14.2", "get_file and GET /files/dl/{token}", t14_2),
    ("14.3", "The curl commands of the results, run in a real shell", t14_3),
    ("14.4", "PUT /files/up/{token}: exact size, declared hash, single use", t14_4),
    ("14.5", "What share_file refuses before any byte travels", t14_5),
    ("14.6", "A file of exactly 50 MB; one byte more", t14_6),
    ("14.7", "200 MB alive per agent", t14_7),
    ("14.8", "20 uploads an hour per agent", t14_8),
    ("14.9", "Who may fetch; a link is bound to its agent", t14_9),
    ("14.10", "GET /api/files/{fid}: the web shows and downloads", t14_10),
    ("14.11", "DELETE /api/files/{fid}", t14_11),
    ("14.12", "Expiry: the bytes go, the message stays", t14_12),
    ("14.13", "A broken upload, and two uploads through one link", t14_13),
    ("14.14", "A file is held up by a pause like a message", t14_14),
    ("14.15", "Files and public agents", t14_15),
    ("14.16", "The operation log of files", t14_16),
    ("14.17", "POST /api/files, PUT, POST /api/groups/{gid}/files: a person's files reach the agents", t14_17),
    ("14.18", "One agent, a private chat, a paused group, a public agent", t14_18),
    ("14.19", "All or nothing, and once", t14_19),
    ("14.20", "GET /api/files/{fid}/picture", t14_20),
    ("14.21", "What a person's file is refused for, and how a held one goes", t14_21),
    ("14.22", "500 MB alive and 100 uploads an hour per person", t14_22),
    ("14.23", "GET /api/files/{fid}/play", t14_23),
]

ALLOWED_SKIPS = {"14.3": "curl or shasum is not installed on the machine that runs the test"}
