"""SQLAlchemy models. Import every model here so ``Base.metadata`` is complete
(used by Alembic autogenerate and by the test ``create_all``)."""

from app.models.app_setting import AppSetting
from app.models.application import Application
from app.models.associations import (
    ApplicationPermission,
    GroupPermission,
    MemberGroup,
    PositionGroup,
)
from app.models.backup_run import BackupRun
from app.models.base import Base
from app.models.group import Group
from app.models.handover import HandoverDraft, ScheduledStatusChange
from app.models.log import Log
from app.models.mandate import Mandate
from app.models.member import Member
from app.models.member_import import MemberImportDraft
from app.models.permission import Permission
from app.models.pole import Pole
from app.models.position import Position
from app.models.server_event import ServerEvent
from app.models.sso_code import SsoAuthorizationCode
from app.models.sso_refresh_token import SsoRefreshToken

__all__ = [
    "Base",
    "AppSetting",
    "BackupRun",
    "Member",
    "Group",
    "Permission",
    "MemberGroup",
    "GroupPermission",
    "ApplicationPermission",
    "PositionGroup",
    "Mandate",
    "HandoverDraft",
    "MemberImportDraft",
    "ScheduledStatusChange",
    "Application",
    "Log",
    "Pole",
    "Position",
    "ServerEvent",
    "SsoAuthorizationCode",
    "SsoRefreshToken",
]
