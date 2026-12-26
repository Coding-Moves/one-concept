from datetime import date, time

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import ARRAY, Time, bindparam, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.deps import CurrentUser, get_current_user
from app.schemas.daily import ConceptOut, DailyOut, ReviewOut
from app.schemas.me import (
    HistoryPageOut,
    LearnedOut,
    ProfileIn,
    SavedConceptOut,
    SavedPageOut,
    StateOut,
    StreakOut,
    TopicsIn,
)
from app.schemas.notifications import NotificationPrefs, PushTokenIn
from app.services.collections import history_page, saved_page
from app.services.interactions import set_followed_topics
from app.services.selection import DailyResult, get_or_create_daily
from app.services.state import load_state
from app.services.streaks import compute_streaks
from app.services.users import ensure_bootstrapped
from app.config import Settings, get_settings
from app.services.profile_avatar import delete_avatar, normalize_avatar, signed_avatar_url, upload_avatar

router = APIRouter(prefix="/me", tags=["me"])


def _daily_out_or_none(result: DailyResult) -> DailyOut | None:
    """Map the daily result to DailyOut, or None when the catalog is exhausted.

    Exhaustion is surfaced as a null `daily` in the state payload rather than a
    409 — the state request must still return the rest of the app's data.
    """
    if result.status != "ok" or result.concept is None:
        return None
    c = result.concept
    return DailyOut(
        assigned_for=result.assigned_for,
        assigned_at=result.assigned_at,
        completed_at=result.completed_at,
        learned=result.completed_at is not None,
        outside_followed_topics=result.outside_followed_topics,
        concept=ConceptOut(
            id=c.id, slug=c.slug, title=c.title, summary=c.summary, example=c.example,
            flashcard=c.flashcard,
            topic_slug=c.topic_slug, topic_name=c.topic_name, like_count=c.like_count,
            subtopic_slug=c.subtopic_slug, subtopic_name=c.subtopic_name,
            content_version=c.content_version,
            review=c.review,
        ),
    )


def _daily_availability(result: DailyResult) -> str:
    """Expose why state.daily is null without making startup a 409 response."""
    if result.status == "ok":
        return "available"
    if result.status == "personalization_required":
        return "personalization_required"
    if result.status == "review":
        return "review_available"
    return "catalog_exhausted"


async def _to_state_out(state) -> StateOut:
    return StateOut(
        display_name=state.display_name,
        bio=state.bio,
        avatar_ref=state.avatar_ref,
        avatar_url=await signed_avatar_url(get_settings(), state.avatar_ref),
        timezone=state.timezone,
        today=state.today,
        followed_topics=state.followed_topics,
        learned=[
            LearnedOut(concept_slug=r.concept_slug, learned_on=r.learned_on,
                       title=r.title, topic_name=r.topic_name, like_count=r.like_count)
            for r in state.learned
        ],
        likes=state.likes,
        bookmarks=state.bookmarks,
        bookmark_versions=state.bookmark_versions,
        saved=[
            SavedConceptOut(concept_slug=s.concept_slug, title=s.title,
                            topic_name=s.topic_name, like_count=s.like_count)
            for s in state.saved
        ],
        stats=StreakOut(**vars(state.stats)),
        learned_before_window=state.learned_before_window,
        history_next_cursor=state.history_next_cursor,
        saved_next_cursor=state.saved_next_cursor,
        assignment_slug=state.assignment_slug,
    )


@router.get("/state", response_model=StateOut)
async def get_state(
    compact: bool = False,
    reviews: bool = False,
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StateOut:
    """Everything the app needs to render, in one request.

    Bootstrapping only runs when the state query finds no profile, so the
    profile lock keeps the state totals consistent with concurrent completions.
    """
    # Keep completion totals and the folded activity from the same point in
    # time when another device completes a review during startup.
    await db.execute(
        text("select id from public.profiles where id=:uid for update"),
        {"uid": user.id},
    )
    state = await load_state(db, user.id, compact=compact)
    if state is None:
        await ensure_bootstrapped(db, user.id, user.email)
        await db.commit()
        state = await load_state(db, user.id, compact=compact)
    out = await _to_state_out(state)
    # Fold today's concept in so the app needs one startup round trip (#102).
    # Same create-on-first-call behaviour as GET /v1/daily.
    result = await get_or_create_daily(db, user.id, allow_review=reviews)
    out.daily = _daily_out_or_none(result)
    out.daily_availability = _daily_availability(result)
    if result.status == "ok" and result.concept is not None:
        # Selection can create or carry today's assignment after load_state.
        # Keep the compact assignment pointer aligned with the folded card.
        out.assignment_slug = result.concept.slug
    if result.status == "review":
        out.review = ReviewOut(
            review_id=result.review_id,assigned_for=result.assigned_for,
            assigned_at=result.assigned_at,completed_at=result.completed_at,
            learned=result.completed_at is not None,
            concept=ConceptOut(**vars(result.concept)),
        )
    return out


@router.get("/history", response_model=HistoryPageOut)
async def get_history(
    cursor: date | None = None,
    limit: int = Query(default=50, ge=1, le=100),
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> HistoryPageOut:
    return await history_page(db, user.id, cursor, limit)


@router.get("/saved", response_model=SavedPageOut)
async def get_saved(
    cursor: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=50, ge=1, le=100),
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> SavedPageOut:
    try:
        return await saved_page(db, user.id, cursor, limit)
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Invalid saved cursor") from exc


@router.get("/stats", response_model=StreakOut)
async def get_stats(
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreakOut:
    return StreakOut(**vars(await compute_streaks(db, user.id)))


@router.put("/topics", response_model=StateOut)
async def put_topics(
    body: TopicsIn,
    compact: bool = False,
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StateOut:
    await set_followed_topics(db, user.id, body.topics)
    return await _to_state_out(await load_state(db, user.id, compact=compact))


@router.post("/push-token", status_code=status.HTTP_204_NO_CONTENT)
async def register_push_token(
    body: PushTokenIn,
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Register (or re-home) this handset's Expo push token.

    Tokens are unique per handset, not per account: signing into a different
    account on the same phone moves the token to its new owner, so reminders
    follow the person actually holding the device.
    """
    await db.execute(
        text("""
            insert into public.device_tokens (user_id, expo_push_token, platform)
            values (:uid, :token, :platform)
            on conflict (expo_push_token)
            do update set user_id = excluded.user_id,
                          platform = coalesce(excluded.platform, device_tokens.platform),
                          last_seen_at = now()
        """),
        {"uid": user.id, "token": body.expo_push_token, "platform": body.platform},
    )
    await db.commit()


@router.delete("/push-token", status_code=status.HTTP_204_NO_CONTENT)
async def deregister_push_token(
    body: PushTokenIn | None = None,
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Stop reminders following an account off a handset it no longer holds.

    Called on sign-out, while the session is still valid. Scoped to the
    caller's own registrations: you cannot deregister someone else's device
    by guessing their token.

    The body is optional on purpose: DELETE bodies have no defined HTTP
    semantics and an intermediary may strip them. With no token we fail
    CLOSED and drop every registration the caller has — a signed-out user
    briefly losing reminders on a second device (fixed by its next app open)
    beats a silent 422 that leaves reminders following a surrendered handset.
    """
    if body is None:
        await db.execute(
            text("delete from public.device_tokens where user_id = :uid"),
            {"uid": user.id},
        )
    else:
        await db.execute(
            text("""
                delete from public.device_tokens
                 where expo_push_token = :token and user_id = :uid
            """),
            {"token": body.expo_push_token, "uid": user.id},
        )
    await db.commit()


async def _load_prefs(db: AsyncSession, user_id) -> NotificationPrefs:
    row = (await db.execute(
        text("select enabled, reminder_times, weekly_quiz_enabled from public.notification_preferences where user_id = :uid"),
        {"uid": user_id},
    )).first()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="No preferences yet")
    return NotificationPrefs(
        enabled=row.enabled,
        weekly_quiz_enabled=row.weekly_quiz_enabled,
        reminder_times=[t.strftime("%H:%M") for t in row.reminder_times],
    )


async def save_notification_prefs(
    db: AsyncSession, user_id, prefs: NotificationPrefs
) -> None:
    """Persist reminder prefs. The times must be bound as datetime.time, not
    strings: asyncpg infers the param type from `cast(... as time[])` and then
    fails to encode plain strings ('str' object has no attribute 'hour'), which
    500'd every save and made the reminder toggle snap back on (issue #131)."""
    times = [time.fromisoformat(t) for t in prefs.reminder_times]
    await db.execute(
        text("""
            update public.notification_preferences
               set enabled = :enabled,
                   reminder_times = :times,
                   weekly_quiz_enabled = coalesce(:weekly, weekly_quiz_enabled)
             where user_id = :uid
        """).bindparams(bindparam("times", type_=ARRAY(Time))),
        {"enabled": prefs.enabled, "times": times, "weekly": prefs.weekly_quiz_enabled, "uid": user_id},
    )
    await db.commit()


@router.get("/notifications", response_model=NotificationPrefs)
async def get_notifications(
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> NotificationPrefs:
    return await _load_prefs(db, user.id)


@router.put("/notifications", response_model=NotificationPrefs)
async def put_notifications(
    body: NotificationPrefs,
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> NotificationPrefs:
    await save_notification_prefs(db, user.id, body)
    return await _load_prefs(db, user.id)


@router.patch("", response_model=StateOut)
async def patch_profile(
    body: ProfileIn,
    compact: bool = False,
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StateOut:
    if body.timezone is not None:
        # Reject unknown zones here: a bad value would silently shift every
        # future day boundary and streak for this user. Look the name up in
        # pg_timezone_names — `now() at time zone :tz` RAISES on an unknown
        # zone (a 500 that also aborts the display_name write in this request)
        # and silently ACCEPTS POSIX junk like 'FOO5'. Matching is
        # case-insensitive (as Postgres zone lookups are) and returns the
        # catalogue's canonical spelling, which is what we store.
        canonical = await db.scalar(
            text("select name from pg_timezone_names where lower(name) = lower(:tz) limit 1"),
            {"tz": body.timezone},
        )
        if canonical is None:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Unknown timezone")
        await db.execute(
            text("""update public.profiles set timezone = :tz, timezone_initialized = true
                    where id = :uid and (not :initialize or not timezone_initialized)"""),
            {"tz": canonical, "uid": user.id, "initialize": body.initialize_timezone},
        )
    if body.display_name is not None:
        await db.execute(
            text("update public.profiles set display_name = :n where id = :uid"),
            {"n": body.display_name, "uid": user.id},
        )
    if "bio" in body.model_fields_set:
        await db.execute(text("update public.profiles set bio=:bio where id=:uid"), {"bio": body.bio, "uid": user.id})
    if body.avatar_preset is not None:
        old = await db.scalar(text("select avatar_url from public.profiles where id=:uid for update"), {"uid": user.id})
        await db.execute(text("update public.profiles set avatar_url=:avatar where id=:uid"), {"avatar": f"preset:{body.avatar_preset}", "uid": user.id})
        await delete_avatar(get_settings(), old)
    await db.commit()
    return await _to_state_out(await load_state(db, user.id, compact=compact))


@router.put("/avatar", response_model=StateOut)
async def put_avatar(
    request: Request,
    compact: bool = False,
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> StateOut:
    """Accept one selected/captured photo and store a normalized private copy."""
    if request.headers.get("content-type", "").split(";", 1)[0] not in {"image/jpeg", "image/png", "image/webp"}:
        raise HTTPException(415, "Choose a JPEG, PNG, or WebP photo")
    length = request.headers.get("content-length")
    if length is not None and (not length.isdecimal() or int(length) > 5 * 1024 * 1024):
        raise HTTPException(413, "Choose an image smaller than 5 MB")
    normalized = normalize_avatar(await request.body())
    row = (await db.execute(
        text("select avatar_url from public.profiles where id=:uid for update"),
        {"uid": user.id},
    )).first()
    if row is None:
        raise HTTPException(404, "Profile not found")
    if await db.scalar(
        text("""
            select exists (
              select 1 from public.profile_avatar_ops
               where user_id = :uid
                 and kind = 'delete'
                 and expires_at > clock_timestamp()
            )
        """),
        {"uid": user.id},
    ):
        raise HTTPException(409, "Account deletion is in progress.")
    old = row.avatar_url
    key = await upload_avatar(settings, user.id, normalized)
    await db.execute(text("update public.profiles set avatar_url=:key where id=:uid"), {"key": key, "uid": user.id})
    await db.commit()
    await delete_avatar(settings, old)
    return await _to_state_out(await load_state(db, user.id, compact=compact))


@router.delete("/avatar", response_model=StateOut)
async def delete_profile_avatar(
    compact: bool = False,
    user: CurrentUser = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> StateOut:
    row = (await db.execute(
        text("select avatar_url from public.profiles where id=:uid for update"),
        {"uid": user.id},
    )).first()
    if row is None:
        raise HTTPException(404, "Profile not found")
    if await db.scalar(
        text("""
            select exists (
              select 1 from public.profile_avatar_ops
               where user_id = :uid
                 and kind = 'delete'
                 and expires_at > clock_timestamp()
            )
        """),
        {"uid": user.id},
    ):
        raise HTTPException(409, "Account deletion is in progress.")
    old = row.avatar_url
    await db.execute(text("update public.profiles set avatar_url=null where id=:uid"), {"uid": user.id})
    await db.commit()
    await delete_avatar(settings, old)
    return await _to_state_out(await load_state(db, user.id, compact=compact))
