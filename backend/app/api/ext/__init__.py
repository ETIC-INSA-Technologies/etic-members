"""Aggregate the external-API routers into a single ``/api/ext/v1`` router.

This is the surface consumed by satellite applications (backend-to-backend, application
credentials + per-app user tokens — see auth/ext_deps.py). It is disjoint from the admin
API ``/api/v1``: no router is shared between the two, and neither accepts the other's
tokens. Keep it minimal — every addition here is a contract with every satellite.
"""

from fastapi import APIRouter

from app.api.ext.authz import router as ext_authz_router
from app.api.ext.directory import router as ext_directory_router
from app.api.ext.mandates import router as ext_mandates_router
from app.api.ext.me import router as ext_me_router
from app.api.ext.sso import router as ext_sso_router

api_ext = APIRouter(prefix="/api/ext/v1")

api_ext.include_router(ext_sso_router)
api_ext.include_router(ext_me_router)
api_ext.include_router(ext_directory_router)
api_ext.include_router(ext_mandates_router)
api_ext.include_router(ext_authz_router)

__all__ = ["api_ext"]
