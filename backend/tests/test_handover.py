"""Annual mandate-handover utility tests (/mandate/handover/*).

Conftest freezes nothing: with the default 01/04 changeover and today's date the current
mandate year is computed live, so the tests derive the current/next years from the
context endpoint instead of hardcoding them.
"""

from __future__ import annotations

from datetime import date, timedelta

from app.core.db import SessionLocal
from app.models import HandoverDraft, Log, Mandate, Member, ScheduledStatusChange, ServerEvent
from app.services import handover as handover_service
from tests.conftest import auth_headers


def _admin(make_member, grant_permission):
    grant_permission("admin", "eticmembers.org.manage")
    grant_permission("admin", "eticmembers.members.manage")
    return make_member(groups=["admin"])


def _mandate_row(member_id, position_id, mandate_year: str) -> None:
    session = SessionLocal()
    try:
        session.add(
            Mandate(member_id=member_id, position_id=position_id, mandate_year=mandate_year)
        )
        session.commit()
    finally:
        session.close()


def _context(client, admin):
    resp = client.get(
        "/api/v1/mandate/handover/context", headers=auth_headers(admin.google_sub, admin.email)
    )
    assert resp.status_code == 200
    return resp.json()


# --------------------------------------------------------------------------- #
# Permissions                                                                  #
# --------------------------------------------------------------------------- #


def test_handover_requires_both_permissions(client, make_member, grant_permission):
    grant_permission("orgonly", "eticmembers.org.manage")
    org_only = make_member(groups=["orgonly"])
    grant_permission("membersonly", "eticmembers.members.manage")
    members_only = make_member(groups=["membersonly"])

    for member in (org_only, members_only):
        resp = client.get(
            "/api/v1/mandate/handover/context",
            headers=auth_headers(member.google_sub, member.email),
        )
        assert resp.status_code == 403
        assert resp.json()["error"]["code"] == "forbidden"


# --------------------------------------------------------------------------- #
# Context                                                                      #
# --------------------------------------------------------------------------- #


def test_context_years_rows_and_board_history(client, make_member, grant_permission, make_position):
    admin = _admin(make_member, grant_permission)
    holder = make_member(email="holder@etic-insa.com")
    pos = make_position(code="resp_si", name="Responsable SI", category="board", pole="si")

    ctx = _context(client, admin)
    current_year, next_year = ctx["current_year"], ctx["next_year"]
    assert int(next_year.split("-")[0]) == int(current_year.split("-")[0]) + 1
    assert ctx["rows"] == []

    _mandate_row(holder.id, pos.id, current_year)
    ctx = _context(client, admin)
    assert len(ctx["rows"]) == 1
    row = ctx["rows"][0]
    assert row["member_id"] == str(holder.id)
    assert row["position"] == "Responsable SI"
    assert row["pole"] == "si"
    assert row["member_status"] == "active"
    # The holder sits on a board position: flagged for the alumni prefill.
    assert str(holder.id) in ctx["board_member_ids"]


# --------------------------------------------------------------------------- #
# Draft                                                                        #
# --------------------------------------------------------------------------- #


def test_draft_single_shared_row(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    ctx = _context(client, admin)

    resp = client.get("/api/v1/mandate/handover/draft", headers=headers)
    assert resp.status_code == 200
    assert resp.json()["draft"] is None

    resp = client.put(
        "/api/v1/mandate/handover/draft",
        json={"target_year": ctx["next_year"], "payload": {"decisions": {"a": 1}}, "version": 0},
        headers=headers,
    )
    assert resp.status_code == 200
    assert resp.json()["draft"]["payload"] == {"decisions": {"a": 1}}
    # The save answers with the version the next one must carry, and names its author.
    assert resp.json()["draft"]["version"] == 1
    assert resp.json()["draft"]["updated_by_label"] == admin.display_label

    # A second save replaces the previous draft (single most-recent draft rule).
    resp = client.put(
        "/api/v1/mandate/handover/draft",
        json={"target_year": ctx["next_year"], "payload": {"decisions": {"b": 2}}, "version": 1},
        headers=headers,
    )
    assert resp.status_code == 200
    assert resp.json()["draft"]["version"] == 2
    session = SessionLocal()
    try:
        assert session.query(HandoverDraft).count() == 1
    finally:
        session.close()

    resp = client.delete("/api/v1/mandate/handover/draft", headers=headers)
    assert resp.status_code == 204
    assert client.get("/api/v1/mandate/handover/draft", headers=headers).json()["draft"] is None


def test_draft_rejects_bad_year(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.put(
        "/api/v1/mandate/handover/draft",
        json={"target_year": "2027-2029", "payload": {}, "version": 0},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422


def test_draft_save_is_refused_on_a_stale_version(client, make_member, grant_permission):
    """Same optimistic lock as the import: the passation draft is shared and autosaved, so a
    save based on a version somebody else has already moved past is refused rather than
    winning silently (services/drafts.save_single)."""
    grant_permission("admin", "eticmembers.org.manage")
    grant_permission("admin", "eticmembers.members.manage")
    alice = make_member(sub="alice-h", email="alice.h@etic-insa.com", groups=["admin"])
    bob = make_member(sub="bob-h", email="bob.h@etic-insa.com", groups=["admin"])
    ctx = _context(client, alice)

    resp = client.put(
        "/api/v1/mandate/handover/draft",
        json={"target_year": ctx["next_year"], "payload": {"decisions": {"a": 1}}, "version": 0},
        headers=auth_headers(alice.google_sub, alice.email),
    )
    assert resp.status_code == 200

    resp = client.put(
        "/api/v1/mandate/handover/draft",
        json={"target_year": ctx["next_year"], "payload": {"decisions": {}}, "version": 0},
        headers=auth_headers(bob.google_sub, bob.email),
    )
    assert resp.status_code == 409, resp.text
    error = resp.json()["error"]
    assert error["code"] == "draft_conflict"
    assert error["details"] == {"current_version": 1, "updated_by_label": alice.display_label}

    session = SessionLocal()
    try:
        draft = session.query(HandoverDraft).one()
        assert draft.payload == {"decisions": {"a": 1}}  # the losing save wrote nothing
    finally:
        session.close()


def test_a_draft_beyond_the_addition_cap_is_refused(client, make_member, grant_permission):
    """The payload is opaque UI state, which is not the same as unbounded: it is persisted
    verbatim, so its one growing list (the members added to the target year) is bounded —
    symmetrically with the import's ``HARD_ROW_CAP``."""
    admin = _admin(make_member, grant_permission)
    ctx = _context(client, admin)
    resp = client.put(
        "/api/v1/mandate/handover/draft",
        json={
            "target_year": ctx["next_year"],
            "payload": {"decisions": {}, "additions": [{"key": str(i)} for i in range(501)]},
            "version": 0,
        },
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 422, resp.text


# --------------------------------------------------------------------------- #
# Preview                                                                      #
# --------------------------------------------------------------------------- #


def test_preview_flags_untreated_and_invalid_rows(
    client, make_member, grant_permission, make_position
):
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    keeper = make_member(email="keeper@etic-insa.com")
    changer = make_member(email="changer@etic-insa.com")
    pos = make_position(code="charge_si", name="Chargé SI", pole="si")

    ctx = _context(client, admin)
    _mandate_row(keeper.id, pos.id, ctx["current_year"])
    _mandate_row(changer.id, pos.id, ctx["current_year"])
    ctx = _context(client, admin)
    by_member = {r["member_id"]: r for r in ctx["rows"]}

    # Only one of the two mandates is decided, and the decided one is an invalid
    # "change" without a target position.
    resp = client.post(
        "/api/v1/mandate/handover/preview",
        json={
            "target_year": ctx["next_year"],
            "decisions": [
                {
                    "mandate_id": by_member[str(changer.id)]["mandate_id"],
                    "decision": "change",
                    "position_id": None,
                    "planned_status": "active",
                }
            ],
            "additions": [],
        },
        headers=headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["can_commit"] is False
    assert any("non traitée" in err for err in body["errors"])
    assert body["items"][0]["errors"] == ["Le futur poste doit être sélectionné."]
    assert body["counts"]["invalid"] == 1


def test_preview_officer_conflict_and_leave_conflict(
    client, make_member, grant_permission, make_position
):
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    alice = make_member(email="alice@etic-insa.com")
    bob = make_member(email="bob@etic-insa.com")
    pres = make_position(
        code="president", name="Président", category="president", pole="presidence"
    )
    other = make_position(code="membre_si", name="Membre SI", pole="si")

    ctx = _context(client, admin)
    _mandate_row(alice.id, pres.id, ctx["current_year"])
    _mandate_row(bob.id, other.id, ctx["current_year"])
    # Bob already has a mandate on the next year, but is marked as leaving.
    _mandate_row(bob.id, other.id, ctx["next_year"])
    ctx = _context(client, admin)
    by_member = {r["member_id"]: r for r in ctx["rows"]}

    resp = client.post(
        "/api/v1/mandate/handover/preview",
        json={
            "target_year": ctx["next_year"],
            "decisions": [
                {
                    "mandate_id": by_member[str(alice.id)]["mandate_id"],
                    "decision": "keep",
                    "position_id": None,
                    "planned_status": "active",
                },
                {
                    "mandate_id": by_member[str(bob.id)]["mandate_id"],
                    "decision": "leave",
                    "position_id": None,
                    "planned_status": "disabled",
                },
            ],
            "additions": [
                # Second president planned: officer-unicity conflict.
                {
                    "member_id": str(admin.id),
                    "position_id": str(pres.id),
                    "planned_status": "active",
                }
            ],
        },
        headers=headers,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["can_commit"] is False
    items = {i["member_id"]: i for i in body["items"]}
    assert any("président" in e.lower() for e in items[str(alice.id)]["errors"])
    assert any("président" in e.lower() for e in items[str(admin.id)]["errors"])
    assert any("existe déjà" in e for e in items[str(bob.id)]["errors"])


# --------------------------------------------------------------------------- #
# Commit                                                                       #
# --------------------------------------------------------------------------- #


def test_commit_executes_plan_and_schedules_statuses(
    client, make_member, grant_permission, make_position
):
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    keeper = make_member(email="keeper@etic-insa.com")
    mover = make_member(email="mover@etic-insa.com")
    leaver = make_member(email="leaver@etic-insa.com")  # board history -> alumni
    newcomer = make_member(email="newcomer@etic-insa.com")
    board_pos = make_position(code="resp_dsi", name="Responsable DSI", category="board", pole="si")
    member_pos = make_position(code="membre_si", name="Membre SI", pole="si")
    other_pos = make_position(code="membre_mkt", name="Membre Marketing", pole="marketing")

    ctx = _context(client, admin)
    current_year, next_year = ctx["current_year"], ctx["next_year"]
    _mandate_row(keeper.id, member_pos.id, current_year)
    _mandate_row(mover.id, member_pos.id, current_year)
    _mandate_row(leaver.id, board_pos.id, current_year)
    # The keeper's next-year mandate already exists with the same position: skipped.
    _mandate_row(keeper.id, member_pos.id, next_year)
    # The mover already has a *different* next-year mandate: retargeted, not duplicated.
    _mandate_row(mover.id, member_pos.id, next_year)
    ctx = _context(client, admin)
    by_member = {r["member_id"]: r for r in ctx["rows"]}

    client.put(
        "/api/v1/mandate/handover/draft",
        json={"target_year": next_year, "payload": {"note": "prep"}, "version": 0},
        headers=headers,
    )

    plan = {
        "target_year": next_year,
        "decisions": [
            {
                "mandate_id": by_member[str(keeper.id)]["mandate_id"],
                "decision": "keep",
                "position_id": None,
                "planned_status": "active",
            },
            {
                "mandate_id": by_member[str(mover.id)]["mandate_id"],
                "decision": "change",
                "position_id": str(other_pos.id),
                "planned_status": "active",
            },
            {
                "mandate_id": by_member[str(leaver.id)]["mandate_id"],
                "decision": "leave",
                "position_id": None,
                "planned_status": "alumni",
            },
        ],
        "additions": [
            {
                "member_id": str(newcomer.id),
                "position_id": str(member_pos.id),
                "planned_status": "active",
            }
        ],
    }
    resp = client.post("/api/v1/mandate/handover/commit", json=plan, headers=headers)
    assert resp.status_code == 200
    body = resp.json()
    assert body == {
        "target_year": next_year,
        "created": 1,  # newcomer
        "updated": 1,  # mover retargeted
        "skipped": 1,  # keeper already in place
        "departures": 1,  # leaver
        "status_scheduled": 1,  # leaver -> alumni
    }

    session = SessionLocal()
    try:
        next_mandates = session.query(Mandate).filter_by(mandate_year=next_year).all()
        by_holder = {m.member_id: m for m in next_mandates}
        assert set(by_holder) == {keeper.id, mover.id, newcomer.id}
        assert by_holder[mover.id].position_id == other_pos.id
        # Current-year mandates are untouched.
        assert session.query(Mandate).filter_by(mandate_year=current_year).count() == 3

        changes = session.query(ScheduledStatusChange).all()
        assert len(changes) == 1
        assert changes[0].member_id == leaver.id
        assert changes[0].target_status == "alumni"
        assert changes[0].apply_on.isoformat() == ctx["apply_on"]
        # Nothing applied yet: the leaver keeps their access until the changeover day.
        assert session.get(Member, leaver.id).status == "active"

        draft = handover_service.get_draft(session)
        assert draft is not None and draft.completed_at is not None

        assert session.query(Log).filter_by(action="mandate.handover_committed").count() == 1
    finally:
        session.close()


def test_a_committed_draft_cannot_be_written_over(client, make_member, grant_permission):
    """Same rule as the import (services/drafts.save_single): once the passation is carried
    through, the tab another admin left open must not reopen the draft — ``completed_at`` is
    what the utility reads to say « la passation a déjà été menée à son terme »."""
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    ctx = _context(client, admin)

    client.put(
        "/api/v1/mandate/handover/draft",
        json={"target_year": ctx["next_year"], "payload": {"decisions": {}}, "version": 0},
        headers=headers,
    )
    resp = client.post(
        "/api/v1/mandate/handover/commit",
        json={"target_year": ctx["next_year"], "decisions": [], "additions": []},
        headers=headers,
    )
    assert resp.status_code == 200, resp.text

    resp = client.put(
        "/api/v1/mandate/handover/draft",
        json={"target_year": ctx["next_year"], "payload": {"decisions": {"a": 1}}, "version": 1},
        headers=headers,
    )
    assert resp.status_code == 409, resp.text
    assert resp.json()["error"]["code"] == "draft_completed"

    session = SessionLocal()
    try:
        draft = session.query(HandoverDraft).one()
        assert draft.completed_at is not None
        assert draft.payload == {"decisions": {}}
    finally:
        session.close()


def test_dropping_the_receipt_of_a_committed_handover_is_not_an_annulation(
    client, make_member, grant_permission
):
    """Même règle que pour l'import : un brouillon déjà mené à son terme n'est pas annulé quand
    on le supprime. Le front efface ce reçu de lui-même passé quelques jours
    (hooks/useDraftUtility.tsx) ; l'inscrire comme une annulation démentirait la passation qui,
    elle, a bien eu lieu."""
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    ctx = _context(client, admin)

    client.put(
        "/api/v1/mandate/handover/draft",
        json={"target_year": ctx["next_year"], "payload": {"decisions": {}}, "version": 0},
        headers=headers,
    )
    resp = client.post(
        "/api/v1/mandate/handover/commit",
        json={"target_year": ctx["next_year"], "decisions": [], "additions": []},
        headers=headers,
    )
    assert resp.status_code == 200, resp.text
    assert client.delete("/api/v1/mandate/handover/draft", headers=headers).status_code == 204

    session = SessionLocal()
    try:
        assert session.query(HandoverDraft).count() == 0
        actions = [log.action for log in session.query(Log).all()]
    finally:
        session.close()
    assert "mandate.handover_cancelled" not in actions
    assert "mandate.handover_committed" in actions


def test_cancelling_a_handover_in_preparation_is_audited(client, make_member, grant_permission):
    """Le pendant : tant que la préparation n'est pas enregistrée, la supprimer détruit bien du
    travail — c'est une annulation, et elle se lit au journal."""
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    ctx = _context(client, admin)

    client.put(
        "/api/v1/mandate/handover/draft",
        json={"target_year": ctx["next_year"], "payload": {"decisions": {}}, "version": 0},
        headers=headers,
    )
    assert client.delete("/api/v1/mandate/handover/draft", headers=headers).status_code == 204

    session = SessionLocal()
    try:
        actions = [log.action for log in session.query(Log).all()]
    finally:
        session.close()
    assert "mandate.handover_cancelled" in actions


def test_commit_refuses_invalid_plan(client, make_member, grant_permission, make_position):
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    holder = make_member(email="holder@etic-insa.com")
    pos = make_position(code="membre_si", name="Membre SI", pole="si")

    ctx = _context(client, admin)
    _mandate_row(holder.id, pos.id, ctx["current_year"])

    resp = client.post(
        "/api/v1/mandate/handover/commit",
        json={"target_year": ctx["next_year"], "decisions": [], "additions": []},
        headers=headers,
    )
    assert resp.status_code == 409
    body = resp.json()["error"]
    assert body["details"]["reason"] == "handover_invalid"
    assert any("non traitée" in e for e in body["details"]["errors"])
    session = SessionLocal()
    try:
        assert session.query(Mandate).filter_by(mandate_year=ctx["next_year"]).count() == 0
    finally:
        session.close()


def test_commit_frees_an_officer_seat_held_on_the_target_year(
    client, make_member, grant_permission, make_position
):
    """A target-year officer mandate already in base must not break a legitimate swap.

    Xavier was recorded ahead of time as next year's president; the passation keeps him
    vice-president and gives the presidency to Yann. Committing Yann's creation before
    Xavier's retargeting used to trip the per-mandate officer check and roll the whole
    passation back, although the plan's final state holds a single president.
    """
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    xavier = make_member(email="xavier@etic-insa.com")
    yann = make_member(email="yann@etic-insa.com")
    pres = make_position(
        code="president", name="Président", category="president", pole="presidence"
    )
    vp = make_position(code="vp", name="Vice-président", category="board", pole="presidence")

    ctx = _context(client, admin)
    next_year = ctx["next_year"]
    _mandate_row(xavier.id, vp.id, ctx["current_year"])
    _mandate_row(yann.id, pres.id, ctx["current_year"])
    _mandate_row(xavier.id, pres.id, next_year)  # recorded ahead of the passation
    ctx = _context(client, admin)
    by_member = {r["member_id"]: r for r in ctx["rows"]}

    plan = {
        "target_year": next_year,
        "decisions": [
            # Yann first in the payload: the creation is *submitted* before the update.
            {
                "mandate_id": by_member[str(yann.id)]["mandate_id"],
                "decision": "keep",  # stays president
                "planned_status": "active",
            },
            {
                "mandate_id": by_member[str(xavier.id)]["mandate_id"],
                "decision": "keep",  # stays vice-president, freeing the presidency
                "planned_status": "active",
            },
        ],
        "additions": [],
    }
    preview = client.post("/api/v1/mandate/handover/preview", json=plan, headers=headers).json()
    assert preview["can_commit"] is True

    resp = client.post("/api/v1/mandate/handover/commit", json=plan, headers=headers)
    assert resp.status_code == 200, resp.json()
    assert resp.json()["created"] == 1 and resp.json()["updated"] == 1

    session = SessionLocal()
    try:
        held = {
            m.member_id: m.position_id
            for m in session.query(Mandate).filter_by(mandate_year=next_year).all()
        }
        assert held == {xavier.id: vp.id, yann.id: pres.id}
    finally:
        session.close()


def test_recommit_prunes_the_status_change_of_a_dropped_addition(
    client, make_member, grant_permission, make_position
):
    """Dropping an addition and re-committing must cancel the status change it scheduled."""
    admin = _admin(make_member, grant_permission)
    headers = auth_headers(admin.google_sub, admin.email)
    keeper = make_member(email="keeper@etic-insa.com")
    newcomer = make_member(email="newcomer@etic-insa.com", status="alumni")
    pos = make_position(code="membre_si", name="Membre SI", pole="si")
    other = make_position(code="membre_mkt", name="Membre Marketing", pole="marketing")

    ctx = _context(client, admin)
    next_year = ctx["next_year"]
    _mandate_row(keeper.id, pos.id, ctx["current_year"])
    ctx = _context(client, admin)
    decisions = [
        {
            "mandate_id": ctx["rows"][0]["mandate_id"],
            "decision": "keep",
            "planned_status": "active",
        }
    ]

    with_addition = {
        "target_year": next_year,
        "decisions": decisions,
        "additions": [
            {
                "member_id": str(newcomer.id),
                "position_id": str(other.id),
                "planned_status": "active",  # alumni -> active on the changeover day
            }
        ],
    }
    resp = client.post("/api/v1/mandate/handover/commit", json=with_addition, headers=headers)
    assert resp.status_code == 200 and resp.json()["status_scheduled"] == 1

    # The addition was a mistake: it is removed from the plan and the passation re-committed.
    without_addition = {"target_year": next_year, "decisions": decisions, "additions": []}
    resp = client.post("/api/v1/mandate/handover/commit", json=without_addition, headers=headers)
    assert resp.status_code == 200 and resp.json()["status_scheduled"] == 0

    session = SessionLocal()
    try:
        assert session.query(ScheduledStatusChange).count() == 0
        handover_service.apply_due_status_changes(session, today=date.today() + timedelta(days=400))
        session.commit()
        # The dropped member keeps their status; only their mandate survives (never deleted).
        assert session.get(Member, newcomer.id).status == "alumni"
    finally:
        session.close()


def test_moving_the_changeover_setting_reschedules_pending_status_changes(
    client, make_member, grant_permission, make_position
):
    """The deferred statuses follow the changeover day when the setting is moved."""
    admin = _admin(make_member, grant_permission)
    grant_permission("admin", "eticmembers.settings.manage")
    headers = auth_headers(admin.google_sub, admin.email)
    leaver = make_member(email="leaver@etic-insa.com")
    pos = make_position(code="membre_si", name="Membre SI", pole="si")

    ctx = _context(client, admin)
    next_year = ctx["next_year"]
    _mandate_row(leaver.id, pos.id, ctx["current_year"])
    ctx = _context(client, admin)
    resp = client.post(
        "/api/v1/mandate/handover/commit",
        json={
            "target_year": next_year,
            "decisions": [
                {
                    "mandate_id": ctx["rows"][0]["mandate_id"],
                    "decision": "leave",
                    "planned_status": "disabled",
                }
            ],
            "additions": [],
        },
        headers=headers,
    )
    assert resp.status_code == 200

    start_year = int(next_year.split("-")[0])
    session = SessionLocal()
    try:
        assert session.query(ScheduledStatusChange).one().apply_on == date(start_year, 4, 1)
    finally:
        session.close()

    resp = client.patch("/api/v1/settings", json={"mandate_changeover": "12-01"}, headers=headers)
    assert resp.status_code == 200

    session = SessionLocal()
    try:
        # Re-anchored on the new changeover day of the same mandate year, not left on 04-01.
        assert session.query(ScheduledStatusChange).one().apply_on == date(start_year, 12, 1)
        assert (
            session.query(Log).filter_by(action="mandate.status_changes_rescheduled").count() == 1
        )
        # The member is untouched until that day comes.
        assert session.get(Member, leaver.id).status == "active"
    finally:
        session.close()


def test_commit_may_schedule_disabling_ones_own_account(
    client, make_member, grant_permission, make_position
):
    """Unlike the record, the handover may schedule the admin's own deactivation: an outgoing
    admin plans their own departure for the changeover day."""
    admin = _admin(make_member, grant_permission)
    pos = make_position(code="membre_si", name="Membre SI", pole="si")
    ctx = _context(client, admin)
    _mandate_row(admin.id, pos.id, ctx["current_year"])
    ctx = _context(client, admin)
    resp = client.post(
        "/api/v1/mandate/handover/commit",
        json={
            "target_year": ctx["next_year"],
            "decisions": [
                {
                    "mandate_id": ctx["rows"][0]["mandate_id"],
                    "decision": "leave",
                    "planned_status": "disabled",
                }
            ],
            "additions": [],
        },
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 200, resp.text
    session = SessionLocal()
    try:
        change = session.query(ScheduledStatusChange).one()
        assert (change.member_id, change.target_status) == (admin.id, "disabled")
    finally:
        session.close()


def test_commit_never_schedules_disabling_every_active_superadmin(
    client, make_member, grant_permission, make_position
):
    """Checked for the whole plan, not row by row: each deactivation alone left the other
    superadmin active, yet together they would lock the instance on the changeover day."""
    admin = _admin(make_member, grant_permission)
    grant_permission("superadministrateur", "*")
    sa_actor = make_member(groups=["admin", "superadministrateur"], email="sa1@etic-insa.com")
    sa_other = make_member(groups=["superadministrateur"], email="sa2@etic-insa.com")
    pos = make_position(code="membre_si", name="Membre SI", pole="si")
    ctx = _context(client, admin)
    _mandate_row(sa_actor.id, pos.id, ctx["current_year"])
    _mandate_row(sa_other.id, pos.id, ctx["current_year"])
    ctx = _context(client, admin)
    resp = client.post(
        "/api/v1/mandate/handover/commit",
        json={
            "target_year": ctx["next_year"],
            "decisions": [
                {"mandate_id": r["mandate_id"], "decision": "leave", "planned_status": "disabled"}
                for r in ctx["rows"]
            ],
            "additions": [],
        },
        headers=auth_headers(sa_actor.google_sub, sa_actor.email),
    )
    assert resp.status_code == 403, resp.text
    assert resp.json()["error"]["details"]["reason"] == "last_superadmin"
    session = SessionLocal()
    try:
        assert session.query(ScheduledStatusChange).count() == 0
    finally:
        session.close()


def test_commit_counts_a_superadmin_the_plan_reactivates(
    client, make_member, grant_permission, make_position
):
    """Same verdict as the sweep, which applies the plan's reactivations first: disabling
    the only active superadmin is fine when the plan brings another one back."""
    admin = _admin(make_member, grant_permission)
    grant_permission("superadministrateur", "*")
    sa_leaving = make_member(groups=["admin", "superadministrateur"], email="sa1@etic-insa.com")
    sa_back = make_member(groups=["superadministrateur"], email="sa2@etic-insa.com")
    pos = make_position(code="membre_si", name="Membre SI", pole="si")
    ctx = _context(client, admin)
    _mandate_row(sa_leaving.id, pos.id, ctx["current_year"])
    _mandate_row(sa_back.id, pos.id, ctx["current_year"])
    session = SessionLocal()
    try:
        session.get(Member, sa_back.id).status = "disabled"
        session.commit()
    finally:
        session.close()
    ctx = _context(client, admin)
    decisions = [
        {"mandate_id": r["mandate_id"], "decision": "leave", "planned_status": "disabled"}
        if r["member_id"] == str(sa_leaving.id)
        else {"mandate_id": r["mandate_id"], "decision": "keep", "planned_status": "active"}
        for r in ctx["rows"]
    ]
    resp = client.post(
        "/api/v1/mandate/handover/commit",
        json={"target_year": ctx["next_year"], "decisions": decisions, "additions": []},
        headers=auth_headers(sa_leaving.google_sub, sa_leaving.email),
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["status_scheduled"] == 2


def test_commit_refuses_stale_target_year(client, make_member, grant_permission):
    admin = _admin(make_member, grant_permission)
    resp = client.post(
        "/api/v1/mandate/handover/commit",
        json={"target_year": "2010-2011", "decisions": [], "additions": []},
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 409
    assert any("ne correspond plus" in e for e in resp.json()["error"]["details"]["errors"])


# --------------------------------------------------------------------------- #
# Deferred status application                                                  #
# --------------------------------------------------------------------------- #


def test_apply_due_status_changes(make_member):
    target = make_member(email="due@etic-insa.com")
    future = make_member(email="future@etic-insa.com")
    session = SessionLocal()
    try:
        session.add(
            ScheduledStatusChange(
                member_id=target.id, target_status="disabled", apply_on=date.today()
            )
        )
        session.add(
            ScheduledStatusChange(
                member_id=future.id,
                target_status="alumni",
                apply_on=date.today() + timedelta(days=30),
            )
        )
        session.commit()

        applied = handover_service.apply_due_status_changes(session)
        session.commit()
        assert applied == 1

        refreshed = session.get(Member, target.id)
        assert refreshed.status == "disabled"
        assert refreshed.disabled_at is not None
        # The due row is consumed; the future one stays pending.
        remaining = session.query(ScheduledStatusChange).all()
        assert len(remaining) == 1 and remaining[0].member_id == future.id
        assert session.get(Member, future.id).status == "active"
        assert session.query(Log).filter_by(action="member.status_applied").count() == 1
    finally:
        session.close()


def test_apply_keeps_the_last_superadmins_active(make_member, grant_permission):
    """Invariant 4 rechecked on the changeover day: the commit allowed these deactivations,
    but the other superadmin was disabled since. The superadmins stay active, the rest of
    the day applies, and the skip is told (audit log, server incident) — once. Their row
    stays pending and applies as soon as another superadmin is active."""
    grant_permission("superadministrateur", "*")
    sa_kept = make_member(groups=["superadministrateur"], email="sa1@etic-insa.com")
    sa_gone = make_member(groups=["superadministrateur"], email="sa2@etic-insa.com")
    plain = make_member(email="plain@etic-insa.com")
    session = SessionLocal()
    try:
        for member in (sa_kept, plain):
            session.add(
                ScheduledStatusChange(
                    member_id=member.id, target_status="disabled", apply_on=date.today()
                )
            )
        session.get(Member, sa_gone.id).status = "disabled"
        session.commit()

        assert handover_service.apply_due_status_changes(session) == 1
        session.commit()

        assert session.get(Member, sa_kept.id).status == "active"
        assert session.get(Member, plain.id).status == "disabled"
        pending = session.query(ScheduledStatusChange).one()
        assert pending.member_id == sa_kept.id
        skipped = session.query(Log).filter_by(action="member.status_skipped").one()
        assert skipped.resource_id == sa_kept.id
        assert session.query(ServerEvent).filter_by(source="handover").count() == 1

        # The next hourly sweep: still blocked, nothing told twice.
        assert handover_service.apply_due_status_changes(session) == 0
        session.commit()
        assert session.query(Log).filter_by(action="member.status_skipped").count() == 1
        assert session.query(ServerEvent).filter_by(source="handover").count() == 1

        # Another superadmin is back: the deferred deactivation finally applies.
        session.get(Member, sa_gone.id).status = "active"
        session.commit()
        assert handover_service.apply_due_status_changes(session) == 1
        session.commit()
        assert session.get(Member, sa_kept.id).status == "disabled"
        assert session.query(ScheduledStatusChange).count() == 0
    finally:
        session.close()


def test_apply_counts_a_superadmin_reactivated_the_same_day(make_member, grant_permission):
    """A superadmin coming back on the changeover day lets the others go."""
    grant_permission("superadministrateur", "*")
    leaving = make_member(groups=["superadministrateur"], email="sa1@etic-insa.com")
    returning = make_member(groups=["superadministrateur"], email="sa2@etic-insa.com")
    session = SessionLocal()
    try:
        session.get(Member, returning.id).status = "disabled"
        session.add(
            ScheduledStatusChange(
                member_id=leaving.id, target_status="disabled", apply_on=date.today()
            )
        )
        session.add(
            ScheduledStatusChange(
                member_id=returning.id, target_status="active", apply_on=date.today()
            )
        )
        session.commit()

        assert handover_service.apply_due_status_changes(session) == 2
        session.commit()

        assert session.get(Member, leaving.id).status == "disabled"
        assert session.get(Member, returning.id).status == "active"
        assert session.query(ServerEvent).filter_by(source="handover").count() == 0
    finally:
        session.close()


def test_apply_due_noop_when_status_already_matches(make_member):
    member = make_member(email="already@etic-insa.com", status="alumni")
    session = SessionLocal()
    try:
        session.add(
            ScheduledStatusChange(
                member_id=member.id, target_status="alumni", apply_on=date.today()
            )
        )
        session.commit()
        applied = handover_service.apply_due_status_changes(session)
        session.commit()
        assert applied == 0
        # Row consumed anyway (idempotent), no audit entry written.
        assert session.query(ScheduledStatusChange).count() == 0
        assert session.query(Log).filter_by(action="member.status_applied").count() == 0
    finally:
        session.close()


def _schedule(member_id, target_status="disabled", apply_on=None) -> None:
    session = SessionLocal()
    try:
        session.add(
            ScheduledStatusChange(
                member_id=member_id, target_status=target_status, apply_on=apply_on or date.today()
            )
        )
        session.commit()
    finally:
        session.close()


def test_member_record_shows_and_cancels_the_scheduled_status(
    client, make_member, grant_permission
):
    """The record says what the handover scheduled, and an admin can cancel it there —
    the only way out of a deactivation the sweep keeps waiting."""
    grant_permission("admin", "eticmembers.members.read")
    admin = _admin(make_member, grant_permission)
    target = make_member(email="leaving@etic-insa.com")
    headers = auth_headers(admin.google_sub, admin.email)
    assert (
        client.get(f"/api/v1/members/{target.id}", headers=headers).json()["scheduled_status"]
        is None
    )

    _schedule(target.id, apply_on=date(2027, 9, 1))
    body = client.get(f"/api/v1/members/{target.id}", headers=headers).json()
    assert body["scheduled_status"] == {"target_status": "disabled", "apply_on": "2027-09-01"}

    resp = client.delete(f"/api/v1/members/{target.id}/scheduled-status", headers=headers)
    assert resp.status_code == 204, resp.text
    assert (
        client.get(f"/api/v1/members/{target.id}", headers=headers).json()["scheduled_status"]
        is None
    )
    session = SessionLocal()
    try:
        assert session.query(ScheduledStatusChange).count() == 0
        entry = session.query(Log).filter_by(action="member.status_schedule_cancelled").one()
        assert entry.resource_id == target.id
        assert entry.old_value == {"status": "disabled", "apply_on": "2027-09-01"}
    finally:
        session.close()

    # Nothing left to cancel.
    resp = client.delete(f"/api/v1/members/{target.id}/scheduled-status", headers=headers)
    assert resp.status_code == 404

    # A row whose status the member already has announces nothing: not shown.
    _schedule(target.id, target_status="active")
    assert (
        client.get(f"/api/v1/members/{target.id}", headers=headers).json()["scheduled_status"]
        is None
    )


def test_cancelling_a_superadmins_scheduled_status_needs_the_critical_authority(
    client, make_member, grant_permission
):
    admin = _admin(make_member, grant_permission)
    grant_permission("superadministrateur", "*")
    superadmin = make_member(groups=["superadministrateur"], email="sa@etic-insa.com")
    # Nothing scheduled: 403 too, not 404 — the answer must not tell whether there is.
    resp = client.delete(
        f"/api/v1/members/{superadmin.id}/scheduled-status",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 403
    _schedule(superadmin.id)
    resp = client.delete(
        f"/api/v1/members/{superadmin.id}/scheduled-status",
        headers=auth_headers(admin.google_sub, admin.email),
    )
    assert resp.status_code == 403
    session = SessionLocal()
    try:
        assert session.query(ScheduledStatusChange).count() == 1
    finally:
        session.close()


def test_cancelling_a_scheduled_status_needs_members_manage(client, make_member, grant_permission):
    grant_permission("lecteurs", "eticmembers.members.read")
    reader = make_member(groups=["lecteurs"])
    target = make_member(email="leaving@etic-insa.com")
    _schedule(target.id)
    resp = client.delete(
        f"/api/v1/members/{target.id}/scheduled-status",
        headers=auth_headers(reader.google_sub, reader.email),
    )
    assert resp.status_code == 403
