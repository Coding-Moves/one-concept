# Verify the deployed database schema

Issue [#165](https://github.com/Coding-Moves/one-concept/issues/165): a filename
in `backend/migrations/applied.txt` is an operator record, not proof that SQL ran.
The schema verifier compares actual PostgreSQL catalog metadata with the reviewed
`backend/schema/contract.json`. It ignores the ledger when deciding readiness.

## What is checked

The contract covers migration hashes and the application's tables, columns,
constraints, indexes, RLS flags/policies, application functions and triggers,
including the signup trigger on `auth.users`. Missing or changed required objects
fail; unexpected policies on the listed application tables also fail. Additional
unrelated tables/indexes are allowed. New application tables/functions must be
added to the snapshot scope and reviewed when updating the contract.

This proves the covered schema shape, not historical execution of every SQL file.
It does not verify seed contents, data backfills, grants, credentials, worker
execution or mobile behavior. It never applies migrations or copies production
metadata into the expected contract. `/health` remains a connectivity check.

## Run the check

With `DIRECT_URL` already set privately in the environment:

```sh
cd backend
python -m app.workers.schema_check
```

Use a PostgreSQL direct/session connection (normally Supabase session pooler port
5432), not transaction pooler port 6543. `DIRECT_URL` must target the same Supabase
project/database as that service's application `DATABASE_URL`. The command needs
no Gemini or Supabase API keys and does not load `.env`; it reads catalog metadata
in a repeatable-read, read-only transaction with a 10-second statement timeout
and a 45-second overall query/connection budget. Connection failures print only
an exception type, never the DSN/password. Prefer a dedicated account restricted
to the metadata needed by the check; no application table writes are needed.

Success prints `{"schema_ready": true, "errors": []}` and exits 0. Missing schema,
invalid/missing connection configuration, permission errors or connection failure
exit nonzero. A failure must be investigated, not bypassed by editing the ledger
or copying the failing target's schema into the contract.

## Production Edge deployment gate

The protected `supabase-production-deploy.yml` workflow verifies the current
`main` commit and the actual target schema before publishing the API and worker
Edge Functions. Its `production-schema` environment holds the private direct
database URL and project-scoped access token. A failed schema check stops the
deployment. This read-only check does not run generation, send reminders, or
change records. Use a disposable test database to test failure cases.

## Protected GitHub checks and mobile releases

Create a GitHub environment named **`production-schema`**, restrict its deployment
branches to **`main`**, and configure its review protections. Add the environment
secret **`PRODUCTION_SCHEMA_DIRECT_URL`**, targeting the same production database.
Keep it out of repository-level secrets and ordinary PR jobs. Configure this
before the first production release containing the new workflow; without a valid
secret the schema check fails and Release cannot publish OTA or a GitHub release.

- Ordinary PR quality CI runs the contract and drift regressions on disposable
  PostgreSQL 16. It never receives the production connection.
- `migrations.yml` runs a secret-free PR check (`Migrations applied check`)
  validating strict migration ordering, `backend/schema/contract.json` SHA-256
  parity, and immutability against the base branch. On trusted pushes/manual
  runs of `develop`, a direct `supabase-staging` job bootstraps the documented
  `0049` baseline, probes later migrations, repairs a stale `0130` worker only
  when its reviewed prerequisite schema is present, applies pending migrations
  via `backend/tools/apply_migrations.py`, and runs `app.workers.schema_check`.
  Migration `0139` repairs the owner-reporting RPC bodies when their signatures
  exist but their definitions are stale. On trusted pushes/manual runs of
  `main`, a direct `production-schema` job
  requires the verified `0130` baseline, probes later migrations, applies
  pending migrations via `backend/tools/apply_migrations.py`, and runs both
  `app.workers.schema_check` and `tools.verify_supabase_cutover_schema`.
- `production-schema.yml` is independently dispatchable on `main` only. It
  checks out the current commit, rejects a stale main revision, and reads the
  environment secret only in the verification step. No checkout-ref input or
  `pull_request_target` workflow permits PR code to run with production access.
- `supabase-production-deploy.yml` idempotently applies pending migrations via
  `backend/tools/apply_migrations.py` and verifies the actual schema on current
  `main` before publishing both Edge Functions, then checks worker boot and API
  health.
- `release.yml` uses its own direct protected job before OTA publication. Its
  backend-revision attestation verifies operator intent; the schema gate does
  not independently identify the deployed Edge Function revision.

A feature-branch manual dispatch skips the protected job; it is not production
verification. GitHub environment/branch protections require owner setup;
workflow files alone cannot establish those dashboard protections. A merge to
`main` does not deploy Edge Functions until the protected workflow succeeds.

## Adding a migration and maintaining the contract

1. Add an ordered migration; never rewrite one already applied. Update the
   snapshot's application table/function scope for newly introduced objects.
2. Rebuild the expected contract only against the disposable test database:

   ```sh
   cd backend
   UPDATE_SCHEMA_CONTRACT=1 .venv/bin/python -m pytest -q tests/test_schema_contract.py::test_migrations_produce_reviewed_schema_contract
   .venv/bin/python -m pytest -q tests/test_schema_contract.py tests/test_schema_check.py
   ```

3. Review the contract diff alongside the SQL. Commit both and a meaningful
   regression for the new schema requirement. The fixture always creates a fresh
   local PostgreSQL 16 container; it accepts no production database override.
4. Merging into `develop` automatically applies and verifies the new migration
   on staging (`supabase-staging`), and merging the release PR into `main`
   automatically applies and verifies it on production (`production-schema`) via
   `.github/workflows/migrations.yml`, recording its filename and SHA-256 in
   `app_migrations.applied_migrations`. The read-only `app.workers.schema_check`
   still verifies actual PostgreSQL catalog metadata immediately after apply and
   before every Edge deploy and mobile release.

Tests remove `claimed_at`, required tables and constraints; disable RLS and a
trigger; and add an unsafe policy while leaving `applied.txt` fully populated.
Those cases must fail verification. Connection redaction and actual read-only
transaction settings have separate coverage. Catalog rendering can differ across
PostgreSQL major versions; inspect any mismatch against the intended migration
instead of weakening checks or automatically accepting production drift.

The portable verifier is extracted from draft PR #231; its VM deployment,
SSH, billing, and unrelated app changes remain deferred. When that draft resumes,
reconcile this implementation rather than adding a second verifier.

Reference: [GitHub reusable workflows and environment secrets](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows).
