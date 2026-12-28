"""Major item NN — <name>. Plan: doc/backend_api_test_plan.md, section 4, item NN.

Copy to NN_<slug>.py and add the item and its sub-items to the plan first. Rules: SKILL.md, "Rules that keep it honest".
"""

from lib import hub, mcp
from lib.hub import eq, expect, once
from lib.mcp import Agent

ITEM = "NN <name>"
# PHASE = "last"            # only for an item that stops a service or uses up what all items share
# ALLOWED_SKIPS = {"N.2": "why this sub-item may be skipped; the plan says the same"}


@once
def ann() -> hub.Web:
    """A user of this item only: approved in advance, signed in once."""
    return hub.person("mNN-ann", "Ann NN")


@once
def group() -> dict:
    return mcp.new_group(ann(), "mNN-group")


@once
def agent() -> Agent:
    """A Claude Code session of Ann's, approved into the group, with an empty inbox."""
    found = mcp.member(ann(), group()["id"], "worker")
    mcp.drain(found)
    return found


def tN_1() -> str:
    sent = agent().ok("send_message", group=group()["id"], to="user", text="N.1 hello")
    eq(sent["sent"], True, "what the hub answered")
    shown = ann().get(f"/groups/{group()['id']}/messages")["items"][0]
    expect(shown["text"] == "N.1 hello" and shown["sender"]["id"] == agent().id, "and what the web shows afterwards")
    agent().refused("NO_LEAD", "send_message", group=group()["id"], to="lead", text="N.1")  # status and code together
    return "one line of what was seen: it goes into the report"


STEPS = [
    ("N.1", "What the sub-item is about, as in the plan", tN_1),
]
