# Releasing One Concept

Production release flow. Keep it boring and repeatable.

## Branch model
- `develop` is the default branch; the **team's** feature/fix PRs target it.
  (This is our internal flow — the project doesn't take outside PRs; see
  [CONTRIBUTING.md](CONTRIBUTING.md).)
- `main` is production. A release is a single PR **develop → main** (no `release/*` branch).
- Merging into `develop` automatically runs `.github/workflows/migrations.yml`
  against staging (`supabase-staging`). Merging the release PR into `main`
  automatically runs `.github/workflows/migrations.yml` against production
  (`production-schema`) to apply pending SQL migrations and verify the live
  schema.
- After merging to `main`, dispatch the protected
  `.github/workflows/supabase-production-deploy.yml` workflow for that exact
  commit (which also idempotently applies any pending migrations before
  deploying the Edge Functions) and deploy the static review and public account
  site with `.github/workflows/cloudflare-pages-review.yml` (`target=production`).
  Mobile publication is a separate manual run of `.github/workflows/release.yml`
  after verification.

## Cutting a release
1. **Bump the version on `develop` first.** Edit `mobile/app.config.js` → `expo.version`
   (the marketing version). Open a small PR into `develop` and merge it.
   - **runtimeVersion** (`expo.runtimeVersion`) is the native-ABI identity. Leave it
     UNCHANGED for a JS-only release; bump it ONLY on a native change (new native
     module, URL scheme, permission, config plugin) — that requires a new APK.
2. **What's New card — required for every release.** Automatically add a nonempty
   entry to `mobile/src/data/whatsNew.ts` matching the new version during release
   preparation. Focus on **new features and user-visible improvements**: what's
   new and what's better. Describe real benefits in a few short bullets, not error
   lists, technical diagnostics, or internal maintenance. Reuse the existing
   version-based dismissal so the card stays hidden after the user dismisses it.
   This owner instruction supersedes the earlier features-only policy in issue #97.
   **Permanent owner requirement:** every release PR must contain both the app
   version bump and the matching nonempty What's New entry in its final diff
   against `main`, even when prepared through a separate PR into `develop`.
   Before opening or marking it ready, verify both and explicitly list the
   release version, user-facing highlights and card verification in its description.
3. **Verify schema contract sync on `develop`.** Whenever a PR adds a SQL
   migration in `backend/migrations/`, rebuild `backend/schema/contract.json` on
   disposable PostgreSQL 16 (see [SCHEMA_VERIFICATION.md](docs/SCHEMA_VERIFICATION.md)).
   Merging into `develop` automatically runs `.github/workflows/migrations.yml`
   to apply pending migrations to staging (`supabase-staging`).
4. Open the release PR **develop → main**. It must pass the required
   **"Migrations applied check"** (validating strict ordering,
   `backend/schema/contract.json` SHA-256 parity, and base-branch immutability)
   and all PR quality gates, get its approval, and merge. No manual SQL execution
   or `backend/migrations/applied.txt` editing is required before opening the PR.
5. Merging to `main` automatically triggers **Migrations applied check**
   (`production-schema` environment), which acquires a PostgreSQL advisory lock,
   applies any pending migrations in order, reloads the PostgREST schema cache,
   and runs `schema_check` plus `verify_supabase_cutover_schema`. Approve the
   `production-schema` environment review gate in GitHub Actions if required.
   Then dispatch **Deploy Supabase API and worker to production** on the exact
   current `main` commit and approve its `production-schema` gate. It
   idempotently verifies/applies pending migrations, verifies the actual schema,
   deploys both Edge Functions, checks that the worker rejects unsigned calls,
   and checks API `/health`. Keep generation gates unchanged during deployment,
   then verify the release-specific API, scheduled-job, and client smoke checks.
   A merge alone does not deploy the Edge Functions.
6. Deploy the review and public account website from the same `main` commit by
   running **Deploy Review Site (Cloudflare Pages)**
   (`.github/workflows/cloudflare-pages-review.yml`) with `target=production`
   (or `target=preview` on `develop` for pre-release route/header checks). Verify
   the live reviewer workspace, `/about.html`, `/privacy`, `/privacy.html`,
   `/delete-account`, and `/account` pages; see [admin/README.md](admin/README.md)
   and [docs/REVIEW_DOMAIN_ROLLOUT.md](docs/REVIEW_DOMAIN_ROLLOUT.md).
7. When the staging app is active, staging migrations on `develop` apply
   automatically on merge via `.github/workflows/migrations.yml` (and
   idempotently during **Deploy Supabase API and worker to staging**); run
   **Deploy Supabase API and worker to staging** and record its successful run
   ID. For a changed `runtimeVersion`, build a compatible **One Concept
   Staging** APK from the reviewed `develop` commit before Release (EAS Build
   profile `preview`) and test it beside the production app. While staging
   activation is deferred under #255, leave the staging run ID blank; Release
   skips preview without using production credentials or URLs as substitutes.
8. Open **GitHub Actions → Release → Run workflow**, select **main**, and enter
   the full 40-character main commit SHA in `backend_revision` and the successful
   protected production deployment Actions run ID in `production_deploy_run_id`,
   and, when staging is active, its successful deployment run ID in
   `staging_deploy_run_id`. The workflow checks that production deployment ran
   from the exact current `main` SHA, rejects an existing version tag, and
   verifies the actual schema. A supplied staging ID must match the release
   backend and publish preview successfully; a blank ID skips preview. Both
   paths wait at the second `production-schema` approval before production OTA.
   Test the compatible preview build when used and confirm the effective
   production API/Auth configuration before approving that gate. A release that
   changes native runtime also needs a new production APK and phone check.
9. After the second approval, the workflow rechecks current `main`, publishes
   production OTA, creates the version tag/GitHub Release, and dispatches the
   native-gated APK build. A changed native `runtimeVersion` requires a new APK;
   existing older-runtime installations cannot receive the new runtime's OTA.
   Do not merge another release while publication is running. The standalone
   EAS Update workflow publishes preview only; production uses this release path.

## Database migrations — automated via GitHub Actions

Database migrations in `backend/migrations/*.sql` are validated on pull requests
and applied automatically to staging and production by
`backend/tools/apply_migrations.py` via `.github/workflows/migrations.yml` (and
idempotently before Edge deploys in `supabase-staging-deploy.yml` and
`supabase-production-deploy.yml`).

- **On pull requests (`develop` and `main`):** the secret-free
  **Migrations applied check** job validates strict `NNNN_name.sql` ordering,
  `backend/schema/contract.json` SHA-256 parity, and immutability against the
  base branch, and posts a step summary listing any new migrations that will
  auto-apply on merge. PR jobs never receive database credentials.
- **On merge to `develop` (staging):** every push to `develop` (and manual
  `workflow_dispatch` with `target=staging`) runs the `supabase-staging`
  environment job against `zhrulokgngjceqgjkcmw`, idempotently applying any
  pending migrations in order, reloading the PostgREST schema cache, and
  running `python -m app.workers.schema_check` (so pending migrations remain
  eligible even after newer pushes).
- **On merge to `main` (production):** every merged release PR (and manual
  `workflow_dispatch` with `target=production`) runs the `production-schema`
  environment job against `egdszjoesxlccauahmsx`, applying pending migrations
  under a PostgreSQL session advisory lock, reloading the PostgREST schema
  cache, and verifying `app.workers.schema_check` and
  `tools.verify_supabase_cutover_schema`.
- **Idempotency & safety:** applied migrations are tracked in the private table
  `app_migrations.applied_migrations` (revoked from `PUBLIC`, `anon`, and
  `authenticated`) with SHA-256 hashes. Existing staging (`0130+`) and
  production databases bootstrap automatically via reviewed catalog probes on
  the first run. Staging starts from its documented `0049` baseline and probes
  later migrations through `0139`; if its `0130` worker exists with the older
  definition, the runner repairs it only when the reviewed prerequisite schema
  is present. Migration `0139` also repairs owner-reporting function bodies that
  older signature-only probes could miss. Production requires the verified
  `0130` baseline and probes later migrations. Manual `workflow_dispatch` also
  supports `dry_run=true` to preview pending migrations without modifying the
  database.
- **Immutability:** migrations remain immutable once merged — never edit or
  delete an applied SQL file; add a new numbered migration and regenerate
  `backend/schema/contract.json` against disposable PostgreSQL 16.
  `backend/migrations/applied.txt` is retained only as a historical archive
  through `0137` and no longer needs manual edits. See
  [SCHEMA_VERIFICATION.md](docs/SCHEMA_VERIFICATION.md) for contract rules.

## After a JS-only release
Installed apps update over the air on next launch — no reinstall. The stable APK
download link in the README changes only on a native (runtimeVersion) release.

## Auth redirect configuration

The Edge API needs its public Supabase publishable/anon key to render the
password-reset page. In production Supabase Auth, allow the exact
`/functions/v1/api/confirmed` and `/functions/v1/api/reset-password` URLs on
the production project origin. Verify both pages are deployed before using
them as email redirect or Site URLs. See [AUTH_REDIRECTS.md](docs/AUTH_REDIRECTS.md).

## API-only operational updates

The mobile API address comes from EAS `EXPO_PUBLIC_API_BASE_URL`; changing an
Edge Function or repository file alone does not update already-published mobile
bundles. Confirm the target URL and redirect allowlist in each environment.

An endpoint-only operational update reuses the existing release's source and
native runtime. It does not create another version tag or a new release PR.
For a normal version release, all version/What's New requirements above still
apply. Do not rerun `release.yml` for an already-published version to repoint its
API: OTA publication runs before that workflow rejects a duplicate version tag,
so the run can partially publish and then fail.

After protected API/worker deployment, recovery configuration and candidate
testing, obtain the owner's approval of a specific production endpoint change.
Use a clean checkout of the verified current `main` revision, install its locked
dependencies, and verify `EXPO_PUBLIC_API_BASE_URL` in each EAS environment. Check
the effective runtime and app version before export; do not use a feature branch
or bump native runtime merely to move the API. Recheck remote `main` immediately
before publication and stop if it differs from the verified checkout/deployment.

Publish the candidate to staging first, using a compatible staging installation
for validation. Apply any reviewed staging migrations and run the protected
staging Edge deployment on the current `develop` revision. Then dispatch
**EAS Update (OTA)** with that successful staging deploy run ID; the workflow
checks the source revision and publication target. Once the owner approves the
production switch, publish the production update from the verified `main`
checkout with the production variant explicitly selected:

```sh
APP_VARIANT=production EXPO_PUBLIC_APP_VARIANT=production \
  eas env:exec production 'node scripts/validate-public-config.cjs --release --variant=production' --non-interactive
APP_VARIANT=production EXPO_PUBLIC_APP_VARIANT=production \
  eas update --channel production --environment production --message "Update API endpoint" --non-interactive
```

Record the source SHA, environment URL, runtime, update group, channel and device
results in the release record. Do not imply all users have updated when an upload
succeeds. Account for older runtimes, offline clients, fresh installs, recovery
links and rollback. Environment-variable rollback alone does not change
already-published bundles.
