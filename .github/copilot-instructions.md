# Copilot Instructions

## Project Overview

**Vegangenius Chef** is a vegan recipe generator and personal cookbook app.
Three-tier architecture: **Angular 22 SPA → Express reverse-proxy → Flask API → Cloud SQL (PostgreSQL)**.

Users can:

- Generate vegan recipes from a natural-language prompt (Gemini — production model `gemini-3.8-flash`, chosen server-side in Flask)
- Have AI-generated food photos created for each recipe (Gemini `gemini-nano-banana-2.1` in production)
- Save recipes, organize them into named cookbooks, and scale ingredient portions
- Enter recipes manually and import/export recipes as JSON
- Publish recipes to the public SSR site (`is_public` + title-derived `slug`, served at `/r/<slug>` — see "Public Recipe Site" below)
- Sign in via Google OAuth (or use the app as a guest, with data stored in `localStorage`)

---

## Repository Layout

```
index.tsx                    # Angular bootstrap (.tsx per tsconfig jsx:react-jsx)
index.html                   # SPA HTML shell used by the Angular build
angular.json                 # Angular CLI build config (builder: @angular/build:application)
tsconfig.json                # Frontend TS config (target ES2022, jsx react-jsx)
tailwind.config.js           # Tailwind CSS v3
postcss.config.js            # PostCSS (Tailwind + autoprefixer)
eslint.config.js             # Flat ESLint config (TS + Angular + Prettier)
vitest.config.ts             # Vitest config (server + src unit tests; coverage on server/)
proxy.conf.json              # Dev proxy: /api → localhost:5000 (Flask)
Dockerfile                   # Multi-stage build (node:26-alpine)
cloudbuild.yaml              # GCB pipeline: build images, run flask-backend-migrate Job, deploy services
package.json                 # npm scripts, dependencies
.env.example                 # Environment variable template

src/
  app.component.ts           # Root component — ALL UI state + business logic (signals)
  app.component.html         # Root template (Tailwind-styled)
  styles.css                 # Global styles (@tailwind directives)
  recipe.types.ts            # Recipe, Ingredient, IngredientGroup, InstructionStep
  auth.types.ts              # User, Cookbook, AuthProvider
  environments/
    environment.ts           # Dev  (flaskApiUrl: '' → proxied)
    environment.prod.ts      # Prod (flaskApiUrl: '' → proxied via Express)
  services/
    gemini.service.ts        # Calls /api/generate, /api/generate_image (fetch)
    auth.service.ts          # Google OAuth + guest localStorage sessions
    persistence.service.ts   # Hybrid persistence: Flask API + localStorage cache
    public-recipe.mapper.ts  # Save-to-cookbook mapping for public-site payloads
  (unit tests live alongside sources: *.test.ts / *.spec.ts)

server/
  index.ts                   # Express entry: health, limiters, validation, proxy,
                             # SSR routes, SPA catch-all (mounting order matters)
  proxy.ts                   # createFlaskProxy() — streams to FLASK_BACKEND_URL
  security.ts                # Helmet incl. CSP (ENABLED — high-risk, see below), rate limiters
  validation.ts              # express-validator for the two AI POST endpoints (see below)
  valkey.ts                  # Valkey client — distributed rate-limit store (in-memory fallback)
  types.ts                   # Server-side TypeScript interfaces
  public/                    # Static pages served by Express (privacy-policy.html)
  *.test.ts                  # Vitest tests (server, routes, validation)
  tsconfig.server.json       # Separate TS config (target ES2022, outDir dist/)

Backend/                     # Flask backend (Python) — GIT SUBMODULE, pinned by SHA;
                             # Backend/CLAUDE.md is the authoritative Backend reference
  app.py                     # Flask factory (create_app), CORS, session middleware
  auth.py                    # Google OAuth blueprint
  config.py                  # DB URI, DEFAULT_MODEL, environment loading
  extensions.py              # SQLAlchemy db, Flask-Migrate
  blueprints/                # *_api_bp.py JSON APIs (recipes, generation, collections,
                             # auth) + public_bp.py SSR pages (/r/<slug>, /browse, sitemap)
  models/                    # SQLAlchemy models (Recipe carries is_public + slug)
  repositories/              # Data access layer
  services/                  # Business logic (Gemini text + image, stock images)
  templates/, static/        # Jinja templates + CSS for the public SSR pages
  migrations/                # Alembic/Flask-Migrate schema migrations
  Dockerfile                 # Flask production container
  pyproject.toml, uv.lock    # Python dependencies — install with `uv sync`

docs/                        # Architecture decisions, guides, phase docs
scripts/                     # Utility scripts (list_revisions.sh, etc.)
```

---

## Tech Stack

| Layer              | Technology                                                                  | Version  |
| ------------------ | --------------------------------------------------------------------------- | -------- |
| Frontend framework | Angular (standalone components, signals API)                                | 22       |
| Language           | TypeScript — pinned EXACTLY (no `^`); moves in lockstep with Angular majors | 6.0.3    |
| Styling            | Tailwind CSS                                                                | 3        |
| Frontend build     | Angular CLI (`@angular/build` application builder, esbuild/Vite-based)      | 22       |
| Reverse proxy      | Node.js + Express                                                           | 26 / 5.x |
| Backend API        | Python + Flask                                                              | 3.x      |
| Database           | Cloud SQL (PostgreSQL) via SQLAlchemy + Flask-Migrate                       | —        |
| AI — text          | Google Gemini in Flask (`google-genai` SDK) — production `gemini-3.8-flash` | —        |
| AI — images        | Google Gemini in Flask — production `gemini-nano-banana-2.1`                | —        |
| Auth               | Google OAuth (Flask sessions) + localStorage guests                         | —        |
| Deployment         | Google Cloud Run (2 services + 1 migrate Job) + Cloud Build                 | —        |
| Linting            | ESLint (flat config) + Prettier                                             | 10 / 3   |
| Testing            | Vitest (server + src unit tests)                                            | 4        |

All AI calls happen in Flask via the `google-genai` **Python** SDK — there is no client-side AI SDK (the unused `@google/genai` npm dependency was removed in #3155). Model choice is server-side and settled: **`gemini-3.8-flash` for text, `gemini-nano-banana-2.1` (Nano Banana 2.1) for images**. Both are GA, verified present on the live API surface, and live-tested. Production gets them from the `GEMINI_DEFAULT_MODEL`/`GEMINI_IMAGE_MODEL` pins in `cloudbuild.yaml`. Since v0.5.0 the pinned `Backend/config.py` (Backend #323) defaults to the same pair, so the pins are belt-and-braces rather than load-bearing. Keep the pins and the defaults moving together; a model change updates both. Step sketches (KAN-472) use a third setting, `GEMINI_STEP_IMAGE_MODEL` (`gemini-3.1-flash-lite-image`, GA), pinned on the same lines as `GEMINI_IMAGE_MODEL`. Do not reintroduce `gemini-3.1-pro-preview` as a default — it is a _preview_ model, which is the retirement exposure that took production down when Imagen 4.0 was withdrawn. Generation paths use bare IDs, while entries from `GET /api/models` carry the `models/` prefix — both forms are in active use.

---

## Request Flow (ADR-001)

```
Browser → Express (:8080) → Flask (:5000) → Cloud SQL
```

All browser requests go to Express. Express proxies every `/api/*` request to Flask via `server/proxy.ts` (raw HTTP stream, no body parsing). This means:

- **One origin** — no CORS issues, session cookies work automatically.
- Flask's `url_for(_external=True)` resolves correctly via `X-Forwarded-Host`.
- Angular uses only relative paths (`/api/...`) — no Flask URL in the bundle.

---

## Development Commands

```bash
# Install
npm install

# Dev server (Angular on :3000, proxies /api → Flask on :5000)
npm run dev

# Build for production
npm run build          # Angular → dist/  +  server TS → server/dist/

# Start production server
export $(grep -v '^#' .env.local | xargs)
npm start              # node server/dist/index.js on :8080

# Lint & format
npm run lint           # ESLint (src + server)
npm run lint:fix       # Auto-fix
npm run format         # Prettier write
npm run format:check   # Prettier check

# Type check (both tsconfigs)
npm run type-check

# Tests
npm test               # Vitest (server + src unit tests)
npm run test:ci        # With coverage
```

### Build troubleshooting

If the build fails after dependency changes:

```bash
rm -rf dist node_modules
npm install
npm run build
```

---

## Environment Variables

Copy `.env.example` → `.env.local`. The Express server has **no dotenv loader** — export vars before `npm start`.

```bash
export $(grep -v '^#' .env.local | xargs)
npm start
```

| Variable            | Required  | Used by                          | Description                                            |
| ------------------- | --------- | -------------------------------- | ------------------------------------------------------ |
| `GEMINI_API_KEY`    | ✅        | Express (Secret Manager in prod) | Gemini API key                                         |
| `FLASK_BACKEND_URL` | No        | Express                          | Flask URL (default `http://localhost:5000`)            |
| `PORT`              | No        | Express                          | Server port (default `8080`)                           |
| `NODE_ENV`          | No        | Express                          | `development` or `production`                          |
| `GOOGLE_API_KEY`    | ✅        | Flask (Secret Manager in prod)   | Gemini key for Flask                                   |
| `FLASK_SECRET_KEY`  | ✅ (prod) | Flask                            | Session signing key                                    |
| `DATABASE_URL`      | ✅ (prod) | Flask                            | PostgreSQL connection string (SQLite fallback locally) |

**Rules:**

- API keys are **server-side only** — never exposed to the browser bundle.
- The `VITE_` prefix is a dead naming convention carried over from the project's origin. Nothing reads it.
- Never hardcode API keys in source files or commit them.
- Do **not** add `VITE_`-prefixed variables expecting them to reach the browser. This is an Angular CLI build: it does not expose `import.meta.env`, and there are zero occurrences of it in `src/`. A variable added that way reads `undefined` at runtime with no build error. Client-visible config belongs in `src/environments/`.

---

## Architecture Notes

### Frontend (Angular 22)

- **Decomposed component tree** — `AppComponent` is a 75-line composition root; views (`generator/`, `kitchen/`, `recipe-detail/`) and modals (`auth`, `create-cookbook`, `manual-entry`, `add-to-cookbook`) are standalone components.
- **Angular Router** with lazy loading — flat route config in `src/app.routes.ts`: `/` (Generator, eager), `/kitchen` (lazy chunk), `/recipe/:id` (lazy chunk). `PreloadAllModules` fetches lazy chunks in background. `ssrEntryGuard` on root route handles `?save=<slug>`, `?auth=success`, and `#kitchen` redirects.
- **Signals API** (`signal()`, `computed()`, `effect()`) for all reactive state — no RxJS observables.
- **Seven services:**
  - `GeminiService` — calls `/api/generate` and `/api/generate_image` via `fetch()`.
  - `AuthService` — Google OAuth (redirects to `/api/auth/login`), guest `localStorage` sessions. On startup calls `/api/auth/check` to restore an existing Flask session.
  - `PersistenceService` — hybrid persistence: writes to `localStorage` first (instant UI), then syncs to Flask API (`/api/recipes/*`, `/api/collections/*`). Uses `effect()` to auto-load from API when a user session is confirmed.
  - `RecipeStateService` — thin shared-state facade for cross-component recipe state.
  - `ToastService` — signal-based toast queue with auto-dismiss.
  - `ModalService` — cross-component modal coordination (replaces output-based triggering for router-rendered components).
  - `SsrEntryService` — SSR entry side effects (save-from-SSR dedup, auth completion).
- The dev server runs on **port 3000** and proxies `/api` to Flask on `:5000` via `proxy.conf.json`.
- **TypeScript is pinned exactly** (`"typescript": "6.0.3"`, no `^`) — each Angular major peer-requires a specific TS range (Angular 22 needs TS >=6.0 <6.1). Never bump `typescript`, `@angular/*`, or `@angular-eslint/*` independently; they move together in one PR.

### Express Server (Reverse Proxy)

- `server/index.ts` is the single entry point. **Mounting order is load-bearing** — it registers, in order:
  - `GET /api/health` — answered locally by Express (never proxied)
  - Rate limiters (see below), Helmet security headers, request logging
  - `POST /api/generate` / `POST /api/generate_image` — body validation via `server/validation.ts`
  - `ALL /api/*` — proxied to Flask via `server/proxy.ts` (raw HTTP stream, mounted BEFORE `express.json()` so Flask parses bodies itself)
  - Static serving of the Angular `dist/` output + `GET /privacy-policy`
  - `GET /r/*splat`, `/browse`, `/sitemap.xml`, `/static/*splat` — proxied to Flask SSR, mounted BEFORE the SPA catch-all (see "Public Recipe Site" below)
  - Catch-all `GET {*path}` → `dist/index.html` (SPA routing; `{*path}` / `*splat` are Express 5 wildcard syntax)
- `server/security.ts` — Helmet with **CSP enabled** (see below); rate limiting `300 req/15 min` general (`/api/health` and recipe-image serving — `/api/recipes/<id>/image`, public or private — are exempt) and `20 req/hr` for the two AI endpoints; request logging; error handler.
- `server/valkey.ts` — Valkey (Redis-compatible) client backing the rate limiters, so limits are shared across Cloud Run instances; falls back to per-instance in-memory stores when Valkey is unavailable.
- `server/validation.ts` — `express-validator` on POST `/api/generate` and `/api/generate_image` ONLY. Buffers the JSON body (10 kb cap), validates it (`prompt` 10–500 chars, optional `model` name, `recipe_id` UUID, `force_regenerate` boolean), then stashes the exact validated bytes on `req.rawBody` for the proxy to replay to Flask verbatim. Every other `/api/*` route keeps raw streaming — do not add body parsers ahead of the proxy.
- **No AI logic** — Express is a pure reverse proxy + static host.

#### Content-Security-Policy — HIGH-RISK, do not loosen or disable

Helmet CSP is **ENABLED** with a deliberately scoped policy in `server/security.ts`: `script-src 'self'` plus exactly one hashed inline script (beasties' critical-CSS stylesheet swap; no other inline scripts), `script-src-attr` explicitly pinned to `'none'`, `style-src` allowing `'unsafe-inline'` (Angular runtime styles) + Google Fonts origins for styles/fonts, and `img-src` open to `https:` because recipe image URLs are per-recipe data.

Treat ANY change to CSP directives, inline scripts/handlers, or the OAuth callback flow as high-risk:

- **History:** enabling `script-src 'self'` (PR #3109) silently broke Google OAuth login in v0.3.4/v0.3.5 — the OAuth callback page relied on an inline-`<script>` redirect that CSP blocked, stranding users on a blank page. Fixed in v0.3.6 by switching the Flask callback to a plain HTTP 302 redirect (Backend PR #195).
- **History:** the `@angular/build` 22.2.0 bump (KAN-281) changed beasties' stylesheet swap from a hashed `onload` attribute to an inline `<script>`; CSP blocked it and v0.5.0 shipped with the main stylesheet stuck at `media="print"` (site unstyled). Fixed by hashing the new script into `script-src` (KAN-286). Re-check the home page console after any `@angular/build` bump.
- **Lesson:** CSP breakage is invisible to unit tests and type-check; it only surfaces in a real browser. Any PR touching CSP must include a manual browser check of the full Google-login flow.

### Public Recipe Site (SSR)

Since v0.2, recipes can be published to a public server-rendered site (SEO-focused, JS-free pages):

- `Recipe` rows carry `is_public` (bool) and `slug` (unique, indexed). Slugs are **derived from the recipe title server-side** — the user-editable slug field was removed in v0.3.7 for URL hardening; do not reintroduce client-supplied slugs.
- Flask renders the pages with Jinja (`Backend/templates/`, styles in `Backend/static/css/`): `/r/<slug>` (single recipe), `/browse` (paginated listing), `/sitemap.xml`, plus JSON at `/api/recipes/public/<slug>` used by the save-to-cookbook flow (`src/services/public-recipe.mapper.ts`).
- Express proxies `GET /r/*splat`, `/browse`, `/sitemap.xml`, and `/static/*splat` (Flask template CSS) to Flask **BEFORE the Angular catch-all** in `server/index.ts` — a public route added after the catch-all is dead code.
- Images of public recipes load without authentication via `/api/recipes/<id>/image`. Access control lives in Flask (`serve_recipe_image` in `Backend/blueprints/generation_api_bp.py`): `is_public` recipes bypass ownership scoping so anonymous SSR pages and crawlers can load them; private recipes still require the owning user/guest session. On the Express side this path is exempt from the general rate limit (all recipe images, public or private).

### Flask Backend (API + AI + Auth + DB)

- Google OAuth via Flask sessions (server-side, not JWT).
- Gemini recipe and image generation via the `google-genai` Python SDK. `gemini-3.8-flash` (text), `gemini-nano-banana-2.1` (hero images, Nano Banana 2.1) and `gemini-3.1-flash-lite-image` (step sketches, Nano Banana 2 Lite) are pinned via `GEMINI_DEFAULT_MODEL`/`GEMINI_IMAGE_MODEL`/`GEMINI_STEP_IMAGE_MODEL` in `cloudbuild.yaml`. The `Backend/config.py` defaults name the same models as `DEFAULT_MODEL` and `IMAGE_MODEL`, so an unset env var cannot silently yield an older model; the pins are a second line of defence. The `STEP_IMAGE_MODEL` default arrives with Backend #504: until the Backend pin includes it, nothing reads `GEMINI_STEP_IMAGE_MODEL`.
- `/api/generate` and `/api/generate_image` live in `blueprints/generation_api_bp.py` (`generation_bp.py` is legacy HTML-form helpers, not the JSON API).
- CRUD for recipes and collections (cookbooks) in Cloud SQL.
- Modular architecture: blueprints, repositories, services, models. `Backend/CLAUDE.md` is the authoritative Backend reference.
- `ProxyFix` middleware trusts `X-Forwarded-*` headers from Express.

### Data Persistence

- **Cloud SQL (PostgreSQL)** — primary store for recipes, collections, user data.
- **localStorage** — client-side cache (`vegan_genius_session`) for offline/guest access.
- `PersistenceService` writes to `localStorage` first (instant UI), then syncs to Flask API.
- On Google OAuth login, guest data from `localStorage` is merged into the authenticated session.

### Deployment (Cloud Run)

- **Two Cloud Run services + one Job** in `us-central1`, project `comdottasteslikegood`:
  - `express-frontend` — serves SPA + proxies to Flask
  - `flask-backend` — API, AI, auth, database
  - `flask-backend-migrate` — Cloud Run **Job** that runs `flask db upgrade` before each Flask deploy
- **Cloud Build** (`cloudbuild.yaml`) builds + pushes Docker images, runs the migrate Job, then deploys both services.
- Images stored in Artifact Registry: `us-central1-docker.pkg.dev/comdottasteslikegood/vegangenius/`
- Secrets injected via Secret Manager (`GEMINI_API_KEY`, `GOOGLE_API_KEY`, `FLASK_SECRET_KEY`).
- `flask-backend` has `roles/cloudsql.client` IAM for database access.

---

## Key Conventions

### Code Style

- **Signals, not RxJS** — new reactive state uses `signal()` / `computed()`.
- **Standalone components** — no NgModule; declare imports in the component's `imports` array.
- **Angular prefix** — components: `app-*` (kebab-case), directives: `app*` (camelCase).
- **Prettier + ESLint** — flat ESLint config with `eslint-config-prettier` last. Run `npm run format` before committing.
- **TypeScript strict** — server uses `strict: true`; frontend uses Angular defaults.

### Workflow

- **Minimal changes** — prefer surgical edits; avoid large refactors.
- **Keep dev and prod aligned** — changes must work in both `npm run dev` and `npm start`.
- **No new server-side runtime dependencies** unless explicitly requested.
- **Documentation** goes in `docs/` (exception: top-level files like `README.md`).
- **No hardcoded secrets** — use environment variables; API keys stay server-side.

### File Naming

- Angular: `*.component.ts`, `*.service.ts`, `*.types.ts`
- Server: `*.ts` (compiled to `server/dist/`)
- Flask: snake_case Python files, blueprint pattern
- Docs: UPPERCASE_SNAKE.md for guides, ADR-NNN-\*.md for decisions

---

## Available Utility Scripts

| Script              | Location   | Description                                                                                                                                                       |
| ------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_revisions.sh` | `scripts/` | List recent Cloud Run revisions. Flags: `-n` (count), `-s`/`-S` (services), `-p` (project), `-r` (region), `-h` (help).                                           |
| `git-workflow.sh`   | `scripts/` | A comprehensive git workflow automation script for managing commits and pushes across both the Backend submodule and main repository. **See `scripts/README.md`** |

---

## Common Errors & Workarounds

| Error                                 | Cause                                       | Fix                                                                  |
| ------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------- |
| `Missing API key` on first AI request | `GEMINI_API_KEY` / `GOOGLE_API_KEY` not set | Export env vars: `export $(grep -v '^#' .env.local \| xargs)`        |
| Angular build fails with type errors  | Server TS included in frontend compilation  | Server has own `server/tsconfig.server.json`; check `include` arrays |
| `dist/` not found on `npm start`      | Server started before build                 | Run `npm run build` first                                            |
| `/api/*` 502 in dev                   | Flask backend not running                   | Start Flask on `:5000` (`cd Backend && python app.py`)               |
| `Backend service unavailable` in prod | Express can't reach Flask Cloud Run         | Check `FLASK_BACKEND_URL` env var on `express-frontend` service      |
| Build artefacts committed             | `dist/` not in `.gitignore`                 | Already gitignored — do not commit `dist/`                           |
