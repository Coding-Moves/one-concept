"""Unit and PostgreSQL 16 integration tests for the automated migration runner."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from urllib.parse import urlsplit

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.db.schema import verify_schema
from tools import apply_migrations as runner

# Cluster roles (anon, authenticated, service_role) already exist from the
# shared test cluster fixture; each isolated scratch database only needs the
# auth schema stub.
SCRATCH_AUTH_SCHEMA = """
create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  email_confirmed_at timestamptz,
  banned_until timestamptz,
  raw_user_meta_data jsonb
);
create table auth.sessions (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  not_after timestamptz
);
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
"""


def _pg_env(database_url: str, dbname: str) -> dict[str, str]:
    parsed = urlsplit(database_url.replace("postgresql+asyncpg://", "postgresql://", 1))
    env = os.environ.copy()
    env.update({
        "PGHOST": parsed.hostname or "127.0.0.1",
        "PGPORT": str(parsed.port or 5432),
        "PGDATABASE": dbname,
        "PGUSER": parsed.username or "postgres",
        "PGPASSWORD": parsed.password or "postgres",
        "PGSSLMODE": "disable",
    })
    return env


def _create_scratch_db(admin_env: dict[str, str], dbname: str) -> dict[str, str]:
    drop = runner.psql(admin_env, "-c", f"drop database if exists {dbname} with (force);")
    assert drop.returncode == 0, drop.stderr
    create = runner.psql(admin_env, "-c", f"create database {dbname};")
    assert create.returncode == 0, create.stderr
    db_env = dict(admin_env)
    db_env["PGDATABASE"] = dbname
    stub = runner.psql_script(db_env, SCRATCH_AUTH_SCHEMA)
    assert stub.returncode == 0, stub.stderr
    return db_env


def _drop_scratch_db(admin_env: dict[str, str], dbname: str) -> None:
    runner.psql(admin_env, "-c", f"drop database if exists {dbname} with (force);")


def _async_dsn(database_url: str, dbname: str) -> str:
    prefix, _ = database_url.rsplit("/", 1)
    return f"{prefix}/{dbname}"


# ----------------------------------------------------------------- unit tests


def test_target_environment_enforces_exact_project_and_strips_raw_urls():
    staging_url = f"postgresql://postgres.{runner.STAGING_REF}:staging-secret@aws-0-us-east-1.pooler.supabase.com:5432/postgres"
    prod_url = f"postgresql://postgres.{runner.PRODUCTION_REF}:prod-secret@aws-1-ap-northeast-1.pooler.supabase.com:5432/postgres"
    base = {
        "PRODUCTION_PROJECT_REF": runner.PRODUCTION_REF,
        "STAGING_PROJECT_REF": runner.STAGING_REF,
        "SUPABASE_STAGING_DATABASE_URL": staging_url,
        "PRODUCTION_SCHEMA_DIRECT_URL": prod_url,
        "DIRECT_URL": "must-be-stripped",
    }

    s_env = runner.target_environment("staging", base)
    assert s_env["PGUSER"] == f"postgres.{runner.STAGING_REF}"
    assert s_env["PGSSLMODE"] == "require"
    for leaked in ("PRODUCTION_SCHEMA_DIRECT_URL", "STAGING_DIRECT_URL", "SUPABASE_STAGING_DATABASE_URL", "DIRECT_URL"):
        assert leaked not in s_env

    p_env = runner.target_environment("production", base)
    assert p_env["PGUSER"] == f"postgres.{runner.PRODUCTION_REF}"
    assert p_env["PGSSLMODE"] == "require"
    for leaked in ("PRODUCTION_SCHEMA_DIRECT_URL", "STAGING_DIRECT_URL", "SUPABASE_STAGING_DATABASE_URL", "DIRECT_URL"):
        assert leaked not in p_env

    # Cross-environment URLs must be rejected.
    with pytest.raises(ValueError):
        runner.target_environment("staging", {**base, "SUPABASE_STAGING_DATABASE_URL": prod_url})
    with pytest.raises(ValueError):
        runner.target_environment("production", {**base, "PRODUCTION_SCHEMA_DIRECT_URL": staging_url})
    # Transaction pooler port 6543 must be rejected.
    with pytest.raises(ValueError):
        runner.target_environment("production", {**base, "PRODUCTION_SCHEMA_DIRECT_URL": prod_url.replace(":5432/", ":6543/")})
    # Unknown target must be rejected.
    with pytest.raises(ValueError):
        runner.target_environment("preview", base)


def test_redact_stderr_strips_password_and_urls():
    env = {"PGPASSWORD": "super-secret-password-123"}
    raw = (
        "psql: error: connection to postgresql://postgres.ref:super-secret-password-123@host:5432/postgres "
        "failed with password super-secret-password-123"
    )
    cleaned = runner._redact_stderr(raw, env)
    assert "super-secret-password-123" not in cleaned
    assert "postgresql://" not in cleaned
    assert "[REDACTED_URL]" in cleaned
    assert "[REDACTED]" in cleaned


def test_discover_migrations_rejects_bad_names_and_duplicate_numbers(tmp_path):
    with pytest.raises(ValueError, match="No SQL"):
        runner.discover_migrations(tmp_path)

    (tmp_path / "bad-name.sql").write_text("select 1;", encoding="utf-8")
    with pytest.raises(ValueError, match="Invalid migration filename"):
        runner.discover_migrations(tmp_path)
    (tmp_path / "bad-name.sql").unlink()

    (tmp_path / "0001_first.sql").write_text("select 1;", encoding="utf-8")
    (tmp_path / "0001_duplicate.sql").write_text("select 1;", encoding="utf-8")
    with pytest.raises(ValueError, match="Duplicate migration prefix"):
        runner.discover_migrations(tmp_path)


def test_validate_migrations_for_pr_real_repository():
    errors, new_files = runner.validate_migrations_for_pr()
    assert errors == []
    assert new_files == []


def test_validate_migrations_for_pr_detects_contract_drift_and_immutability(tmp_path):
    repo = tmp_path / "repo"
    migs = repo / "backend" / "migrations"
    schema_dir = repo / "backend" / "schema"
    migs.mkdir(parents=True)
    schema_dir.mkdir(parents=True)

    def git(*args: str) -> None:
        res = subprocess.run(["git", *args], cwd=repo, capture_output=True, text=True, check=False)
        assert res.returncode == 0, res.stderr

    git("init", "-b", "main")
    git("config", "user.name", "Test User")
    git("config", "user.email", "test@example.invalid")

    f1 = migs / "0001_init.sql"
    f2 = migs / "0002_second.sql"
    f1.write_text("select 1;\n", encoding="utf-8")
    f2.write_text("select 2;\n", encoding="utf-8")
    contract = schema_dir / "contract.json"

    def write_contract() -> None:
        hashes = {p.name: runner.sha256_file(p) for p in sorted(migs.glob("*.sql"))}
        contract.write_text(json.dumps({"migrations": hashes, "schema": {}}, indent=2), encoding="utf-8")

    write_contract()
    git("add", ".")
    git("commit", "-m", "base")

    # Adding 0003 without updating contract.json fails.
    f3 = migs / "0003_third.sql"
    f3.write_text("select 3;\n", encoding="utf-8")
    errors, _ = runner.validate_migrations_for_pr(migs, contract, base_ref="main", repo_root=repo)
    assert any("contract.json" in err for err in errors)

    # Updating contract.json makes the PR valid and reports 0003_third.sql as new.
    write_contract()
    errors, new_files = runner.validate_migrations_for_pr(migs, contract, base_ref="main", repo_root=repo)
    assert errors == []
    assert new_files == ["0003_third.sql"]

    # Modifying an existing base migration is rejected even if contract.json is updated.
    f1.write_text("select 100;\n", encoding="utf-8")
    write_contract()
    errors, _ = runner.validate_migrations_for_pr(migs, contract, base_ref="main", repo_root=repo)
    assert any("immutable" in err and "0001_init.sql" in err for err in errors)
    f1.write_text("select 1;\n", encoding="utf-8")

    # Deleting a base migration is rejected.
    f2.unlink()
    write_contract()
    errors, _ = runner.validate_migrations_for_pr(migs, contract, base_ref="main", repo_root=repo)
    assert any("deleted" in err and "0002_second.sql" in err for err in errors)


@pytest.mark.parametrize("prerequisites_present", [True, False])
def test_staging_bootstrap_handles_only_repairable_partial_0130(
    monkeypatch, prerequisites_present
):
    files = runner.discover_migrations()
    staging_runner = runner.staging_migration_runner

    def fake_function_presence(_env, signatures):
        if signatures == ("public.edge_api_stats(uuid)",):
            return (True,)
        for filename, probes in staging_runner.INCREMENTAL_PROBES.items():
            if signatures == probes:
                if filename == runner.BASELINE_CUTOFF_FILE:
                    return (True, False)
                return (True,) * len(probes)
        raise AssertionError(f"unexpected probe: {signatures}")

    def fake_query_bool(_env, query):
        if query == runner.STAGING_0130_PREREQUISITES_SQL:
            return prerequisites_present
        if query == runner.BASELINE_0130_SQL:
            return False
        if "profile_avatar_ops" in query or "legacy-complete-card-v6-reference-free" in query or "editorial_low_supply_alerts" in query:
            return False
        return True

    monkeypatch.setattr(staging_runner, "function_presence", fake_function_presence)
    monkeypatch.setattr(runner, "_query_bool", fake_query_bool)

    if not prerequisites_present:
        with pytest.raises(ValueError, match="0130_supabase_email_ambiguous_delivery.sql has a partial"):
            runner._bootstrap_staging_plan({}, files)
        return

    bootstrapped = runner._bootstrap_staging_plan({}, files)
    bootstrapped_names = {path.name for path in bootstrapped}
    assert runner.BASELINE_CUTOFF_FILE not in bootstrapped_names
    assert "0131_opt_in_followed_topics.sql" in bootstrapped_names
    assert "0137_editorial_queue_current_versions.sql" in bootstrapped_names
    assert "0138_account_deletion.sql" not in bootstrapped_names
    assert "0139_repair_owner_reporting_rpcs.sql" not in bootstrapped_names


# ------------------------------------------------------- PostgreSQL 16 tests


async def test_bootstrap_from_0130_applies_0131_to_0139_and_reruns_idempotently(database, tmp_path):
    """Simulates upgrading an existing staging database from 0130 to HEAD."""
    if not shutil.which("psql"):
        pytest.skip("psql is required for migration runner integration tests")

    admin_env = _pg_env(database, "postgres")
    dbname = "test_apply_mig_0130"
    db_env = _create_scratch_db(admin_env, dbname)
    try:
        all_files = runner.discover_migrations(runner.MIGRATIONS_DIR)
        for path in all_files:
            if runner.migration_number(path.name) <= 130:
                res = runner.psql(db_env, "-q", "-f", str(path))
                assert res.returncode == 0, f"{path.name}: {res.stderr}"

        # Dry run must not create app_migrations or apply anything.
        assert runner.run_migrations(db_env, runner.MIGRATIONS_DIR, target_label="staging-test", dry_run=True) == 0
        assert not runner._query_bool(db_env, "select to_regclass('app_migrations.applied_migrations') is not null;")

        # Live run bootstraps 0001-0130 and applies 0131-0139.
        summary = tmp_path / "summary.md"
        assert runner.run_migrations(
            db_env, runner.MIGRATIONS_DIR, target_label="staging-test", summary_path=summary
        ) == 0
        recorded = runner._fetch_recorded_migrations(db_env)
        assert len(recorded) == len(all_files)
        assert "0138_account_deletion.sql" in recorded
        assert "0139_repair_owner_reporting_rpcs.sql" in recorded
        assert "Newly applied in this run: `11`" in summary.read_text(encoding="utf-8")

        # Private tracking table must never be readable by anon or authenticated.
        for role in ("anon", "authenticated"):
            can_select = runner._query_bool(
                db_env,
                f"select has_table_privilege('{role}', 'app_migrations.applied_migrations', 'SELECT');",
            )
            assert not can_select

        # Schema contract verifier must pass cleanly.
        engine = create_async_engine(_async_dsn(database, dbname))
        try:
            async with engine.begin() as conn:
                assert await verify_schema(conn) == []
        finally:
            await engine.dispose()

        # Re-running must be an idempotent 0-pending no-op.
        summary2 = tmp_path / "summary2.md"
        assert runner.run_migrations(
            db_env, runner.MIGRATIONS_DIR, target_label="staging-test", summary_path=summary2
        ) == 0
        assert "Newly applied in this run: `0`" in summary2.read_text(encoding="utf-8")
    finally:
        _drop_scratch_db(admin_env, dbname)


async def test_bootstrap_staging_from_0049_applies_0050_to_0139_and_reruns_idempotently(database, tmp_path):
    """Uses the reviewed 0049 baseline for the existing staging project."""
    if not shutil.which("psql"):
        pytest.skip("psql is required for migration runner integration tests")

    admin_env = _pg_env(database, "postgres")
    dbname = "test_apply_mig_staging_0049"
    db_env = _create_scratch_db(admin_env, dbname)
    try:
        all_files = runner.discover_migrations(runner.MIGRATIONS_DIR)
        for path in all_files:
            if runner.migration_number(path.name) <= 49:
                res = runner.psql(db_env, "-q", "-f", str(path))
                assert res.returncode == 0, f"{path.name}: {res.stderr}"

        # Dry-run must recognize the old staging baseline without creating its ledger.
        summary = tmp_path / "staging-dry-run-summary.md"
        assert runner.run_migrations(
            db_env,
            runner.MIGRATIONS_DIR,
            target="staging",
            target_label="staging-test",
            dry_run=True,
            summary_path=summary,
        ) == 0
        assert not runner._query_bool(
            db_env, "select to_regclass('app_migrations.applied_migrations') is not null;"
        )
        dry_run_text = summary.read_text(encoding="utf-8")
        assert "Bootstrapped existing baseline: `49`" in dry_run_text
        assert "Newly applied in this run: `92`" in dry_run_text

        # The real run applies and records only migrations after the verified baseline.
        applied_summary = tmp_path / "staging-summary.md"
        assert runner.run_migrations(
            db_env,
            runner.MIGRATIONS_DIR,
            target="staging",
            target_label="staging-test",
            summary_path=applied_summary,
        ) == 0
        recorded = runner._fetch_recorded_migrations(db_env)
        assert len(recorded) == len(all_files)
        assert "0138_account_deletion.sql" in recorded
        assert "0139_repair_owner_reporting_rpcs.sql" in recorded
        text_summary = applied_summary.read_text(encoding="utf-8")
        assert "Bootstrapped existing baseline: `49`" in text_summary
        assert "Newly applied in this run: `92`" in text_summary

        engine = create_async_engine(_async_dsn(database, dbname))
        try:
            async with engine.begin() as conn:
                assert await verify_schema(conn) == []
        finally:
            await engine.dispose()

        rerun_summary = tmp_path / "staging-rerun-summary.md"
        assert runner.run_migrations(
            db_env,
            runner.MIGRATIONS_DIR,
            target="staging",
            target_label="staging-test",
            summary_path=rerun_summary,
        ) == 0
        assert "Newly applied in this run: `0`" in rerun_summary.read_text(encoding="utf-8")
    finally:
        _drop_scratch_db(admin_env, dbname)


async def test_bootstrap_from_0137_repairs_owner_reporting_and_enforces_guards(database, tmp_path):
    """Simulates the live 0137 baseline with old owner-reporting RPC bodies."""
    if not shutil.which("psql"):
        pytest.skip("psql is required for migration runner integration tests")

    admin_env = _pg_env(database, "postgres")
    dbname = "test_apply_mig_0137"
    db_env = _create_scratch_db(admin_env, dbname)
    try:
        all_files = runner.discover_migrations(runner.MIGRATIONS_DIR)
        for path in all_files:
            if runner.migration_number(path.name) <= 137:
                res = runner.psql(db_env, "-q", "-f", str(path))
                assert res.returncode == 0, f"{path.name}: {res.stderr}"

        # Recreate the historical function bodies that survived in staging
        # despite the 0128 signatures being present.
        for filename, function_name in (
            ("0100_supabase_editorial_owner_operations_api.sql", "edge_api_editorial_owner_operations"),
            ("0103_supabase_editorial_owner_events_api.sql", "edge_api_editorial_owner_events"),
        ):
            old_sql = (runner.MIGRATIONS_DIR / filename).read_text(encoding="utf-8")
            create_function = f"create function public.{function_name}("
            assert create_function in old_sql
            old_sql = old_sql.replace(create_function, f"create or replace function public.{function_name}(", 1)
            res = runner.psql_script(db_env, old_sql)
            assert res.returncode == 0, f"{filename}: {res.stderr}"

        # Bootstraps 0001-0137, then applies 0138 and repairs 0139.
        summary = tmp_path / "prod-summary.md"
        assert runner.run_migrations(
            db_env, runner.MIGRATIONS_DIR, target_label="prod-test", summary_path=summary
        ) == 0
        text_summary = summary.read_text(encoding="utf-8")
        assert "Bootstrapped existing baseline: `137`" in text_summary
        assert "Newly applied in this run: `4`" in text_summary
        assert "`0138_account_deletion.sql`" in text_summary
        assert "`0139_repair_owner_reporting_rpcs.sql`" in text_summary

        engine = create_async_engine(_async_dsn(database, dbname))
        try:
            async with engine.begin() as conn:
                assert await verify_schema(conn) == []
        finally:
            await engine.dispose()

        # Copy migrations to temp dir and add a future 0999 migration.
        migs_copy = tmp_path / "migrations"
        shutil.copytree(runner.MIGRATIONS_DIR, migs_copy)
        f999 = migs_copy / "0999_future_comment.sql"
        f999.write_text("begin;\ncomment on table public.profiles is 'future-check';\ncommit;\n", encoding="utf-8")
        assert runner.run_migrations(db_env, migs_copy, target_label="prod-test") == 0
        assert "0999_future_comment.sql" in runner._fetch_recorded_migrations(db_env)

        # Backdated migration (0998 < recorded 0999) must be refused.
        f998 = migs_copy / "0998_backdated.sql"
        f998.write_text("select 1;\n", encoding="utf-8")
        assert runner.run_migrations(db_env, migs_copy, target_label="prod-test") == 2
        f998.unlink()

        # Tampering with an already-applied migration must be refused.
        f999.write_text("begin;\ncomment on table public.profiles is 'tampered';\ncommit;\n", encoding="utf-8")
        assert runner.run_migrations(db_env, migs_copy, target_label="prod-test") == 2
    finally:
        _drop_scratch_db(admin_env, dbname)


async def test_fresh_database_applies_all_migrations_and_lock_serializes(database):
    """Fresh DB applies 0001..HEAD; advisory lock blocks overlapping runs."""
    if not shutil.which("psql"):
        pytest.skip("psql is required for migration runner integration tests")

    admin_env = _pg_env(database, "postgres")
    dbname = "test_apply_mig_fresh"
    db_env = _create_scratch_db(admin_env, dbname)
    try:
        # Advisory lock contention test.
        with runner.MigrationLock(db_env, timeout_seconds=5.0):
            with pytest.raises(TimeoutError):
                with runner.MigrationLock(db_env, timeout_seconds=0.4, poll_interval=0.1):
                    pass

        # After release, lock acquisition and full fresh migration succeed.
        assert runner.run_migrations(db_env, runner.MIGRATIONS_DIR, target_label="fresh-test") == 0
        recorded = runner._fetch_recorded_migrations(db_env)
        assert len(recorded) == len(runner.discover_migrations(runner.MIGRATIONS_DIR))

        engine = create_async_engine(_async_dsn(database, dbname))
        try:
            async with engine.begin() as conn:
                assert await verify_schema(conn) == []
                count = await conn.scalar(text("select count(*) from app_migrations.applied_migrations"))
                assert count == len(recorded)
        finally:
            await engine.dispose()
    finally:
        _drop_scratch_db(admin_env, dbname)


def test_build_atomic_migration_script_wraps_bare_and_explicit_transactions():
    digest = "a" * 64
    bare_sql, bare_atomic = runner._build_atomic_migration_script(
        "create table public.t1 (id int);", "0139_t1.sql", digest
    )
    assert bare_atomic is True
    assert bare_sql.startswith("begin;\n")
    assert "insert into app_migrations.applied_migrations" in bare_sql
    assert bare_sql.rstrip().endswith("commit;")

    wrapped_sql, wrapped_atomic = runner._build_atomic_migration_script(
        "-- header\nbegin;\ncreate function public.f() returns int language plpgsql as $$\nbegin\n  return 1;\nend;\n$$;\ncommit;\n",
        "0140_f.sql",
        digest,
    )
    assert wrapped_atomic is True
    assert wrapped_sql.count("begin;") == 1
    assert wrapped_sql.count("commit;") == 1
    assert "insert into app_migrations.applied_migrations" in wrapped_sql
    assert wrapped_sql.index("insert into app_migrations.applied_migrations") < wrapped_sql.rindex("commit;")


async def test_atomic_commit_rollback_and_probe_reconciliation(database, tmp_path):
    """DDL and ledger commit atomically; failed DDL rolls back; unrecorded 0138/0139 reconcile."""
    if not shutil.which("psql"):
        pytest.skip("psql is required for migration runner integration tests")

    admin_env = _pg_env(database, "postgres")
    dbname = "test_apply_mig_atomic"
    db_env = _create_scratch_db(admin_env, dbname)
    try:
        migs = tmp_path / "migs"
        migs.mkdir()
        f1 = migs / "0001_first.sql"
        f1.write_text("begin;\ncreate table public.mig_ok (id int primary key);\ncommit;\n", encoding="utf-8")
        assert runner.run_migrations(db_env, migs, target_label="atomic-test") == 0
        assert "0001_first.sql" in runner._fetch_recorded_migrations(db_env)

        # 0002 fails halfway through after creating a table; both DDL and ledger insert must roll back.
        f2 = migs / "0002_fail_midway.sql"
        f2.write_text(
            "begin;\ncreate table public.mig_should_rollback (id int);\nselect 1 / 0;\ncommit;\n",
            encoding="utf-8",
        )
        assert runner.run_migrations(db_env, migs, target_label="atomic-test") == 1
        assert "0002_fail_midway.sql" not in runner._fetch_recorded_migrations(db_env)
        assert runner._query_bool(
            db_env, "select to_regclass('public.mig_should_rollback') is null;"
        )

        # Replace 0002 with a valid bare migration and confirm DDL + ledger share the same xmin txid.
        f2.write_text("create table public.mig_second (id int);\n", encoding="utf-8")
        assert runner.run_migrations(db_env, migs, target_label="atomic-test") == 0
        assert runner._query_bool(
            db_env,
            "select (select xmin::text from pg_class where oid = to_regclass('public.mig_second')) = "
            "(select xmin::text from app_migrations.applied_migrations where filename = '0002_fail_midway.sql');",
        )
    finally:
        _drop_scratch_db(admin_env, dbname)

    # Probe reconciliation: if 0138/0139 were already applied in DB while
    # app_migrations.applied_migrations only recorded through 0137, runner reconciles both.
    dbname_rec = "test_apply_mig_reconcile"
    rec_env = _create_scratch_db(admin_env, dbname_rec)
    try:
        all_files = runner.discover_migrations(runner.MIGRATIONS_DIR)
        for path in all_files:
            res = runner.psql(rec_env, "-q", "-f", str(path))
            assert res.returncode == 0, res.stderr
        assert runner.psql_script(rec_env, runner.ENSURE_TRACKING_SQL).returncode == 0
        through_0137 = [
            (f.name, runner.sha256_file(f))
            for f in all_files
            if runner.migration_number(f.name) <= 137
        ]
        runner._record_migrations(rec_env, through_0137)
        assert runner.run_migrations(rec_env, runner.MIGRATIONS_DIR, target_label="reconcile-test") == 0
        assert "0138_account_deletion.sql" in runner._fetch_recorded_migrations(rec_env)
        assert "0139_repair_owner_reporting_rpcs.sql" in runner._fetch_recorded_migrations(rec_env)
    finally:
        _drop_scratch_db(admin_env, dbname_rec)
