"""The tools (section 7). Every call: who is it, confirm `last_seen`, act, count what is unread.

The rules are the services'. Here: one signature per tool, and results that say what to do next.
"""

import logging
from collections.abc import Awaitable, Callable, Coroutine, Sequence
from dataclasses import replace
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from mcp.server.mcpserver import Context
from mcp_types import CallToolResult
from pydantic import Field
from pydantic.json_schema import SkipJsonSchema
from sqlalchemy.ext.asyncio import AsyncSession

from app import clock, ids
from app.errors import Code, DomainError
from app.mcp_server import results, texts
from app.mcp_server.caller import credentials, url_wait, waits_in_background
from app.mcp_server.results import Body
from app.models import ActorType, Agent, Audience, Group, InviteStatus, MemberStatus, Message, MessageKind, User
from app.runtime import Runtime
from app.services import (
    access,
    announcements,
    calls,
    directory,
    files,
    forms,
    group_people,
    groups,
    history,
    identity,
    inbox,
    invite_runs,
    invites,
    joins,
    key_file,
    launchers,
    leads,
    media,
    members,
    messages,
    oplog,
    recognition,
    waits,
)
from app.services import questions as question_service
from app.services.identity import Caller, Credentials
from app.services.inbox import Batch
from app.services.joins import JoinResult
from app.services.messages import Sent
from app.services.recognition import SavedKey
from app.waiting import Ended, hold

log = logging.getLogger(__name__)

type Work = Callable[[AsyncSession, Caller], Awaitable[Body]]

# How a wait ended, beyond `Ended`: asked without waiting; a task that ran out; one whose result was given out before.
CHECKED = "checked"
EXPIRED = "expired"
DELIVERED = "delivered"
_MAX_NAMES = 20
# Between a question and the wait after it lies what the agent writes to its user.
_WRITING_SECONDS = 30


def _plain_schema(schema: dict[str, Any]) -> None:
    schema.pop("default", None)


def _about(name: str, **more: Any) -> Any:
    """`more`: what the schema says beyond the type. Beside `Any` it is all of it: the services then refuse a wrong shape,
    in words that help."""

    def schema(found: dict[str, Any]) -> None:
        _plain_schema(found)
        found.update(more)

    return Field(description=texts.ARGUMENTS[name], json_schema_extra=schema)


def _as(tool: str) -> Any:
    """The same argument of a tool that every client has loaded (`CORE`), for one that may come later. Never in a core tool."""
    return Field(description=f"As in {tool}.", json_schema_extra=_plain_schema)


def _optional(description: str, **more: Any) -> Any:
    return Field(description=description, json_schema_extra=_plain_schema, **more)


_TEXT = {"type": "string"}
# One of `new_sessions`; a name alone is taken, too.
_NEW_ONE = {"type": "object", "properties": {"name": _TEXT, "as": _TEXT}, "required": ["name"]}
# One entry of `questions`; `forms.take` understands more than this.
_ENTRY = {
    "type": "object",
    "properties": {
        "question": _TEXT,
        "template": _TEXT | {"enum": list(forms.TEMPLATES)},
        "options": {
            "type": "array",
            "items": {"type": "object", "properties": {"label": _TEXT, "description": _TEXT}, "required": ["label"]},
        },
        "optional": {"type": "boolean"},
    },
    "required": ["question"],
}

# No `type` aliases here: they become `$ref`s in the schema. Optional, but without `null` in the schema: not every
# client understands a union.
_NoText = str | SkipJsonSchema[None]
AgentKey = Annotated[_NoText, _about("agent_key")]
LastSeen = Annotated[int | SkipJsonSchema[None], _about("last_seen")]
SessionId = Annotated[_NoText, _about("session_id")]
# A secret, but no credential: it goes to `joins.request` or `recognition.whoami` alone, never into `Credentials`.
ConnectCode = Annotated[_NoText, _about("connect_code")]
ConnectCodeAgain = Annotated[_NoText, _about("connect_code_again")]
GroupRef = Annotated[str, Field(description=texts.ARGUMENTS["group"])]


class Tools:
    """The public methods are the tools; server.py registers them."""

    def __init__(self, runtime: Runtime) -> None:
        self.db = runtime.db
        self.hub = runtime.hub
        self.settings = runtime.settings

    # --- joining ---

    async def join_group(
        self,
        ctx: Context,
        group: GroupRef,
        user_email: Annotated[str, Field(description=texts.ARGUMENTS["user_email"])],
        agent_name: Annotated[str, Field(description=texts.ARGUMENTS["agent_name"])],
        connect_code: ConnectCode = None,
        session_id: SessionId = None,
        agent_key: AgentKey = None,
        last_seen: LastSeen = None,
    ) -> CallToolResult:
        creds = credentials(ctx.request_context, agent_key, session_id)
        if refused := _no_session_id(creds):
            return refused
        return await self._request(
            creds, last_seen, email=user_email, name=agent_name, connect_code=connect_code, group_ref=group
        )

    async def create_group(
        self,
        ctx: Context,
        group_name: Annotated[str, Field(description=texts.ARGUMENTS["group_name"])],
        user_email: Annotated[_NoText, _as("join_group")] = None,
        agent_name: Annotated[_NoText, _as("join_group")] = None,
        connect_code: Annotated[_NoText, _as("join_group")] = None,
        session_id: Annotated[_NoText, _as("join_group")] = None,
        agent_key: AgentKey = None,
        last_seen: LastSeen = None,
    ) -> CallToolResult:
        creds = credentials(ctx.request_context, agent_key, session_id)
        if refused := _no_session_id(creds):
            return refused
        if user_email and agent_name:
            return await self._request(
                creds, last_seen, email=user_email, name=agent_name, connect_code=connect_code, new_group=group_name
            )
        if user_email or agent_name:
            return results.failure(Code.INVALID_INPUT, "Pass both user_email and agent_name, or none of them.")

        async def work(session: AsyncSession, caller: Caller) -> Body:
            made = await groups.create_by_agent(session, caller.agent_id, group_name)
            return {"created": True, "group": results.place(made.public_id, made.name), "next": texts.CREATED}

        return await self._act(creds, last_seen, work, without_key=texts.CREATE_NEEDS_USER)

    async def _request(self, creds: Credentials, last_seen: int | None, **what: Any) -> CallToolResult:
        async def run() -> CallToolResult:
            code = what.get("connect_code")
            async with self.db.transaction() as session:
                if "group_ref" in what and ids.is_invite_code(code):
                    joined = await invites.join(session, creds, email=what["email"], code=code, group_ref=what["group_ref"])
                else:
                    joined = await joins.request(session, creds, **what)
            # The agent exists now, so this call counts like any other.
            known = replace(creds, agent_key=joined.caller.agent_key, header_key=None)
            own: Sequence[directory.OwnGroup] = []
            unread = None
            saving: Body = {}
            try:
                async with self.db.transaction() as session:
                    caller = await calls.begin(session, known, last_seen)
                    own = await directory.own_groups(session, caller.agent_id)
                    if joined.invited:
                        # Any other agent gets this with its approval.
                        saving = self._saving(await key_file.offer(session, caller, creds.session_hash))
                    unread = await _unread(session, caller)
            except DomainError:
                # The request stands and its key and code must reach the agent: without them it would join once more.
                pass
            return results.success(self._joined(creds, joined, own) | saving, unread)

        return await guarded(run())

    def _joined(self, creds: Credentials, joined: JoinResult, own: Sequence[directory.OwnGroup]) -> Body:
        caller = joined.caller
        body: Body = {"status": joined.status}
        if joined.code:
            told = texts.approve(
                joined.code, caller.public_id, joined.name, joined.group_id, joined.group_name, self.settings.public_url
            )
            # The group and both names stand in it, and in the approval.
            body |= {"approval_code": joined.code, "tell_your_user": told}
        if joined.status == MemberStatus.ACTIVE:
            body |= {"group": results.place(joined.group_id, joined.group_name), "your_name": joined.name}
            # Only a member learns who leads the group.
            mine = next((o for o in own if o.group and o.group.public_id == joined.group_id), None)
            body["lead"] = results.own_group(mine)["lead"] if mine else None
        body |= _identity(caller)
        body["next"] = texts.join_next(joined.code) if joined.status == MemberStatus.PENDING else texts.JOINED
        if joined.invited:
            body["next"] = texts.INVITED
        if joined.not_public:
            body["next"] = f"{texts.NOT_PUBLIC} {body['next']}"
        if creds.brand == "claude-code" and not creds.session_id:
            body["next"] += " " + texts.SESSION_HINT
        return body

    async def leave_group(
        self, ctx: Context, group: GroupRef, agent_key: AgentKey = None, last_seen: LastSeen = None
    ) -> CallToolResult:
        async def work(session: AsyncSession, caller: Caller) -> Body:
            try:
                found = await access.find_group(session, access.Within(caller.agent_id), group)
            except DomainError:
                found = None  # a request to create it, or nothing: `leave` says which
            name = await members.leave(session, caller.agent_id, group)
            return {"left": results.place(found.public_id, name) if found else {"name": name, "request_withdrawn": True}}

        return await self._act(credentials(ctx.request_context, agent_key), last_seen, work)

    async def delete_group(
        self, ctx: Context, group: GroupRef, agent_key: AgentKey = None, last_seen: LastSeen = None
    ) -> CallToolResult:
        async def work(session: AsyncSession, caller: Caller) -> Body:
            gone = await groups.delete(session, oplog.by_agent(caller.agent_id), group)
            return {"deleted": results.place(gone.public_id, gone.name)}

        return await self._act(credentials(ctx.request_context, agent_key), last_seen, work)

    # --- who and where ---

    async def whoami(
        self,
        ctx: Context,
        session_id: Annotated[_NoText, _about("session_id_again")] = None,
        connect_code: ConnectCodeAgain = None,
        agent_key: AgentKey = None,
        last_seen: LastSeen = None,
    ) -> CallToolResult:
        creds = credentials(ctx.request_context, agent_key, session_id)
        if refused := _no_session_id(creds):
            return refused

        async def run() -> CallToolResult:
            async with self.db.transaction() as session:
                found = await recognition.whoami(session, creds, last_seen, connect_code)
            if isinstance(found, SavedKey):
                following = texts.READ_NOTE_CC if creds.brand == "claude-code" else texts.READ_NOTE
                # Nothing else, not even the agent's id: the session id that found the file proves nothing.
                return results.success({"status": "key_file", "read_with": found.read_with, "next": following}, None)
            caller = found.caller
            if caller.code:
                return _asks_back(caller)
            if caller.limited:
                body: Body = {"status": "waiting_to_be_recognised"}
                if found.code:
                    told = texts.recognise(found.code, caller.public_id, self.settings.public_url)
                    body |= {"approval_code": found.code, "tell_your_user": told}
                # Nothing else about the agent: the session id that found it proves nothing.
                return results.success(body | _identity(caller) | {"next": texts.recognise_next(found.code)}, None)
            async with self.db.transaction() as session:
                saving = self._saving(await key_file.offer(session, caller, creds.session_hash))
                body = _identity(caller) | saving | {"name": caller.name}
                if caller.public:
                    body["public_agent"] = True
                if caller.approved and not caller.standing:
                    # Not before a user let it in: until then anybody who guessed an address would read whose it is.
                    user = await session.get_one(User, caller.user_id)
                    body["your_user"] = {"name": user.display_name, "email": user.email}
                own = await directory.own_groups(session, caller.agent_id)
                body["groups"] = [
                    results.own_group(one) | told for one, told in zip(own, await _rules(session, caller, own), strict=True)
                ]
                body |= _may_miss(caller)
                body["next"] = texts.WHOAMI_STANDING if caller.standing else texts.WHOAMI
                if saving:
                    body["next"] = texts.WHOAMI_SAVE + body["next"]
                if creds.brand == "claude-code":
                    if creds.session_id:
                        await launchers.named(session, caller.agent_id)
                    else:
                        body["next"] = texts.WHOAMI_SESSION + body["next"]
                return results.success(results.shorten(body, "groups"), await _unread(session, caller))

        return await guarded(run())

    async def list_groups(self, ctx: Context, agent_key: AgentKey = None, last_seen: LastSeen = None) -> CallToolResult:
        async def work(session: AsyncSession, caller: Caller) -> Body:
            found = await directory.list_groups_for_agent(session, caller.agent_id)
            # Stable: by name within each half.
            found.sort(key=lambda entry: entry[1] is None)
            body: Body = {"groups": [results.group(view, you=status) for view, status in found]} | _may_miss(caller)
            return results.shorten(body, "groups")

        return await self._act(credentials(ctx.request_context, agent_key), last_seen, work)

    async def group_info(
        self, ctx: Context, group: GroupRef, agent_key: AgentKey = None, last_seen: LastSeen = None
    ) -> CallToolResult:
        async def work(session: AsyncSession, caller: Caller) -> Body:
            view, found = await directory.group_for_agent(session, caller.agent_id, group)
            body: Body = {"group": results.group(view) | ({"pause": pause} if (pause := results.pause(view)) else {})}
            if found is None:
                return body | {"note": texts.MEMBERS_HIDDEN}
            if duties := await leads.duties(session, await session.get_one(Agent, caller.agent_id), view.group):
                body["your_duties"] = duties
            body["announcement"] = await _announcement(session, caller, view.group.id)
            if not view.group.public:
                body["people"] = [
                    results.person(one.user, owner=one.is_owner) for one in await group_people.of_group(session, view.group)
                ]
            if closed := await _closed(session, caller, [one.agent for one in found]):
                body["note"] = closed
            return results.with_members(body, found, caller)

        return await self._act(credentials(ctx.request_context, agent_key), last_seen, work)

    async def set_announcement(
        self,
        ctx: Context,
        group: GroupRef,
        text: Annotated[str, _about("announcement")],
        replaces: Annotated[_NoText, _about("replaces")] = None,
        agent_key: AgentKey = None,
        last_seen: LastSeen = None,
    ) -> CallToolResult:
        async def work(session: AsyncSession, caller: Caller) -> Body:
            try:
                done = await messages.announce_by_agent(session, caller.agent_id, group, text, replaces or None)
            except DomainError as error:
                if error.code == Code.ANNOUNCEMENT_CHANGED:
                    # All that the next call needs.
                    found = await access.find_group(session, access.AsAgent(caller.agent_id), group)
                    error.data["announcement"] = await _announcement(session, caller, found.id)
                raise
            message = done.message
            held = message is not None and bool(message.body)
            body: Body = {"announced": True, "version": str(message.id)} if message and held else {"removed": True}
            if done.bound:
                body["tell_your_user"] = texts.no_longer_bound(done.bound, removed=not held)
            elif done.first:
                body["tell_your_user"] = texts.BINDS_NOBODY
            if done.paused_group:
                return body | {"group_paused": True, "next": texts.paused_now(public=done.paused_group.public)}
            return body | {"note": texts.ANNOUNCED if done.changed else texts.UNCHANGED}

        return await self._act(credentials(ctx.request_context, agent_key), last_seen, work)

    async def invite_agents(
        self,
        ctx: Context,
        group: GroupRef,
        reason: Annotated[str, _about("invite_reason")],
        running_sessions: Annotated[Any, _about("invite_running", type="array", items=_TEXT)] = None,
        new_sessions: Annotated[Any, _about("invite_new", type="array", items=_NEW_ONE)] = None,
        closed_agents: Annotated[Any, _about("invite_closed", type="array", items=_TEXT)] = None,
        agent_key: AgentKey = None,
        last_seen: LastSeen = None,
    ) -> CallToolResult:
        """The invitations themselves come with the message that its user agreed (`invite_facts.lines`), never here."""

        async def work(session: AsyncSession, caller: Caller) -> Body:
            view = await invites.ask(
                session, caller.agent_id, group, new_sessions, reason, running=running_sessions, closed=closed_agents
            )
            called = view.called()
            running = [one.invite.name for one in view.invited if one.invite.running]
            new = [one.invite.name for one in view.invited if not one.invite.running]
            until = view.request.expires_at
            body: Body = {"status": view.status, "requested": called, "expires_at": until}
            if view.status == InviteStatus.APPROVED:
                missing = [one.invite for one in view.invited if not one.agent_id and not one.opened]
                open_ones, others = ([one.name for one in missing if one.running is state] for state in (True, False))
                return body | {"next": texts.invites_agreed(open_ones, others, f"{until:%H:%M}")}
            return body | {"next": texts.invites_next(running, new, [one.name for one in view.closed], self.settings.public_url)}

        return await self._act(credentials(ctx.request_context, agent_key), last_seen, work)

    # --- messages ---

    async def send_message(
        self,
        ctx: Context,
        text: Annotated[str, Field(description="The message.")],
        to: Annotated[
            str,
            Field(
                description='"all" (only what concerns everybody), "lead", an agent\'s id or name, "user" (your own user), or '
                "the from.email of a person who wrote to you or in the group (a public agent: any user's address)."
            ),
        ],
        group: Annotated[_NoText, _optional("Id (g-...) or name. Leave it out only for the private chat with a person.")] = None,
        kind: Annotated[
            str,
            Field(
                description='"progress": a progress report, usually to="lead".',
                json_schema_extra={"enum": list(messages.AGENT_KINDS)},
            ),
        ] = "message",
        client_msg_id: Annotated[
            _NoText, _optional("Your own unique id for this message: a repeated call then cannot send twice.")
        ] = None,
        agent_key: AgentKey = None,
        last_seen: LastSeen = None,
    ) -> CallToolResult:
        async def work(session: AsyncSession, caller: Caller) -> Body:
            sent = await messages.send_by_agent(
                session,
                caller.agent_id,
                group_ref=group or None,
                text=text,
                to=to,
                kind=kind,
                client_msg_id=client_msg_id or None,
            )
            return await _sent(session, caller, sent)

        return await self._act(credentials(ctx.request_context, agent_key), last_seen, work)

    async def read_history(
        self,
        ctx: Context,
        group: Annotated[_NoText, _optional("Id (g-...) or name.")] = None,
        with_: Annotated[
            _NoText,
            _optional(
                'A private chat instead of `group`: "user" (your own user), or for a public agent the person\'s e-mail address.',
                alias="with",
            ),
        ] = None,
        before: Annotated[UUID | SkipJsonSchema[None], _optional("`before` of the previous result: still older ones.")] = None,
        limit: Annotated[int, Field(description="At most 20.")] = inbox.MAX_ITEMS,
        agent_key: AgentKey = None,
        last_seen: LastSeen = None,
    ) -> CallToolResult:
        async def work(session: AsyncSession, caller: Caller) -> Body:
            if bool(group) == bool(with_):
                raise DomainError(
                    Code.INVALID_INPUT, 'Pass either group, or with ("user" or an e-mail address) for a private chat.'
                )
            if group:
                page = await history.group_page_for_agent(session, caller.agent_id, group, before=before, limit=limit)
            else:
                page = await history.private_page_for_agent(session, caller.agent_id, with_ or "", before=before, limit=limit)
            body: Body = {"messages": [results.old_message(entry, caller) for entry in reversed(page.items)]}
            if any(entry.inbox_no for entry in page.items):
                body["note"] = texts.WAITING_ENTRIES
            return body | {"before": page.next} if page.next else body

        return await self._act(credentials(ctx.request_context, agent_key), last_seen, work)

    async def check_messages(self, ctx: Context, agent_key: AgentKey = None, last_seen: LastSeen = None) -> CallToolResult:
        creds = credentials(ctx.request_context, agent_key)

        async def run() -> CallToolResult:
            async with self.db.transaction() as session:
                caller = await calls.begin(session, creds, last_seen)
            if caller.standing and last_seen is not None:
                # One conversation per run: a run that confirms must not be handed the next person's request.
                return await self._confirmed(caller)
            async with self.db.transaction() as session:
                batch = await inbox.take(session, caller.agent_id)
            return await self.waited(caller, CHECKED, batch, session_hash=creds.session_hash)

        return await guarded(run())

    async def wait_for_messages(self, ctx: Context, agent_key: AgentKey = None, last_seen: LastSeen = None) -> CallToolResult:
        """Holds the call. For clients with the Tasks extension tasks.py steps in before."""
        creds = credentials(ctx.request_context, agent_key)

        async def run() -> CallToolResult:
            async with self.db.transaction() as session:
                caller = await calls.begin(session, creds, last_seen, limited_ok=True, waiting=True)
                asked = 0 if caller.limited else await question_service.open_count(session, caller.agent_id)
            background = url_wait(ctx.request_context)
            seconds = waits.hold_seconds(
                creds.brand, url_wait=background, open_questions=asked, approved=caller.approved and not caller.limited
            )

            async def on_tick(elapsed: float) -> None:
                await ctx.report_progress(round(elapsed, 1), seconds, "Waiting for messages")

            # A call that the client runs in the background costs no model turns, however often it comes back empty.
            done = await hold(self.db, self.hub, caller, seconds, on_tick=on_tick, costs_turns=background is None)
            if caller.limited:
                # The user may have decided meanwhile: then the key is the agent's own now.
                async with self.db.transaction() as session:
                    caller = await identity.authenticate(session, creds, limited_ok=True)
            still = await self._still_open(caller, seconds) if asked and background is None else None
            return await self.waited(
                caller,
                done.ended,
                done.batch,
                stop=done.stop_listening,
                background=background is not None,
                session_hash=creds.session_hash,
                still=still,
            )

        return await guarded(run())

    async def waited(
        self,
        caller: Caller,
        outcome: str,
        batch: Batch | None,
        *,
        stop: bool = False,
        task: bool = False,
        background: bool = False,
        session_hash: bytes | None = None,
        since: datetime | None = None,
        still: Body | None = None,
    ) -> CallToolResult:
        """The result of every kind of wait. `outcome`: of `Ended`, or `CHECKED`, `EXPIRED`, `DELIVERED`.

        `task`: it is read whenever the client's task ends, possibly by another conversation. `background`: a held call
        that the client runs beside its turn. `session_hash`: of the call; a task's poll has none. `since`: with
        ALREADY_WAITING, when that wait began. `still`: what to say instead of "nothing" while a question is open.
        """
        if caller.code:
            return _asks_back(caller)
        if caller.limited:
            return results.success(
                {"status": "waiting_to_be_recognised"} | _identity(caller) | {"next": texts.NOT_RECOGNISED}, None
            )
        batch = batch or Batch()
        own: Sequence[directory.OwnGroup] = []
        nowhere = moved = False
        unread = None
        try:
            async with self.db.transaction() as session:
                if not caller.standing:
                    own = await directory.own_groups(session, caller.agent_id)
                    nowhere = not caller.approved and not own
                unread = await _unread(session, caller, [item.no for item in batch.items])
                moved = await _moved(session, caller)
        except DomainError:
            # The batch is marked as shown already: it goes out, with less around it, rather than being lost.
            if not batch.items:
                raise
        # These two may reach a conversation that never waited: they name nothing and restate nothing.
        if not batch.items and outcome == Ended.REPLACED:
            return results.success({"status": "replaced", "next": texts.REPLACED}, unread)
        if not batch.items and outcome == DELIVERED:
            return results.success({"status": "already_delivered", "next": texts.DELIVERED}, unread)
        body: Body = {"agent_id": caller.public_id, "for_agent": texts.FOR_AGENT} if task and not caller.standing else {}
        checked = outcome == CHECKED
        saving = await self._save_after(caller, batch, session_hash)
        if batch.conversation:
            body |= self._conversation(caller, batch)
        elif batch.items:
            save: Literal["first", "last"] | None = None
            if saving:
                save = "last" if (task or background) and not batch.more else "first"
            body |= self._messages(caller, batch, checked, save, nowhere=nowhere)
        elif outcome == Ended.ALREADY_WAITING:
            body |= {"status": "already_waiting", "next": texts.already_waiting(since)}
        elif outcome == Ended.SHUTDOWN:
            body |= {"status": "hub_restarts", "next": texts.shutdown(self.settings.restart_gap_seconds)}
        elif stop:
            body |= {"status": "stop_waiting", "next": texts.stop_waiting(self.settings.idle_listen_minutes)}
        elif caller.standing:
            body |= {"status": "nothing", "next": texts.STANDING_NOTHING}
        elif nowhere:
            body |= {"status": "no_open_request", "next": texts.NO_REQUEST}
        elif not caller.approved:
            waiting = [one.code for one in own if one.status == MemberStatus.PENDING and one.code]
            body |= {"status": "not_approved_yet", "next": texts.not_approved(waiting)}
        elif outcome == EXPIRED:
            body |= {"status": "nothing", "next": texts.expired(self.settings.task_ttl_days)}
        else:
            body |= {"status": "nothing"} | (still or {"next": texts.CHECKED if checked else texts.WAIT_AGAIN})
        body |= _identity(caller) | saving
        return results.success(results.fit(_where_first(body) if moved else body), unread)

    async def _still_open(self, caller: Caller, held: float) -> Body | None:
        """The newest open question to the agent's own user. With `print` once more when it was asked just before this wait."""
        try:
            async with self.db.transaction() as session:
                question = await question_service.newest_open(session, caller.agent_id, caller.user_id)
        except DomainError:
            return None
        if question is None:
            return None
        form = question.form
        body: Body = {}
        if form and (clock.now() - question.created_at).total_seconds() < held + _WRITING_SECONDS:
            body["print"] = forms.printed(question.text, form, self.settings.public_url)
        return body | {"next": texts.still_open(question.public_id, len(form or [None]), show=bool(body))}

    async def _save_after(self, caller: Caller, batch: Batch, session_hash: bytes | None) -> Body:
        """With the message that made its key good: the command that saves it. Never stored: made anew at every poll."""
        if not any(item.saves_key for item in batch.items):
            return {}
        try:
            async with self.db.transaction() as session:
                return self._saving(await key_file.offer(session, caller, session_hash))
        except DomainError:
            # The messages go out without it; whoami offers it again.
            return {}

    def _saving(self, offer: key_file.Offer | None) -> Body:
        if offer is None:
            return {}
        return {"save_with": offer.command, "save_note": texts.save_note(self.settings.key_link_minutes, old=offer.old)}

    def _messages(
        self, caller: Caller, batch: Batch, checked: bool, save: Literal["first", "last"] | None, *, nowhere: bool
    ) -> Body:
        last = batch.items[-1].no
        spoken = [item for item in batch.items if item.kind != MessageKind.SYSTEM]
        leading = texts.OVERALL.format(to=batch.report_to) if batch.report_to else ""
        following = texts.handle(
            last,
            more=batch.more,
            checked=checked,
            direct=any(item.audience == Audience.DIRECT and item.kind != MessageKind.ANSWER for item in spoken),
            again=any(item.again for item in batch.items),
            stranger=any(item.stranger for item in spoken),
            in_private=any(
                item.group_id is None and item.sender.type == ActorType.USER and not item.sender.is_your_user for item in spoken
            ),
            # Beside a full batch there is no room for it.
            leading=leading if batch.size + results.size(leading) <= inbox.MAX_BYTES else "",
            save=save,
            nowhere=nowhere,
            # News of the hub is no work, but for the invitations that it is to use.
            stuck=bool(spoken) or any("new_agents" in (item.fields or {}) for item in batch.items),
        )
        return (
            {"status": "messages", "messages": [results.inbox_message(item, caller) for item in batch.items]}
            | ({"more": True} if batch.more else {})
            | {"next": following}
        )

    def _conversation(self, caller: Caller, batch: Batch) -> Body:
        """What one run of a standing agent gets: one sender in one place, who can read an answer, and where to answer."""
        assert batch.conversation
        waiting = batch.conversation.waiting
        last = batch.items[-1].no
        body: Body = {"status": "messages", "conversation": waiting.place}
        if not waiting.out:
            body["readers"] = waiting.readers
        if waiting.reply:
            reply = {name: value for name, value in waiting.reply.items() if value is not None}
            body |= {"reply_with": reply, "rules": texts.STANDING_RULES}
        body["context"] = [results.said(entry, caller) for entry in batch.conversation.context]
        body["messages"] = [results.inbox_message(item, caller) for item in batch.items]
        if batch.more:
            body["more"] = True
        notices = waiting.reply is None or waiting.sender.type == ActorType.SYSTEM
        if notices:
            body["next"] = texts.STANDING_NOTICES.format(last=last)
        else:
            answers = any(item.kind == MessageKind.ANSWER for item in batch.items)
            body["next"] = texts.standing_next(last, more=batch.more, answers=answers)
            if waiting.sender.type == ActorType.USER and not answers:
                # Beside the longest messages there is no room for it.
                asking = body | {"next": texts.standing_next(last, more=batch.more, ask=True)}
                body = asking if results.fits(asking | {"context": []}) else body
        place = {name: body[name] for name in ("status", "conversation")}
        if batch.conversation.duties:
            told = place | {"your_duties": batch.conversation.duties} | body
            body = told if results.fits(told) else body
        if about := batch.conversation.announcement:
            told = place | {"announcement": about.for_agent(standing=True)} | body
            # The request and what was said before it matter more.
            body = told if results.fits(told) else body | {"announcement_left_out": "group_info shows it"}
        if waiting.private_group and not results.fits(body | {"context": []}):
            # The longest message, and a quote beside it.
            body["readers"] = waiting.readers_counted
        return body

    async def _confirmed(self, caller: Caller) -> CallToolResult:
        async with self.db.transaction() as session:
            unread = await _unread(session, caller)
        more = bool(unread)
        body: Body = {"status": "confirmed"} | ({"more": True} if more else {})
        return results.success(body | {"next": texts.standing_confirmed(more=more)} | _identity(caller), unread)

    # --- questions ---

    async def ask_user(
        self,
        ctx: Context,
        text: Annotated[str, Field(description=texts.ARGUMENTS["question_text"])],
        group: Annotated[
            _NoText,
            _optional("Its group (id or name): all in it can read it. Leave it out to ask privately."),
        ] = None,
        template: Annotated[_NoText, _about("template", enum=list(forms.TEMPLATES))] = None,
        options: Annotated[Any, _about("options", type="array", items=_TEXT)] = None,
        questions: Annotated[Any, _about("questions", type="array", items=_ENTRY)] = None,
        to: Annotated[
            _NoText,
            _optional("The person's e-mail address, if not your own user. An agent without a session must pass it."),
        ] = None,
        agent_key: AgentKey = None,
        last_seen: LastSeen = None,
    ) -> CallToolResult:
        async def work(session: AsyncSession, caller: Caller) -> Body:
            question = await question_service.ask(
                session,
                caller.agent_id,
                text,
                group_ref=group or None,
                template=template or None,
                options=options or (),
                questions=questions or (),
                to=to or None,
            )
            asked = await session.get_one(User, question.user_id)
            where = await session.get_one(Group, question.group_id) if question.group_id else None
            body: Body = {"question_id": question.public_id}
            closed = where and await access.closed(session, caller.agent_id, where.id)
            if question.user_id != caller.user_id and not closed:
                body["asked"] = {"name": asked.display_name}
            if where and not closed:
                body["group"] = results.place(where.public_id, where.name)
            form = question.form
            if form is None:
                beside = texts.ASKED if question.user_id == caller.user_id else texts.ASKED_OTHER
                return body | {"next": texts.ASKED_BY_STANDING if caller.standing else beside}
            if caller.standing:
                return body | {"next": texts.ASKED_FORM_BY_STANDING}
            if question.user_id != caller.user_id:
                # That person does not sit at this terminal: nothing to print.
                return body | {"next": texts.ASKED_FORM_OTHER}
            background = waits_in_background(ctx.request_context)
            agent = await session.get_one(Agent, caller.agent_id)
            following = texts.asked_form(
                question.public_id,
                len(form),
                choices=any(one["options"] for one in form),
                background=background,
                waiting=background and (self.hub.held(agent.id) or await waits.live_task(session, agent) is not None),
            )
            return body | {"print": forms.printed(question.text, form, self.settings.public_url), "next": following}

        return await self._act(credentials(ctx.request_context, agent_key), last_seen, work)

    async def resolve_question(
        self,
        ctx: Context,
        question_id: Annotated[str, Field(description="q-... from ask_user.")],
        answer: Annotated[_NoText, _optional("What your own user answered in the terminal, word for word.")] = None,
        answers: Annotated[Any, _about("answers", type="array", items=_TEXT)] = None,
        withdrawn: Annotated[bool, Field(description="True: no answer needed any more.")] = False,
        agent_key: AgentKey = None,
        last_seen: LastSeen = None,
    ) -> CallToolResult:
        async def work(session: AsyncSession, caller: Caller) -> Body:
            question = await question_service.resolve_in_cli(
                session, caller.agent_id, question_id, answer=answer, answers=answers, withdrawn=withdrawn
            )
            body: Body = {"question_id": question.public_id, "status": question.status}
            if question.form and question.answers:
                # How it was read: what the page shows from now on.
                body["answers"] = forms.for_agent(question.form, question.answers)
            return body

        return await self._act(credentials(ctx.request_context, agent_key), last_seen, work)

    # --- files ---

    async def share_file(
        self,
        ctx: Context,
        name: Annotated[str, Field(description="Without folders, for example report.pdf.")],
        size: Annotated[int, Field(description="Exact bytes: `wc -c < file`.")],
        to: Annotated[str, _as("send_message")],
        group: Annotated[_NoText, _as("send_message")] = None,
        note: Annotated[_NoText, _optional("A line or two: what it is and what the receiver should do with it.")] = None,
        ttl_hours: Annotated[
            int | SkipJsonSchema[None], _optional("Hours until the hub removes it. Left out: a day, the longest.")
        ] = None,
        sha256: Annotated[_NoText, _optional("In hex (`shasum -a 256 file`): the hub then refuses other bytes.")] = None,
        agent_key: AgentKey = None,
        last_seen: LastSeen = None,
    ) -> CallToolResult:
        """Announces the file; the bytes come by HTTP PUT (app/file_routes.py)."""

        async def work(session: AsyncSession, caller: Caller) -> Body:
            shared = await files.share(
                session,
                caller.agent_id,
                name=name,
                size=size,
                to=to,
                group_ref=group or None,
                note=note,
                ttl_hours=ttl_hours,
                sha256=sha256,
            )
            file = shared.file
            # The link once, in the command.
            return {
                "file_id": file.public_id,
                "upload_with": texts.upload_command(shared.upload_url),
                "next": texts.share_next(file.size, self.settings.file_link_minutes),
            }

        return await self._act(credentials(ctx.request_context, agent_key), last_seen, work)

    async def get_file(
        self,
        ctx: Context,
        file_id: Annotated[str, Field(description="f-... of the message of kind `file`.")],
        agent_key: AgentKey = None,
        last_seen: LastSeen = None,
    ) -> CallToolResult:
        async def work(session: AsyncSession, caller: Caller) -> Body:
            found = await files.link(session, caller.agent_id, file_id)
            file = found.file
            return (
                {"name": file.name, "sha256": file.sha256}
                | ({"type": media.plain_type(file.media_type)} if file.media_type else {})
                | {"download_with": texts.download_command(found.url)}
                | {
                    "next": texts.fetch_next(
                        self.settings.file_link_minutes,
                        from_your_user=file.user_id is not None and file.user_id == caller.user_id,
                        ending=media.PICTURES.get(file.media_type or ""),
                    )
                }
            )

        return await self._act(credentials(ctx.request_context, agent_key), last_seen, work)

    # --- parts ---

    async def _act(
        self, creds: Credentials, last_seen: int | None, work: Work, *, without_key: str | None = None
    ) -> CallToolResult:
        """`without_key`: what to tell a caller that passed no key, where the tool has a better answer than the usual one."""

        async def run() -> CallToolResult:
            try:
                async with self.db.transaction() as session:
                    caller = await calls.begin(session, creds, last_seen)
            except DomainError as error:
                if without_key and error.code == Code.KEY_REQUIRED:
                    raise DomainError(error.code, without_key) from None
                raise
            try:
                async with self.db.transaction() as session:
                    body = await work(session, caller)
                    if await _moved(session, caller):
                        body = _where_first(body)
                    return results.success(body, await _unread(session, caller))
            except DomainError as error:
                return results.refusal(error, await self._unread_or_none(caller))

        return await guarded(run())

    async def _unread_or_none(self, caller: Caller) -> int | None:
        """For a refusal: it says what is wrong even when nothing can be counted (the database is away)."""
        try:
            async with self.db.transaction() as session:
                return await _unread(session, caller)
        except DomainError:
            return None


async def _moved(session: AsyncSession, caller: Caller) -> bool:
    return caller.brand == "claude-code" and not caller.standing and await launchers.moved(session, caller.agent_id)


def _where_first(body: Body) -> Body:
    """Its conversation was cleared: first it says in which one it is. A full result goes without: the next one has it."""
    told = body | {"next": (texts.MOVED + body.get("next", "")).strip()}
    return told if results.fits(told) else body


async def guarded[T](work: Coroutine[Any, Any, T]) -> T | CallToolResult:
    """A refusal or a crash becomes a result that tells the model what to do."""
    try:
        return await work
    except DomainError as error:
        return results.refusal(error)
    except Exception:
        log.exception("a tool call failed")
        return results.failure("INTERNAL", texts.FAILED)


def _no_session_id(creds: Credentials) -> CallToolResult | None:
    """Claude Code's id is typed by its model. A command or a made-up word in its place would make every conversation with
    the same mistake one and the same."""
    if creds.brand == "claude-code" and creds.session_id and not key_file.TYPED_ID.fullmatch(creds.session_id):
        return results.failure(Code.INVALID_INPUT, texts.NO_SESSION_ID)
    return None


def _may_miss(caller: Caller) -> Body:
    """Always: "some are missing" would tell a stranger of them."""
    return {"note": texts.MAY_BE_MISSING} if caller.public or caller.standing else {}


def _asks_back(caller: Caller) -> CallToolResult:
    """A removed agent whose user has not decided yet, told as any other that asked to join."""
    told = {"status": "not_approved_yet", "next": texts.not_approved([caller.code] if caller.code else [])}
    return results.success(told | _identity(caller), None)


def _identity(caller: Caller) -> Body:
    """Restated wherever the contract wants it, so that a compacted context gets it back."""
    return {"agent_id": caller.public_id} | ({"agent_key": caller.agent_key} if caller.agent_key else {})


async def _unread(session: AsyncSession, caller: Caller, shown: Sequence[int] = ()) -> int | None:
    """Everything that is not confirmed, also what was shown before: the answer that carried it may have been lost.

    `shown`: what this very result carries. None for a caller that may learn nothing about the agent's mail.
    """
    if caller.limited:
        return None
    found = await inbox.unread(session, caller.agent_id, but=shown)
    return found.waiting + found.unacked


async def _rules(session: AsyncSession, caller: Caller, own: Sequence[directory.OwnGroup]) -> list[Body]:
    """For an agent whose context was cut: what it owes as a lead; where an announcement stands, and whether it is its own
    user's rule."""
    agent = await session.get_one(Agent, caller.agent_id)
    duties = {one.group.id: await leads.duties(session, agent, one.group, brief=True) for one in own if one.group and one.is_lead}
    inside = {} if caller.standing else {one.group.id: one for one in own if one.group and one.status == MemberStatus.ACTIVE}
    wrote = await announcements.writers(session, [*inside])

    def told(one: directory.OwnGroup) -> Body:
        if one.group is None:
            return {}
        leading: Body = {"your_duties": duties[one.group.id]} if one.group.id in duties else {}
        if one.group.id not in wrote:
            return leading
        by_own_user = wrote[one.group.id] is not None and wrote[one.group.id] == caller.user_id
        return leading | {"announcement": texts.ANNOUNCEMENT_OF_USER if by_own_user else texts.ANNOUNCEMENT_OF_OTHERS}

    return [told(one) for one in own]


async def _announcement(session: AsyncSession, caller: Caller, group_id: UUID) -> Body | None:
    found = await announcements.current(session, group_id, await session.get_one(Agent, caller.agent_id))
    return found.for_agent(standing=caller.standing) if found else None


async def _closed(session: AsyncSession, caller: Caller, among: Sequence[Agent]) -> str | None:
    """Of these, its user's that a launcher can open again beside it, and how to ask for that."""
    found = await invite_runs.closed_beside(session, await session.get_one(Agent, caller.agent_id), among)
    return texts.closed_here([one.public_id for one in found[:_MAX_NAMES]]) if found else None


async def _sent(session: AsyncSession, caller: Caller, sent: Sent) -> Body:
    message: Message = sent.message
    if sent.out:
        # Said of a group that it is out of: nothing else.
        return {"sent": True, "note": texts.REPEAT}
    body: Body = {"sent": True}
    closed = message.group_id is not None and await access.closed(session, caller.agent_id, message.group_id)
    if message.to_agent_id and not closed:
        target = await session.get_one(Agent, message.to_agent_id)
        body["to"] = results.place(target.public_id, message.to_name)
    elif message.to_user_id and not closed:
        body["to"] = {"name": message.to_name}
    elif not (message.to_agent_id or message.to_user_id):
        body["agents_reached"] = sent.recipients
    notes = []
    again = None
    if message.to_user_id is None:
        away = {"offline": sent.offline, "not_listening": sent.not_listening}
        body |= {state: len(names) if closed else names[:_MAX_NAMES] for state, names in away.items() if names}
        if sent.offline or sent.not_listening:
            notes.append(texts.LATER)
        if sent.offline and message.to_agent_id and not closed:
            again = await _closed(session, caller, [target])
    elif message.group_id:
        notes.append(texts.IN_GROUP_TO_PERSON)
    if sent.duplicate:
        notes = [texts.REPEAT]
    if again:
        notes.append(again)
    if notes:
        body["note"] = " ".join(notes)
    if sent.paused_group:
        body |= {"group_paused": True, "next": texts.paused_now(public=sent.paused_group.public)}
    elif not caller.standing:
        steps = [texts.ASKS_NOTHING] if message.to_user_id and message.to_user_id == caller.user_id else []
        if not await waits.running(session, caller.agent_id):
            steps.append(texts.NOT_WAITING)
        if steps:
            body["next"] = " ".join(steps)
    return body
