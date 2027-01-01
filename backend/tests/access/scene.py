"""One private group in full use, and everybody who stands outside of it.

`MARK` is in every name, text and file that belongs to the group: whoever is outside must never read it.
"""

import json
import re
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import select

from app import pictures
from app.models import Agent, File, Group, GroupInvitation, Membership, User
from app.services import agent_looks, aliases, attachments, group_people, groups, invites, messages, questions, sharing
from app.services.identity import Credentials
from tests.pictures import plain
from tests.support import TestAgent, World

MARK = "zanzibar"
NAME = f"{MARK} plans"
# Of a form that is taken, and nobody has them.
NO_GROUP, NO_AGENT, NO_QUESTION, NO_FILE = "g-222222222222", "a-22222222", "q-22222222", "f-22222222"
NO_NAME = "nowhere plans"


@dataclass
class Secret:
    group: Group
    chief: TestAgent  # ann's, and the lead
    worker: TestAgent  # cat's
    dans: TestAgent  # taken out with messages waiting
    question: str
    to_person: str
    file: str
    picture_file: str
    join_id: UUID
    invitation_id: UUID
    bringing_id: UUID  # chief asks to bring in others
    agreed_id: UUID  # worker may
    line_id: UUID  # the line of one of them that runs already
    message_id: UUID
    picture: str
    face: str  # the picture of chief


@dataclass
class Scene:
    world: World
    ann: User  # owns the private group
    cat: User  # is in it
    dan: User  # was in it
    bob: User  # never was
    boss: User  # an administrator, never was
    eve: User  # the user of a public agent that ann brought in
    open: Group  # public, bob's
    served: TestAgent  # eve's public session, in the private group
    robot: TestAgent  # boss's, without a session, in the private group too
    bobs: TestAgent
    roamer: TestAgent  # bob's public session, outside
    machine: TestAgent  # boss's, without a session, outside
    cats: TestAgent  # not in the group, though its user is
    dans: TestAgent  # was in it

    @classmethod
    async def of(cls, world: World) -> "Scene":
        ann, cat, dan, bob, eve = [await world.user(name, signed_in=True) for name in ("ann", "cat", "dan", "bob", "eve")]
        boss = await world.user("boss", admin=True)
        group = await world.group(bob, "Open")
        agents = {}
        for name, user in (("served", eve), ("bobs", bob), ("roamer", bob), ("cats", cat), ("dans", dan)):
            agents[name] = await world.agent(user, group, name=name)
        for name, user in (("served", eve), ("roamer", bob)):
            await world.publish(user, agents[name])
        robot, machine = [await world.standing(boss, group, name=name) for name in ("Robot", "Machine")]
        people = {"ann": ann, "cat": cat, "dan": dan, "bob": bob, "boss": boss, "eve": eve}
        return cls(world=world, **people, open=group, **agents, robot=robot, machine=machine)

    @property
    def outsiders(self) -> dict[str, User]:
        """Somebody removed, somebody who never was there, an administrator, the user of a public agent that is in it."""
        return {"removed": self.dan, "never": self.bob, "administrator": self.boss, "agent's user": self.eve}

    async def secret(self) -> Secret:
        """Everything that a group can have, done through the services."""
        world, ann, cat, dan = self.world, self.ann, self.cat, self.dan
        group = await world.group(ann, f"{MARK} at first", private=True)
        gid = group.public_id
        await world.do(groups.rename, ann.id, gid, NAME)
        await world.do(groups.set_look, ann.id, gid, {"icon": "rocket"})
        for person in (cat, dan):
            await world.invite(ann, group, person)
        await world.do(group_people.invite, ann.id, gid, f"{MARK}@example.com")
        chief = await world.agent(ann, group, name=f"{MARK}-chief")
        worker = await world.agent(cat, group, name=f"{MARK}-worker")
        await world.do(aliases.set_alias, cat.id, worker.public_id, f"{MARK}-alias")
        asked = await world.request(dan, group, "dans", self.dans.creds)
        await world.approve(dan.id, await world.join_id(asked))
        for guest in (self.served, self.robot):
            await world.do(sharing.add_to_group, ann.id, gid, guest.public_id)
        await world.do(groups.set_lead, ann.id, gid, chief.public_id)
        await world.do(messages.announce_by_user, ann.id, gid, f"{MARK}: the rule here", None)
        said = await world.do(messages.send_by_user, ann.id, gid, f"{MARK}: to everybody")
        await world.do(messages.send_by_user, cat.id, gid, f"{MARK}: to one", to_agent=self.served.public_id)
        await world.do(messages.send_by_user, cat.id, gid, f"{MARK}: to the robot", to_agent=self.robot.public_id)
        await world.do(messages.send_directly, ann.id, chief.public_id, f"{MARK}: in private")
        await world.send(worker, group, f"{MARK}: from an agent")
        await world.send(chief, group, f"{MARK}: to another", to=self.served.public_id)
        question = await world.do(questions.ask, chief.id, f"{MARK}: which?", group_ref=gid, options=["A", "B"])
        answered = await world.do(questions.ask, worker.id, f"{MARK}: and here?", group_ref=gid)
        await world.do(questions.answer_on_web, cat.id, answered.public_id, f"{MARK}: this one")
        bringing = await world.do(invites.ask, chief.id, gid, [f"{MARK}-tests"], f"{MARK}: to test")
        agreed = await world.do(invites.ask, worker.id, gid, [f"{MARK}-docs"], f"{MARK}: to write", running=[f"{MARK}-open"])
        await world.do(invites.approve, cat.id, agreed.request.id)
        [approval] = [item for item in await world.drain(worker) if "new_agents" in (item.fields or {})]
        [code] = re.findall(r"ic_\w{20}", approval.fields["new_agents"][1]["paste"])
        await world.do(invites.join, Credentials(), email=cat.email, code=code, group_ref=gid)
        file = await world.file(chief, group, MARK.encode(), name=f"{MARK}.txt")
        [sent] = await world.do(
            attachments.send_to_group, cat, gid, [await world.hold(cat, plain(), f"{MARK}.png")], f"{MARK}: a picture"
        )
        await world.do(groups.set_paused, ann.id, gid, True)
        await world.do(groups.set_paused, ann.id, gid, False)
        # Dan goes, with what his agent had not taken.
        await world.do(group_people.remove, ann.id, gid, dan.id)
        waiting = await world.request(cat, group, f"{MARK}-newcomer")
        await world.do(groups.set_picture, ann.id, gid, await pictures.redraw(plain()))
        await world.do(agent_looks.set_picture, ann.id, chief.public_id, await pictures.redraw(plain("blue")))
        await world.do(agent_looks.set_look, cat.id, worker.public_id, {"icon": "rocket"})
        await world.sweep()

        async with world.db.transaction() as session:
            row = await session.get_one(Group, group.id)
            join_id = await session.scalar(select(Membership.id).where(Membership.code == waiting.code))
            invitation = await session.scalar(select(GroupInvitation.id).where(GroupInvitation.group_id == group.id))
            drawn = await session.scalar(select(File.public_id).where(File.id == sent.file_id))
            face = await session.scalar(select(Agent.picture).where(Agent.id == chief.id))
            assert row.picture and join_id and invitation and drawn and face
        return Secret(
            group=await world.reload(group),
            chief=chief,
            worker=worker,
            dans=self.dans,
            question=question.public_id,
            to_person=answered.public_id,
            file=file.public_id,
            picture_file=drawn,
            join_id=join_id,
            invitation_id=invitation,
            bringing_id=bringing.request.id,
            agreed_id=agreed.request.id,
            line_id=agreed.invited[0].invite.id,
            message_id=said.id,
            picture=row.picture,
            face=face,
        )


def without_time(value: Any, agents: set[str]) -> Any:
    """That a public agent is busy shows, whatever it works on (contract, section 2): its presence says nothing here."""
    if isinstance(value, dict):
        busy = value.get("id") in agents
        return {
            key: without_time(item, agents)
            for key, item in value.items()
            if not (busy and key in ("presence", "last_seen_at")) and key != "online_count"
        }
    if isinstance(value, list):
        return [without_time(item, agents) for item in value]
    return value


def marked(value: Any) -> bool:
    return MARK in json.dumps(value, ensure_ascii=False).lower()
