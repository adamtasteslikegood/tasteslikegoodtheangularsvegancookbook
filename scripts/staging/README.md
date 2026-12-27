# Staging Environment

Minimal viable staging for the VeganGenius Chef app. It supports two
explicit deployment paths:

- `.github/workflows/staging-deploy.yml` builds a selected ref and pushes the
  images to the staging project's own Artifact Registry before updating the
  staging Cloud Run services.
- `scripts/staging/deploy-staging.sh` reuses production images when the goal
  is to verify the exact artifacts production runs.

Staging runs in its **own GCP project** — `gen-lang-client-0491022701`
(display name `comdottasteslikegood-staging`), which lives in the org's
`Staging` folder. Prod (`comdottasteslikegood`) is untouched by the
workflow path: staging-built images remain in the staging project. The manual
production-image path has one cross-project edge, a read-only Artifact Registry
grant that the deploy script wires idempotently.

## Services

| Service                    | Purpose                              | Access                                                         |
| -------------------------- | ------------------------------------ | -------------------------------------------------------------- |
| `express-frontend-staging` | SPA + proxy                          | Public: `https://staging.tasteslikegood.xyz` (and `*.run.app`) |
| `flask-backend-staging`    | API (CloudSQL, Pub/Sub, GCS, Gemini) | Private — invoker IAM check                                    |

`flask-backend-staging` mirrors prod's posture (KAN-170): the invoker IAM
check is ON, and Express authenticates with a Google-signed ID token
(`server/flask-auth.ts`). Direct requests to the Flask URL get a 403 from
Cloud Run's edge.

### Recipe nutrition (KAN-424)

The Flask service gets `RECIPE_NUTRITION_ENABLED=true` on staging and
`false` in production. The staging workflow updates the existing environment;
`cloudbuild.staging.yaml` and `deploy-staging.sh` replace it, so all three
paths set the switch explicitly. It does not belong on Express or the
migration job. To opt in locally, set the switch in `Backend/.env` and restart
Flask.

This requires a Backend image that honors the switch. Earlier nutrition
builds ignore it and still calculate and display nutrition. Verify the
Backend pin before relying on the production setting.

## What staging is NOT

- **Not automatically tracking `dev`.** Promotion is explicit:
  `staging-deploy.yml` runs on a `staging-v*` tag or `workflow_dispatch`,
  never on a push to `dev`. Landing on `dev` is not the same event as
  deploying to staging. Pick the path by intent — the workflow builds an
  arbitrary ref (unreleased code), the script redeploys the exact image
  production runs.
- **Not a copy of production data.** No real PII. The database is a CloudSQL
  Postgres (db-f1-micro, `vegangenius-staging-db` in the staging project),
  seeded from the app's own Export Cookbook JSON — real recipe shapes, but
  every row is owned by a synthetic `@example.test` user. Migrated from
  Railway Postgres to CloudSQL in KAN-248 (2026-08-24); supersedes the
  Railway decision from KAN-182 and
  [discussion #3394](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/discussions/3394).
- **Not free to run.** Staging mirrors the full prod generation pipeline
  (Gemini text + image, GCS) when `GOOGLE_API_KEY_STAGING` exists — recipe
  and image generation incur real AI costs. The key is presence-toggled:
  remove the secret to disable generation entirely (endpoints return
  errors, no costs). Models come from `Backend/config.py`: `DEFAULT_MODEL`
  and `IMAGE_MODEL`, each overridable per environment via
  `GEMINI_DEFAULT_MODEL` and `GEMINI_IMAGE_MODEL`. The staging deploy paths
  and local generation script select `gemini-nano-banana-3` for hero images.
  To override it locally, export `GEMINI_IMAGE_MODEL` before running the script.
  The pinned Backend alone still defaults to 2.1 until the separate nutrition
  rollout permits a Backend update.

## Quick start

```bash
# Dry run (prints gcloud commands without executing):
./scripts/staging/deploy-staging.sh

# Actually deploy:
./scripts/staging/deploy-staging.sh --apply

# Deploy a specific version:
./scripts/staging/deploy-staging.sh --apply --version v0.4.10
```

**Image-tag gotcha:** the default tag is `v<package.json version>`, but the
prod registry currently carries only commit-SHA tags (the release
pipeline's `_VERSION` tagging step has never produced a `v*` tag there).
Until that lands, pass the SHA prod runs, e.g.
`--version "$(gcloud run services describe flask-backend --region=us-central1 --project=comdottasteslikegood --format='value(spec.template.spec.containers[0].image)' | sed 's/.*://')"`.

## Database (CloudSQL Postgres)

The staging database is a CloudSQL Postgres (db-f1-micro, Postgres 15)
instance `vegangenius-staging-db` in the staging project, private-IP only
(10.62.0.3). Flask reaches it via the Cloud SQL Auth Proxy sidecar
(`--set-cloudsql-instances` on the Cloud Run service).

The connection string is stored **only** in Secret Manager as
`DATABASE_URL_STAGING` in the staging project, using a Unix-socket path:
`postgresql://USER:PASS@/vegangenius?host=/cloudsql/gen-lang-client-0491022701:us-central1:vegangenius-staging-db`

Schema comes from the normal Alembic migrations, run via Cloud Run Job
(the private IP is not routable from a dev machine):

```bash
gcloud run jobs execute flask-staging-migrate \
  --region=us-central1 --project=gen-lang-client-0491022701 --wait
```

## Seeding data

`seed-data.py` populates the staging database two ways, combinable in one
run:

**Synthetic edge rows** (always): 3 users with `@example.test` emails,
8 recipes covering the shapes acceptance criterion 3 needs — private
recipes, a saved copy with `source_slug` (the publish-guard path), an
orphaned guest recipe, `generating` and `error` states — plus 1 cookbook.
Since KAN-329 the seed writes no public row and no `generated` label in
either mode: a staging row goes public only through the reviewed manifest
(`Backend/scripts/publish_audit.py`), the same step production uses.

**Real export import** (`--from-json`): imports an Export Cookbook JSON
(the app's own export button, shipped since pre-0.1.0). The export carries
no user/email fields, so sanitization reduces to assigning every row to the
synthetic staging-admin owner; all imported rows get `status='ready'`. The
payload already matches `Backend/recipe_schema.json` (camelCase
`prepTime`/`cookTime` are canonical inside `Recipe.data`); only column
fields are lifted out (`sourceSlug` → `source_slug`).

**Where seeding can run from.** `vegangenius-staging-db` has a private IP
(10.62.0.3) and no public IP. The Cloud SQL Auth Proxy authenticates and
encrypts a connection; it does **not** create a network route. So the proxy
alone does not make the instance reachable from a laptop — without a VPC
route (VPN, Interconnect, or a bastion in the VPC) there is no proxy
invocation that works, and if you do have a route the proxy needs
`--private-ip`, because it targets the public IP by default and this
instance has none.

That leaves two supported paths:

1. **A VPC-connected Cloud Run Job** — the same mechanism the migrations
   use, and the answer for any automated or repeatable seeding. Not yet
   provisioned: the `flask-staging-migrate` Job only runs migrations, and
   its image does not ship the seed script's argv wiring. Tracked as a
   KAN-248 follow-up.
2. **Cloud SQL Studio** (console → the instance → Cloud SQL Studio) for
   inspection and ad-hoc SQL. Works from a browser with no VPC route, but
   runs SQL only — it cannot execute `seed-data.py`.

From a machine that **is** on the VPC, the script runs like this — note
`--private-ip`:

```bash
cloud-sql-proxy --private-ip --port 5432 \
  gen-lang-client-0491022701:us-central1:vegangenius-staging-db &
cd Backend
DATABASE_URL='postgresql://USER:PASS@localhost:5432/vegangenius' \
  uv run python ../scripts/staging/seed-data.py \
  --from-json ../<your-cookbook-export>.json
```

The script is idempotent: re-running skips existing users, recipes (by id
and by slug), and cookbooks. **Never commit an export file** — the repo is
public; `.gitignore` blocks `*COOKBOOK_EXPORT*.json` as a guard.

## Logging in on staging (Google OAuth)

Login is **off by default**: without OAuth secrets the Sign In button dead-ends
(`GET /api/auth/login` → 500 `"OAuth credentials not configured"`,
`Backend/blueprints/auth_api_bp.py`) and the SPA stays guest-only. Guest
sessions still read/write the staging DB — but scoped to a fresh
`guest_session_id`, so the seeded cookbook is not visible.

To enable real login:

1. In the **staging project's** console, configure the OAuth consent screen
   (External + Testing; add the Google accounts that will log in as test
   users) and create an **OAuth 2.0 Client ID** (type: Web application) with
   authorized redirect URI:

   ```
   https://staging.tasteslikegood.xyz/api/auth/callback
   ```

   The redirect URI must be on the host visitors sign in on. If
   `STAGING_PUBLIC_URL` is overridden for the deploy, use that host here.

2. Store both halves as staging secrets:

   ```bash
   printf '%s' "<client-id>" | gcloud secrets create GOOGLE_CLIENT_ID_STAGING \
     --data-file=- --project=gen-lang-client-0491022701
   printf '%s' "<client-secret>" | gcloud secrets create GOOGLE_CLIENT_SECRET_STAGING \
     --data-file=- --project=gen-lang-client-0491022701
   ```

3. Re-run `./scripts/staging/deploy-staging.sh --apply --version <tag>`. The
   script detects the secrets, wires them plus `FRONTEND_URL` (`STAGING_PUBLIC_URL`,
   default `https://staging.tasteslikegood.xyz`) into Flask, and login turns on. Without
   the secrets the same deploy keeps login off — presence is the switch.

**Owning the seeded cookbook:** imports land under the synthetic
staging-admin user. `seed-data.py --claim-email <your-login-email>` moves
those recipes/cookbooks to a user row with your email; the OAuth callback
matches by email before creating a user, so your first Google login attaches
to that row and the kitchen shows the claimed cookbook. Claimed the wrong
address? Re-run with `--claim-from <wrong> --claim-email <right>`.

## Local generation testing (Pub/Sub emulator)

`local-generation.sh` runs the complete async generation pipeline locally:
`POST /api/generate` → Pub/Sub emulator (Docker) → push subscription →
`/api/worker/recipe` → Gemini. Only the Gemini call leaves your machine; no
cloud infrastructure is touched.

```bash
# Terminal 1 — emulator + Flask (:5000), Ctrl-C stops both:
./scripts/staging/local-generation.sh              # local sqlite
./scripts/staging/local-generation.sh --staging-db # CloudSQL staging Postgres (VPC-only, see below)

# Terminal 2 — the SPA as usual:
npm run dev
```

Requirements: Docker, uv, and a Gemini key — either `GOOGLE_API_KEY` in the
environment or (preferred) the dedicated staging key stored once as the
`GOOGLE_API_KEY_STAGING` secret, which the script fetches on every run:

```bash
printf '%s' "<the-key>" | gcloud secrets create GOOGLE_API_KEY_STAGING \
  --data-file=- --project=gen-lang-client-0491022701
```

Notes: the target database must already have the schema (`flask db
upgrade`); `GOOGLE_API_KEY=dummy` exercises everything but the Gemini call
(the worker receives the push and fails only there — useful plumbing test);
image jobs additionally need GCS (`GCS_BUCKET_NAME` + credentials) and fail
gracefully without it, while recipe generation completes normally.

## Non-indexable

Staging is non-indexable via two mechanisms, both activated by
`NODE_ENV=staging` on the Express service (covered by `server/staging.test.ts`):

1. **`X-Robots-Tag: noindex, nofollow`** header on every response,
   including `/robots.txt` itself.
2. **`/robots.txt`** returns `Disallow: /` for all user agents.

Staging uses its own `FLASK_SECRET_KEY_STAGING` secret for session signing;
real-user OAuth is off unless the staging OAuth secrets exist (see "Logging
in on staging" above).

## Prerequisites

Before first deploy, create the two staging secrets **in the staging
project**:

```bash
# Session signing (generated):
echo -n "$(openssl rand -base64 32)" | \
  gcloud secrets create FLASK_SECRET_KEY_STAGING \
    --data-file=- --project=gen-lang-client-0491022701

# Database URL (CloudSQL via Auth Proxy Unix socket). Replace <PASSWORD>
# with the CloudSQL user's real password BEFORE running this — the literal
# string is not a template, `printf '%s'` will not substitute it, and Flask
# will silently fail to connect on every revision until you overwrite the
# secret version. URL-encode `@ : / ? # [ ]` in the password if present.
printf '%s' 'postgresql://vegangenius-staging-user:<PASSWORD>@/vegangenius?host=/cloudsql/gen-lang-client-0491022701:us-central1:vegangenius-staging-db' | \
  gcloud secrets create DATABASE_URL_STAGING \
    --data-file=- --project=gen-lang-client-0491022701
```

`deploy-staging.sh` step 0/1 handles Secret Manager API enablement,
secret-accessor grants, the cross-project image-pull grant, Express→Flask
invoker binding, and the CloudSQL proxy annotation, all idempotently. It
does **not** provision the following, which must exist before running
the script (or the Flask revision will deploy successfully but
`/api/generate` and the image worker will 500 at runtime):

- CloudSQL instance `vegangenius-staging-db`, the VPC peering, and the
  `flask-staging-migrate` Cloud Run Job. (The compute SA's
  `roles/cloudsql.client` grant used to be manual here; the deploy script
  now binds it idempotently alongside the other roles, so it is no longer
  a prerequisite.)
- GCS bucket `tasteslikegood-recipe-images-staging` and the compute SA's
  write access to it (create with `gcloud storage buckets create` and
  grant `roles/storage.objectAdmin`).
- Pub/Sub topics `recipe-generation`, `image-generation`,
  `recipe-metadata`, `generation-dlq` + push subscriptions, and the `pubsub-pusher`
  service account. Provision by running
  `PROJECT_ID=gen-lang-client-0491022701 FLASK_SERVICE=flask-backend-staging scripts/gcloud/setup_pubsub.sh`
  (the script defaults to the prod project, so the override is required).
  The deploy script does not create these, but it now checks for the
  `pubsub-pusher` SA and warns with the exact command if it is missing —
  the deploy itself still succeeds, because Cloud Run does not validate
  env-var values.

If the DB password is rotated, add a new secret version — no redeploy
needed beyond a new revision picking up `:latest`.

## Verification

`verify-staging.sh` is the machine-checkable S3 acceptance gate — it
asserts the noindex header, robots deny-all, `/api/health` reporting
`environment=staging`, Flask returning 403 directly, `/browse` and the
public recipe API serving non-empty DB-backed content, and `/static/*`
content types. Exits 0 only if every check passes:

```bash
# URLs resolved via gcloud:
./scripts/staging/verify-staging.sh

# Or explicit (no gcloud needed):
./scripts/staging/verify-staging.sh https://express-frontend-staging-HASH-uc.a.run.app https://flask-backend-staging-HASH-uc.a.run.app
```
