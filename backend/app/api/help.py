"""`GET /help`: the few facts the help page cannot know by itself. Its texts are the page's (doc/architecture.md, section 15)."""

from fastapi import APIRouter
from pydantic import BaseModel

from app.api.http import Me, Route
from app.services import attachments
from app.settings import get_settings

router = APIRouter(route_class=Route)


class Help(BaseModel):
    # Ids of videos on YouTube. For active users only: whoever has an id can watch the film.
    film_zh: str | None
    film_en: str | None
    file_max_mb: int
    files_per_message: int
    file_ttl_hours: int


@router.get("/help")
async def help_facts(me: Me) -> Help:
    settings = get_settings()
    return Help(
        film_zh=settings.help_video_zh,
        film_en=settings.help_video_en,
        file_max_mb=settings.file_max_mb,
        files_per_message=attachments.MAX_FILES,
        file_ttl_hours=settings.file_ttl_hours,
    )
