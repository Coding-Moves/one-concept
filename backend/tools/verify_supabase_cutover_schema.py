"""Read-only production cutover guard for the API and worker SQL contract.

Run after the ordered production migrations and before deploying Edge code.
Never print the connection URL or database exception details.
"""

import asyncio
import os

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from app.workers.schema_check import connection_url


async def main() -> int:
    engine = None
    stage = "supabase_cutover_schema"
    try:
        engine = create_async_engine(
            connection_url(os.environ.get("DIRECT_URL", "")),
            poolclass=NullPool,
            connect_args={"timeout": 10},
        )
        async with asyncio.timeout(45):
            async with engine.connect() as connection:
                async with connection.begin():
                    await connection.execute(text(
                        "set transaction isolation level repeatable read, read only"
                    ))
                    await connection.execute(text("set local statement_timeout = '10s'"))
                    schema_ready = await connection.scalar(text("""
                        select to_regclass('public.edge_worker_jobs') is not null
                          and to_regclass('public.edge_worker_runs') is not null
                          and to_regprocedure('public.edge_api_public_profile(text)') is not null
                          and to_regprocedure('public.edge_worker_enqueue_run(text,timestamptz)') is not null
                          and to_regprocedure('public.edge_worker_expire_runs()') is not null
                          and to_regprocedure('public.edge_worker_claim_email(integer)') is not null
                          and position('delivery_unknown' in coalesce(pg_get_functiondef(
                            to_regprocedure('public.edge_worker_claim_email(integer)')), '')) > 0
                    """))
                    stage = "profile_avatar_bucket"
                    bucket_ready = await connection.scalar(text("""
                        select exists (
                          select 1 from storage.buckets b
                          where b.id = 'profile-avatars'
                            and b.public = false
                            and b.file_size_limit = 262144
                            and b.allowed_mime_types @> array[
                              'image/jpeg', 'image/png', 'image/webp'
                            ]::text[]
                            and coalesce(to_jsonb(b)->>'versioning_status', 'DISABLED') = 'DISABLED'
                        )
                    """))
        print("supabase_cutover_schema=" + ("ready" if schema_ready else "missing"))
        print("profile_avatar_bucket=" + ("ready" if bucket_ready else "missing"))
        return 0 if schema_ready and bucket_ready else 1
    except Exception as exc:
        print(stage + "=error:" + type(exc).__name__)
        return 1
    finally:
        if engine is not None:
            await engine.dispose()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
