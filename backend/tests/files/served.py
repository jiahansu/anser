"""The real application without its adapters, for `uvicorn --factory`: `/files` and `/healthz` belong to the core."""

from fastapi import FastAPI

from app import main


def build() -> FastAPI:
    main._adapter = lambda _name: None
    return main.create_app()
