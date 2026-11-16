"""Shared response schemas: pagination, error envelope, simple OK responses."""

from __future__ import annotations

from typing import Any, Generic, TypeVar

from pydantic import BaseModel

T = TypeVar("T")

# Plafond des descriptions libres (groupes, permissions, pôles, postes, applications) : colonnes
# TEXT, donc seul le schéma les borne — sans lui, un corps de 8 Mo passait en base.
DESCRIPTION_MAX_LENGTH = 2000


class ErrorDetail(BaseModel):
    code: str
    message: str
    # Always present, ``{}`` when empty (core/errors.py::_envelope).
    details: dict[str, Any]


class ErrorEnvelope(BaseModel):
    """The standard error response body (ARCHITECTURE.md §8)."""

    error: ErrorDetail

    model_config = {
        "json_schema_extra": {
            "example": {
                "error": {
                    "code": "forbidden",
                    "message": "Permission insuffisante.",
                    "details": {"required_permission": "eticmembers.members.manage"},
                }
            }
        }
    }


class Paginated(BaseModel, Generic[T]):
    """Offset/limit pagination envelope (cahier §12.1)."""

    items: list[T]
    total: int
    limit: int
    offset: int


class OkResponse(BaseModel):
    ok: bool = True
