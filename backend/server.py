"""ASGI entry. The public catalog host serves the catalog API; every other host serves the orchestrator."""

from __future__ import annotations

import os

from main import app as orchestrator
from public_api import app as catalog_api

PUBLIC_HOSTS = {"aistudio-api.youthnic.shop"}
PUBLIC_HOSTS.update(host.strip().lower() for host in os.environ.get("PUBLIC_API_HOSTS", "").split(",") if host.strip())


def request_host(scope) -> str:
    for key, value in scope.get("headers") or []:
        if key.lower() == b"host":
            return value.decode("latin1").split(":")[0].strip().lower()
    return ""


class Dispatch:
    async def __call__(self, scope, receive, send):
        if scope["type"] == "lifespan":
            await orchestrator(scope, receive, send)
            return
        app = catalog_api if request_host(scope) in PUBLIC_HOSTS else orchestrator
        await app(scope, receive, send)


app = Dispatch()
