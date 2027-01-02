"""The one error type of the service layer. No HTTP or MCP meaning here: adapters map `Code` themselves."""

from enum import StrEnum
from typing import Any


class Code(StrEnum):
    # credentials
    KEY_REQUIRED = "KEY_REQUIRED"
    INVALID_KEY = "INVALID_KEY"
    UNKNOWN_SESSION = "UNKNOWN_SESSION"
    FORKED_SESSION = "FORKED_SESSION"
    KEY_CONFLICT = "KEY_CONFLICT"
    EMAIL_MISMATCH = "EMAIL_MISMATCH"
    USER_NOT_ACTIVE = "USER_NOT_ACTIVE"
    OWNER_INACTIVE = "OWNER_INACTIVE"
    AGENT_DISABLED = "AGENT_DISABLED"
    AGENT_REMOVED = "AGENT_REMOVED"
    SOURCE_NOT_ALLOWED = "SOURCE_NOT_ALLOWED"
    JOIN_PENDING = "JOIN_PENDING"
    NOT_APPROVED = "NOT_APPROVED"
    # The key waits for "recognise again": only whoami and wait_for_messages take it. Also for a caller without that
    # key while such a request waits: it learns nothing of the request.
    NOT_RECOGNISED = "NOT_RECOGNISED"
    # joining
    # No connect code where one is needed; and one that is no proof for the named user, whatever is wrong with it.
    CONNECT_CODE_REQUIRED = "CONNECT_CODE_REQUIRED"
    INVALID_CONNECT_CODE = "INVALID_CONNECT_CODE"
    JOIN_NOT_FOUND = "JOIN_NOT_FOUND"
    JOIN_CLOSED = "JOIN_CLOSED"
    # The user tapped a code that is not the request's: the request is rejected.
    WRONG_CODE = "WRONG_CODE"
    TOO_MANY_PENDING = "TOO_MANY_PENDING"
    USE_WEB_UI = "USE_WEB_UI"
    NAME_TAKEN = "NAME_TAKEN"
    # groups
    GROUP_NOT_FOUND = "GROUP_NOT_FOUND"
    AMBIGUOUS_GROUP = "AMBIGUOUS_GROUP"
    GROUP_NOT_EMPTY = "GROUP_NOT_EMPTY"
    GROUP_PAUSED = "GROUP_PAUSED"
    NOT_A_MEMBER = "NOT_A_MEMBER"
    AGENT_NOT_FOUND = "AGENT_NOT_FOUND"
    AGENT_ONLINE = "AGENT_ONLINE"
    # The owner of a group hands it over before leaving.
    OWNER_STAYS = "OWNER_STAYS"
    # A public group stays public: made private, it would keep somebody whom its owner has not read of.
    MORE_WOULD_STAY = "MORE_WOULD_STAY"
    # Not, or no more, one of the people of the group.
    PERSON_NOT_FOUND = "PERSON_NOT_FOUND"
    # The other one of a private chat.
    PERSON_DISABLED = "PERSON_DISABLED"
    # messages
    TARGET_NOT_FOUND = "TARGET_NOT_FOUND"
    INVALID_TARGET = "INVALID_TARGET"
    NO_LEAD = "NO_LEAD"
    MESSAGE_NOT_FOUND = "MESSAGE_NOT_FOUND"
    SECRET_IN_MESSAGE = "SECRET_IN_MESSAGE"
    TOO_LONG = "TOO_LONG"
    DUPLICATE_ID = "DUPLICATE_ID"
    # The group's announcement is not the one that the new text was written for.
    ANNOUNCEMENT_CHANGED = "ANNOUNCEMENT_CHANGED"
    RATE_LIMITED = "RATE_LIMITED"
    # questions
    QUESTION_NOT_FOUND = "QUESTION_NOT_FOUND"
    QUESTION_CLOSED = "QUESTION_CLOSED"
    ALREADY_ANSWERED = "ALREADY_ANSWERED"
    TOO_MANY_QUESTIONS = "TOO_MANY_QUESTIONS"
    # files
    FILE_NOT_FOUND = "FILE_NOT_FOUND"
    FILE_EXPIRED = "FILE_EXPIRED"
    FILE_TOO_LARGE = "FILE_TOO_LARGE"
    FILE_QUOTA = "FILE_QUOTA"
    STORE_FULL = "STORE_FULL"
    LOOKS_LIKE_SECRET = "LOOKS_LIKE_SECRET"
    # An upload or download link that is unknown, used up or too old.
    LINK_INVALID = "LINK_INVALID"
    # Another upload through the same link is on its way.
    LINK_BUSY = "LINK_BUSY"
    # The bytes that arrived are not what was declared.
    SIZE_MISMATCH = "SIZE_MISMATCH"
    HASH_MISMATCH = "HASH_MISMATCH"
    # a group's own picture
    PICTURE_TOO_LARGE = "PICTURE_TOO_LARGE"
    # Not a PNG, JPEG or WebP, broken, or more pixels than are taken.
    INVALID_PICTURE = "INVALID_PICTURE"
    # tasks
    UNKNOWN_TASK = "UNKNOWN_TASK"
    # launchers (section 17): its key was good once; the hub knows none such; it speaks a form that the hub gave up
    LAUNCHER_REVOKED = "LAUNCHER_REVOKED"
    LAUNCHER_UNKNOWN = "LAUNCHER_UNKNOWN"
    LAUNCHER_TOO_OLD = "LAUNCHER_TOO_OLD"
    TOO_MANY_LAUNCHERS = "TOO_MANY_LAUNCHERS"
    LAUNCHER_NOT_FOUND = "LAUNCHER_NOT_FOUND"
    # It does not call now, so nothing would happen.
    LAUNCHER_AWAY = "LAUNCHER_AWAY"
    LAUNCH_NOT_FOUND = "LAUNCH_NOT_FOUND"
    # What the computer told rules it out: `why` is a word of its errors.
    NOT_LAUNCHABLE = "NOT_LAUNCHABLE"
    # accounts and sign-in
    ACCOUNT_PENDING = "ACCOUNT_PENDING"
    ACCOUNT_REJECTED = "ACCOUNT_REJECTED"
    ACCOUNT_DISABLED = "ACCOUNT_DISABLED"
    FORBIDDEN = "FORBIDDEN"
    USER_NOT_FOUND = "USER_NOT_FOUND"
    USER_STATE = "USER_STATE"
    # Not one to withdraw: somebody signed in with it, or wrote to it.
    ACCOUNT_USED = "ACCOUNT_USED"
    LAST_ADMIN = "LAST_ADMIN"
    WRONG_TENANT = "WRONG_TENANT"
    IDENTITY_CONFLICT = "IDENTITY_CONFLICT"
    # A second way to sign in, to an account that is there (services/users.py, `_may_join`).
    EMAIL_NOT_VERIFIED = "EMAIL_NOT_VERIFIED"
    ADDRESS_NOT_PROVEN = "ADDRESS_NOT_PROVEN"
    SIGN_IN_AS_BEFORE = "SIGN_IN_AS_BEFORE"
    # An administrator adds the address of a request for which Google does not vouch.
    REQUEST_UNCONFIRMED = "REQUEST_UNCONFIRMED"
    # The administrators' list of e-mail domains that need no approval.
    DOMAIN_EXISTS = "DOMAIN_EXISTS"
    TOO_MANY_DOMAINS = "TOO_MANY_DOMAINS"
    DOMAIN_OF_ANYBODY = "DOMAIN_OF_ANYBODY"
    DOMAIN_NOT_FOUND = "DOMAIN_NOT_FOUND"
    # "Back up now": one runs or is asked for; the host gave no sign of life, so it would never start.
    BACKUP_RUNNING = "BACKUP_RUNNING"
    BACKUP_HOST_AWAY = "BACKUP_HOST_AWAY"
    TOO_MANY_STREAMS = "TOO_MANY_STREAMS"
    # anything malformed
    INVALID_INPUT = "INVALID_INPUT"
    # The database is away for a moment: the same call works again in a few seconds.
    UNAVAILABLE = "UNAVAILABLE"


class DomainError(Exception):
    """`message` is English and says what to do next: agents read it, and a page gets it behind its own text per code.

    `data` holds facts an adapter may need, e.g. `candidates`, `retry_after`, `answer`.
    `persist` commits what the transaction did before the error (rate events) instead of rolling back.
    """

    def __init__(self, code: Code, message: str, *, persist: bool = False, **data: Any) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.persist = persist
        self.data = data
