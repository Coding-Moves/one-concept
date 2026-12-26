# First-party review domain rollout (#480)

The single owner/reviewer website deploys to one Cloudflare Pages Direct Upload
project (`one-concept-review`) via `.github/workflows/cloudflare-pages-review.yml`.
Its production origin is `https://review.oneconcept.codingmoves.com`.
Do not configure staging Auth, API, or invitations to use either
`https://review.oneconcept.codingmoves.com` or `https://one-concept-review.pages.dev`.

## Order of operations

1. Merge the Cloudflare Pages changes to `main` and trigger
   `.github/workflows/cloudflare-pages-review.yml` with `target=production`
   (which creates or updates the `one-concept-review` Cloudflare Pages Direct
   Upload project using only the four production public `VITE_*` variables
   listed in `admin/README.md`). Verify the production Supabase project ref and
   never place private keys in `VITE_` values. Check the default
   `https://one-concept-review.pages.dev` deployment first.
2. Attach `review.oneconcept.codingmoves.com` as a Custom Domain on the
   `one-concept-review` Cloudflare Pages project. Since `codingmoves.com` uses
   Cloudflare authoritative DNS, point the `review.oneconcept` CNAME record to
   `one-concept-review.pages.dev` (do not alter root or mail records) and wait
   until Cloudflare Pages reports the custom domain active with valid HTTPS.
3. Confirm the production origin serves HTTP `200` (without `308` redirects) for
   `/`, `/about.html`, `/privacy.html`, `/privacy`, `/delete-account`,
   `/one-concept-icon.png`, `/account`, `/account/callback`, and `/auth/callback`.
   About, Privacy, and Delete Account must open without signing in.
4. In Google Search Console, verify the **Domain property** `codingmoves.com`
   by adding Google's supplied DNS TXT record. Use a Google account that is an
   Owner or Editor of the relevant Google Cloud project, or grant that project
   account ownership of the verified property. Keep the TXT record afterward.
   In Google Cloud OAuth Branding, use the public
   `https://review.oneconcept.codingmoves.com/about.html` homepage and
   `https://review.oneconcept.codingmoves.com/privacy.html` policy, and add
   `codingmoves.com` as an authorized domain if requested. The Gmail sender
   uses an existing `gmail.send` refresh token. Its OAuth client callback is
   **not** the Supabase `/auth/callback`; inspect the registered client before
   changing any JavaScript origin or redirect URI. Domain ownership alone does
   not approve sensitive-scope OAuth verification.
5. Deploy the reviewed site and Edge API code. In **production** Supabase Auth
   URL Configuration, allow these exact redirects:

   ```text
   https://review.oneconcept.codingmoves.com/account/callback
   https://review.oneconcept.codingmoves.com/auth/callback
   ```

   Keep the working mobile confirmation/reset redirects and keep the Site URL
   on the verified learner confirmation fallback; do not change it to the review
   site.
6. Only after HTTPS and Auth allowlisting pass, verify these production Edge
   secrets/configuration values (exact origins, no final slash):

   | Setting | Value |
   | --- | --- |
   | `PUBLIC_SITE_URL` | `https://review.oneconcept.codingmoves.com` |
   | `EDITORIAL_INVITE_REDIRECT_URL` | `https://review.oneconcept.codingmoves.com/auth/callback` |
   | `EDITORIAL_EMAIL_DASHBOARD_URL` | `https://review.oneconcept.codingmoves.com` |
   | `ALLOWED_ORIGINS` | `https://review.oneconcept.codingmoves.com` |

   The Edge API defaults to the verified first-party host when `PUBLIC_SITE_URL`
   is unset. Set this value explicitly for staging or any alternate deployment.
   Configure the worker's dashboard URL and origins as needed for editorial
   email; do not enable a sender merely by changing URLs.
7. Install the repository's updated Supabase Auth templates only after the
   public icon loads over HTTPS. Ensure production EAS `EXPO_PUBLIC_WEB_BASE_URL`
   is `https://review.oneconcept.codingmoves.com` for the next compatible app
   release. This is a public URL, not a key. The staging EAS values remain
   isolated. The production Release workflow's staging prerequisite is tracked
   in #255; while staging remains deferred, Release skips preview and retains
   its two protected production gates.

## Live acceptance

Using controlled accounts and inboxes, verify signup confirmation, password
recovery, and a new reviewer invitation all reach the intended pages without
raw tokens in the address bar after the callback completes. Test an existing
reviewer sign-in, assignment email dashboard link, account page, sign-out, and
expired link. Confirm the Gmail sender still authorizes and an intended
reviewer email reaches its inbox; a successful API request alone does not prove
delivery. Check the Google Cloud Branding status and any separate
scope-verification result rather than assuming approval.

Rollback is to roll back the Cloudflare Pages deployment from the Cloudflare
Pages dashboard (or re-deploy a prior `main` commit) and restore previous Edge
URL settings if needed, without removing learner data or review decisions.
Record the live DNS target, deployed revision, effective URL settings, OAuth
status, and controlled test results on #480 without posting credentials, email
tokens, or private account data.
