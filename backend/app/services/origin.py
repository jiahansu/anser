"""Who is speaking and to whom: `from` and `to` of every message an agent gets to see (section 4)."""

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from app.models import ActorType, Agent, Group, Message, User


@dataclass(frozen=True, slots=True)
class Origin:
    type: ActorType
    name: str
    # Of a user: the account's address when it was sent, never something from the text.
    email: str | None = None
    is_your_user: bool = False
    # Of an agent. `owner_name` says whose agent it is, not who is speaking.
    id: str | None = None
    brand: str | None = None
    is_lead: bool = False
    owner_name: str | None = None

    def as_dict(self) -> dict[str, Any]:
        """The form that the contract fixes for agents."""
        match self.type:
            case ActorType.USER:
                return {"type": "user", "name": self.name, "email": self.email, "is_your_user": self.is_your_user}
            case ActorType.AGENT:
                known = {"type": "agent", "id": self.id, "name": self.name, "brand": self.brand}
                return known | {"is_lead": self.is_lead, "owner_name": self.owner_name}
        return {"type": "system", "name": self.name}

    @property
    def key(self) -> tuple[str, str | None]:
        """Same sender, same key."""
        return self.type, self.email if self.type == ActorType.USER else self.id

    @property
    def size(self) -> int:
        """Bytes of what differs from message to message."""
        return sum(len(text.encode()) for text in (self.name, self.email or "", self.owner_name or ""))


def origin_of(message: Message, group: Group | None, sender: Agent | None, owner: User | None, reader: UUID | None) -> Origin:
    """`sender`, `owner`: the agent that wrote and its user. `reader`: the user of the agent that reads; None if it has none."""
    kind = ActorType(message.sender_type)
    if kind == ActorType.USER:
        yours = reader is not None and message.sender_user_id == reader
        return Origin(kind, message.sender_name, email=message.sender_email, is_your_user=yours)
    if sender is None:
        return Origin(kind, message.sender_name)
    return Origin(
        kind,
        message.sender_name,
        id=sender.public_id,
        brand=sender.brand,
        is_lead=bool(group and group.lead_agent_id == sender.id),
        owner_name=owner.display_name if owner else None,
    )


def target_of(message: Message, to_agent: Agent | None) -> dict[str, Any] | None:
    """`to` of a direct message; None: for the whole group."""
    if message.to_agent_id is not None:
        return {"type": "agent", "id": to_agent.public_id if to_agent else None, "name": message.to_name}
    if message.to_user_id is not None:
        return {"type": "user", "name": message.to_name}
    return None
