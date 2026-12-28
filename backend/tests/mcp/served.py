"""The real application without the web API, for `uvicorn --factory`: these tests must not depend on it."""

from fastapi import FastAPI

from app import main

_adapter = main._adapter


def build() -> FastAPI:
    main._adapter = lambda name: None if name == "app.api" else _adapter(name)
    try:
        return main.create_app()
    finally:
        main._adapter = _adapter
