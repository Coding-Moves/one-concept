"""Automated, idempotent PostgreSQL migration runner for One Concept.

Tracks applied migrations in a private `app_migrations.applied_migrations` table
with SHA-256 integrity checks, session advisory locking, strict Supabase target
guards, and safe one-time bootstrap for existing staging/production databases.

Supply connection URLs exclusively through process environment variables
(`STAGING_DIRECT_URL` / `SUPABASE_STAGING_DATABASE_URL` or
`PRODUCTION_SCHEMA_DIRECT_URL`). Never pass credentials as CLI arguments or log
them.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Mapping

try:
    from . import apply_staging_migrations as staging_migration_runner
    from .apply_staging_migrations import connection_environment, psql
except ImportError:
    _tools_dir = str(Path(__file__).resolve().parent)
    if _tools_dir not in sys.path:
        sys.path.insert(0, _tools_dir)
    import apply_staging_migrations as staging_migration_runner
    from apply_staging_migrations import connection_environment, psql


PRODUCTION_REF = "egdszjoesxlccauahmsx"
STAGING_REF = "zhrulokgngjceqgjkcmw"
BACKEND_DIR = Path(__file__).resolve().parents[1]
MIGRATIONS_DIR = BACKEND_DIR / "migrations"
CONTRACT_PATH = BACKEND_DIR / "schema" / "contract.json"
MIGRATION_NAME_RE = re.compile(r"^([0-9]{4})_[a-z0-9_]+\.sql$")
HEX_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
URL_CRED_RE = re.compile(r"postgres(?:ql)?://[^\s'\"]+", re.IGNORECASE)
NON_TX_SQL_RE = re.compile(
    r"\b(?:create\s+(?:unique\s+)?index\s+concurrently|drop\s+index\s+concurrently|"
    r"vacuum|cluster|alter\s+system|discard\s+all)\b",
    re.IGNORECASE,
)
TOP_TX_TOKEN_RE = re.compile(
    r"\b(?P<kw>begin|commit|end|rollback)(?:\s+(?:transaction|work))?\s*;",
    re.IGNORECASE,
)
LOCK_KEY_SQL = "pg_catalog.hashtextextended('one-concept:apply-migrations', 0)"
BASELINE_CUTOFF_NUM = 130
BASELINE_CUTOFF_FILE = "0130_supabase_email_ambiguous_delivery.sql"

ENSURE_TRACKING_SQL = """begin;
create schema if not exists app_migrations;
revoke all on schema app_migrations from public;
create table if not exists app_migrations.applied_migrations (
  filename text primary key,
  sha256 text not null,
  applied_at timestamptz not null default now()
);
revoke all on table app_migrations.applied_migrations from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on schema app_migrations from anon;
    revoke all on table app_migrations.applied_migrations from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on schema app_migrations from authenticated;
    revoke all on table app_migrations.applied_migrations from authenticated;
  end if;
end $$;
commit;
"""

BASELINE_0130_SQL = """select (
  to_regclass('public.profiles') is not null
  and to_regprocedure('public.edge_api_health()') is not null
  and to_regclass('public.edge_worker_jobs') is not null
  and to_regprocedure('public.edge_worker_claim_email(integer)') is not null
  and position(
    'delivery_unknown' in coalesce(
      pg_get_functiondef(to_regprocedure('public.edge_worker_claim_email(integer)')),
      ''
    )
  ) > 0
);"""

# Migration 0130 can safely replace an older definition of this worker when
# the surrounding verified schema is present. This lets staging repair a
# partial 0130 state without accepting arbitrary schema drift.
STAGING_0130_PREREQUISITES_SQL = """select (
  to_regclass('public.profiles') is not null
  and to_regprocedure('public.edge_api_health()') is not null
  and to_regclass('public.edge_worker_jobs') is not null
  and to_regclass('public.editorial_email_batches') is not null
  and to_regclass('public.editorial_email_attempts') is not null
  and exists (select 1 from pg_roles where rolname = 'anon')
  and exists (select 1 from pg_roles where rolname = 'authenticated')
  and exists (select 1 from pg_roles where rolname = 'service_role')
);"""

# Deterministic read-only catalog probes for historical post-0130 migrations so
# existing staging/production databases bootstrap cleanly on the first automated
# run without re-applying already installed SQL. Every future migration (>0139)
# is tracked automatically in app_migrations.applied_migrations.
BOOTSTRAP_PROBES: dict[str, str] = {
    "0131_opt_in_followed_topics.sql": (
        "position('user_topics' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.handle_new_user()')),"
        " 'user_topics')) = 0"
    ),
    "0132_opt_in_edge_bootstrap.sql": (
        "position('insert into public.user_topics' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.edge_api_daily(uuid,integer,integer,integer,date)')),"
        " 'insert into public.user_topics')) = 0"
        " and position('insert into public.user_topics' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.edge_api_achievements(uuid)')),"
        " 'insert into public.user_topics')) = 0"
        " and position('insert into public.user_topics' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.edge_api_weekly_quiz(uuid)')),"
        " 'insert into public.user_topics')) = 0"
        " and position('insert into public.user_topics' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.edge_api_subtopic_quiz(uuid,uuid)')),"
        " 'insert into public.user_topics')) = 0"
    ),
    "0133_editorial_reviewer_limit.sql": (
        "position('team_full' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.edge_api_editorial_invite_finish(uuid,uuid,text,text,uuid,text[])')),"
        " '')) > 0"
        " and position('team_full' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.edge_api_editorial_reviewer_access(uuid,uuid,text,uuid,integer,text,text[])')),"
        " '')) > 0"
    ),
    "0134_editorial_reviewer_removal.sql": (
        "to_regprocedure('public.edge_api_editorial_reviewer_remove(uuid,uuid,text,uuid,integer)') is not null"
    ),
    "0135_optional_authenticator_email_copy.sql": (
        "position('If you enabled an authenticator requirement' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.edge_worker_prepare_email(boolean,text[],text,integer)')),"
        " '')) > 0"
    ),
    "0136_editorial_reinvite_unconfirmed.sql": (
        "position('v_confirmed_at' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.edge_api_editorial_invite_prepare(uuid,uuid,text,text)')),"
        " '')) > 0"
    ),
    "0137_editorial_queue_current_versions.sql": (
        "position('r.base_version=c.content_version' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.edge_api_editorial_queue(uuid,uuid,text,text,text,uuid,uuid,uuid,text,text,uuid,integer)')),"
        " '')) > 0"
    ),
    "0138_account_deletion.sql": (
        "to_regclass('public.profile_avatar_ops') is not null"
        " and to_regprocedure('public.edge_api_account_deletion_confirm(uuid,uuid)') is not null"
    ),
    "0139_repair_owner_reporting_rpcs.sql": (
        "to_regclass('public.profile_avatar_ops') is not null"
        " and to_regclass('public.edge_worker_runs_observed_at') is not null"
        " and position('public.edge_worker_runs' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.edge_api_editorial_owner_operations(uuid,uuid,text,text,boolean,boolean,boolean,boolean,boolean,boolean,integer)')),"
        " '')) > 0"
        " and position('public.edge_worker_runs' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.edge_api_editorial_owner_events(uuid,uuid,text,date,date,text,text,text,uuid,timestamp with time zone,text,integer)')),"
        " '')) > 0"
    ),
    "0140_reference_free_editorial_content.sql": (
        "position('legacy-complete-card-v6-reference-free' in coalesce("
        "pg_get_functiondef(to_regprocedure('public.edge_api_editorial_create_legacy_batch(uuid,uuid,text,uuid,uuid,text,text,integer,text,boolean,text)')),"
        " '')) > 0"
    ),
    "0141_editorial_email_alerts.sql": (
        "to_regclass('public.editorial_low_supply_alerts') is not null"
        " and to_regprocedure('public.edge_worker_prepare_low_supply_email(boolean,text[],text,integer)') is not null"
    ),
}


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    return sha256_bytes(path.read_bytes())


def migration_number(filename: str) -> int:
    match = MIGRATION_NAME_RE.fullmatch(filename)
    if not match:
        raise ValueError(f"Invalid migration filename: {filename}")
    return int(match.group(1))


def discover_migrations(migrations_dir: Path = MIGRATIONS_DIR) -> list[Path]:
    """Return strictly ordered migration files, rejecting naming/order defects."""
    files = sorted(migrations_dir.glob("*.sql"))
    if not files:
        raise ValueError("No SQL migration files found")
    seen_numbers: set[int] = set()
    previous_number = 0
    for path in files:
        num = migration_number(path.name)
        if num in seen_numbers:
            raise ValueError(f"Duplicate migration prefix: {path.name}")
        if num <= previous_number:
            raise ValueError(f"Out-of-order migration prefix: {path.name}")
        seen_numbers.add(num)
        previous_number = num
    return files


def validate_migrations_for_pr(
    migrations_dir: Path = MIGRATIONS_DIR,
    contract_path: Path = CONTRACT_PATH,
    base_ref: str | None = None,
    repo_root: Path | None = None,
) -> tuple[list[str], list[str]]:
    """Validate ordering, schema contract sync, and base-branch immutability.

    Returns `(errors, new_migrations)` without needing database credentials.
    """
    errors: list[str] = []
    new_migrations: list[str] = []
    try:
        files = discover_migrations(migrations_dir)
    except ValueError as exc:
        return [str(exc)], []

    current_hashes = {path.name: sha256_file(path) for path in files}

    if not contract_path.exists():
        errors.append(f"Schema contract file is missing: {contract_path.name}")
    else:
        try:
            contract = json.loads(contract_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            errors.append(f"Could not read schema contract: {exc}")
        else:
            contract_migrations = contract.get("migrations")
            if contract_migrations != current_hashes:
                missing_in_contract = sorted(set(current_hashes) - set(contract_migrations or {}))
                extra_in_contract = sorted(set(contract_migrations or {}) - set(current_hashes))
                changed = sorted(
                    name for name in set(current_hashes) & set(contract_migrations or {})
                    if current_hashes[name] != contract_migrations[name]
                )
                details = []
                if missing_in_contract:
                    details.append("missing from contract: " + ", ".join(missing_in_contract))
                if extra_in_contract:
                    details.append("extra in contract: " + ", ".join(extra_in_contract))
                if changed:
                    details.append("hash mismatch: " + ", ".join(changed))
                errors.append(
                    "backend/schema/contract.json does not match backend/migrations/*.sql ("
                    + "; ".join(details)
                    + "). Rebuild contract.json with UPDATE_SCHEMA_CONTRACT=1."
                )

    if base_ref:
        root = repo_root or BACKEND_DIR.parent
        rel_dir = migrations_dir.resolve().relative_to(root.resolve()).as_posix()
        ls = subprocess.run(
            ["git", "ls-tree", "-r", "--name-only", base_ref, "--", rel_dir],
            cwd=root, text=True, capture_output=True, check=False,
        )
        if ls.returncode != 0:
            errors.append(f"Could not inspect base ref '{base_ref}' for migration immutability")
        else:
            base_sql = sorted(
                Path(line).name for line in ls.stdout.splitlines()
                if line.endswith(".sql")
            )
            base_set = set(base_sql)
            max_base_num = max((migration_number(name) for name in base_sql), default=0)

            for name in base_sql:
                if name not in current_hashes:
                    errors.append(f"Applied/base migration was deleted: {name}")
                    continue
                show = subprocess.run(
                    ["git", "show", f"{base_ref}:{rel_dir}/{name}"],
                    cwd=root, capture_output=True, check=False,
                )
                if show.returncode != 0:
                    errors.append(f"Could not read base migration '{name}' from {base_ref}")
                    continue
                if sha256_bytes(show.stdout) != current_hashes[name]:
                    errors.append(f"Existing migration was modified (migrations are immutable): {name}")

            for path in files:
                if path.name not in base_set:
                    if migration_number(path.name) <= max_base_num:
                        errors.append(
                            f"New migration '{path.name}' uses a prefix <= existing base migration ({max_base_num:04d})"
                        )
                    new_migrations.append(path.name)

    return errors, new_migrations


def target_environment(target: str, environ: Mapping[str, str] | None = None) -> dict[str, str]:
    """Validate target project identity and build sanitized libpq env vars."""
    source = os.environ if environ is None else environ
    prod_ref = source.get("PRODUCTION_PROJECT_REF", "")
    staging_ref = source.get("STAGING_PROJECT_REF", "")
    if prod_ref != PRODUCTION_REF or staging_ref != STAGING_REF:
        raise ValueError("Production and staging project references must match reviewed targets")

    if target == "staging":
        url = source.get("STAGING_DIRECT_URL") or source.get("SUPABASE_STAGING_DATABASE_URL", "")
        env = connection_environment(STAGING_REF, PRODUCTION_REF, url)
    elif target == "production":
        url = source.get("PRODUCTION_SCHEMA_DIRECT_URL", "")
        env = connection_environment(PRODUCTION_REF, STAGING_REF, url)
    else:
        raise ValueError("Target must be 'staging' or 'production'")

    for secret_key in (
        "PRODUCTION_SCHEMA_DIRECT_URL",
        "STAGING_DIRECT_URL",
        "SUPABASE_STAGING_DATABASE_URL",
        "DIRECT_URL",
    ):
        env.pop(secret_key, None)
    return env


def _redact_stderr(text: str, env: Mapping[str, str], limit: int = 600) -> str:
    """Strip any password or PostgreSQL URL before surfacing psql stderr."""
    cleaned = URL_CRED_RE.sub("[REDACTED_URL]", text.strip())
    password = env.get("PGPASSWORD", "")
    if password:
        cleaned = cleaned.replace(password, "[REDACTED]")
    return cleaned[-limit:]


def psql_script(
    env: dict[str, str],
    sql: str,
    *,
    variables: Mapping[str, str] | None = None,
    tuples_only: bool = False,
) -> subprocess.CompletedProcess[str]:
    """Execute SQL via psql stdin so `-v` variable quoting (`:'name'`) works safely."""
    args = ["psql", "-X", "-v", "ON_ERROR_STOP=1"]
    if tuples_only:
        args.extend(["-qAt"])
    else:
        args.append("-q")
    for key, value in (variables or {}).items():
        args.extend(["-v", f"{key}={value}"])
    return subprocess.run(
        args, input=sql, env=env, text=True, capture_output=True, check=False,
    )


class MigrationLock:
    """Hold a PostgreSQL session advisory lock for the full migration run."""

    def __init__(self, env: dict[str, str], timeout_seconds: float = 120.0, poll_interval: float = 1.0):
        self.env = env
        self.timeout_seconds = timeout_seconds
        self.poll_interval = poll_interval
        self.proc: subprocess.Popen[str] | None = None

    def __enter__(self) -> "MigrationLock":
        lock_env = dict(self.env)
        lock_env.setdefault("PGCONNECT_TIMEOUT", "15")
        self.proc = subprocess.Popen(
            ["psql", "-X", "-qAt", "-v", "ON_ERROR_STOP=1"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=lock_env,
            text=True,
            bufsize=1,
        )
        assert self.proc.stdin is not None and self.proc.stdout is not None
        deadline = time.monotonic() + self.timeout_seconds
        waited = False
        while True:
            try:
                self.proc.stdin.write(f"SELECT pg_try_advisory_lock({LOCK_KEY_SQL});\n")
                self.proc.stdin.flush()
            except BrokenPipeError as exc:
                self._cleanup()
                raise RuntimeError("Database connection closed while acquiring migration lock") from exc

            line = self.proc.stdout.readline()
            if not line:
                stderr = ""
                if self.proc.stderr is not None:
                    stderr = _redact_stderr(self.proc.stderr.read(), self.env, limit=500)
                self._cleanup()
                detail = f": {stderr}" if stderr else ""
                raise RuntimeError(f"Could not acquire migration lock{detail}")

            value = line.strip()
            if value == "t":
                return self
            if value != "f":
                self._cleanup()
                raise RuntimeError("Unexpected response while acquiring migration lock")
            if time.monotonic() >= deadline:
                self._cleanup()
                raise TimeoutError("Timed out waiting for concurrent migration run to finish")
            if not waited:
                print("Another migration run is active; waiting for database advisory lock...", flush=True)
                waited = True
            time.sleep(self.poll_interval)

    def _cleanup(self) -> None:
        if self.proc is None:
            return
        proc = self.proc
        self.proc = None
        try:
            if proc.stdin and not proc.stdin.closed:
                try:
                    proc.stdin.write("\\q\n")
                    proc.stdin.flush()
                except OSError:
                    pass
                proc.stdin.close()
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
            proc.wait(timeout=5)
        finally:
            if proc.stdout and not proc.stdout.closed:
                proc.stdout.close()
            if proc.stderr and not proc.stderr.closed:
                proc.stderr.close()

    def __exit__(self, exc_type, exc, tb) -> None:
        self._cleanup()


def _query_bool(env: dict[str, str], sql: str) -> bool:
    result = psql_script(env, sql, tuples_only=True)
    if result.returncode != 0:
        raise RuntimeError(f"Database query failed: {_redact_stderr(result.stderr, env, limit=500)}")
    val = result.stdout.strip()
    if val not in ("t", "f"):
        raise RuntimeError("Unexpected boolean query result from database")
    return val == "t"


def _fetch_recorded_migrations(env: dict[str, str]) -> dict[str, str]:
    exists = _query_bool(env, "select to_regclass('app_migrations.applied_migrations') is not null;")
    if not exists:
        return {}
    result = psql_script(
        env,
        "select filename || '|' || sha256 from app_migrations.applied_migrations order by filename;",
        tuples_only=True,
    )
    if result.returncode != 0:
        raise RuntimeError(
            f"Could not read applied_migrations ledger: {_redact_stderr(result.stderr, env, limit=500)}"
        )
    recorded: dict[str, str] = {}
    for line in result.stdout.splitlines():
        if not line.strip():
            continue
        name, digest = line.split("|", 1)
        recorded[name] = digest
    return recorded


def _top_level_sql_spans(sql: str) -> list[tuple[int, int]]:
    """Return `(start, end)` spans of top-level SQL outside comments/quotes/dollar-quotes."""
    spans: list[tuple[int, int]] = []
    i = 0
    n = len(sql)
    span_start = 0
    while i < n:
        ch = sql[i]
        if ch == "-" and i + 1 < n and sql[i + 1] == "-":
            if i > span_start:
                spans.append((span_start, i))
            nl = sql.find("\n", i)
            i = n if nl == -1 else nl + 1
            span_start = i
        elif ch == "/" and i + 1 < n and sql[i + 1] == "*":
            if i > span_start:
                spans.append((span_start, i))
            depth = 1
            i += 2
            while i < n and depth > 0:
                if sql[i : i + 2] == "/*":
                    depth += 1
                    i += 2
                elif sql[i : i + 2] == "*/":
                    depth -= 1
                    i += 2
                else:
                    i += 1
            span_start = i
        elif ch == "'":
            if i > span_start:
                spans.append((span_start, i))
            i += 1
            while i < n:
                if sql[i] == "'":
                    if i + 1 < n and sql[i + 1] == "'":
                        i += 2
                    else:
                        i += 1
                        break
                else:
                    i += 1
            span_start = i
        elif ch == "$":
            m = re.match(r"\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$", sql[i:])
            if m:
                if i > span_start:
                    spans.append((span_start, i))
                tag = m.group(0)
                end = sql.find(tag, i + len(tag))
                if end == -1:
                    span_start = n
                    break
                i = end + len(tag)
                span_start = i
            else:
                i += 1
        else:
            i += 1
    if span_start < n:
        spans.append((span_start, n))
    return spans


def _build_atomic_migration_script(sql_text: str, filename: str, digest: str) -> tuple[str, bool]:
    """Combine a migration SQL file and its ledger insert into one transaction when possible.

    Returns `(script_sql, is_single_transaction)`.
    """
    if not MIGRATION_NAME_RE.fullmatch(filename) or not HEX_SHA256_RE.fullmatch(digest):
        raise ValueError(f"Invalid migration metadata for ledger insert: {filename}")

    insert_stmt = (
        "insert into app_migrations.applied_migrations (filename, sha256) "
        f"values ('{filename}', '{digest}') on conflict (filename) do nothing;"
    )

    spans = _top_level_sql_spans(sql_text)
    top_text = " ".join(sql_text[s:e] for s, e in spans)
    if NON_TX_SQL_RE.search(top_text):
        return f"{sql_text.rstrip()}\n{insert_stmt}\n", False

    tx_tokens: list[tuple[int, int, str]] = []
    for s, e in spans:
        segment = sql_text[s:e]
        for match in TOP_TX_TOKEN_RE.finditer(segment):
            tx_tokens.append((s + match.start(), s + match.end(), match.group("kw").lower()))

    if not tx_tokens:
        return f"begin;\n{sql_text.rstrip()}\n{insert_stmt}\ncommit;\n", True

    if (
        len(tx_tokens) == 2
        and tx_tokens[0][2] == "begin"
        and tx_tokens[1][2] in ("commit", "end")
    ):
        before_first = "".join(
            sql_text[max(s, 0) : min(e, tx_tokens[0][0])]
            for s, e in spans
            if s < tx_tokens[0][0]
        )
        after_last = "".join(
            sql_text[max(s, tx_tokens[1][1]) : e]
            for s, e in spans
            if e > tx_tokens[1][1]
        )
        if not before_first.strip() and not after_last.strip():
            commit_start, commit_end, _ = tx_tokens[1]
            combined = (
                sql_text[:commit_start].rstrip()
                + f"\n{insert_stmt}\n"
                + sql_text[commit_start:commit_end]
                + sql_text[commit_end:]
            )
            if not combined.endswith("\n"):
                combined += "\n"
            return combined, True

    return f"{sql_text.rstrip()}\n{insert_stmt}\n", False
def _record_migrations(env: dict[str, str], entries: list[tuple[str, str]]) -> None:
    if not entries:
        return
    sql_lines = ["begin;"]
    variables: dict[str, str] = {}
    for idx, (filename, digest) in enumerate(entries):
        variables[f"f_{idx}"] = filename
        variables[f"h_{idx}"] = digest
        sql_lines.append(
            f"insert into app_migrations.applied_migrations (filename, sha256) "
            f"values (:'f_{idx}', :'h_{idx}') on conflict (filename) do nothing;"
        )
    sql_lines.append("commit;")
    result = psql_script(env, "\n".join(sql_lines) + "\n", variables=variables)
    if result.returncode != 0:
        raise RuntimeError(
            f"Could not record applied migrations: {_redact_stderr(result.stderr, env, limit=500)}"
        )


def _is_fresh_database(env: dict[str, str]) -> bool:
    return _query_bool(
        env,
        """select not exists (
          select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f', 'c')
        );""",
    )


def _staging_migration_probe(env: dict[str, str], filename: str) -> tuple[bool, ...] | None:
    """Read reviewed staging probes across the legacy and current baselines."""
    number = migration_number(filename)
    if number <= BASELINE_CUTOFF_NUM:
        probes = staging_migration_runner.INCREMENTAL_PROBES.get(filename)
        if probes is None:
            return None
        present = staging_migration_runner.function_presence(env, probes)
        if present is None:
            return None
        if filename == BASELINE_CUTOFF_FILE:
            return (*present, _query_bool(env, BASELINE_0130_SQL))
        return present

    probe_sql = BOOTSTRAP_PROBES.get(filename)
    if probe_sql is None:
        return None
    return (_query_bool(env, f"select ({probe_sql});"),)


def _bootstrap_staging_plan(env: dict[str, str], files: list[Path]) -> list[Path]:
    """Bootstrap staging from its documented 0049 baseline and reviewed probes."""
    has_profiles = _query_bool(env, "select to_regclass('public.profiles') is not null;")
    if not has_profiles:
        if _is_fresh_database(env):
            return []
        raise ValueError(
            "Database has existing public objects without public.profiles; inspect before migrating"
        )

    baseline = staging_migration_runner.function_presence(
        env, ("public.edge_api_stats(uuid)",)
    )
    if baseline is None:
        raise ValueError("Could not inspect the verified 0049 staging baseline")
    if baseline != (True,):
        raise ValueError(
            "Existing staging database does not match the verified 0049 baseline; inspect before automating migrations"
        )

    baseline_name = staging_migration_runner.INCREMENTAL_BASELINE
    names = {path.name for path in files}
    if baseline_name not in names:
        raise ValueError(f"Expected staging baseline migration file {baseline_name} is missing")

    legacy_files = [
        path for path in files
        if migration_number(baseline_name) < migration_number(path.name) <= BASELINE_CUTOFF_NUM
    ]
    if {path.name for path in legacy_files} != set(staging_migration_runner.INCREMENTAL_PROBES):
        raise ValueError("Every staging migration from 0050 through 0130 must have a reviewed probe")

    later_files = [path for path in files if migration_number(path.name) > BASELINE_CUTOFF_NUM]
    if {path.name for path in later_files} != set(BOOTSTRAP_PROBES):
        raise ValueError("Every staging migration after the verified 0130 baseline must have a reviewed probe")

    bootstrapped = [
        path for path in files
        if migration_number(path.name) <= migration_number(baseline_name)
    ]
    saw_missing = False
    for path in [*legacy_files, *later_files]:
        present = _staging_migration_probe(env, path.name)
        if present is None:
            raise ValueError(f"Could not inspect staging schema for {path.name}")
        if any(present) and not all(present):
            if path.name == BASELINE_CUTOFF_FILE and _query_bool(
                env, STAGING_0130_PREREQUISITES_SQL
            ):
                # Keep 0130 pending so its atomic CREATE OR REPLACE repairs the
                # stale worker. Do not mark a schema gap: later reviewed probes
                # may already be installed and remain safe to bootstrap.
                continue
            raise ValueError(f"Staging migration {path.name} has a partial schema baseline; inspect before migrating")
        if all(present):
            if saw_missing:
                raise ValueError(
                    f"Non-contiguous staging schema state detected: {path.name} is present after an earlier missing migration"
                )
            bootstrapped.append(path)
        else:
            saw_missing = True
    return bootstrapped


def _bootstrap_plan(
    env: dict[str, str], files: list[Path], *, target: str | None = None
) -> list[Path]:
    """Determine which migrations are already installed on an untracked database."""
    if target == "staging":
        return _bootstrap_staging_plan(env, files)

    has_profiles = _query_bool(env, "select to_regclass('public.profiles') is not null;")
    if not has_profiles:
        if _is_fresh_database(env):
            return []
        raise ValueError(
            "Database has existing public objects without public.profiles; inspect before migrating"
        )

    if not _query_bool(env, BASELINE_0130_SQL):
        raise ValueError(
            "Existing database does not match the verified 0130 baseline; inspect before automating migrations"
        )

    file_by_name = {f.name: f for f in files}
    if BASELINE_CUTOFF_FILE not in file_by_name:
        raise ValueError(f"Expected baseline migration file {BASELINE_CUTOFF_FILE} is missing")

    bootstrapped = [f for f in files if migration_number(f.name) <= BASELINE_CUTOFF_NUM]

    # Probe historical post-0130 migrations in strict contiguous order.
    probe_files = [f for f in files if f.name in BOOTSTRAP_PROBES]
    saw_missing = False
    for path in probe_files:
        present = _query_bool(env, f"select ({BOOTSTRAP_PROBES[path.name]});")
        if present:
            if saw_missing:
                raise ValueError(
                    f"Non-contiguous schema state detected: {path.name} appears present after an earlier missing migration"
                )
            bootstrapped.append(path)
        else:
            saw_missing = True

    return bootstrapped


def _write_summary(
    summary_path: Path | None,
    *,
    target_label: str,
    dry_run: bool,
    bootstrapped: list[str],
    already_applied_count: int,
    applied_now: list[str],
    total: int,
) -> None:
    if summary_path is None:
        return
    mode = " (dry run)" if dry_run else ""
    lines = [
        f"## Supabase migrations — `{target_label}`{mode}",
        "",
        f"- Total repository migrations: `{total}`",
        f"- Already recorded before run: `{already_applied_count}`",
        f"- Bootstrapped existing baseline: `{len(bootstrapped)}`",
        f"- Newly applied in this run: `{len(applied_now)}`",
    ]
    if applied_now:
        lines.append("")
        lines.append("Applied migrations:")
        for name in applied_now:
            lines.append(f"- `{name}`")
    lines.append("")
    with summary_path.open("a", encoding="utf-8") as fh:
        fh.write("\n".join(lines))


def run_migrations(
    env: dict[str, str],
    migrations_dir: Path = MIGRATIONS_DIR,
    *,
    target: str | None = None,
    target_label: str = "database",
    dry_run: bool = False,
    reload_cache: bool = True,
    lock_timeout_seconds: float = 120.0,
    summary_path: Path | None = None,
) -> int:
    """Apply all pending migrations safely and record them in app_migrations."""
    if not shutil.which("psql"):
        print("Migration runner error: psql is required", file=sys.stderr)
        return 2

    try:
        files = discover_migrations(migrations_dir)
    except ValueError as exc:
        print(f"Migration validation error: {exc}", file=sys.stderr)
        return 2

    file_hashes = {path.name: sha256_file(path) for path in files}

    try:
        with MigrationLock(env, timeout_seconds=lock_timeout_seconds):
            if not dry_run:
                init_res = psql_script(env, ENSURE_TRACKING_SQL)
                if init_res.returncode != 0:
                    print(
                        "Could not initialize app_migrations tracking table: "
                        f"{_redact_stderr(init_res.stderr, env, limit=600)}",
                        file=sys.stderr,
                    )
                    return 1

            recorded = _fetch_recorded_migrations(env)
            already_applied_count = len(recorded)
            bootstrapped_names: list[str] = []

            if recorded:
                for name, recorded_hash in sorted(recorded.items()):
                    if name not in file_hashes:
                        print(
                            f"Refusing to migrate: previously applied migration '{name}' is missing from repository",
                            file=sys.stderr,
                        )
                        return 2
                    if file_hashes[name] != recorded_hash:
                        print(
                            f"Refusing to migrate: previously applied migration '{name}' was modified",
                            file=sys.stderr,
                        )
                        return 2
                max_recorded = max(migration_number(name) for name in recorded)
                pending = [f for f in files if f.name not in recorded]
                for path in pending:
                    if migration_number(path.name) <= max_recorded:
                        print(
                            f"Refusing to migrate: unapplied migration '{path.name}' is older than recorded migration {max_recorded:04d}",
                            file=sys.stderr,
                        )
                        return 2
            else:
                bootstrapped_files = _bootstrap_plan(env, files, target=target)
                bootstrapped_names = [f.name for f in bootstrapped_files]
                bootstrapped_set = set(bootstrapped_names)
                if bootstrapped_files:
                    if dry_run:
                        print(
                            f"[dry-run] Would bootstrap {len(bootstrapped_files)} already-present migrations "
                            f"through {bootstrapped_files[-1].name}",
                            flush=True,
                        )
                    else:
                        _record_migrations(
                            env, [(f.name, file_hashes[f.name]) for f in bootstrapped_files]
                        )
                        print(
                            f"Bootstrapped {len(bootstrapped_files)} existing migrations "
                            f"through {bootstrapped_files[-1].name}",
                            flush=True,
                        )
                pending = [f for f in files if f.name not in bootstrapped_set]

            if not pending:
                print(f"All {len(files)} migrations are already applied to {target_label} (0 pending).", flush=True)
                _write_summary(
                    summary_path,
                    target_label=target_label,
                    dry_run=dry_run,
                    bootstrapped=bootstrapped_names,
                    already_applied_count=already_applied_count,
                    applied_now=[],
                    total=len(files),
                )
                return 0

            if dry_run:
                print(
                    f"[dry-run] {len(pending)} pending migration(s) for {target_label}: "
                    + ", ".join(p.name for p in pending),
                    flush=True,
                )
                _write_summary(
                    summary_path,
                    target_label=target_label,
                    dry_run=True,
                    bootstrapped=bootstrapped_names,
                    already_applied_count=already_applied_count,
                    applied_now=[p.name for p in pending],
                    total=len(files),
                )
                return 0

            applied_now: list[str] = []
            for path in pending:
                digest = file_hashes[path.name]
                if path.name in BOOTSTRAP_PROBES and _query_bool(
                    env, f"select ({BOOTSTRAP_PROBES[path.name]});"
                ):
                    _record_migrations(env, [(path.name, digest)])
                    applied_now.append(path.name)
                    print(f"Reconciled already-present migration {path.name}", flush=True)
                    continue

                print(f"Applying {path.name} to {target_label}...", flush=True)
                script_sql, _ = _build_atomic_migration_script(
                    path.read_text(encoding="utf-8"), path.name, digest
                )
                res = psql_script(env, script_sql)
                if res.returncode != 0:
                    print(
                        f"Migration stopped at {path.name}; inspect {target_label} before retrying.",
                        file=sys.stderr,
                    )
                    redacted = _redact_stderr(res.stderr, env, limit=1200)
                    if redacted:
                        print(redacted, file=sys.stderr)
                    return 1

                if target == "staging" and (
                    path.name in staging_migration_runner.INCREMENTAL_PROBES
                    or path.name in BOOTSTRAP_PROBES
                ):
                    staging_probe = _staging_migration_probe(env, path.name)
                    if staging_probe is None or not all(staging_probe):
                        print(
                            f"Post-apply staging verification probe failed for {path.name}",
                            file=sys.stderr,
                        )
                        return 1
                elif path.name in BOOTSTRAP_PROBES:
                    if not _query_bool(env, f"select ({BOOTSTRAP_PROBES[path.name]});"):
                        print(
                            f"Post-apply verification probe failed for {path.name}",
                            file=sys.stderr,
                        )
                        return 1

                applied_now.append(path.name)
                print(f"Applied and recorded {path.name}", flush=True)

            if reload_cache:
                reload_res = psql(env, "-q", "-c", "NOTIFY pgrst, 'reload schema'")
                if reload_res.returncode != 0:
                    print("Migrations applied, but PostgREST schema reload failed", file=sys.stderr)
                    return 1
                print(f"Requested {target_label} PostgREST schema reload", flush=True)

            _write_summary(
                summary_path,
                target_label=target_label,
                dry_run=False,
                bootstrapped=bootstrapped_names,
                already_applied_count=already_applied_count,
                applied_now=applied_now,
                total=len(files),
            )
            print(
                f"Completed {len(applied_now)} migration(s) on {target_label} "
                f"(latest: {files[-1].name}).",
                flush=True,
            )
            return 0
    except (ValueError, RuntimeError, TimeoutError) as exc:
        print(f"Migration runner stopped: {exc}", file=sys.stderr)
        return 2 if isinstance(exc, ValueError) else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument(
        "--validate-pr",
        action="store_true",
        help="validate migration naming, contract.json sync, and base-branch immutability without DB credentials",
    )
    mode.add_argument(
        "--target",
        choices=("staging", "production"),
        help="apply pending migrations to the validated staging or production Supabase database",
    )
    parser.add_argument(
        "--base-ref",
        default=None,
        help="git ref (e.g. origin/main) to check immutability against when using --validate-pr",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="inspect migration state without modifying the target database",
    )
    parser.add_argument(
        "--step-summary",
        action="store_true",
        help="append a Markdown summary to GITHUB_STEP_SUMMARY when set",
    )
    args = parser.parse_args(argv)

    summary_env = os.environ.get("GITHUB_STEP_SUMMARY") if args.step_summary else None
    summary_path = Path(summary_env) if summary_env else None

    if args.validate_pr:
        errors, new_migrations = validate_migrations_for_pr(base_ref=args.base_ref)
        if errors:
            for err in errors:
                print(f"::error::{err}", file=sys.stderr)
            return 1
        files = discover_migrations()
        print(
            f"Validated {len(files)} ordered migrations against backend/schema/contract.json"
            + (f" ({len(new_migrations)} new vs {args.base_ref})." if args.base_ref else ".")
        )
        if summary_path is not None:
            lines = [
                "## Database migrations check",
                "",
                f"- Total ordered migrations: `{len(files)}` (matches `backend/schema/contract.json`)",
                "- Immutability check: passed",
            ]
            if new_migrations:
                lines.append("")
                lines.append("New migrations that will be **automatically applied** on merge:")
                for name in new_migrations:
                    lines.append(f"- `{name}`")
            else:
                lines.append("- New migrations in this PR: none")
            lines.append("")
            with summary_path.open("a", encoding="utf-8") as fh:
                fh.write("\n".join(lines))
        return 0

    try:
        env = target_environment(args.target)
    except ValueError as exc:
        print(f"Target guard: {exc}", file=sys.stderr)
        return 2

    return run_migrations(
        env,
        MIGRATIONS_DIR,
        target=args.target,
        target_label=args.target,
        dry_run=args.dry_run,
        reload_cache=True,
        summary_path=summary_path,
    )


if __name__ == "__main__":
    raise SystemExit(main())
