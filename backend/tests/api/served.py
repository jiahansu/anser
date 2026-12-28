"""For a real server in tests: the application with the web API and without the MCP endpoint, which has its own tests."""

from fastapi import FastAPI

from app import main


def build() -> FastAPI:
    find = main._adapter
    main._adapter = lambda name: find(name) if name == "app.api" else None
    return main.create_app()
