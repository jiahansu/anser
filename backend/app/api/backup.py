"""The backups, for administrators: what is set, what the host told, "back up now" (sections 8 and 11)."""

from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Response
from pydantic import BaseModel, StrictBool, StrictInt

from app.api.http import Admin, Body, Route, Session
from app.api.shapes import UserRef, user_ref
from app.models import BackupRun, BackupSettings, User
from app.services import backup_facts, backups

router = APIRouter(route_class=Route)


class BackupChange(Body):
    """Only what is sent changes: a default here is never used. No field takes a place."""

    enabled: StrictBool = True
    every: str = ""
    hours: StrictInt = 0
    weekday: StrictInt = 0
    monthday: StrictInt = 0
    time: str = ""
    keep: StrictInt = 0
    target: str = ""


class SettingsOut(BaseModel):
    enabled: bool
    every: str
    hours: int
    weekday: int
    monthday: int
    time: str
    keep: int
    target: str


class Limits(BaseModel):
    min: int
    max: int
    manual: int
    days: int


class HostOut(BaseModel):
    seen_at: datetime
    alive: bool
    offset: str


class LastTest(BaseModel):
    at: datetime
    result: str


class KeyOut(BaseModel):
    public: str
    limited: bool


class GenerationOut(BaseModel):
    name: str
    made_at: datetime
    kind: str
    bytes: int
    added: int | None
    release: str
    trial: str | None
    damaged: bool


class TargetOut(BaseModel):
    name: str
    kind: str
    place: str | None
    mounted_from: str | None
    usable: bool
    encrypted_to: str | None
    hard_links: bool | None
    same_disk: bool | None
    key: KeyOut | None
    free: int | None
    missing: int
    generations: list[GenerationOut]


class RunOut(BaseModel):
    id: UUID
    kind: str
    state: str
    target: str | None
    generation: str | None
    started_at: datetime
    ended_at: datetime | None
    bytes: int | None
    added: int | None
    mended: int | None
    problem: str | None
    detail: str | None
    asked_by: UserRef | None


class BackupOut(BaseModel):
    settings: SettingsOut
    limits: Limits
    asked_at: datetime | None
    taken: bool
    host: HostOut | None
    last_good_at: datetime | None
    next_at: datetime | None
    waiting_at: datetime | None
    last_test: LastTest | None
    targets: list[TargetOut]
    runs: list[RunOut]


@router.get("/admin/backup")
async def backup(admin: Admin, session: Session) -> BackupOut:
    settings, host = await backup_facts.settings(session), await backup_facts.host(session)
    trial = await backup_facts.last_trial(session)
    return BackupOut(
        settings=_settings(settings),
        limits=Limits(min=backup_facts.KEEP_MIN, max=backup_facts.KEEP_MAX, manual=backup_facts.BY_HAND, days=backup_facts.DAYS),
        asked_at=backup_facts.asked_at(settings),
        taken=backup_facts.taken(settings, host),
        host=HostOut(seen_at=host.seen_at, alive=host.alive, offset=host.offset) if host else None,
        last_good_at=await backup_facts.last_good_at(session),
        next_at=host.next_at if host else None,
        waiting_at=host.waiting_at if host else None,
        last_test=LastTest(at=trial.at, result=trial.result) if trial else None,
        targets=[_target(target) for target in host.targets] if host else [],
        runs=[_run(run, asker) for run, asker in await backup_facts.runs(session)],
    )


@router.patch("/admin/backup", status_code=204)
async def change(admin: Admin, body: BackupChange, session: Session) -> None:
    await backups.change(session, admin.id, body.model_dump(exclude_unset=True))


@router.post("/admin/backup/run", status_code=202)
async def back_up_now(admin: Admin, session: Session) -> Response:
    await backups.ask(session, admin.id)
    return Response(status_code=202)


def _settings(row: BackupSettings) -> SettingsOut:
    return SettingsOut(
        enabled=row.enabled,
        every=row.every,
        hours=row.hours,
        weekday=row.weekday,
        monthday=row.monthday,
        time=row.at_time,
        keep=row.keep,
        target=row.target,
    )


def _target(told: backup_facts.Target) -> TargetOut:
    return TargetOut(
        **told.model_dump(exclude={"public_key", "limited", "missing", "generations"}),
        missing=told.missing or 0,
        key=KeyOut(public=told.public_key, limited=bool(told.limited)) if told.public_key else None,
        generations=[
            GenerationOut(**made.model_dump(exclude={"made", "damaged"}), made_at=made.made, damaged=bool(made.damaged))
            for made in told.generations
        ],
    )


def _run(run: BackupRun, asker: User | None) -> RunOut:
    asked_by = user_ref(asker) if asker else None
    return RunOut(**{name: getattr(run, name) for name in RunOut.model_fields if name != "asked_by"}, asked_by=asked_by)
