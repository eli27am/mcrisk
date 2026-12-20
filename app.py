"""Vercel entry point: Vercel detects a root-level app.py exposing an ASGI `app`.
Locally, run ./run.sh instead (uvicorn backend.main:app)."""
from backend.main import app  # noqa: F401
