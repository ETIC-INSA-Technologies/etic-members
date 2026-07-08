"""Aggregate every feature router into a single ``/api/v1`` router.

Agent A owns this file. Feature agents ONLY add path operations to their own stub module;
they must not edit this aggregator or ``main.py``.
"""

from fastapi import APIRouter

from app.api.v1.applications import router as applications_router
from app.api.v1.mandate import router as mandate_router
from app.api.v1.logs import router as logs_router
from app.api.v1.auth import router as auth_router
from app.api.v1.authz import router as authz_router
from app.api.v1.files import router as files_router
from app.api.v1.groups import router as groups_router
from app.api.v1.me import router as me_router
from app.api.v1.members import router as members_router
from app.api.v1.permissions import router as permissions_router
from app.api.v1.poles import router as poles_router
from app.api.v1.positions import router as positions_router
from app.api.v1.settings import router as settings_router
from app.api.v1.system import router as system_router

api_v1 = APIRouter(prefix="/api/v1")

# Agent A endpoints
api_v1.include_router(auth_router)
api_v1.include_router(me_router)
api_v1.include_router(authz_router)

# Agent B
api_v1.include_router(members_router)
api_v1.include_router(files_router)

# Agent C
api_v1.include_router(groups_router)
api_v1.include_router(permissions_router)
api_v1.include_router(applications_router)

# Agent D
api_v1.include_router(mandate_router)
api_v1.include_router(poles_router)
api_v1.include_router(positions_router)
api_v1.include_router(logs_router)
api_v1.include_router(system_router)
api_v1.include_router(settings_router)

__all__ = ["api_v1"]
