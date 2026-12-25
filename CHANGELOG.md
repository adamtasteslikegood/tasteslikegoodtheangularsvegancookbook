# Changelog

All notable changes to Vegangenius Chef are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.8.9] - unreleased

Staging candidate, not released. Backend `dev` is pinned at
`7b789d4679e4e9b5cca5e7865f67073f0fb4d7e8` (tree
`9f924cb36dbbbd6db650c38ba3dce162a251009a`). Before the release this section
gets the release date and the Backend `main` SHA that carries the released
tree.

### Added

- Nutrition per serving on published recipe pages, with the same figures as
  `nutrition` in the Recipe JSON-LD. It is computed from the ingredient list
  against USDA FoodData Central (SR Legacy 2018-04, Foundation Foods 2026-10
  and pinned Branded records), with one CalorieKing entry for aquafaba, and
  rounded the way a US nutrition label rounds. A recipe shows no nutrition
  unless every ingredient line resolves and it has a whole number of servings.
  The page names each stand-in food and marks a vague amount or a drained can
  that was counted differently from the listed amount. Items that are not
  eaten, such as bay leaves and tea bags, count as zero without a note
  (KAN-424).
- A recipe also shows no nutrition when a canned food, or a food with a
  separate drained or cooked entry, is listed as not drained, not rinsed or
  not cooked: the note does not say which food to count. Lasagna noodles
  listed cooked by weight show none either, like other dry pasta (KAN-424).
- Nutrition is stored per recipe with its source and date. Publishing a recipe
  computes it, and a public recipe page computes it when the stored result is
  missing or out of date. `scripts/recipe_nutrition_report.py` lists the
  recipes skipped and why (KAN-424).
- Published recipes get a stored cuisine from a closed list, or `none` when
  no single cuisine fits. The metadata engine queues the decision when a
  recipe is published or its page is read. A cuisine tag decides without a
  model call; otherwise it asks the model one short question, and asks again
  later when the answer is not on the list. A decision stored on a metadata
  version is not overwritten.
  The Recipe JSON-LD reads `recipeCuisine` from the stored value and uses the
  cuisine tags until a decision exists. This change does not rebuild existing
  titles or descriptions. `scripts/recipe_cuisine_report.py` lists recipes
  still undecided (KAN-423).

### Changed

- More tags count as a cuisine: regional names such as Lebanese, Tuscan and
  Jamaican, and the "-inspired" and "style" forms of each cuisine tag. These
  tags fill `recipeCuisine` and are left out of the JSON-LD `keywords`, even
  before a stored decision exists (KAN-423).
- Two additive database migrations: `a7c3e9d1b5f2` adds
  `recipe_metadata.cuisine`, and `b4d8f2a6c1e3` adds the `recipe_nutrition`
  table (KAN-423, KAN-424).
- The high-protein hub text says recipe pages show nutrition per serving when
  every ingredient could be counted (KAN-424).
- Cookbook dependencies: Angular 22.3.4 with `@angular/build` and
  `@angular/cli` 22.3.2, dd-trace 6.32.0, ioredis 6.2.0, express-rate-limit
  8.7.6, google-auth-library 11.4.1, Secret Manager 8.1.1,
  `@datadog/browser-rum-slim` 7.22.0, Vite 8.4.5, Vitest and
  `@vitest/coverage-v8` 5.1.2, `@types/node` 26.6.12, globals 17.15.1,
  postcss-selector-parser 7.2.1, domutils 4.1.2, and the lint group (ESLint
  10.17.0, `@typescript-eslint/eslint-plugin` and parser 8.77.0,
  eslint-config-prettier 10.2.0 and Prettier 3.10.3).
- Build and CI dependencies: the Backend uv export image 0.14.0, the CodeQL
  action v4.39.7 in Backend, and the cookbook's GitHub Actions group.

### Fixed

- The publish switch checks the recipe's state on the server when the recipe
  opens, when the tab regains focus and before it acts. If another tab or
  device changed the state, the switch shows the server's state, tells the
  user, and drops the stale action instead of sending the opposite one. A
  failed check keeps the last known state and offers Retry (KAN-334).
- A manually written recipe that still carries an old `sourceSlug` gets the
  explanation for manual recipes, not the one for saved copies (KAN-334).
- The production build's final Valkey health step runs on a Python image
  pinned by digest, which has both `curl` and `python3`. The v0.8.8 build
  failed at that step after both services had deployed (KAN-575).
- The GBrain maintenance cron waits for a cold-booting sprite before it sends
  the run, instead of failing after 30 seconds.

## [0.8.8] - 2026-12-14

Backend `main` is pinned at `a44089518de2522508e3ce20f5dc58c627e4770f`.
Its tree, `a7d4056025ca26f96507f756dbb6e344c44ee67b`, matches the Backend
verified on `staging-v0.8.8-beta`.

### Added

- Recipe Feedback Phase 1: leave a star rating and an optional comment from a
  saved copy of a public recipe. The public page shows eligible cooks' stars,
  first names and months, even without comments. The author has a separate
  block; the public average starts at three cooks (KAN-356).
- Moderators can review held comments, look up feedback by recipe, and hide
  the comment or the whole entry. Held or removed text is replaced by a
  notice; hiding the whole entry removes its rating from the count and
  average. The moderator list comes from Secret Manager; notification email
  stays disabled (KAN-356).

### Changed

- Public recipe bylines and Recipe JSON-LD keep the Google-derived author
  name instead of the classic brand override (KAN-434, deferred).
- Cookbook dependencies: Angular 22.3.2, ioredis 6.1.1, Vite 8.4.2,
  google-auth-library 11.4.0, Secret Manager 8.1.0, globals 17.15.0, css-what
  8.1.0, and the lint group (`@typescript-eslint/eslint-plugin` 8.75.0 and
  Prettier 3.10.2).
- Backend build and CI dependencies: Black 26.12.0, the uv export image
  0.13.14, and setup-uv v10.4.2.

### Fixed

- Malformed recipe JSON and invalid OAuth cancellation state return JSON 400
  (KAN-426, KAN-356).
- Signed-in feedback reads are private and not cached (KAN-356).
- Deleting a saved copy keeps its feedback by default. If the cook opts to
  delete both, the server does so in one transaction and rejects a stale
  retry rather than deleting newer feedback (KAN-356).
- When a session expires, feedback and Kitchen prompt for Google sign-in
  instead of hiding the feedback panel or proceeding with a stale delete
  (KAN-356). This also covers submitting or deleting feedback on the recipe
  page, with sign-in returning to eligible saved copies even without a slug.
- Feedback responses and moderator queues stay scoped to the current
  session. The rating choices fit narrow phones, and moderator disclosure
  and lookup controls are easier to use from the keyboard (KAN-356).
- Both the HTML and Markdown privacy policies describe in-app moderation
  and state that feedback notification email is off at launch (KAN-356).

## [staging-v0.8.8-beta] - staging, 2026-12-14

Deployed to staging as `staging-v0.8.8-beta`, with Backend `main` pinned at
`a44089518de2522508e3ce20f5dc58c627e4770f`. The immutable staging tag retains
its original `0.8.0` package metadata. No production deployment or email
configuration change.

- Scope moderation and feedback results to the current session, and offer
  Google sign-in when a feedback write returns 401. Return to the saved
  recipe's feedback after sign-in, including eligible copies without a slug.
- Fit five star choices at 320 px and clarify the moderator disclosure,
  lookup focus, and submit controls (KAN-356).

## [0.8.7-beta] - staging, 2026-12-14

Deployed to staging as `staging-v0.8.7-beta`, with Backend `dev` pinned to
`54d1e92c3a39cade4c7b498fa157cf1d49fe2c36`. This does not deploy production.

- Deleting a saved copy keeps its feedback by default. If the cook opts to
  delete both, the server does both in one transaction and rejects a retry
  that would remove newer feedback (KAN-356).
- An expired session offers Google sign-in rather than hiding the feedback
  panel or proceeding with a stale delete in Kitchen (KAN-356).
- Both versions of the privacy policy describe in-app moderation and no
  notification email at launch (KAN-356).

## [0.8.6-beta] - staging, 2026-12-11

Deployed to staging as `staging-v0.8.6-beta`, with Backend `dev` pinned to
`73c8fad65d5df1ca45eeb93dc71ba036366019fb`.

- Public recipes show each eligible cook's stars, first name and month, even
  without a comment. Held or removed comments show a short notice instead of
  their text. Hiding a whole review removes its rating and row. The 50 newest
  cook ratings are shown; the average still starts at three cooks (KAN-356).
- The feedback form now labels the optional text field “Comment (optional)”.
- Cookbook dependency updates: Angular 22.3.2, ioredis 6.1.1, Vite 8.4.2,
  google-auth-library 11.4.0, Secret Manager 8.1.0, globals 17.15.0, css-what
  8.1.0, and the lint group (`@typescript-eslint/eslint-plugin` 8.75.0 and
  Prettier 3.10.2).
- Backend build and CI updates: Black 26.12.0, the uv export image 0.13.14,
  and setup-uv v10.4.2.

## [0.8.5-beta] - staging, 2026-12-11

Deployed to staging as `staging-v0.8.5-beta`, with Backend `dev` pinned to
`6b6fb36aa7eaddb5d65ecda46843dd031682636e`. Compared with `staging-v0.8.4-beta`,
authenticated feedback reads now return `Cache-Control: private, no-store`
on the owner and moderator endpoints (Backend #516, KAN-356). The cookbook UI
and deployment configuration are unchanged.

## [0.8.4-beta] - staging, 2026-12-11

Deployed to staging as `staging-v0.8.4-beta`. This candidate pinned Backend
`dev` at `f1e87da7217c3ff2f4c6c5b50690029b79e152df`. The v0.8.0 production
release will pin the Backend `main` promotion commit.

- Moderators can look up a recipe by slug and hide an approved note or an
  active rating after reloading the page. The existing queues are unchanged.
  Rejected note text is not displayed in lookup results (Backend #512, KAN-356).
- Invalid OAuth cancellation state returns JSON 400 without clearing the
  pending sign-in session (Backend #513, KAN-356).
- Posting a feedback note reads the cook's current trust before deciding
  whether to publish or hold the note (Backend #514, KAN-356).
- The Backend pin includes the retirement of the Claude review, Gemini review,
  and scheduled Gemini triage workflows (Backend #515, ADA-30).

## [0.8.3-beta] - staging candidate, not deployed yet

Prepared for staging as tag `staging-v0.8.3-beta`: the release candidate for v0.8.0. It is not
on staging until it is deployed there, by a `staging-v0.8.3-beta` tag push or a
`staging-deploy.yml` dispatch from `dev`, and that deploy is checked by content. The last beta,
`staging-v0.8.2-beta`, ran a Backend 29 commits older. Backend pointer at `b0fbdca` (Backend
`dev`), the head the v0.8.0 promotion will take.

### Fixed

- A hidden feedback entry can no longer be approved (KAN-356). Approving its held note also
  marked the cook's account as trusted, so their later notes skipped review while the entry
  stayed hidden. The moderator now shows the entry again first. Two moderation actions on the
  same entry run one after the other (Backend `403b50c`).
- Hiding an entry revokes the cook’s trust even if another moderation request just approved
  it. The service re-reads and locks the cook’s account after locking the entry (Backend #508,
  KAN-356).

### Changed

- The action under a recipe's feedback reads "Cooked this? Sign in to add your feedback" and
  is the last row of the panel, in the filled button style. The heading reads "Cooked by 1
  person" or "Cooked by N people", notes are in quotation marks, and a link to `#feedback`
  lands with the heading clear of the top of the window (Backend #489, KAN-356).
- Production reads the feedback moderator list from the `FEEDBACK_MODERATOR_EMAILS` secret
  instead of an empty setting in `cloudbuild.yaml` (KAN-356). The list decides who can open
  `/moderation`. The secret has to exist before the v0.8.0 deploy: without it the Flask deploy
  step fails and the previous revision keeps serving. Staging is unchanged and keeps its own
  secret. Review email stays off.
- The brand author name is switched off (KAN-434; Adam, 2026-12-06). Production and staging
  set `BRAND_AUTHOR_USER_IDS=0`, a user id no account has, so the byline, the Recipe JSON-LD
  `author.name`, the browse cards and the "From the author" line all show the Google account
  name, as they do in v0.7.5. The Backend code for "Tasteslikegood - classic" ships but does
  nothing until that setting names an account. Staging had it set to `2` for the two earlier
  betas.
- Backend pointer moved from `1d22354` to `b0fbdca` (Backend `dev` tip). Besides the feedback
  changes above it carries gunicorn 27.0.1 (from 26.2.0), cachetools 8.0.2 (from
  7.2.8), ddtrace 4.17.1, google-auth 2.62.2, google-api-python-client 2.202.0,
  python-multipart 0.0.34 and pandas 3.1.1, with SQLAlchemy kept at 2.0 (2.0.57) for psycopg2;
  the uv build image 0.13.13; and CI changes that do not reach the image. The release pin is
  re-taken from Backend `main` when the promotion merges.
- The candidate includes the lockfile-only update of the indirect development dependency
  `minimatch` from 11.0.9 to 11.0.10 (cookbook #3919).

## [0.8.2-beta] - staging

On staging as tag `staging-v0.8.2-beta`, for evaluation before the v0.8.0 production release.
Backend pointer at `1d22354` (Backend `dev`). Replaces `staging-v0.8.1-beta`: the same feedback
feature, with the layout pass from Adam's staging review.

### Fixed

- Recipe feedback sits in line with the rest of the page (KAN-356). On the public recipe page
  and on a saved copy in the app, the feedback section was narrower than the page and sat at
  the left. It now spans the content column like the sections above it; note text and the form
  keep a readable width inside it. The "Cooked this? Add your feedback" link is a button, and
  the in-app panel no longer touches the footer.
- Page numbers in the browse and tag-hub header are large enough to tap on a phone: 24 by 24
  pixels at least, up from 8 by 16 (KAN-421).

### Changed

- Backend pointer moved from `6ab16cf` to `1d22354` (Backend `dev` tip). It carries the public
  half of the two fixes above (Backend #488) and Backend's Dependabot bumps since `6ab16cf`
  (Python production and development groups, Actions, the uv image, types-requests, oauthlib,
  websockets, soupsieve, opentelemetry-api), with SQLAlchemy kept at 2.0 for psycopg2.

## [0.8.1-beta] - staging

On staging as tag `staging-v0.8.1-beta`, for evaluation before the v0.8.0 production release.
Backend pointer at `0573048` (Backend `dev`). Replaces `staging-v0.8.0-beta`, which ran the same
Backend without the staging configuration below.

### Fixed

- Staging configuration for recipe feedback (KAN-356, KAN-434). Staging sets
  `BRAND_AUTHOR_USER_IDS=2`, because Adam's account is user 2 in the staging database rather
  than 1, so his recipes show "Tasteslikegood - classic" there too. The moderator list,
  `FEEDBACK_MODERATOR_EMAILS`, comes from the `FEEDBACK_MODERATOR_EMAILS_STAGING` secret, so
  `/moderation` works on staging. Review email stays off.

### Changed

- Backend pointer moved to `0573048` (Backend `dev`) for the `staging-v0.8.0-beta` staging deploy.
  Public recipe pages set ingredients and steps in Lato at 16px instead of Courier New (Backend
  #470). The moderation page loads each entry's user and recipe in the same query (`bc894f1`).
  Python production dependencies are bumped, with SQLAlchemy held at 2.0 for psycopg2 (Backend
  #467). The release pin must be re-taken from Backend `main` before `dev` → `main`.

### Added

- Recipe feedback, Phase 1 (KAN-356). A signed-in cook can post "I cooked this" on a saved copy
  of a public recipe: 1 to 5 stars, and an optional public note, "What I changed", that may wait
  for review. The author's own entry sits under "From the author" and is not counted. The public
  page shows "Cooked by N" and, from three ratings, the average. Moderators get a "Review
  feedback" page at `/moderation`. The public page's "Cooked this? Add your feedback" link
  survives Google sign-in, and a cancelled sign-in saves the recipe and offers sign-in again.
  Deleting a saved copy asks whether to keep the feedback. The privacy policy gains section 3.7.
  Backend pinned to `1038930` (the merged Backend #464).

### Internal

- The retired `gemstack` submodule is removed (KAN-494). `garrytan/gstack` covers Gemini CLI and
  Antigravity (`scripts/install-gstack.sh --host agy`), and a stale `gemstack` checkout could get in
  the way of those installs. The `gemstack/` lines in the Docker and gcloud ignore files stay, so a
  leftover directory in an older checkout is still kept out of build uploads.
- The Independent Claude review reviews stacked PRs (KAN-495). A PR stacked with `gh stack` has
  another PR's branch as its base, which the review refused as "Unexpected PR base", and its
  trigger ignored. It now follows the chain of open same-repo PRs down to `main`, `dev` or `dev/*`
  (at most 5 levels) and refuses anything else. A dispatched review restores its trusted startup
  configuration from that trunk's tip.
- The Independent Claude review is bounded, following Plaza's reforms (KAN-489). The job stops at 14
  minutes, and the review step at 8 minutes for a full review or 4 for a push. Each mode caps turns
  and budget and sets a fixed effort. Push reviews still cover only the commits since the last
  completed review (KAN-420), which a new "Record completed review" step now marks. The review
  prompt reviews directly instead of calling the code-review and security-review skills.
- Agent docs absorb rules that lived only in agent memory. RUNBOOK step 5 states when a pre-1.0
  change takes a patch or a minor bump, step 8 back-syncs as soon as the release merges and the tag
  is pushed, and step 9 adds one real-browser render (the KAN-286 unstyled-release case).
  `CLAUDE.md` covers keeping cookbook `dev` pointed at Backend `dev` and the public-repo rule, and drops a stale Flask "live concerns" line and the stale
  version note. `docs/agents/PR_LIFECYCLE.md` adds issue progress comments at each milestone.

## [0.7.5] - 2026-10-28

Backend pointer pinned at `6fa5d263eacf` (Backend `main`, promoted in Backend #458 and #459).

### Changed

- AI food photos now use `gemini-nano-banana-2.1` (Nano Banana 2.1) instead of `gemini-3-pro-image`
  (Nano Banana Pro), in the `cloudbuild.yaml` pins, the staging configs and the Backend default
  (KAN-487; Backend #457, #3796). Nano Banana 2 won a side-by-side test on staging: the image arrives
  right after the recipe, at quality close to Pro. 2.1 is its stable successor at Flash speed. Google
  deprecated `gemini-3.1-flash-image` on 2026-10-06.
- Sprint 12 refactor promoted from `chore/refactor_argon_integration` (KAN-479, S21; #3790). It splits
  large modules with no intended behaviour change: the Express server and RUM consent script (KAN-466),
  the persistence and auth services (KAN-464), the recipe and kitchen components (KAN-465), and the
  monitoring, git-workflow and PM scripts (KAN-467). On the Backend it brings the module split
  (KAN-460..463, Backend #455), atomic Valkey token transitions, a guard for a missing Google account
  id at sign-in, and a sign-in log line that records only the user id.
- Backend dependency updates since v0.7.4 (KAN-481): Pillow 13.0.0 (Backend #453), the Python
  production group with SQLAlchemy kept on 2.0, and the `uv` image.

### Fixed

- The Valkey rate-limit and backoff counters set their expiry in the same atomic step as the
  increment, and session rotation is atomic and needs a live session (KAN-483, KAN-484; Backend
  #456, #3793).

### Internal

- Dependency updates: the Angular group, linting and testing groups, `dd-trace` 6.21.0,
  `@datadog/browser-rum-slim` 7.16.0, `google-auth-library` 11.3.1, `ip-address`, and the
  GitHub Actions group.
- Sprint 12 amendments: S17–S21 added and the sprint gated on S21 (KAN-411, KAN-479, KAN-423;
  #3765, #3785).

## [0.7.4] - 2026-10-22

Backend pointer pinned at `3cdf35e6a0c7` (Backend `main`, promoted in Backend #444).

### Fixed

- A newly generated recipe shows its text and an image spinner while it is saved and while its
  image is made, instead of "Image not available" (KAN-459, #3748, #3756). The server returns the
  recipe once the image worker has claimed it.
- A recipe page or kitchen card reloaded while its image is still being made shows the spinner and
  picks up the image when it lands (KAN-459, #3760, #3761). The recipe list now reports each
  recipe's status (Backend #442), and kitchen cards use card-sized WebP images.

### Changed

- Backend takes `md4a-fastapi` 0.2.0, which adds `Vary: Accept` to both the HTML and the Markdown
  responses so shared caches keep them apart (KAN-411, Backend #438, #3753).

### Internal

- Sprint 12 charter plan, hard gate and driver, the T0 cutover map, and the Sprint 11 close-out
  (RCP-119, KAN-468, RCP-123; #3724, #3750, #3749).
- Antigravity skill discovery for agent sessions (KAN-437, #3745).

## [0.7.3] - 2026-10-20

Backend pointer pinned at `b08a1eb9368d` (Backend `main`, promoted in Backend #436).

### Added

- Recipe pages name and anchor each method step (KAN-320, Backend #433). Each step's structured
  data has a short name and a link to its `#step-N` anchor on the page, and keywords no longer
  repeat the category and cuisine tags.

### Fixed

- A model answer with no text is retried instead of using up the recipe's one permitted
  rejection (KAN-405, Backend #433). The build claim now outlasts the model call, so two workers
  cannot run the same recipe at once (KAN-406).
- A recipe generated while the startup sign-in check is still running now shows as saved
  (KAN-306). The generator waits for the check before saving its copy on the device. It only shows
  a generated recipe once the server reports it ready for this visitor's session, so the server
  already holds it and generation shows no "not saved" message, even when the device copy is
  skipped. A manual Save in that window says the changes were not saved yet.
- Agent tools refuse a declared request body over their 10 KB limit before the access check
  (KAN-407, Backend #435), so a switched-off tool or a signed-out generation call answers 413
  instead of 404 or 401. The body itself is still read only after access.
- Saves that do not reach the server now say so (KAN-333). Adding a recipe to a cookbook or
  removing it, and saving a manually entered recipe, show a message when the write is paused or
  the sync fails. A cookbook membership is no longer written for a recipe the server refused as a
  duplicate, and saving notes on such a recipe says the account already has it as another copy.

## [0.7.2] - 2026-10-18

Backend pointer pinned at `1eaab49c5821` (Backend `main`, promoted in Backend #431).

### Added

- Recipe pages, `/browse` and the tag hubs name the site as the schema.org `Organization`
  `publisher`, with its Facebook, Instagram and Pinterest pages in `sameAs` (KAN-433, Backend
  #430). The same Organization is the `author` of a recipe with no named owner; a named owner
  stays the `Person` author. This matches the profiles `/` and `/about` named in 0.7.1.

### Fixed

- An oversize upload now gets the 413 even when Flask answers before reading the body
  (KAN-428). Express holds an answer that arrives before the request body has ended. If the
  body ends within 1 MB, the answer is relayed unchanged. If the body goes past 1 MB, the answer
  is dropped and the client gets the 413. If the client leaves while an answer is held, the
  request to Flask is closed. Requests whose body Flask reads in full are not affected.

### Security

- The model refresh route, `/api/models/refresh`, is no longer registered and answers 404
  (KAN-403, RCP-166, Backend #429). Nothing in the Angular app called it.

## [0.7.1] - 2026-10-18

Backend pointer pinned at `213f301e1a8d` (Backend `main`, unchanged from 0.7.0).

### Added

- `/about` and `/privacy-policy` answer a request that names `text/markdown` in `Accept` with
  hand-written Markdown, the same way `/` does (KAN-431). Browsers, and requests that send only a
  wildcard, still get the HTML page; both answers carry `Vary: Accept`. A test keeps each
  Markdown file's headings, and the privacy policy's "Last updated" date, the same as its HTML
  page. `llms.txt` lists the two pages.
- The site's Facebook (`facebook.com/tasteslikegood.org`), Instagram (`instagram.com/tasteslikegooddotorg`) and Pinterest (`pinterest.com/tasteslikegood`) pages are named as the Organization's `sameAs` in the structured data of `/` and `/about`, and linked from the About page.

### Fixed

- A request whose body Flask did not read no longer leaves the connection stuck (KAN-428). When
  Flask answers before the body ends, Express sends that answer with `Connection: close`, so the
  client does not reuse the connection, stops forwarding, and counts the rest against the 1 MB
  limit; past the limit it closes the connection, even after the answer has finished, since the
  answer already sent cannot become a 413. Before, the unread rest stayed on a connection the
  client then reused, and its next request got no answer.

## [0.7.0] - 2026-10-18

Backend pointer pinned at `213f301e1a8d` (Backend `main`, promotion #427).

### Added

- AI crawlers are named in `robots.txt`, with a `Content-Signal` line (search, AI input and AI
  training allowed); `/llms.txt` describes the site for language models, and the home page sends a
  `Link` header pointing to it (KAN-395).
- The public pages are served as Markdown to a request that sends `Accept: text/markdown`
  (KAN-397). Flask converts `/browse`, the category hubs and `/r/<slug>` pages with md4a, keeping
  the page content and dropping the site header and navigation; Express serves the home page from
  `server/public/home.md` with the newest-recipes links. Every answer varies on `Accept`. Backend
  takes `md4a-fastapi` 0.1.0 from PyPI instead of a GitHub archive (KAN-411).
- An OpenAPI description of the public read API at `/api/public/openapi.json`, and an API catalog
  at `/.well-known/api-catalog` that links to it (KAN-398).
- A read-only MCP endpoint at `/mcp` over the published recipes, with `search_recipes` and
  `get_recipe` (KAN-399). Express proxies it to Flask and lists it in the API catalog. A request
  runs at most one tool call.
- An agent tool layer in Flask at `/api/agent/tools`, with one switch per offering and one access
  check (KAN-401). Production sets the switches explicitly: read tools on, text and image
  generation off.

### Changed

- Request bodies are capped (KAN-408). Express refuses a body whose declared length is over 1 MB
  with a JSON 413 before sending anything to Flask. A streamed body is counted as it is forwarded,
  and the request to Flask is cut off when it passes 1 MB, so Flask never receives more than that;
  the client gets the 413 unless Flask has already answered (KAN-428 tracks that case). Flask
  refuses a body over 2 MB as a backstop.
- The recipe metadata engine records a model answer that failed its checks, so the same content
  is not sent to the model again (KAN-393).
- Backend Python dependencies: google-genai 2.30.1, google-auth 2.62.0, google-cloud-storage
  3.17.0, ddtrace 4.15.6 (security fix) and SQLAlchemy 2.0.55. SQLAlchemy stays below 2.1 until
  the Postgres driver moves to psycopg 3 (KAN-425).
- Frontend dependencies: the Angular group, Express 5.3.0, Vite, dd-trace 6.20.1,
  google-auth-library 11.3.0 and @google-cloud/secret-manager 7.2.0.

### Removed

- The legacy file-based routes `/generate_image/<filename>`, `/regenerate_image/<filename>` and
  `/report_recipe/<filename>` (KAN-403, KAN-409). They belonged to the old server-rendered UI and
  were reachable through `/api` without sign-in; they now return 404.

## [0.6.2] - 2026-10-12

Backend pointer pinned at `95cbe1044cc4` (Backend `main`, promotion #405).

### Added

- A second pass on the server writes the search title and meta description for public recipe
  pages (KAN-388). It runs after the recipe is saved and does not change the generated recipe.
  A rule version adds "Recipe" and the site name where 60 characters allow, and ends a long
  description at a sentence. A model rewrite replaces it only when it passes the length limits
  and a keyword guard. Versions are kept in a new table, `recipe_metadata` (migration
  `d9b3e7a1c5f4`). A page with no metadata renders as before.
- Pub/Sub topic `recipe-metadata` and its push subscription to `/api/worker/metadata` in
  `scripts/gcloud/setup_pubsub.sh`, the endpoint updater, the monitoring defaults and the local
  emulator (KAN-388). The script is run by hand after this release is live; until then pages
  keep the titles they have.

### Fixed

- Card thumbnails are sized to the card, at a width of 600 px (KAN-371).
- Pinterest pins made from a landscape photo are cropped to a square before padding (KAN-387).

## [0.6.1] - 2026-10-12

Backend pointer pinned at `e3e86a2ac471` (Backend `main`, promotion #399).

### Changed

- The site name is written one way, "Tasteslikegood.org", wherever it is shown (KAN-374): page
  titles, social-card and structured-data names, the about and privacy pages, and the footers.
  The second name is "VeganGenius Chef" throughout. The home page title drops "Free" to stay
  within 60 characters: "AI Vegan Recipe Generator & Cookbook | Tasteslikegood.org".
- The site name in the footer's copyright line links to the home page (KAN-374), in the app and on
  the about and privacy pages. The link comes from `footerBrand` in `src/site-nav.json`.

### Fixed

- The wait for a recipe, and for its image, no longer ends with an error on one failed status
  request (KAN-379). A dropped connection, a 502 or a 429 is retried; the wait ends only after
  five failed requests in a row, or at once when the recipe no longer exists.
- The wait for a recipe gives up after five minutes with a message, as the image wait already
  did (KAN-380). A generation that died used to leave "Cooking..." on screen until the tab was
  closed. Status requests no longer overlap behind a slow response.
- Submitting the generator again while a recipe is cooking no longer starts a second generation
  (KAN-376). The button was already disabled; the Enter key was not.
- The generator still shows "Cooking..." after you leave it and come back mid-generation
  (KAN-377), instead of an idle Generate button that could start another one.
- A recipe that finishes generating after you have opened a different recipe no longer replaces
  the one on screen (KAN-378). It is saved, and a message says it is ready in My Kitchen. A
  generation that fails while you are elsewhere is reported the same way.
- My Kitchen no longer lists or counts a recipe that never finished generating (KAN-381, Backend
  #398). The "Generating..." placeholder, and a row left behind by a failed generation, stay out
  of the list and the recipe count; a recipe appears once it is ready.

## [0.6.0] - 2026-10-11

Backend pointer pinned at `86823f302d6d` (Backend `main`, promotion #395).

### Added

- Newest recipes on the home page (KAN-348). The home page lists the eight most recently published
  recipes as plain links in its first HTML response, under the category links. Express asks Flask
  for the list (new `GET /api/public/newest-recipes`, ordered by first publication), keeps it for
  three minutes, and writes it into the page; an unpublished recipe is gone from home within six
  minutes. If Flask has no list, the page is served as built, with its fixed recipe links.
  The list is fetched while the server starts, so the first visitor to a new instance does not wait
  for it; when Flask does not answer, the page is served as built and the list is asked for again
  after 30 seconds, behind a request.

### Fixed

- The in-app request for the newest-recipes row gives up after four seconds (KAN-348). It had no
  limit, so a stalled backend left the request open for the life of the page.
- A home page served without the newest-recipes row now asks for it in the browser (KAN-348).
  When Flask had no answer as the page was built, the app waited six minutes before asking again;
  it now asks as it starts, the same as a session that began on another page.

### Changed

- Text responses are compressed (KAN-362). Express now compresses JavaScript, CSS, HTML and JSON,
  both its own files and the pages it proxies from Flask, with Brotli or gzip as the browser
  accepts. The main bundle goes from 916 kB to about 237 kB on the wire. Images and other
  already-compressed types pass through unchanged.
- Hashed build files are cached for a year (KAN-362). `main-*.js`, `chunk-*.js`, `polyfills-*.js`
  and `styles-*.css` are served `public, max-age=31536000, immutable`; the home page itself still
  revalidates on every visit. The two `/rum/*.js` scripts keep their names across releases, so
  they get one hour.
- Flask's own stylesheets and script are cacheable (KAN-362). `/static/` URLs on the public pages
  now carry the file's content hash as `?v=`, and a URL naming the current hash is served
  `public, max-age=31536000, immutable`, on a revalidation too. They were `no-cache` before.
- The first row of thumbnails on `/browse` and the tag hubs loads at once (KAN-362). The first three
  cards are no longer lazy, and the first image shown gets `fetchpriority="high"`; the rest stay lazy.

## [0.5.9] - 2026-10-10

Backend pointer pinned at `54c004ae4203` (Backend `main`, promotions #379 and #391).

### Added

- Tag hub links on the home page (KAN-319). The home page lists the twelve recipe categories as
  plain links in its first HTML response, before the app starts, so they can be crawled and
  followed without JavaScript.
- Tag hub links in the footer (KAN-319). Every page's footer links the tag hubs between "Browse
  recipes" and "About". On `/browse`, the tag hubs and `/r/<slug>` the footer lists only the hubs
  that have enough recipes to be indexed; the app and the About and Privacy pages list all twelve.
  Backend #388.
- Recipe pages link their own hubs (KAN-349). Each `/r/<slug>` page links the tag hubs the recipe
  belongs to, under the intro and again under the tags. A hub with too few recipes to be indexed,
  and a tag that has no hub, stay unlinked. Backend #390.
- "Add to Cookbook" in the recipe view (KAN-341). The recipe view had Export and Publish and no way
  to add the recipe to a cookbook; the only route was an unlabelled icon on each kitchen card. It
  is now a labelled green button, first in the recipe's action row, and opens the same cookbook
  picker as the generator.
- Previous and Next links on public recipe pages (KAN-342). Each `/r/<slug>` page links the
  recipes either side of it in the default `/browse` order, newest first, in one compact row under
  the recipe: Previous at the left edge and Next at the right. Each link names its recipe in its
  accessible label and tooltip. Backend #377, #380 and #389.
- Page numbers in the browse header (KAN-343). `/browse` and the tag hubs repeat the page numbers
  as a small plain-text row in the header, so a reader does not have to scroll to the bottom to
  change page. Backend #377 and #380.

### Changed

- Backend dependencies updated (Dependabot: ten production packages, the development group, type
  stubs and the `uv` build image). SQLAlchemy stays on 2.0.

### Fixed

- Switching accounts (KAN-344). Logging out and signing in again landed on the same Google account,
  because the sign-in request never asked Google which account to use. The profile menu has a new
  "Switch user" link above Log Out: it logs out and then opens Google's account chooser, using the
  Backend change in Backend #378.

## [0.5.8] - 2026-10-05

Backend pointer pinned at `96a27b98c426` (Backend `main`, promotions #371 and #373).

### Added

- Kitchen filter and sort (KAN-298). A filter box narrows the open cookbook, or All Recipes, to the
  recipes whose name or tags contain every word typed, and a sort menu orders them as saved, by
  name, or quickest first. Both work on the list already loaded; nothing is fetched.
- `/browse?sort=` and `/browse?tag=` (KAN-298, Backend #365). `sort` takes `newest`, `oldest` or
  `name`; `tag` narrows the listing to recipes carrying that tag. Every URL with either key declares
  `rel=canonical` to the bare `/browse`, on every page, so filtered views are not indexed as
  duplicates. Tag hubs at `/browse/tag/<slug>` and unfiltered `?page=N` keep their own canonical. A
  Sort and Tag form sits above the grid and works without JavaScript; on phones it lines up on the
  same two columns as the cards, and Apply is a filled button with a visible keyboard focus state
  (Backend #366, #368, #369).

### Changed

- Two recipe cards per row on phones (KAN-297). In the Kitchen, the recipe list and the Recycle Bin
  start at two columns instead of one, with a tighter gap, shorter card images and smaller titles
  below the `sm` breakpoint; the Recycle Bin's Restore and Delete buttons stack there. On the public
  site, `/browse`, the tag hubs and the related recipes on `/r/<slug>` keep two columns below
  768 px, descriptions clamp to three lines, and card images request the half-width variant
  (Backend #363).
- Staging tooling defaults to `https://staging.tasteslikegood.xyz` (KAN-326): `STAGING_URL` in the
  release train's verify step and `FRONTEND_URL` in `deploy-staging.sh`.

### Security

- Publication and provenance of recipes are server-owned (KAN-329, KAN-328, KAN-330;
  GHSA-48gm-m2wj-96xh, GHSA-8744-3qm2-c4x8). Only a recipe the generation worker finished can be
  published, its generated content is locked against client rewrites, and the JSON import is
  removed; export drops the server-owned fields. A publish-state audit job
  (`flask-backend-publish-audit`) and a recipe write pause in Express (`RECIPE_WRITE_PAUSE=1`)
  support the one-time cutover.

## [0.5.7] - 2026-10-02

Backend submodule pointer moves `8230544ca863` → **`cd8ac887ea09`** (Backend `main`, promotion #361,
back-sync #362); no migration changes. Ships Sprint 10 S19 (Valkey IAM token refresh on the request
path, KAN-318) and the analytics-choice banner fix (KAN-322). The Flask redeploy restarts the RCP-98
T1 production window.

### Fixed (Backend)

- Valkey IAM token refresh moves onto the request path (KAN-318, Backend #360). Inside the 5-minute
  expiry margin, the next request that touches the cache refreshes the token on its own CPU,
  single-flight; the background thread is only the idle safety net. A token swap no longer closes
  connections other requests are reading: the swap runs under redis-py's pool lock, idle
  connections are dropped and in-use ones are marked to reconnect on release. This removes the
  "I/O operation on closed file" errors behind the only cache failures since v0.5.5.

### Changed

- The analytics-choice banner shows the visitor's current choice (KAN-322). Reopened from "Analytics
  choice", it states the choice in effect on its own line and marks the matching button
  `aria-pressed` with a visible "✓ current" tag (a ring alone was ambiguous next to the focus ring on
  "No thanks"); either button now confirms the choice in a short status message, mounted empty and
  filled a moment later so screen readers announce it, and carried across the reload a withdrawal
  triggers (one-shot `sessionStorage` key `tlg.analytics-notice`, documented in the privacy policy).
  The page reloads only if that confirmation was stored. On the next page the key is consumed even
  when analytics config is off or fails; it is shown once, and only after it was successfully removed, and not if
  another tab has since changed the choice. A script that finishes loading after
  a withdrawal stays recoverable, so a later "Allow analytics" on the same page starts it. The consent
  gate is unchanged.

## [0.5.6] - 2026-10-02

Backend submodule pointer moves `52c652e0c3e4` → **`8230544ca863`** (Backend `main`, promotions #355 and #358,
back-syncs #356 and #359); no migration changes. Ships Sprint 10 S7 (numbered SSR pagination), S20 (breadcrumbs
stay on their own side of auth) and S12 (workflow-secrets gate), plus dependency bumps. No Valkey
change: the Flask redeploy restarts the RCP-98 T1 production window.

### Added

- Numbered SSR pagination on `/browse` and the tag hubs (KAN-296, Backend #350). `?page=N` pages are
  self-canonical with numbered links; `?page=1` 301s to the bare URL; a page past the last, a
  non-canonical spelling (`?page=02`, `?page=+2`) or a repeated `page` key is a 404; `?page=N` survives
  the hub trailing-slash 301; an emptied later hub page is `noindex`.

### Fixed

- SPA breadcrumbs stay on their own side of auth (KAN-321). The signed-in recipe page no longer
  shows a published recipe's public SSR trail (Home → Browse → hub), whose crumbs led into `/browse`
  pages that never return to the Kitchen. In-app trails are now `My Kitchen [→ cookbook] → recipe`
  and link only to `/kitchen`, `/kitchen/<cookbookId>` and `/recipe/<id>`; the "View ↗" link stays
  the one deliberate exit to the public page. Cookbooks are routable (`/kitchen/<cookbookId>`), so
  back/forward, reload and deep links keep the selected cookbook, and "Back to Kitchen" returns to
  the cookbook the recipe was opened from. Public SSR trails and their JSON-LD are unchanged.

### Fixed (Backend)

- SQLAlchemy capped below 2.1 (KAN-324, Backend #357). Dependabot locked 2.1.1, which maps `postgresql://`
  to psycopg v3; the image ships psycopg2, so the staging migrate job failed on the first v0.5.6 pin
  (`9ed5402`). Backend CI now loads the Postgres DBAPI from the built image.

### CI

- PR gate fails when a workflow references a required secret that is not configured (KAN-300, #3585).
  `GITHUB_TOKEN` is the built-in exemption; six secrets on an explicit optional allowlist
  (`OPTIONAL_SECRETS`, each with its verified guard) report a notice instead of failing.

### Dependencies

- `dd-trace` 6.16.0 → 6.17.0, `@google-cloud/secret-manager` 7.1.0 → 7.1.1, `vite`, `@types/node`,
  and the linting group (3). GitHub Actions `actions-all` group (5, #3593).
- Backend: python-production group (4), `flake8`, `astral-sh/uv` base image, Backend actions group (3).

## [0.5.5] - 2026-10-01

Backend submodule pointer moves `5f8964bf3e8b` → **`52c652e0c3e4`** (Backend `main`, promotion #347);
no migration changes. Ships the Sprint 10 KAN-268 Valkey and image-path work that the RCP-98 T1
window measures against, plus breadcrumbs, a brand-name fix and two security bumps. The fresh 24 h
T1 window starts once this build is verified live.

### Security

- Angular framework packages 22.1.7 → 22.2.0 together (`common`, `compiler`, `compiler-cli`, `core`,
  `forms`, `platform-browser`, `router`): fixes the high-severity SSR denial of service via numeric URL in
  `@angular/router` (Dependabot #743, KAN-316). Transitive `@grpc/grpc-js` 1.14.4 → 1.14.5 (#742 high, #741 low).
  Supersedes Dependabot #3563, which bumped `@angular/router` alone against exact-version peers.
- `fast-uri` 3.1.7 → 3.1.8 (Dependabot #3562): fixes medium-severity GHSA-hrr3-gc8f-f4qj, inconsistent
  host case normalization via percent-encoded octets.

### Added

- Visible breadcrumbs in the SPA recipe detail and Kitchen views (KAN-295). A published
  recipe shows its `/r/<slug>` page's `BreadcrumbList` trail (Home → Browse → hub →
  recipe), read from `/api/recipes/public/<slug>`; that field ships in this release
  (Backend #342), and without it the trail falls back to Home → Browse → recipe. Private recipes and cookbooks run through
  My Kitchen. The markup is `nav[aria-label="Breadcrumb"] > ol`, and the current page
  carries `aria-current="page"`. From a selected cookbook, the My Kitchen crumb returns to all recipes; a
  recipe republished under the same slug refetches its trail; an empty crumb URL from the API
  falls back instead of linking home.

### Fixed

- The homepage now names the site **TastesLikeGood** in `og:site_name` and in the `WebSite` and
  `WebApplication` JSON-LD (was `Tasteslikegood.org`), with `alternateName`
  `["VeganGenius Chef", "tasteslikegood.org"]`, so Google can show a brand instead of the domain. The SSR
  pages already used `TastesLikeGood` (KAN-317).

### Backend

- **Valkey pool kept when the token is unchanged** (Backend #344, KAN-268): a scheduled refresh that
  gets back the IAM token the pool already uses republishes the expiry and keeps the pooled
  connections instead of tearing them down and re-dialling TCP+TLS+AUTH.
- **Unverified tokens are re-checked** (Backend #348, KAN-268): a new token whose PING failed is no
  longer trusted on the retry just because the metadata server returns it again; the shortcut above
  now requires a token that has passed a PING.
- **Image path** (Backend #345, KAN-268): GCS image reads drop the separate `exists()` metadata round
  trip and download directly (a missing object still returns 404). Image serving is traced end to end
  (`image.cache_read`, `image.gcs_fetch`, `image.variant_build`).
- **Refresh diagnostics** (Backend #346, KAN-268): each scheduled token refresh runs in a
  `valkey.token_refresh` root span with `wall_ms`, `thread_cpu_ms` and `token_changed`, and child spans
  for the token fetch, pool disconnect and PING, to tell CPU throttling apart from I/O.
- **Breadcrumbs field** (Backend #342, KAN-295): `/api/recipes/public/<slug>` returns the
  `breadcrumbs` trail the SPA renders.
- **Security:** `oauthlib` 3.3.1 → 4.0.0 (Backend #343, Dependabot).

## [0.5.4] - 2026-09-30

Backend submodule pointer unchanged at **`5f8964bf3e8b`** (Backend `main`); cookbook-only
release, no migration changes. Ships the Sprint 10 fixes the 72 h RUM readout (RCP-101)
depends on: real visitor IPs (KAN-307) and parsed browser/device (KAN-292). The RUM
clock starts once this build is verified live.

### Added

- `scripts/git/branch-preflight.sh` fails a branch that is behind `origin/dev`, or whose
  Backend gitlink (committed or staged) is not `origin/dev`'s pointer or a descendant of
  it, so a stale branch can no longer roll the submodule back on merge. Referenced from
  the CLAUDE.md session-start steps (KAN-303).

### Fixed

- `/favicon.ico`, `/about`, `/privacy-policy` and the SPA shell now use `sendFile` with a
  `root`, so they no longer 404 in a checkout under a dot-directory (every agent worktree
  under `.claude/worktrees/`). Production was unaffected; the two local test failures
  written off as environment noise are gone (KAN-308).

- The RUM intake proxy now forwards the visitor's `User-Agent`, so Datadog can parse
  browser, OS and device. Before, it saw Node's fetch UA and every session read "Other",
  which left no mobile/desktop split for the launch readout (KAN-292).

- Express trusted one proxy hop behind the external load balancer, so `req.ip` was the
  LB's own address for every request. Every rate limiter was one bucket shared by all
  visitors, and every RUM session was geolocated to the LB. Express now trusts Cloud Run's
  front end and, behind it, only the LB's own address (`server/trust-proxy.ts`), so a
  direct internal caller cannot pick its `req.ip` by writing `X-Forwarded-For` (KAN-307).

### Security

- Transitive npm bumps landed on `dev` during the release freeze (Dependabot):
  `brace-expansion` 5.0.9 → 5.0.12 and `ip-address` 10.4.0 → 10.7.2 (the latter is used by
  `express-rate-limit`'s IP key generator). Lockfile only; closes the moderate alerts on those two packages.

## [0.5.3] - 2026-09-29

Backend submodule pointer: **`03e6cdaa70f0` → `5f8964bf3e8b`** (Backend `main`, promotion
tasteslikegood.com#340). Carries tasteslikegood.com#336, #337, #338 and #339. No
migration changes; the `flask-backend-migrate` job is a no-op.

**Release constraints.** The SSR pages now load `/rum/consent.js` (tasteslikegood.com#339),
which only this cookbook release serves, so both halves must go live together. The prod
and staging `express-frontend` deploys now set the RUM configuration with
`--update-env-vars` (application id, client token, `DATADOG_RUM_SERVICE`,
`DATADOG_RUM_ENV`, `DATADOG_RUM_SESSION_SAMPLE_RATE=100`); this is its first run.

### Added

- **Datadog RUM behind consent, SPA + SSR (KAN-292, RCP-101).** One same-origin script,
  `/rum/consent.js`, is shared by the Angular shell and the Flask SSR pages
  (tasteslikegood.com PR), so both surfaces read one consent key
  (`tlg.analytics-consent`). Until a visitor clicks "Allow analytics" the Datadog SDK is
  not requested or initialised; the footer's "Analytics choice" button reopens the choice,
  and withdrawal stops the session. The SDK (`@datadog/browser-rum-slim`, no Session
  Replay; `sessionReplaySampleRate: 0`) is served from `/rum/` and posts to a same-origin
  intake proxy (`POST /rum/intake`) that forwards only `/api/v2/rum` batches carrying our
  client token to the us5 intake, under its own rate limit. The CSP is unchanged:
  `connect-src` and `script-src` stay `'self'`. Custom actions `recipe_view`,
  `recipe_save_click` and `recipe_saved`, plus landing referrer/UTM attribution as
  session context. Configured by `DATADOG_RUM_APPLICATION_ID`, `DATADOG_RUM_CLIENT_TOKEN`
  and `DATADOG_RUM_SESSION_SAMPLE_RATE`; RUM stays off until they are set. The privacy
  policy (sections 3.4, 3.6, 7.2, 10.3) now describes the opt-in.

### Fixed

- **Flask Valkey IAM auth no longer fails on ~51% of connects (KAN-268, RCP-98,
  tasteslikegood.com#338).** The token refresher slept a fixed 45 minutes, but the Cloud
  Run metadata server hands back cached tokens with 33–37 minutes left, so every instance
  spent ~12 minutes per cycle rejecting auth, and redis-py retried each rejection for
  ~4.4 s. Refresh now follows the token's own expiry (5 minutes early, capped at 45),
  an auth failure refreshes and retries once, and redis-py no longer retries
  `AuthenticationError`. Targets the image endpoint p95 (9.6–11 s) that sits on the
  Sprint 10 LCP exit number.
- **Kitchen delete warns for reserved slugs (KAN-291).** A never-published recipe whose
  slug holds a KAN-288 owner marker (17 private rows in production) got the plain
  Recycle Bin dialog, although deleting it makes the slug permanent. The kitchen now
  reads the list endpoint's `slug_reserved` flag (tasteslikegood.com#336) and asks for
  the irreversible type-the-slug confirmation, worded for a reserved address rather
  than a once-published page.
- **Canonical-lock delete fallback (KAN-291).** A 400 canonical-lock refusal without a
  JSON body now falls back to a refusal message, not "Check your connection and try
  again", which invited a retry that can never succeed.

### Changed

- **Header and footer nav parity (KAN-294).** One canonical link set,
  `src/site-nav.json`, now drives every page chrome: header VeganGenius Chef → `/`,
  Generator, My Kitchen, Browse; footer Browse recipes, About, Privacy Policy. The SPA
  footer renders it, `/about` and `/privacy-policy` gain the header nav and the same
  footer, and the SSR pages follow in tasteslikegood.com#337 (brand links home, a real
  My Kitchen link replaces the script-only button). `server/site-nav-parity.test.ts`
  asserts the set in the SPA header, both standalone pages and, locally, the SSR base
  template.
- `docs/seo/pinterest-research.md`: the KAN-284 pin image, pin description and
  `data-pin-*` hero attributes moved to the checked list, confirmed live on v0.5.2.

## [0.5.2] - 2026-09-28

Backend submodule pointer: **`d43b58f` → `03e6cdaa70f0`** (Backend `main`, promotion
tasteslikegood.com#333). Carries tasteslikegood.com#330, #331, #332 and #334.

**Release constraints.** The KAN-289 SPA change and the KAN-288 Backend change must go
live together: the previous SPA dropped a recipe locally even when the server refused
the delete. The `flask-backend-migrate` job adds the `retired_slug` table,
`recipe.first_published_at` and the `ix_retired_slug_recipe_id` index before the new
revision serves; make no recipe deletes, renames or unpublishes in that window.

### Added

- **A published slug is never handed to a different recipe (KAN-288, Backend #332, #334).**
  Deleting a recipe that was ever published retires its `/r/<slug>` for good, and the
  URL answers **410 Gone** instead of later serving another recipe with the same name.
  A renamed recipe's old slug redirects (302) to the current one. The API refuses
  `DELETE` of a still-published recipe with **409**. A migration backfills
  `first_published_at` and the tombstones for recipes already deleted or renamed.
- **Pinterest-ready recipe pins (KAN-284, Backend #330).** Recipe pages offer a 2:3 pin
  image (cached, blurred-pad JPEG), a keyword pin description and `data-pin-*` attributes.

### Changed

- **Landing page visual pass (KAN-287).** The Generator tab opens a new `/generate` page
  that is just the prompt box; `/` stays the indexable "Vegan Recipe Generator" landing
  page, and `/generate` gets the noindex route-neutral shell like `/kitchen`. The header
  wordmark is nav-sized with no tagline, so it no longer reads as a second title above the
  H1. "How it works" is a numbered list in the reading column instead of three cards, and
  the hero is left-aligned on mobile. Landing copy and the H1 are unchanged.
- **Confirmations before a public recipe page goes away (KAN-289).** Unpublishing opens a
  dialog with an "Unpublish this recipe anyway" checkbox, and a toast confirms the page
  is offline. A published recipe can't be deleted: the dialog says to unpublish it first,
  with no shortcut. Deleting a recipe that was ever published warns that its `/r/<slug>`
  is retired for good and says "This action is NOT reversible."; you type the slug to
  enable Delete. Never-published recipes keep the Recycle Bin confirmation.

### Fixed

- **Deleting a recipe no longer strands its public page (KAN-289).** The kitchen used to
  move a recipe to the Recycle Bin, and out of its cookbooks, before the server answered
  the DELETE. It now waits for the answer, and keeps the recipe and its cookbooks if the
  server refuses (Backend KAN-288's 409 for published recipes) or can't be reached.
  Recipes read from the API carry `first_published_at`.

### Security

- Backend `cryptography` 49.0.0 → 50.0.0 (Backend #331).

## [0.5.1] - 2026-09-28

Backend submodule pointer: unchanged at **`d43b58f`** (Backend `main`). A frontend-only patch.

Fixes v0.5.0, which went live mostly unstyled: the logo filled the viewport and the
navigation and prompt box collapsed.

### Fixed

- **The site renders styled again (KAN-286).** `@angular/build` 22.2.0 (KAN-281) changed the
  critical-CSS stylesheet swap from an `onload="this.media='all'"` attribute to an inline
  `<script>` that flips `link[data-beasties-media]` to `media="all"`. The CSP's
  `script-src 'self'` blocked that script, so the main stylesheet stayed `media="print"` and
  only the inlined critical CSS applied on screen. The CSP now allows exactly that script by
  its SHA-256 hash (`sha256-LMY6wYo…`). The dead `script-src-attr` onload hash is removed, and
  `script-src-attr` is pinned explicitly to `'none'`.

### Changed

- `npm run build` now fails when the built `dist/index.html` has lost its home-head sentinels or `<app-root>`, running the same parser the SPA catch-all uses (`server/spa-shell.ts`). A bad build fails the PR gate, the Express Docker gate and Cloud Build instead of deploying a shell that shows home-page copy on every non-home route (KAN-285).
- The SPA catch-all's 404 shell is now `Cache-Control: no-store` instead of `public, max-age=0` (KAN-285).
- Docs: the model-pin notes in `CLAUDE.md` and `.github/copilot-instructions.md` reflect that the pinned Backend now defaults to `gemini-3.8-flash`; the PRD route table lists `/browse/tag` and the 404 behaviour (KAN-285).

## [0.5.0] - 2026-09-28

Backend submodule pointer: `f64174d` → **`d43b58f`**, a **113-commit Backend delta** covering
sized image variants, internal linking, category hubs and the model default. See the Backend
section below.

The SEO release: it implements the prioritized action plan from the 2026-09-13 SEO audit
(KAN-270) — a real landing page for "vegan recipe generator", an `/about` page, crawlable
links between recipes and into curated category hubs, faster mobile heroes, and index
control on SPA-only routes — and moves the default text model to `gemini-3.8-flash`.

### Added

- **The home page is now a landing page for "vegan recipe generator"** — a visible
  `<h1>Vegan Recipe Generator</h1>`, intro copy, "How it works" and a five-question FAQ
  (with `FAQPage` JSON-LD), rendered by the generator and mirrored as static HTML inside
  `<app-root>` so the server HTML and the first paint carry it before the bundle boots.
  Title (58 chars) and description (143) fit a result line; `og:image`/`twitter:image` are a
  1200×630 JPEG instead of the SVG favicon unfurlers ignore; the dead `/?q=` `SearchAction`
  is gone; the header brand is no longer an `<h1>` and its tabs are real anchors, including
  `/browse`. `src/landing-copy.test.ts` fails if the two copies drift. KAN-272.
- **Category hub pages are reachable** — Express proxies `/browse/tag/<slug>` to Flask's
  new curated hub pages (Backend KAN-274) instead of answering with the SPA shell, and the
  route manifest classifies the prefix as SSR. KAN-274.
- **`/about` page** — who makes TastesLikeGood and why (no ads, no life story, no paywall),
  what the generator does, how to read AI-written recipes, and contact routes, with
  `AboutPage` + `Person` JSON-LD (`sameAs` GitHub; other profiles to add once confirmed).
  Served statically like the privacy policy, classified `standalone` in the route manifest,
  and linked from the app footer. KAN-272 (SEO audit C5).
- **Search Console on the gcp-monitor connector** — eight read-only `gsc_*` tools (search
  performance, period comparison, striking-distance queries, sitemaps, URL inspection, a
  bounded index-coverage sample and a weekly report) plus the `/seo-weekly-check` routine,
  so organic search can be measured without client-side analytics. Ships with the SEO audit
  (`docs/seo/SEO_AUDIT_2026-09-13.md`) this release implements. KAN-270.

### Changed

- **Default text model is `gemini-3.8-flash`** (was `gemini-3.7-flash`) in the production
  and staging `GEMINI_DEFAULT_MODEL` pins. Verified on the live API model list and through the
  worker's real generation path (JSON parse + schema validation). The image model is unchanged.
  KAN-282.
- **Dependabot auto-merge picks rebase or merge**, never squash, matching the branch
  rulesets. KAN-279.

### Fixed

- **SPA-only pages told search engines to index them** — `/kitchen`, `/recipe/<id>` and
  any unknown HTML path answered 200 with the SPA shell and `X-Robots-Tag: index, follow`,
  so crawlers saw a private per-user page, a duplicate of the public `/r/<slug>` page, and
  endless soft-404s, all canonicalised to `/`. The SPA catch-all now sends
  `X-Robots-Tag: noindex, follow` on every shell response except `/`, and answers paths
  the route manifest does not recognise with status 404 (the shell is still served, so
  Angular redirects the visitor home). Staging keeps its stricter `noindex, nofollow`.
  KAN-276.
- **gcp-monitor launcher's prebuilt-venv probe** no longer imports `pip._vendor.packaging`
  (absent from some venvs); it uses a stdlib-only check, so the hosted connector starts on a
  prebuilt venv instead of rebuilding it. KAN-280.

### Dependencies

- Vitest 5 and `@angular/build`/`@angular/cli` 22.2.0 (#3517, supersedes #3490); the
  Angular group (14 updates, #3489) and the `npm_and_yarn` group (#3488). The dead `hono`
  override is removed (#3518). KAN-281.

### Backend (`f64174d` → `d43b58f`, 113 commits)

- **Faster recipe pages on mobile** — the image route serves sized WebP variants
  (`?w=400/800/1200`, Pillow, bounded source size, cached per image version); recipe heroes
  are no longer lazy-loaded and carry `fetchpriority`, `srcset` and a preload, and browse
  cards use 400/800w variants. The full-size and variant caches, and the public `?v=` token,
  are keyed on every stored image source, so a replaced photo is never served stale, and an
  invalid stored payload is a 404 rather than a 500. KAN-271, KAN-283.
- **Recipes link to each other** — each recipe page lists up to six public recipes ranked by
  shared tags (newest as fallback), shows a visible breadcrumb with `BreadcrumbList` JSON-LD,
  and derives `recipeCategory`/`recipeCuisine` from its tags. `/browse` gains
  `CollectionPage` + `ItemList` JSON-LD, an `og:image`, and a counted title and description;
  long titles drop the site suffix and descriptions cut at a sentence boundary; `/r/<slug>/`
  301s to the canonical URL, keeping only `utm_*` and `save`. KAN-273.
- **Curated category hubs** — twelve allow-listed hubs at `/browse/tag/<slug>` (breakfast,
  dessert, high-protein…) with intro copy, JSON-LD, a hub strip on `/browse`, sitemap
  entries and the category crumb on recipe pages. Hubs with fewer than three live recipes
  are `noindex` in both the meta tag and `X-Robots-Tag`. KAN-274.
- **`/about` in the SSR footer and sitemap** (KAN-272); README links to the live site
  (KAN-277); the obsolete Pinterest `p:domain_verify` placeholder is removed, since the
  domain is verified by DNS TXT (KAN-277).
- **`config.py` text-model fallback is `gemini-3.8-flash`**, matching the deploy pins.
  KAN-282.
- Dependency bumps: the `python-production` group (14 updates, including `google-genai`
  2.25.0, SQLAlchemy 2.0.54 and ddtrace 4.15.2), Pillow 12.3.0 added, the uv Docker base
  0.12.5 → 0.12.19, and CI action versions.

---

## [0.4.13] - 2026-08-31

Backend submodule pointer: `6becf93` → **`f64174d`** — a **31-commit Backend delta** covering the Valkey response-cache restore, published-copy
image correctness, and the model-default alignment. See the Backend section below.

A caching, rate-limiting, save-correctness and recipe-lifecycle release.

### Fixed

- **IPv6 clients could bypass rate limiting entirely** — the limiter keyed on the raw
  address, so anyone with an IPv6 allocation could rotate through addresses in their own
  /56 and get a fresh budget each time. `rateLimitKeyGenerator` now masks IPv6 to its /56
  subnet via express-rate-limit's `ipKeyGenerator()`; IPv4 passes through unchanged.
  KAN-161.

- **Saving a recipe you already had reported the wrong reason** — a duplicate save (409)
  was classified as an ownership refusal, so the UI blamed permissions for something that
  was just "you already have this". Duplicate is now its own case. The duplicate toast's
  "View" link also pointed at a ghost recipe that 404'd; it now resolves to the copy you
  actually hold. KAN-241.

- **Cookbooks could appear twice in the list** — hydrate did not deduplicate by id, so a
  cookbook present in both the local and server payloads rendered as two entries.
  KAN-242.

- **Guest-to-login hydrate produced a ghost duplicate** — saving a public recipe as
  a guest then logging in left a zombie copy in localStorage. The server's merge
  correctly deleted the guest row, but `hydrate()` only compared recipe `id`s, so
  the stale copy (with a guest-assigned UUID) survived and re-merged on every sync
  cycle. The identity check now matches `sourceSlug`/`slug` in addition to `id`,
  mirroring the server's deduplication logic. KAN-265.

- **Recipe detail redirected to /kitchen on any load failure** — a transient error,
  auth race, or genuine 404 all triggered
  `router.navigate(['/kitchen'], { replaceUrl: true })`, erasing the history entry
  so Back did nothing or bounced forever. The route now renders the outcome in place
  (spinner → recipe, or an actionable message with a retry/back affordance) and
  waits for `authService.ready` before treating a miss as a real 404.
  Still-generating recipes show a "still cooking" state instead of a blank page.
  KAN-257.

- **Worker-written image metadata was never re-read after navigating away** — the
  Pub/Sub worker writes `ai_image_gcs`, `ai_metadata.image_generation`, and flips
  status fields from `pending` to `complete`, but the client only wrote back
  `ai_image_url`. Exporting a single recipe after generating an image showed stale
  pending statuses and missing fields. `refreshRecipeFromApi()` now re-reads the
  full row after the image settles. KAN-255.

- **Generator did not reset on route entry** — navigating back to `/` re-rendered
  the previous result under an empty prompt box because `clearRecipe()` fired at
  submit-time, not entry-time. Moved to the constructor so route entry starts clean
  without cancelling in-flight image generation. KAN-256.

- **Duplicate-409 cleanup could delete real recipes** — the save handler removed the
  local row on any 409, but only `SsrEntryService` creates a throwaway UUID; every
  other caller passes an `id` that references a real local row. Gated the cleanup to
  SSR entry saves only. KAN-241.

- **Case-sensitive slug comparison missed duplicates** — stored `sourceSlug`/`slug`
  values could differ in casing from the incoming slug, bypassing the pre-save dedup
  and handing a `null` View target to the 409 toast. Both lookups now normalise
  through a shared `matchesSlug()` predicate. KAN-241, KAN-250.

### Changed

- **The Valkey rate limiter now negotiates RESP3** — `server/valkey.ts` no longer pins
  `protocol: 2`. The pin was conservative rather than proven necessary: under RESP3
  ioredis authenticates via `HELLO 3 AUTH default <token>`, which sends a username, and
  Google documents Memorystore IAM auth as password-only. A refused handshake would not
  fall back to RESP2, so every replica would have degraded silently to in-memory rate
  limiting.

  Settled empirically against a copy of the production instance (Valkey 8.0.6, IAM_AUTH,
  TLS): the handshake authenticates, password-only `AUTH` still works on a RESP3
  connection, and ioredis 6.0.0 + rate-limit-redis 6.0.1 behave identically on both
  protocols. Controls confirm the instance genuinely enforces auth. One caveat is now
  recorded in the code: `default` is the **only** username the IAM module accepts, so
  RESP3 works only because ioredis injects exactly that literal. KAN-260, KAN-209.

  Because the failure mode is silent, verify after deploy that `express-frontend` logs
  a line beginning with `✅ Valkey connected for rate limiting at ` — the absence of an
  error is not evidence.

- **Production egress hardened to a two-guard steady state** — the KAN-170 Path B cutover
  (Cloud NAT + router, anonymous traffic now 404ing before it reaches the backend service,
  with the Express token/IAM factor still guarding as Path A) was applied to the live
  project and is now reflected in the repo's gcloud scripts and posture checks. KAN-176.

- **Model selection pinned in deploy config** — `GEMINI_DEFAULT_MODEL=gemini-3.7-flash`
  (text) and `GEMINI_IMAGE_MODEL=gemini-3-pro-image` (Nano Banana Pro) are now set on
  all three flask deploy steps in `cloudbuild.yaml`, rather than relying on the code
  defaults. Both were verified live against the API before landing.

  The text model moves off `gemini-3.1-pro-preview` because it is a **preview** model —
  the same retirement class that removed `imagen-4.0` and caused the KAN-243 outage.
  `gemini-3.7-flash` is GA. Note there is no GA Gemini 3.x _Pro_ text model, so this
  trades Pro tier for retirement safety.

  The image model was already GA (`gemini-3.1-flash-image`), so that half is a quality
  choice: Nano Banana Pro costs roughly 7 s more per image (16.8 s vs 9.8 s) at
  effectively identical output size (~1.05 MB). `GENAI_HTTP_TIMEOUT_MS` is 540 000 and
  the Pub/Sub ack deadline is 600 s, so neither bound is threatened, and generation is
  async so the extra time is spinner time.

  These were applied to the running production service on 2026-08-25 via
  `gcloud run services update`; setting them here is what makes them survive the next
  tagged deploy, since the deploy steps use `--set-env-vars`, which replaces the whole
  environment — KAN-248.

- **Request classification consolidated into one contract** — four unrelated
  predicates (`shouldSkipRateLimiting`, `isPageSubresource`, `isKnownCrawler`, and
  an inline API-path check) are now one `classifyRequest()` call with a
  `LIMITER_EXEMPTIONS` table declaring which request classes each limiter exempts.
  Notably, crawlers are explicitly _not_ exempted from the API limiter, a property
  that was previously true only by accident. RCP-67.

- Dependency bumps: Angular 22 group (14 updates), express-rate-limit 8.6.2 → 8.7.0,
  dd-trace 6.12.0 → 6.13.0, @types/node 26.3.0 → 26.4.0, linting group (2 updates),
  fast-uri, npm_and_yarn group (3 updates), GitHub Actions group (5 updates).

### Backend (`6becf93` → `f64174d`, 31 commits)

- **The Valkey response cache is actually wired up again** — the recipe, stats and
  collection read paths were restored to read through Valkey, and the generation and
  worker writers were added to the invalidation map so a freshly generated or
  worker-updated recipe no longer serves a stale cached body. The cache infrastructure
  had been restored earlier without any blueprint using it, which is why GH #143 was
  closed on a partial fix. Tests now pin the restored read paths against silent removal.
  KAN-151.

- **Published copies no longer inherit the source recipe's stock photo** — saving a copy
  of a published recipe persisted the source's stock image onto the copy, so unrelated
  recipes shared a photo. The inherited image is now stripped on every write path, the
  source-image fallback is gated on `is_public`, and the slug fallback is guarded against
  reused slugs. KAN-215.

- **A regenerated photo is no longer cached out of the public page** — public image URLs
  are versioned, so replacing a recipe's image invalidates the CDN/browser copy instead of
  serving the old one indefinitely. KAN-195.

- **`config.py` model defaults now match the deploy pins** — defaults moved to
  `gemini-3.7-flash` (text) and `gemini-3-pro-image` (image), and preview-model examples
  were dropped from `.env.example`. Until this landed, the `cloudbuild.yaml` env pins were
  the only thing keeping production off a preview model; they are now belt-and-braces
  rather than load-bearing. KAN-248.

- Dependency bumps: the `python-production` group (4 updates) and CI action versions.

---

## [0.4.12] - 2026-08-24

Backend submodule pointer: `197e72f` → **`6becf93`** — Backend `main`'s own tip, the
merge commit of
[#293](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/293).

**Image generation fix.** Migrated from the deprecated Imagen `generate_images` API
to Gemini `generate_content` with `response_modalities=["IMAGE"]`. The previous
`imagen-4.0-generate-001` model was not available via API key auth — only Vertex AI
supported it, silently breaking all image generation in production.

### Fixed

- **Image generation restored** — new `GEMINI_IMAGE_MODEL` env var (defaults to
  `gemini-3.1-flash-image`), `generate_content` API with null-safety guard for
  safety-blocked responses — KAN-243, Backend
  [#292](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/292),
  [#294](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/294),
  [#295](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/295)
- **Image nav-away spinner** — tracks generation at service level so navigating away
  and returning shows the spinner until generation completes; adds first-time
  generation timeout toast — KAN-243,
  [#3420](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3420)
- **Recipe text model now overridable via env** — new `GEMINI_DEFAULT_MODEL` env
  var overrides the default; unchanged fallback remains `gemini-3.1-pro-preview` —
  KAN-248, Backend
  [#292](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/292)
- **Regenerated image URL no longer persisted with its cache-buster** — the
  `?_t=<epoch>` marker is a display-only value; it is now held in
  `RecipeStateService` keyed by recipe id and applied when building the render
  URL, so `ai_image_url` stays canonical in persisted state and a later full
  save can no longer POST the client-only marker as the canonical URL — KAN-243
- **Already-saved toast fires for cross-author saves** — the "you already have this
  recipe" confirmation only appeared when the saving user was the recipe's original
  author; re-saving a recipe published by a different user now shows the toast —
  RCP-79 / TAS-3056,
  [#3416](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3416)

### Dependencies

Fourteen dependency updates ship with this release. Two majors:

- `@google-cloud/secret-manager` 6.3.0 → **7.0.0** — a direct **runtime**
  dependency —
  [#3410](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3410)
- `@hono/node-server` 1.19.13 → **2.1.1** — transitive (via
  `@modelcontextprotocol/sdk`), pulled in by the `npm_and_yarn` security group —
  [#3415](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3415)

Also: the Angular group (two rounds, 17 packages), `dd-trace` 6.8.0 → 6.11.0,
`google-auth-library` 11.0.0 → 11.0.2, `express-rate-limit` 8.6.1 → 8.6.2,
`vite` 8.2.0 → 8.2.1, plus the linting, types and GitHub Actions groups.

---

## [0.4.11] - 2026-08-12

Backend submodule pointer: `a94fac2` → **`197e72f`** — Backend `main`'s own tip, the
merge commit of
[#281](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/281).

**Sprint 7 close-out.** Three stories delivered: a server-side publish guard that
prevents saved copies from being published, Valkey/healthcheck defect-contract
fixes, and a minimal viable staging environment on Cloud Run.

### Added

- **Staging environment** — Express `X-Robots-Tag: noindex` middleware + deny-all
  `robots.txt` when `NODE_ENV=staging`, Cloud Run deploy script (`deploy-staging.sh`)
  reusing production images, Railway Postgres-backed seed-data script, and a local
  generation emulator for end-to-end testing without AI billing — KAN-182,
  [#3393](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3393),
  [#3397](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3397)
- **Saved-copy publish guard** — server-side 403 refuses publish requests for
  recipes with `origin='saved'`, SPA disables the publish toggle on saved copies,
  toast shows a link-capable refusal message — KAN-221 / RCP-74, Backend
  [#279](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/279),
  [#3391](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3391)
- **SPA catch-all rejects unknown asset-like paths** with a 404 instead of serving
  `index.html` — KAN-160,
  [#3392](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3392)

### Fixed

- **Valkey config-factory** validates `VALKEY_PORT`, corrects the Flask-side factory
  comment, and prevents silent misconfiguration — KAN-160, Backend
  [#280](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/280),
  [#3392](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3392)
- **Deploy healthcheck** probes the canonical host, uses `python3` for JSON parsing,
  and is `pipefail`-safe — KAN-160,
  [#3392](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3392)
- **Duplicate-save nag suppressed** on the save-from-public path (AC3) — RCP-74,
  [#3391](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3391)

## [0.4.10] - 2026-08-10

Backend submodule pointer: `f1219e8` → **`a94fac2`** — Backend `main`'s own tip, the
merge commit of
[#275](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/275).

**Sprint 6 close-out.** The headline is a data-correctness fix: duplicate recipe
saves are now refused by the database itself, not just by a client-side check that
a user could route around.

### Fixed

- **Duplicate recipe saves are refused at the database layer** — a partial unique
  index on `(owner, COALESCE(source_slug, slug))` rejects a second save of the same
  source recipe instead of relying solely on the SPA's client-side check — KAN-213,
  Backend [#273](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/273),
  [#276](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/276)
- **Migration dedup now runs to a fixed point, and the guest-merge collision it
  could hit is bound** — a single dedup pass could leave a fresh collision behind
  it; the migration now re-passes until none remain — KAN-223, Backend
  [#277](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/277)
- **gbrain maintenance cron no longer reports healthy runs that silently failed** —
  `run.sh` swallowed dream/extract/embed exit codes; failures in any core phase now
  propagate to the script's own exit code — KAN-97,
  [#3384](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3384)

### Added

- **Jira issues auto-transition to Done when their PR merges** — extracts KAN-###
  keys from the PR title and transitions To Do / In Progress / In Review issues;
  RCP epic keys are deliberately never auto-closed by a single contributing PR —
  KAN-97,
  [#3380](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3380)
- **Known search-engine and social-media crawlers are exempt from the page rate
  limiter** (Googlebot, Bingbot, Applebot, DuckDuckBot, YandexBot, Slurp,
  facebookexternalhit, Twitterbot, LinkedInBot, Pinterestbot, AdsBot-Google) — the
  AI endpoints keep their own limiter on `/api`; metering crawlers on the public
  SSR/HTML surface costs SEO while protecting nothing — KAN-218,
  [#3380](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3380)

### Changed

- gbrain maintenance cron upgraded v0.42.56.0 → v0.43.0.0: dreams all active
  federated sources instead of one hardcoded source, adds `embed --stale` and
  `doctor --fast` phases with health-score logging —
  [#3380](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3380)

## [0.4.9] - 2026-08-07

Backend submodule pointer: `7b6347e` → **`f1219e8`** — Backend `main`'s own tip, the
merge commit of
[#271](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/271).

**The headline is a data-correctness fix that had never reached production.** The
guest→login merge was carrying rows across without running the duplicate-recipe
check, so signing in after saving as a guest silently created duplicates. The fix
merged to Backend `dev` during Sprint 5 but sat there — `dev` is not what deploys —
and this release is the first to actually carry it to users.

### Fixed

- **Guest→login merge now runs the duplicate-recipe check (INV-1) instead of
  silently carrying rows over** — KAN-186, Backend
  [#267](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/267) +
  [#3344](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3344).
  Per-row dedup on identity keys, cookbook `recipe_ids` remapped, public guest rows
  guarded.
- **A first-time save from a public recipe page no longer creates a duplicate
  recipe** — KAN-198,
  [#3358](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3358).
  `ssrEntryGuard` invokes `handleSave` fire-and-forget, so a guard running twice for
  one `?save=<slug>` entry started two overlapping saves; both passed the dedup check
  while the cookbook was still empty and **both persisted**, and the straggler then
  re-read the row the first had just written and reported "you already have this
  recipe" after a save that had just succeeded. Repeat invocations now join the
  in-flight save.

  This was filed as KAN-156 and triaged _cosmetic, no data impact_. Writing the
  regression test owed for it is what showed the duplicate **row**; the stray toast
  was only its visible symptom.

- **`Dependency Review` no longer blocks every `vite` upgrade** — KAN-208,
  [#3357](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3357).
  `lightningcss` and its eleven platform binaries declare MPL-2.0 and were never
  license-gated, because the action only checks _added_ packages and the copy already
  in the lockfile predated the policy. Exempted per-package, mirroring `protobufjs`.
- **The `gcp-monitor` image can no longer be broken by an unpinned transitive
  resolve** — KAN-207,
  [#3356](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3356).

### Changed

- **Every commit pushed to an open PR is now reviewed** — KAN-183,
  [#3334](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3334).
  The AI review workflows excluded `synchronize`, so anything pushed after the first
  review went unreviewed, silently, on both repos.
- **A PR that orphans a `sprint-N` row now fails CI** — KAN-200,
  [#3336](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3336).
  `check_sprint_lane.sh` runs as a `pr-gate` job in `gate.needs` rather than as a
  script someone remembers to run.
- **Release-train driver: the checklist is now truthful** — KAN-138,
  [#3359](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3359) +
  [#3361](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3361).
  It declared ten steps and only ever marked four, so six read `[ ]` forever even
  once done. Marks are now derived from observable state, authoritative in both
  directions. Adds RUNBOOK step 10 and a `--bump X.Y.Z` assist that writes
  `package.json`, **both** `package-lock.json` self-references, and a CHANGELOG
  section naming the pinned SHA — refusing outright if the pointer does not yet pin
  Backend `main`.
- **`ioredis` 6 is pinned to RESP2** — KAN-209,
  [#3353](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3353).
  Not for reply shapes (`replyMode: "legacy"` keeps those identical) but for the
  handshake: under RESP3 ioredis authenticates via `HELLO` and injects a `default`
  username, which Memorystore IAM auth does not use, and a rejected AUTH is not a
  protocol-negotiation error so the automatic RESP2 fallback would not catch it.
- **Release-train driver: state checks read the local gitlink; `verify_prod` hardened**
  — KAN-211,
  [#3365](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3365) +
  [#3367](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3367).
  The driver decided the pointer via `git rev-parse origin/dev:Backend`, but a re-pin is
  staged locally and does not reach `origin/dev` until the release PR merges — so it
  could call a correctly-pinned tree wrong. Fixed at the walk-mode step-4 check (#3365)
  and in `changelog_state()` (#3367), which had reported step 5 as `section-only` on a
  CHANGELOG that named the right SHA. Both now read `:Backend` from the index, matching
  `do_bump()` in #3361. `verify_prod` switches `grep -c` → `grep -Fc` so a marker
  containing regex metacharacters matches literally, and cleans its scratch file on an
  `EXIT` trap rather than only on success.

  Three read sites still resolve the pointer from `origin/dev` — the `--status`
  display, the step-1 checklist mark, and the release-PR body. They are stale in the
  same window and are held for the next release, where the fix belongs at the single
  point that computes it rather than a fourth patch at the call site.

- Dependency upgrades — 23 bumps, including Angular 22.1.0, `vite` 8.2.0,
  `google-auth-library` 11, `ioredis` 6, and `dd-trace` 6.8.0. `@angular/build` and
  `@angular/cli` had been pinned to 22.1.2 while the rest of the family sat at 22.1.0
  — a version never published for `@angular/core` — and were aligned down to 22.1.0
  (KAN-211); `@typescript-eslint/parser` was synced to 8.66.0 to match the plugin it
  is released in lockstep with.

### Documentation

- Sprint 4 and Sprint 5 close-outs and the Sprint 5 charter (KAN-155, RCP-65).
  Sprint 5 delivered 4 of 8 with the per-day rate falling 0.67 → 0.50, recorded as a
  sizing verdict rather than smoothed over.

## [0.4.8] - 2026-07-31

Backend submodule pointer: `0de1e2b` → **`7b6347e`** — Backend `main`'s own tip,
the merge commit of
[#261](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/261), rather
than the dev-side SHA it promoted. Both have identical trees, so this pins the
same code; pinning main's own SHA is what keeps "which Backend commit is in
production?" answerable from a single ref. Carries the KAN-155 ownership-refusal
work from Backend
[#256](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/256),
[#259](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/259) and
[#261](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/261).
Single Alembic head (`e4a7b2d9c5f1`) and no new migrations in the range, so
`flask-backend-migrate` runs as a no-op.

### Fixed

- **A refused publish is no longer reported as a success** (KAN-155,
  [#3316](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3316)
  - Backend #256/#259). Publishing a recipe whose row belongs to another
    account or another guest session was refused by the server and shown to the
    user as _published_: the toggle stayed on over a row that was never written.
    The refusal now propagates as a structured outcome instead of collapsing
    into a bare `false`, the optimistic UI state reverts, and the toast says
    which refusal fired rather than blaming the network for a permission
    decision. The message also tracks the toggle direction — an unpublish that
    was refused used to report that the recipe "can't be **published**".

  Three server-side cases are distinguished, each with its own remedy: a
  different real account owns it (final); another guest session owns it (log
  in and retry — the RCP-61 stale-tab case, where retrying genuinely works);
  and an unclaimed guest row with the caller authenticated (no repair exists
  yet, so the copy does not promise that retrying helps). An unrecognised or
  missing code degrades to a generic refusal, never to success.

- **Sprint plans now reach Confluence** (KAN-187,
  [#3315](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3315)).
  The PM sync watched a hardcoded 7-file list that named a 182-byte
  `SPRINT_0_PLAN.md` stub and omitted `SPRINT_1..4_PLAN.md` — roughly 91 KB of
  real planning that had never been published, across four sprints, while
  `sync_pm_documents` reported "Sync successful" every time. Sprint plans are
  now matched by glob so future sprints need no code change, the file set is
  defined once in `scripts/pm/_canonical_pm_files.py` and imported by both the
  daemon and the SessionStart briefing hook, and the sync names how many files
  it considered so an omission is visible instead of indistinguishable from
  success.

### Security

- **`flask-backend` is no longer publicly invokable** (KAN-170/KAN-171/KAN-173,
  [#3303](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3303),
  [#3305](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3305),
  [#3307](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3307)).
  `--invoker-iam-check` is persisted in `cloudbuild.yaml` so the setting
  survives redeploys, and posture-drift detection runs on a dedicated
  read-only Workload Identity Federation identity. The detection workflow was
  previously unrunnable — no WIF provider existed — so it passed while
  detecting nothing; it is now proven to fail for the reason it exists
  (KAN-176).

### Changed

- Sprint 4 re-cut to a single lane on KAN-155, with the borrowed Monte Carlo
  forecast formally withdrawn: it was computed over KAN throughput and
  presented as a forecast for an RCP board that has run zero sprints.
- `gh-aw` bumped to v0.83.4; the MCP-gateway firewall-denial root cause is
  documented (KAN-134).

## [0.4.7] - 2026-07-27

Backend submodule pointer: `38736da` → **`0de1e2b`** (Backend `main` tip,
promoted zero-diff in Backend
[#254](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/254)).
No content delta and no new Alembic migrations, so the
`flask-backend-migrate` Cloud Run Job is a no-op this release.

**This release changes no production behaviour.** Express begins sending a
Google-signed ID token to Flask; Flask continues to accept anonymous callers
until the invoker IAM check is enabled in the separately-run KAN-170 cutover
(`docs/security/KAN-170_PUBLIC_EGRESS_REMEDIATION.md`).

### Security

- **Express now authenticates to the Flask backend with a Google-signed ID
  token** (KAN-170). `flask-backend` was anonymously invokable from the public
  internet, so `POST /api/generate` completed and billed Gemini/Imagen for
  unauthenticated callers, bypassing every Express limiter and validator. The
  deploy config could not have revealed it: `--no-allow-unauthenticated` edits
  the IAM policy, while the `run.googleapis.com/invoker-iam-disabled=true`
  annotation switches the invoker IAM check off wholesale — so the flag was
  inert and both the build config and the IAM policy read as secure.

  New `server/flask-auth.ts` mints the token (audience = the backend origin,
  cached and refreshed by `google-auth-library`) and `server/proxy.ts` sends it
  in `X-Serverless-Authorization` — deliberately not `Authorization`, which
  Cloud Run forwards unmodified and which Flask reads for `require_admin` and
  `require_pubsub_oidc`. Local development is unaffected: no token is minted
  for a non-`run.app` target, so `npm run dev` still works.

  Ships with `scripts/gcloud/kan170_{verify,path_a,path_b}.sh` (dry-run by
  default) and a runbook at
  `docs/security/KAN-170_PUBLIC_EGRESS_REMEDIATION.md`. Enabling the invoker
  check in production is a separate, staged operator step.

- **Security-scanner and posture exports are no longer committed** (KAN-171,
  [#3299](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3299)).
  A committed Security Command Center findings export published internal
  project identifiers and a list of unremediated findings in a public repo —
  a map of known-unfixed weaknesses, and one of the breadcrumbs that made the
  KAN-170 surface trivially discoverable. Removed, with an ignore rule so
  future exports stay out of git.

## [0.4.6] - 2026-07-25

Backend submodule pointer: `ff92120` → **`38736da`** (Backend `main`, promoted in
Backend [#252](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/252)).
**One new Alembic migration** (`e4a7b2d9c5f1`, chaining onto `d1e5a9c3f7b2`) —
unlike v0.4.5, the `flask-backend-migrate` Cloud Run Job does real work this
release. Head count after it applies: exactly 1.

Two production defects reported during walkthrough round 2, both of which made
ordinary browsing fail rather than any exotic path.

### Fixed

- **Reloading a recipe deep link no longer renders a blank page with a dead
  router** (KAN-159,
  [#3282](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3282)).
  `index.html` shipped no `<base>` element, and the Angular builder injects its
  bundles as bare filenames (`main-<hash>.js`). Browsers resolve those against
  the document's current _directory_, so route depth decided whether the app
  booted at all: `/` and `/kitchen` resolved `/main-<hash>.js` and worked, while
  `/recipe/<id>` asked for `/recipe/main-<hash>.js`, matched no build artifact,
  fell through to the Express SPA catch-all, and got 13KB of `index.html` back
  labelled `text/html`. Adding `<base href="/">` anchors bundle resolution at the
  site root regardless of route depth. A new `src/app-shell.test.ts` guards the
  shell by tokenizing it left-to-right, so markup merely _mentioned_ inside a
  comment can't satisfy the check.

- **Ordinary mobile browsing no longer exhausts the per-IP rate limit**
  (KAN-154,
  [#3281](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3281)).
  Two users sharing one home connection both hit
  `{"error": "Too many requests, please try again later."}` on `/browse` and on
  individual `/r/<slug>` pages — 84 × HTTP 429 on `express-frontend` after the
  v0.4.5 deploy, against 0 in the preceding 24 hours. Every subresource the
  browser fetched on its own was metered as a navigation against the same
  300 req / 15 min bucket, putting one page view at roughly 8 counted requests
  (≈37 page views per 15 minutes before lockout). Three causes, all fixed:
  static subresources are now exempt from the page limiter; `/apple-touch-icon`
  and `/apple-touch-icon-precomposed.png` are served explicitly instead of
  falling through to the catch-all as 13KB of HTML labelled `image/png` (that
  path alone was 44 of the 429s); and the page limiter now owns an `rl:page:`
  Valkey keyspace instead of sharing `rl:api:`, so browsing can no longer drain
  the `/api` budget.

### Added

- **Eighth canonical recipe: orange-chicken-style seitan** (KAN-158,
  [#3283](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3283)
  - Backend [#251](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/251)).
    The set's first Asian/takeout-style entry, already ranking top for a
    partial-slug query with its hero image intact. `is_canonical = true` makes the
    public page durable: `_guard_canonical` refuses unpublish, re-slug, and delete,
    so an indexed `/r/` page can't later turn into a 404. Schema `maxItems` and the
    SEO gate's count bound both move 7 → 8 together, so they can't disagree about
    what is valid.

- **The single-Alembic-head check is now a required merge gate** (KAN-138,
  [#3285](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3285)).
  The check already existed and was already correct — station 4 of
  `scripts/release/train-verify.sh` — but nothing ran it before a merge:
  `release-train.yml` fires only on manual dispatch and a daily cron, and
  `pr-gate.yml` had no Alembic check at all. A pointer bump onto a branched-head
  Backend therefore merged clean and surfaced on the next cron, or at deploy,
  where two heads make `flask db upgrade` refuse, fail the migrate Job, and abort
  the release with the previous Flask revision left serving. The logic moved to
  `scripts/release/alembic-heads.sh` (one implementation, shared by both callers)
  and `pr-gate.yml` gained `Backend — single Alembic head` in `gate.needs`.

## [0.4.5] - 2026-07-25

Backend submodule pointer: `50cdbbb` → **`ff92120`** (Backend `main`, promoted in
Backend [#249](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/249)).
**No new Alembic migrations** — single head unchanged, so the
`flask-backend-migrate` Cloud Run Job runs as a no-op.

### Fixed

- **Valkey IAM token refresh no longer leaves a 30-minute dead window**
  (KAN-16, Backend [#247](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/247)).
  `_refresh_loop()` caught refresh failures and then slept the full 45-minute
  interval, so a failure at t=45min let the token expire at t=60 with no further
  attempt until t=90 — every Valkey cache write failing in between (258
  `AuthenticationError`s over five days). It now retries with exponential
  backoff (30s → 60s → 120s, capped at the normal interval, reset on success).
  The client also forces RESP2, since redis-py 8.x defaults to RESP3 and rewrites
  password-only credentials to `AUTH default <token>`; that is hardening rather
  than the root cause, which remains unidentified — the underlying reason
  refreshes fail is still open.

- **SPA publish-state fix cluster** (KAN-149,
  [#3262](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3262),
  [#3263](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3263),
  [#3264](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3264)),
  from Adam's post-v0.4.4 zucchini-poppers field test:
  - The View link no longer renders a client-predicted slug that could 404
    or point at another recipe on a name collision — the client stops
    deriving slugs on publish entirely and adopts the server-minted slug
    (collision → `-N` suffix) once the sync resolves. Root cause was
    zoneless change detection: the publish flow mutated the recipe object
    in place, so neither the server's corrected slug nor the failure revert
    ever re-rendered; the flip now goes through the signal immutably.
  - Refreshing `/recipe/:id` no longer renders a blank page: the cold
    deep-link fetch treated the `GET /api/recipes/:id` row shape
    (`{…columns, data: {…blob}}`) as the recipe blob, leaving
    ingredients/instructions undefined. The KAN-139 column-over-blob merge
    is extracted into a shared `recipeFromRow` util (per #3209) used by both
    the persistence sync and the deep-link fetch.
  - Toggling publish ON no longer pushes the freshly-mounted View link
    behind the recipe image: the action rows were non-wrapping flex rows
    inside a `minmax(0, 1fr)` grid column, so the extra link overflowed
    under the adjacent `position: relative` image block; the rows now wrap.

- **An unavailable publish toggle now says why** (KAN-143,
  [#3255](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3255)).
  The reason was hidden in a `title` on a `disabled` button — unreachable by
  keyboard and unreliable on hover — so the toggle just sat there doing nothing.
  It now uses `aria-disabled` and raises a toast explaining the reason.

- **Manual-entry notes stopped being overwritten** (KAN-144,
  [#3256](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3256)).
  Manual recipes wrote user notes into the shared `notes` field, which the
  generated-recipe path also owns; they now use `personalNotes`, with existing
  entries migrated on first edit.

### Changed

- **Shared recipe logic extracted into `RecipeViewBase`** (KAN-126,
  [#3209](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3209)) —
  Generator and RecipeDetail had drifted copies of the same publish, save, and
  notes handlers.

- **Release-train verification is now a script, not a memory exercise**
  (KAN-138). `scripts/release/train-verify.sh` checks back-sync debt, promotion
  debt, the submodule pointer against Backend `main`, Alembic head count, the
  CHANGELOG section, and whether the version is already tagged — the last of
  which catches a silent failure where `release.yml` skips the tag, the Release,
  and the Cloud Build trigger while reporting success. `train-backsync.sh` opens
  the `main → dev` back-sync PRs, and a scheduled workflow runs the verifier
  daily.

### Documentation

- **Agent-instruction files single-sourced on `CLAUDE.md`** (KAN-153). The five
  tracked files had drifted into contradicting each other and, in two cases,
  into instructions that fail if followed: `GEMINI.md` told readers to
  `pip install -r requirements.txt` (deleted 2026-07-18), and
  `.github/copilot-instructions.md` directed agents to add `VITE_`-prefixed
  variables for the client bundle, which an Angular CLI build never reads.
  `AGENTS.md` is now a stub carrying only the non-Claude delta.

- Architecture docs corrected to describe Valkey's real role and the actual
  frontend/backend request flows (KAN-150).

## [0.4.4] - 2026-07-24

### Fixed

- **Publish failures are no longer silent** (KAN-104,
  [#3146](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3146)):
  titles with no ASCII letters/numbers (all-emoji, pure-CJK/Cyrillic) are
  pre-checked client-side with an explanatory toast instead of hitting the
  server's 400 silently, and a publish/unpublish that fails to sync now
  reverts _and_ tells the user (previously it only reverted).

### Security

- **Manually entered recipes can no longer be published** (KAN-140): the
  manual-entry form is unmediated free text, and the notes-abuse walkthrough
  (live-verified) showed post-publish edits reach the public page instantly.
  New Backend `origin` column ('manual' | 'generated' | 'saved', backfilled
  from the manual-entry blob signature, immutable once set) with a publish
  gate returning 400; SPA disables the toggle for manual recipes and stamps
  provenance at creation. **Notes are split into two fields**: generated
  notes are now read-only (they render on the public page) and the editor
  writes a new private `personalNotes` field that the public payload
  allowlist never exposes — closing the edit-notes-after-publish loop
  (live-verified on /r/vegan-zucchini-poppers). Requires Backend
  [tasteslikegood.com#240](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/240).

### Added

- **Scheduled image repair** (KAN-141): new deploy-only Cloud Run Job
  `flask-backend-image-repair` — detects recipes with no image bytes
  (canonical first, then published, then oldest; the blank-hero
  URL-without-bytes rows count as imageless) and enqueues regeneration
  through the existing Pub/Sub worker path, capped per run
  (`IMAGE_REPAIR_LIMIT=10`). Runs daily via a one-time Cloud Scheduler
  trigger created after the first deploy. Backend script:
  [tasteslikegood.com#241](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/241).
- **Publish state resolves to one DB row** (KAN-139,
  [#3217](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3217)):
  Backend migration adds `is_canonical` (locks the 7 curated canonical
  recipes — unpublish/re-slug/delete return 400; content edits still allowed)
  and `source_slug` (server-side mirror of the blob's `sourceSlug`,
  backfilled). SPA renders the publish toggle greyed while the initial server
  sync is pending and for copies saved from a public recipe (tooltip names
  the source page), disables it outright for canonical recipes, and disables
  delete for canonical recipes in the Kitchen. The SSR CTA's repeat-save
  dedup now waits for the server recipe list, so copies that exist only
  server-side (or with stale local blobs) are caught instead of re-saved.
  Requires the Backend pointer bump to
  [tasteslikegood.com#239](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/239).

---

## [0.4.3] - 2026-07-24

Sprint 3 saved-copy state-machine fixes: the publish toggle and the View link
can no longer disagree, and publishing a saved copy is an informed choice.
No schema migration, no Backend changes (submodule pointer unchanged).

### Fixed

- **Saved-copy view/publish state cluster** (KAN-137): the View link now
  distinguishes a recipe's own published page from the public page it was
  saved from (`publicLinkKind` — 'source' links render muted/italic with an
  explanatory tooltip, WCAG AA contrast); first publish of a saved copy asks
  for confirmation before creating a separate public page; recipes fetched
  via cold deep link no longer misreport as saved (closes
  [#3210](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3210));
  guests viewing a saved recipe get the generator's "Sign in to publish"
  affordance (closes
  [#3211](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3211))
  ([#3244](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3244)).
- **Issue Arborist workflow**: allow the safeoutputs CLI in the bash allowlist
  so the agentic workflow can report results (KAN-133,
  [#3239](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3239)).

---

## [0.4.2] - 2026-07-24

SPA architecture upgrade and Sprint 2 close-out: canonical recipe curation with
CI-gated schema, non-blocking SSR save flow, and Angular Router decomposition.
No schema migration.

### Added

- **Canonical recipes Phase 0/1**: tracked `canonical_recipes.json` schema file
  with 7 approved slugs, CI validator gate (`check_canonical_recipes.sh`), and
  `<noscript>` anchors in the home shell serving the approved set
  ([#3216](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3216),
  KAN-116).

### Changed

- **Angular Router + component decomposition**: `AppComponent` reduced from
  1095 to 75 lines. Standalone components with lazy loading (`/kitchen`,
  `/recipe/:id`), `PreloadAllModules`, flat route config in `app.routes.ts`,
  and signal-based service facades (`ToastService`, `ModalService`,
  `RecipeStateService`). Three production chunks instead of one monolith
  ([#3207](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3207),
  KAN-118).

### Fixed

- **Non-blocking SSR save guard**: `/?save=<slug>` no longer blocks initial
  navigation with async I/O — the kitchen page paints instantly while the save
  resolves in the background. Network failures show a retriable error instead of
  a false "not found" message
  ([#3214](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3214),
  KAN-118).

### Dependencies

- Angular group bumped (9 packages)
  ([#3222](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3222))
- `dd-trace` 6.4.0 → 6.6.0
  ([#3224](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3224))
- `rate-limit-redis` 5.0.0 → 6.0.0
  ([#3225](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3225))
- Linting group bumped (3 packages)
  ([#3223](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3223))
- `google-auth-library` 10.9.0 → 10.9.1
  ([#3228](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3228))
- `@google-cloud/secret-manager` 6.2.0 → 6.3.0
  ([#3227](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3227))
- GitHub Actions group bumped (8 actions)
  ([#3226](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3226))
- `body-parser` 2.2.2 → 2.3.0 (upstream CVE fix) and `brace-expansion` bumped
  ([#3212](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3212))
- Backend submodule pointer bumped `18a303a` → `cb218ab` (Backend dev→main
  promotion #236), picking up Backend docs + security/cleanup PRs (Backend
  #229, #230, #232, #233)
  ([#3230](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3230))

---

## [0.4.1] - 2026-07-20

Follow-up fix release: makes a published recipe's public page reachable from
My Kitchen for everyone, not just its publisher. No schema migration.

### Fixed

- **Public-recipe "View" link no longer requires publish rights**: the My
  Kitchen link to `/r/<slug>` was gated on being a signed-in non-guest, hiding
  it from guests and in-app-webview visitors (who cannot sign in at all).
  Visibility is now a pure function of recipe data; the publish toggle stays
  auth-gated
  ([#3195](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3195),
  KAN-119).
- **View link also resolves for copies saved from a public page**: guest-saved
  copies carry only `sourceSlug`, so the link now falls back to it (own
  published slug wins when both exist) — without this the fix above never
  fired for the guest case it targeted
  ([#3197](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3197),
  KAN-119).

---

## [0.4.0] - 2026-07-20

Discoverability and conversion release closing out Sprint 1 (KAN-110). Ends the
home-page crawl dead-end with server-rendered anchors and unblocks Google
sign-in for visitors arriving inside in-app browsers. No schema migration.

### Added

- **Server-rendered crawlable links on the home shell**: the Angular home shell
  previously served only `<app-root>` — a crawler or no-JS client hitting `/`
  found zero anchors, making the public SSR pages (`/browse`, `/r/<slug>`) a
  crawl dead-end. A `<noscript>` nav now ships in the server HTML with
  `<a href="/browse">` plus two published recipe links, without changing the
  JS-rendered UI
  ([#3185](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3185),
  TAS-2896, KAN-114).

### Fixed

- **Google sign-in no longer dead-ends inside in-app browsers**: visitors who
  arrive from Pinterest (and Instagram/Facebook/etc.) view the site inside that
  app's embedded webview, where Google blocks OAuth with
  `Error 403: disallowed_useragent`. The sign-in dialog now detects the in-app
  browser and, instead of firing a doomed consent redirect, shows an "open this
  page in Safari/Chrome to sign in" fallback with a copy-link button. Guest
  saving already works in-webview, so first-time saves are no longer blocked at
  the conversion moment
  ([#3186](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3186),
  TAS-2899, KAN-113).

---

## [0.3.9] - 2026-07-19

Stability and infrastructure release. Restores the Flask backend's shared
Valkey response cache (it had silently fallen back to a per-worker in-memory
cache), gives the backend OOM headroom, dedups the "Save to cookbook" action,
and unclips the public recipe hero on mobile. No schema migration.

### Fixed

- **Flask backend uses the shared Valkey response cache again**: the IAM Valkey
  client never trusted the Memorystore CA, so every TLS handshake failed with
  `CERTIFICATE_VERIFY_FAILED` and the backend silently fell back to a per-worker
  in-memory `SimpleCache` — no cache sharing across workers or replicas, and
  extra heap per worker. The IAM client now trusts the Memorystore CA cert and
  the Cloud Run deploy mounts the `VALKEY_CA_CERT` secret
  ([#3176](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3176),
  Backend [#222](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/222)).
- **"Save to cookbook" no longer double-fires**: a fast double-click could send
  two save requests; the action now guards against in-flight requests and the
  success toast reports what actually happened. The public-page "View" link is
  decluttered and carries `rel="noreferrer"`
  ([#3169](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3169)).
- **Public recipe hero no longer clips on mobile**: the eyebrow/title of the
  `/r/<slug>` hero was cut off on narrow viewports (Backend
  [#221](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/221),
  RCP-45).

### Changed

- **flask-backend memory headroom**: Cloud Run memory raised to **1Gi**
  ([#3173](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3173)),
  the Datadog continuous profiler disabled, and gunicorn workers now recycle on
  a max-request cap (Backend
  [#220](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/220)) —
  headroom over the flat ~84% memory baseline that risked an OOM at the 99% edge.
  Gunicorn's `--graceful-timeout` is raised to **540s** to match
  `GENAI_HTTP_TIMEOUT_MS` so a worker restart lets an in-flight Gemini/Imagen
  call finish instead of the 30s default force-killing it (Backend
  [#224](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/224)).
- **Agent / PM tooling**: new `harness-qa-loop` QA-gated harness skill plus an
  `.env.example` credentials callout
  ([#3177](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3177));
  Confluence sync hardened — md2cf storage format, 409 retry, stable page titles
  ([#3175](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3175));
  the `receiving-code-review` skill is now enforced on PR feedback
  ([#3170](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3170)).
- **Cleanup**: the dead `.continue/` config was removed after Continue was
  decommissioned
  ([#3172](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3172));
  the residual Continue Atlassian connectivity check now targets the
  streamable-HTTP MCP endpoint
  ([#3171](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3171)).

### Deploy notes

- Backend submodule pointer **`4857369` → `18a303a`**. **No new Alembic
  migration** — single head unchanged, so `flask-backend-migrate` is a no-op
  this release.
- The flask-backend Cloud Run deploy now mounts the **`VALKEY_CA_CERT`** secret
  and sets **`--memory=1Gi`**. After deploy, verify in Datadog: Valkey
  connection healthy (no `CERTIFICATE_VERIFY_FAILED`) and a per-worker heap drop
  as the response cache moves off `SimpleCache`.

## [0.3.8] - 2026-07-18

Public-site audit release. Fixes the navigation, dead-link, and SEO defects
from the tiered UX audit ([#3164](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3164)),
closes the duplicate-cookbook double-click race, and ships the consolidated
CI gate plus Backend dependency refreshes.

### Fixed

- **Apex domain now redirects to the canonical www host**: `tasteslikegood.org`
  served identical 200s to `www.tasteslikegood.org`, splitting indexing signals
  across two hosts even though every canonical URL, sitemap entry, and
  robots.txt line declares www. Express now 301s all apex paths to www (308 for
  non-GET/HEAD so method and body survive), with the redirect target re-parsed
  against the fixed canonical origin so a crafted path can never turn it into
  an open redirect ([#3165](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3165)).
- **Recipe images are no longer blocked from image crawlers**: `robots.txt`'s
  `Disallow: /api/` also swallowed every recipe hero/og:image URL; a
  longest-match `Allow: /api/recipes/*/image` line restores crawler access
  ([#3165](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3165)).
- **`/favicon.ico` serves a real image**: the path fell through to the SPA
  catch-all and returned `index.html` as `text/html`. It now serves the SVG
  favicon bytes with an `image/*` content-type and a one-day cache so repeat
  fetches stop burning the shared per-IP rate-limit budget
  ([#3165](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3165)).
- **`/browse/` (trailing slash) 301s to `/browse`** instead of falling through
  to the empty SPA shell, preserving any query string
  ([#3165](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3165)).
- **Public recipe image responses declare the content-type of their actual
  bytes** (sniffed from magic bytes instead of trusting a stored label — the
  live crawl found 8 URLs declaring `image/png` over JPEG bytes), stop
  emitting cookies/CORS headers, and carry `Cache-Control: public,
max-age=86400`. Recipe pages whose image rows have no stored bytes no longer
  render a hero/og:image that 404s (Backend
  [#217](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/217)).
- **Double-clicking "Create" no longer produces duplicate cookbooks**: the
  create button now guards against in-flight requests and sends an
  `Idempotency-Key` ([#3163](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3163));
  the server enforces a per-owner unique cookbook name with partial unique
  indexes, deduplicates existing rows by rename in migration `b7e2a9c4d1f8`,
  answers replays idempotently, and retries the guest→user login merge on
  `IntegrityError` (Backend [#216](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/216)).
- **CodeQL error-severity backlog drained**: 90 of 142 open Backend alerts
  fixed (Backend [#213](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/213)).

### Added

- **SPA → public-site navigation**: the app footer now links to
  "Browse Public Recipes" — the compiled bundle previously contained zero
  references to `/browse`
  ([#3165](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3165)).
- **`scripts/audit/crawl-links.sh`**: read-only public-site link & image crawl
  gate (sitemap + `/` + `/browse` pagination + every `/r/<slug>`; fails on any
  final status ≥ 400 or an image content-type that doesn't match the
  downloaded bytes) ([#3165](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3165)).
- **`Backend/scripts/unpublish_slugs.py`**: idempotent operator script to
  unpublish junk public slugs, syncing both the `is_public` column and the
  recipe data blob (Backend [#217](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/217)).

### Changed

- **CI consolidated to a single blocking gate** (`pr-gate`), now including an
  Express Docker image build — root-Dockerfile syntax errors surface on the PR
  instead of at release time, closing the gap that burned the v0.3.4 tag
  ([#3157](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3157),
  [#3158](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3158)).
  `dev` and `main` carry required status checks enforced by branch protection
  ([#3162](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3162)).
- **Backend image modernized**: base bumped to `python:3.13-slim` (Backend
  [#206](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/206));
  dependencies now export from `uv.lock` at build time and the tracked
  `requirements.txt` is gone (Backend
  [#215](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/215),
  [#214](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/214));
  `websockets` 16.1.1 (Backend [#209](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/209)),
  `ddtrace` 4.11.1 (Backend [#208](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/208)).
- **Docs**: Copilot instructions rewritten for the current app in both repos,
  Gemini credential-flow corrections, model-ID notes; unused `@google/genai`
  dependency removed
  ([#3154](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3154),
  [#3155](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3155),
  [#3156](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3156),
  Backend [#210](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/210),
  [#212](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/212)).

### Deploy notes

- `flask-backend-migrate` applies **`b7e2a9c4d1f8`** (per-owner unique
  cookbook-name indexes + dedup-by-rename of existing duplicate rows). Single
  Alembic head verified at the pinned Backend SHA `4857369`.
- Post-deploy operator steps (issue [#3164](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3164)):
  run `Backend/scripts/unpublish_slugs.py` in prod against the item-8 junk-slug
  list, then re-run `scripts/audit/crawl-links.sh` — expected exit 0.

## [0.3.7] - 2026-07-17

Public-URL hardening release. The recipe publish flow no longer accepts a
user-typed `/r/<slug>` address.

### Fixed

- **Removed the free-form public-slug input in My Kitchen**: the publish row
  let any text be saved verbatim as the recipe's public `/r/<slug>` address —
  an abuse vector for a stable, indexed, shareable URL (junk URLs, collisions,
  client/server slug drift). The slug is now always derived from the recipe
  title (client mirror of the server's `normalize_slug`, byte-identical and
  pinned by a 15-case parity test) and shown read-only; the server remains
  authoritative and its collision-resolved slug is reconciled back into local
  state from the save response ([#3138](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3138)).
  Follow-ups tracked in [#3146](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3146)
  and [#3147](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/issues/3147).
- **Pinterest "Save to Pinterest" button no longer creates broken pins**: the
  button on a public recipe page now renders only when the recipe has a
  genuinely fetchable image, so a recipe whose image is missing (a row with an
  `ai_image_url` but no stored bytes) no longer offers a pin whose media 404s.
  A run of broken pins to a fresh domain can trigger Pinterest's new-account spam
  heuristics. Also adds an inert `p:domain_verify` placeholder in the public
  `<head>` for domain claiming (unlocks Rich Pins). Ships via the Backend
  submodule pointer bump to `c3e4687` (Backend [#200](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/200)).
- **Pinterest pin media now matches the gated image source**: with a stale
  `ai_image_url` (bytes never stored) next to a valid stock image, the
  Pinterest button passed its render gate via the stock image but still
  shipped the dead AI URL as the pin's `media`. The share URL is now built
  from the same signal that passes the gate — the canonical image endpoint
  when stored bytes exist, else the stock image URL (Backend
  [#203](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/203),
  flagged by Copilot review on the Backend promotion PR
  [#202](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/202)).
- **Publish/unpublish now reverts cleanly when the server sync fails**: a
  failed publish toggle kept the optimistic `is_public` state in the UI and
  in localStorage even though the server never saved it. Sync failures now
  surface to `togglePublic()`, which reverts the toggle and re-persists the
  reverted state (on [#3150](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3150),
  flagged by Copilot review).

## [0.3.6] - 2026-07-15

Login fix release. Restores Google OAuth sign-in, which regressed under the
Content Security Policy shipped in v0.3.4.

### Fixed

- **Google OAuth login no longer blanks on the callback**: the OAuth callback
  returned an inline-script HTML page to perform its post-login redirect, which
  Helmet's `script-src 'self'` CSP (added in v0.3.4) blocked — leaving users on
  a blank callback page instead of signed in. The callback now issues a
  server-side 302 redirect instead of relying on client-side script. Ships via
  the Backend submodule pointer bump to `1077e42` (Backend #195, cookbook #3130).

### Changed

- **CI (internal, no runtime impact)**: added an advisory, cost-optimized
  independent Claude review workflow that reviews each PR on a cheaper, different
  model than the authoring session (#3128, #3129), plus a CI/CD refresh plan and
  specs (#3125).
- **Tooling (internal)**: automated session-start/end PM rituals via hooks
  (#3126).

## [0.3.5] - 2026-07-15

Deploy repair release. Identical in content to v0.3.4, which never reached
production: its tag-triggered Cloud Build failed while parsing the Express
Dockerfile, before any image was pushed or deployed.

### Fixed

- **Express Dockerfile parses again**: the unquoted space in
  `ENV NODE_OPTIONS=--require dd-trace/init` made Docker's parser reject the
  Dockerfile (`can't find = in "dd-trace/init"`), aborting the v0.3.4 deploy at
  the image-build step. The value is now quoted. The v0.3.4 tag is superseded
  by this release.

## [0.3.4] - 2026-07-15

Security, observability, and operations release. Adds Express-layer request
validation, enables a scoped Content Security Policy, ships Datadog telemetry
across both services, hardens the Atlassian/Confluence automation, and promotes
the Backend async-generation release line with additional release safeguards.

### Added

- **Express validates AI requests before proxying them to Flask** ([#3110](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3110)): generation and image payloads are size-limited and validated while preserving the raw request bytes for the streaming proxy, with dedicated route and validation coverage.
- **Datadog observability for the production stack** ([#3112](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3112)): the Express and Flask services run through Datadog serverless-init, emit release metadata, and receive the Datadog API key from Secret Manager. The one-shot migration job overrides that entrypoint and remains uninstrumented with no unnecessary access to the telemetry secret.
- **Reliable session logging and PM-daemon controls** ([#3105](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3105), [#3113](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3113)): adds `/wrap`, automatic pre-compaction transcript digests, a direct MCP driver, and a singleton watcher lock so concurrent agent sessions do not race to update Confluence.

### Fixed

- **Helmet now enforces a scoped Content Security Policy** ([#3109](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3109)): scripts, styles, fonts, images, connections, frames, and objects are restricted to the origins the application uses. Public SSR interactions now load from a same-origin static script so the policy does not disable modal and save controls.
- **Logs cannot be split or forged with control characters** ([#3108](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3108)): request, proxy, and error logging share one sanitizer for untrusted path and message values.
- **Backend release blockers are removed** (Backend [#193](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/193)): stops tracking a local SQLite database, preserves server-side sessions during migration, verifies Pub/Sub OIDC audiences against the exact worker URL, makes worker delivery idempotent across retries and guest-to-user ownership changes, prevents cached private images from bypassing ownership checks, binds Gemini execution to an immutable trusted plan, pins CI actions, sanitizes untrusted log values, and hardens partial SSR rendering and keyboard interaction.

### Changed

- **Atlassian automation is constrained to the canonical workspace** ([#3102](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3102)): PM scripts reject the retired service site and restrict recipe-app writes to Jira KAN/RCP, with synchronized routing documentation and an audit trail.
- **Backend submodule promoted to the v0.3.4 release candidate** (Backend [#193](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/193)): includes public SSR and image delivery, Pub/Sub recipe/image workers with retries and status polling, authenticated publishing, route-safe slugs, Datadog/Gunicorn production startup, refreshed CI, and expanded worker/API regression coverage.
- Angular 22.0.6 and related Angular tooling, Helmet 8.3.0, ESLint/TypeScript lint tooling, and GitHub Actions received their scheduled updates ([#3115](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3115), [#3116](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3116), [#3117](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3117), [#3118](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3118)).

## [0.3.3] - 2026-07-11

Stability and automation release. Fixes cookbook editing regressions, makes authenticated publishing explicit, hardens the hosted GCP monitoring connector, repairs the repository's agentic workflows, and adds active-work reflection for Jira/KAN.

### Fixed

- **Recipe editing no longer loses ingredient data** ([#3057](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3057)): the wizard preserves ingredient groups while editing, cookbook creation rejects blank names, and modal controls now have accessible labels.
- **Abandoned manual-entry rows no longer leak into later recipes** ([#3098](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3098)): closing or reopening manual recipe entry clears pending ingredient and instruction drafts before the next save.
- **Publishing is limited to signed-in users** ([#3066](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3066), Backend [#142](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/142)): guests see a clear "Sign in to publish" action instead of a control that cannot complete, while the backend rejects guest publishing and migrates previously guest-published rows safely.
- **Hosted gcp-monitor connector reliability** ([#3058](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3058), [#3060](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3060), [#3078](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3078)): secret-path routing now works with connector registration, reverse-proxy host validation no longer rejects Cloud Run traffic, and `metric_pb2` is imported consistently.
- **PM session-log configuration matches the documented environment variables** ([#3065](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3065), [#3079](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3079)): session logs target the Agent Session Logs index and receive the expected label.
- **Agentic workflows compile and run again** ([#3077](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3077), [#3091](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3091), [#3093](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3093)): Daily Repo Status uses the current gh-aw runtime, and Issue Arborist now uses the built-in GitHub token with a regenerated lock file whose frontmatter hash matches its source.
- **Backend operational endpoints are safer and accurate** (Backend [#147](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/147)): `/api/migrate` requires an admin token and `/api/status` performs a working database health probe.

### Added

- **Issue Arborist automation** ([#3089](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3089), [#3093](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3093)): periodically groups strongly related GitHub issues into parent/sub-issue relationships, with compiler-generated maintenance for expiring safe outputs.
- **Jira/KAN work reflection** ([#3080](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3080)): `npm run pm:reflect` compares the active branch, changed files, recent commits, and referenced issues with KAN/RCP, then writes board-alignment recommendations under `.agent-work/pm/`.
- **Reverse-engineered product reference** ([#3082](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3082)): documents current pages, API inventory, data model, enums, and platform behavior under `prd/`.

### Changed

- Angular 22.0.5 -> 22.0.6, `@google/genai` 2.10 -> 2.11, Vite 8.0.16 -> 8.1.4, Node types 25 -> 26, plus testing and linting patch updates ([#3000](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3000), [#3071](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3071), [#3073](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3073), [#3074](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3074), [#3075](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3075), [#3076](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3076)).
- Backend submodule `ef594bf` -> `3883f00`, adding authenticated publishing enforcement and the operational endpoint fixes above. Alembic remains on one head (`e91b47a2c5d3`).
- Repository and agent-tooling pointers were refreshed, runtime artifacts were explicitly parked/ignored, and session-start synchronization guidance was tightened ([#3068](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3068), [#3085](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3085)).

## [0.3.2] - 2026-07-05

Regression-fix release for v0.3.1: restores styling on the server-rendered public pages, makes async recipe generation retry transient model failures, and un-shadows the dynamic sitemap. Also brings the GCP monitoring MCP server to Cloud Run as an authenticated Claude connector and gates PRs targeting `dev` with the full CI suite.

### Fixed

- **Public SSR pages render styled again** ([#3047](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3047), [#3048](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3048)): Express proxied `/r/*`, `/browse`, and `/sitemap.xml` to Flask but not `/static/*`, so the SSR templates' stylesheet requests fell through to the SPA catch-all and came back as `index.html` (`text/html`) — Helmet's `X-Content-Type-Options: nosniff` then made browsers refuse to apply them, leaving every public page unstyled. `GET /static/*` is now proxied to Flask (mounted after `express.static`, so Angular build assets still win on collision). `server/index.ts` exports `app` and a `ready` promise with the listener skipped under `VITEST`/`NODE_ENV=test`, backed by new route-mounting integration tests (`server/routes.test.ts`).
- **Async recipe generation survives flaky model responses** (Backend [#141](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/141) via [#3049](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3049)): `gemini-3.1-pro-preview` intermittently returns truncated JSON, and the Pub/Sub worker was single-shot with only "Unknown error" logging — users saw "generation failed during async processing". The worker now retries transient generation failures up to `GENERATION_MAX_ATTEMPTS` (default 3) and failure records carry the real error message (validation failures wrapped as `ValidationError`). Backend submodule `b359743` → `ef594bf`.
- **Dynamic sitemap unshadowed** ([#3041](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3041)): a stale static `public/sitemap.xml` was served by `express.static` ahead of the Flask proxy route, hiding the dynamic sitemap of public recipes shipped in v0.3.1. Deleted.

### Added

- **GCP monitoring served over HTTP for Claude connectors** ([#3051](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3051), [#3052](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3052)): the gcp-monitor MCP server can now run as an authenticated Streamable-HTTP service on Cloud Run — keyless (runs as a `roles/monitoring.viewer` service account via ADC), bearer-token auth from Secret Manager, token also accepted via `?key=` query param for connector UIs without header support — with a Dockerfile and `deploy_mcp_cloud_run.sh`. Cloud routines get the monitoring tools first-class instead of shelling out to scripts.
- **gcp-monitor cloud-session resilience** ([#3043](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3043), [#3044](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3044), [#3046](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3046)): prebuilt-venv fast path so the stdio server survives cloud-routine cold starts, retries around transient PyPI timeouts in the setup script, and project MCP servers pre-approved in `.claude/settings.json` for cloud sessions.

### Changed

- **CI: pull requests targeting `dev` now run the lint/test/build gate** ([#3050](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3050)) — previously the gate only ran on pushes, so a broken PR could merge green.
- Docs: GBrain config + search guidance in `CLAUDE.md` refreshed ([#3042](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3042), [#3045](https://github.com/adamtasteslikegood/tasteslikegoodtheangularsvegancookbook/pull/3045)); `docs/MCP_GCP_MONITORING.md` expanded with the Cloud Run connector setup (§ 4.5).

## [0.3.1] - 2026-07-04

Deploy hotfix. The v0.3.0 tag was cut but its Cloud Build died in the `flask-backend-migrate` job (`ModuleNotFoundError: flask_cors`) before either service deployed — production kept serving v0.2.5 throughout. v0.3.1 is v0.3.0 plus the dependency fix; it is the release that actually ships the v0.3.0 feature set.

### Fixed

- **Backend image lost 14 runtime dependencies** (Backend [#140](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/140)): a Dependabot uv-group bump (Backend #133) regenerated `requirements.txt` — which the Dockerfile installs from — dropping flask-cors, flask-migrate, flask-sqlalchemy, alembic, psycopg2-binary, google-cloud-storage, google-cloud-pubsub, redis and more. `google-cloud-storage`/`google-cloud-pubsub`/`redis` are now declared in `pyproject.toml` (they were imported by services but never listed there), `requirements.txt` is regenerated from `uv.lock`, and a new Backend CI step fails on any future drift between the two. Backend submodule pin: `2baccf2` → `b359743`.

## [0.3.0] - 2026-07-04

Feature release: server-rendered public recipe/browse pages with a styled shell and Save-to-Cookbook flow, the Angular 22 + TypeScript 6 upgrade, GCP monitoring tooling, a production Valkey TLS fix, Atlassian/PM tooling, a repository cleanup, and a batch of dependency updates.

### Added

- **SSR recipe & browse pages with a "Save to Cookbook" CTA.** Public recipes render server-side. The CTA is a server-rendered link to `/?save=<slug>#kitchen`; `AppComponent.handleSaveFromSSR()` fetches the recipe from the new `GET /api/recipes/public/<slug>` JSON endpoint (Backend [#139](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/139)) and saves it to the guest/user cookbook through the session-aware flow (fresh id, image fields preserved), then cleans the URL. A `#kitchen` hash deep-links straight into the cookbook view (`syncViewFromLocation`).
- **Styled public shell + SEO** (Backend [#132](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/132)): `base_public.html` layout with design tokens (`tokens.css`, `recipe-site.css`), canonical/Open Graph/JSON-LD metadata, Pinterest share, and a dynamic `/sitemap.xml` of public routes.
- **Public recipe save flow** wired into the kitchen.
- **GCP monitoring MCP server + "Run System Health Check" routine** (#3008, #3020): read-only Cloud Monitoring tools covering Cloud Run, Cloud SQL, Valkey, and Pub/Sub, with an SRE health-report skill.
- **Atlassian / PM tooling.** `.pi/` Atlassian AOTA extension, session-log skill + schemas, background pm-daemon controls, and session-log publishing scripts. New `docs/PM_TOOLING.md` and `.github/CODEOWNERS`.

### Fixed

- **Production Valkey TLS trust** (#3027): Memorystore server certs chain to a Google-managed private CA, so every Express instance failed TLS verification and silently fell back to in-memory rate limiting. The new `VALKEY_CA_CERT` secret (full CA bundle, created by `scripts/gcloud/setup_valkey_ca.sh`) is passed as `tls.ca`, keeping verification enabled. Closes #163.
- **SSR save flow hardened** (#3031, Backend #139): saves from public pages no longer race the startup auth check (a stale cached authenticated session could swallow the save), keep their `ai_image_url`/`stock_image_url`, and always get a fresh id so they sync server-side. The old inline localStorage CTA (which bypassed all of this) is replaced by the server-backed flow above.

### Changed

- **Angular 21 → 22 and TypeScript → 6.0.3** (#3009), with `@angular-eslint/*` 22.x moved in lockstep.
- **Repository cleanup.** Reorganized docs, moved scripts under `scripts/git` and `scripts/pm`, removed clutter (a stray email file, Confluence JSON dumps, a GitHub-skyline STL, `scripts/output.md`, etc.), and rewrote the README.
- `.gitignore` now ignores Python virtualenvs (`scripts/pm/.venv`).
- **Backend submodule** bumped to `2baccf2`, the Backend `dev` integration tip. It carries the public recipe SSR routes + data model (`ade81bc`), the `is_public`/`slug` column sync (`3987d9a`), the Alembic status+slug head merge (`534898c`, single migration head `c60f6530f4ff`), the styled public shell + SEO (#132), the public recipe JSON endpoint + SPA-routed Save CTA (#139), removal of the failing Gemini Dispatch CI pipeline (#138), and the latest dependency bumps. Verified resolvable against `origin/dev`.

### Dependencies

- helmet 8.1→8.2, ioredis 5.10→5.11.1, google-auth-library 10.6→10.9, @google-cloud/secret-manager 6.1.1→6.2.0, globals 17.5→17.7, @types/node 25.6.0→25.6.2, vite 8.0.10→8.0.16, hono override →4.12.26 (clears two high-severity advisories), eslint 10.6, prettier 3.9.4, @typescript-eslint/eslint-plugin 8.62.
- **Major bumps:** `@google/genai` 1.50→2.x (not imported in TypeScript — version-only), `rate-limit-redis` 4.3→5.0 (API-compatible with the existing `RedisStore` usage in `server/security.ts`), `express-rate-limit` →8.5.2.
- Docker base image `node:25-alpine` → `node:26-alpine`, with CI `node-version` pinned to 26 to match; GitHub Actions group bumps.

## [0.2.5] - 2026-05-06

Hotfix on top of v0.2.4 — Google OAuth login was returning HTTP 500 for some returning users.

### Fixed

- **OAuth callback tolerates Google's scope bundling for returning users.** Backend [#128](https://github.com/adamtasteslikegood/tasteslikegood.com/pull/128). Users who had previously consented to `cloud-platform` (from an earlier deploy that requested it before commit `d85e3dd` removed the scope) were getting `{"error":"Authentication failed"}` on every login attempt — Google was bundling the previously-granted scope back into the token response, and `oauthlib`'s strict `validate_token_parameters` was raising on the scope-set mismatch (`Scope has changed from "openid userinfo.email userinfo.profile" to "openid userinfo.profile cloud-platform userinfo.email"`). Two-part fix: (1) drop `include_granted_scopes="true"` from the `/api/auth/login` authorization URL since the cookbook already requests its full scope set up front, and (2) set `OAUTHLIB_RELAX_TOKEN_SCOPE=1` at module import as defense-in-depth for accounts still carrying stale grants. Backend submodule bumped to `397ba90`.

## [0.2.4] - 2026-05-04

Bug-fix release on top of v0.2.3, plus PM tooling and docs reorganization. Corrects two UX regressions (browser back button, AI image persistence), ships the new Jira/Confluence/PR sync script that PR #2903 introduced, moves planning docs into `specs/`, and bumps the Backend submodule onto the green `dev` tip after the test-fixture fix lands.

### Fixed

- **Browser back button now restores the correct view.** `src/app.component.ts`'s `popstate` handler had its mappings inverted: returning to a `{view: 'kitchen'}` history entry switched the user to the generator (and vice versa). Pressing back from a recipe detail dropped users on the generator instead of the kitchen, and pressing back from the kitchen was effectively a no-op. The handler now mirrors the `pushState` calls in `switchView`/`viewRecipe` so back navigation matches user intent.
- **AI-generated recipe images survive a refresh.** `src/services/auth.service.ts`'s `hydrate()` now merges `ai_image_url` from localStorage into API recipe data when the backend hasn't persisted the image URL yet (Pub/Sub write hasn't landed). The merge uses a `Map` keyed by recipe id so the cost is O(n+m) instead of O(n·m).
- **Public recipes show up at `/browse`.** Backend `create_recipe()` now syncs the `is_public` and `slug` columns from the recipe payload on create, update, and migration paths, so saving a recipe as public actually flips the DB column the listing query filters on.
- **Backend test fixtures reliably bind to `:memory:`** — Backend issue [#118](https://github.com/adamtasteslikegood/tasteslikegood.com/issues/118). `tests/test_migration_backfill_slug.py` had been failing on every CI run since the SSR/data-model PR landed (`table recipe has no column named status`) because the fixture updated `SQLALCHEMY_DATABASE_URI` _after_ `create_app()` had already let Flask-SQLAlchemy latch onto the file-based dev DB. `create_app()` now accepts config kwargs that are applied before `db.init_app()`, and both the `test_migration_backfill_slug.py` and `test_public_ssr.py` fixtures use the new signature. Backend pytest is fully green again on the PR-gate workflow.
- **PM sync scripts follow the docs into `specs/`.** `sync_docs_to_confluence.py` and `scripts/pm/atlassian_pm_link.py` had their planning-doc paths still pointing at repo root; both now read from `specs/` so the Confluence sync and PM briefing pick up the canonical locations again.

### Added

- **`scripts/pm/sync_jira_confluence_status.py`** — one-shot sync that prints production-site health, open GitHub PR check status, open + recently-updated Jira issues for the `KAN` project, and Confluence pages mentioning the current release. The release version is read from `package.json` (override with `RELEASE_VERSION`); `ATLASSIAN_CONFLUENCE_PARENT_PAGE_ID` and `ATLASSIAN_CONFLUENCE_KEY_PAGES` env vars let callers retarget the workspace without editing the script.
- `scripts/pm/requirements.txt` declares the runtime deps (`requests`, `python-dotenv`).

### Changed

- **Planning docs moved from repo root to `specs/`.** `plan.md`, `roadmap.md`, `planning_notes.md`, `design-plan.md`, `SCRUM_BOOTSTRAP_AND_BOARD_PLAN.md`, `SPRINT_0_PLAN.md`, `ATLASSIAN_PM_LINK.md`. `CLAUDE.md`'s pm-daemon paths reference the new locations; the watcher in `alirez-claude-skills/pm-daemon/pm_daemon.py` matches by basename so it picked up the move automatically.
- **`AGENTS.md` rewritten for OpenCode.** Removed the gstack-specific routing block, added a `Backend submodule` "CRITICAL" section, and added pointers to the PM tooling.
- **`.gitignore`** now ignores `.claude/scheduled_tasks.lock` and `.omg/state/` (agent runtime state, not version-controlled).
- Backend submodule pointer bumped to the post-#127 `dev` tip so the cookbook ships with the test-fixture fix in place. No runtime behavior changes.

## [0.2.3] - 2026-04-30

Hotfix on top of v0.2.2 — the migrate Job couldn't reach Cloud SQL.

### Fixed

- `cloudbuild.yaml`: add `--set-cloudsql-instances=comdottasteslikegood:us-central1:vegangenius-db` to the `flask-backend-migrate` Cloud Run Job. The `DATABASE_URL` secret is configured for a Cloud SQL Unix-socket connection (`postgresql://...?host=/cloudsql/<instance>`) — without this flag the socket path doesn't exist in the Job container and SQLAlchemy falls back to localhost, failing with `OperationalError: Is the server running locally and accepting connections on that socket?`. The v0.2.2 build aborted at "Execute Migrate Job" because of this; the new Flask revision was correctly _not_ deployed (the gate worked), but no migration ran. v0.2.3 rebuilds with the corrected Job spec.

## [0.2.2] - 2026-04-30

Production hotfix: restore recipe generation and auth on tasteslikegood.org.

### Fixed

- **Database migrations now run automatically before each Flask deploy.** A new Cloud Run **Job** (`flask-backend-migrate`) wired into `cloudbuild.yaml` runs `flask db upgrade` against Cloud SQL before the Flask service is redeployed. A failing migration aborts the build so the old Flask revision keeps serving traffic. This closes the gap that caused the v0.2.0/v0.2.1 production outage: schema-changing migrations (`recipe.status`, `recipe.slug`, `recipe.is_public`) shipped without ever being applied to prod.
- **Backend submodule pointer bumped to `dev` tip (`15ba254`)**, which now contains an Alembic merge migration unifying the previously branched heads (`03da1e46c9a5` for `recipe.status` and `fc014cd27ab4` for `recipe.slug`/`recipe.is_public`). Without this merge, `flask db upgrade` would have refused to run on prod regardless of when it was called.
- `.gitmodules`: Backend submodule branch tracker fixed from `dev/backend_sub222` (deleted upstream) → `dev`. `git submodule update --remote Backend` now resolves correctly again.

### Changed

- `CLAUDE.md` and `AGENTS.md`: explicit **Branching strategy (FINAL)** section codifies `main` = release, `dev` = integration, feature branches off `dev`. New **Database migrations** section documents the Cloud Run Job and the multi-PR head-conflict policy (`flask db merge`). Release flow updated to include the migrate step. Backend submodule non-obvious pattern rewritten with the current `dev` branch and `flask db heads` check.

## [0.2.1] - 2026-04-29

Post-v0.2.0 polish: repo hygiene, Cloud Run image trimming, agent-tooling wiring. No user-facing app changes.

### Added

- `.mcp.json` registers the `pm-daemon` MCP server (from `alirez-claude-skills/pm-daemon` via `scripts/pm/run_pm_daemon.sh`) so Claude Code, Codex, and other agents auto-spawn the daemon on session start. The daemon watches plan files (`plan.md`, `roadmap.md`, `planning_notes.md`, `design-plan.md`, `SCRUM_BOOTSTRAP_AND_BOARD_PLAN.md`, `SPRINT_0_PLAN.md`, `ATLASSIAN_PM_LINK.md`) and syncs them to Confluence in the background. Deletes orphaned `auto_pm_mcp.json` (wrong filename — Claude Code reads `.mcp.json`).
- PM daemon (`alirez-claude-skills/pm-daemon`) gains recursive plan-file matching (uses `rglob`) and a `--watch-only` mode for running the watcher without MCP transport
- "Always check the `Backend/` submodule repo for PRs and changes" guidance in CLAUDE.md and AGENTS.md, with `gh pr list -R adamtasteslikegood/tasteslikegood.com` and `git -C Backend log` commands. Backend/ is roughly half the project; missed PRs there have caused integration drift on past releases.
- Cloud Build trigger regex documentation in CLAUDE.md — production deploys fire only on tags matching `^v[0-9]+\.[0-9]+\.[0-9]+$`, so pre-release tags like `v0.2.1-rc.1` or build-metadata tags like `v0.2.1+sha.abc` cannot accidentally trigger a production push.

### Changed

- Expand `.dockerignore` and `.gcloudignore` to keep planning, PM, AI/agent tooling (`.codex/`, `.gemini/`, `.junie/`, `.clawhub/`, `claude-code-tresor/`, `skills/`), Python venvs, and non-runtime submodules (`alirez-claude-skills/`, `gemstack/`) out of the Cloud Run build context. Smaller image, faster build, less surface area.
- Clean up `.gitignore`: resolve unresolved `<<<<<<<` / `>>>>>>>` merge conflict markers that had silently been there (likely a missed conflict during a previous merge from `origin/main`), dedupe entries, add Python bytecode patterns, and stop ignoring `AGENTS.md` so the agent-facing guidance is actually tracked in git.

### Fixed

- Bump `alirez-claude-skills` submodule pointer to pick up recursive plan-file watching and `--watch-only` mode in `pm_daemon.py` (was silently uncommitted in the parent for ~3 days)

## [0.2.0] - 2026-04-29

The "Anti-Recipe Site" release. Public recipes can now be shared via clean URLs that crawlers and JS-flaky in-app browsers (Facebook, Instagram) render correctly. Recipe and image generation moved off the request thread onto Pub/Sub workers, so the UI returns instantly instead of holding the connection open for 30+ seconds.

### Added

- Public recipes: toggle "Make Public" on a saved recipe and share `/r/<slug>` — server-rendered HTML with photo, ingredients, instructions, and a working CTA. Indexed by Googlebot. ([TAS-2718](https://linear.app/tasteslikegood/issue/TAS-2718))
- `/browse` index page lists every public recipe with author byline and pagination
- `slug` and `is_public` columns on recipes plus a backfill script for existing entries
- Async AI generation via Pub/Sub: `POST /api/generate` and `POST /api/generate_image` now return 202 instantly; recipes complete in the background and the UI polls for status
- `/api/worker/recipe` and `/api/worker/image` HTTP push endpoints with OIDC verification — Pub/Sub signs each push with a JWT that the endpoints validate against `PUBSUB_INVOKER_SA` before processing
- `scripts/gcloud/setup_pubsub.sh` and `scripts/gcloud/update_push_endpoints.sh` for one-time GCP infrastructure setup (topics, subscriptions, IAM, dead-letter queue)
- Branching guidance in CLAUDE.md, COPILOT.md, and GEMINI.md: always branch off `dev`, never commit directly to `dev` or `main`

### Changed

- SSR proxy routes (`/r`, `/browse`, `/sitemap.xml`) moved from `app.use()` to `app.get()` with rate limiting via `staticPageLimiter` — non-GET methods 404 cleanly, no bot POST spam reaches Flask
- "Make Public" toggle replaced with proper `<button role="switch">` + `aria-labelledby` for screen reader support and to satisfy `@angular-eslint/template/label-has-associated-control`
- `Recipe` model gains a `status` column (`pending`, `ready`, `error`) so the frontend can poll while async generation completes

### Fixed

- OAuth scope reduction: removed broad `cloud-platform` scope from user auth so the consent screen no longer triggers a Google security warning that was scaring away recipe-share recipients
- `Backend/blueprints/worker_api_bp.py` import was missing from `app.py` — the container would have crashed on startup with `NameError`
- Catch `shutdownValkey()` failures inside `createValkeyClient()` so a broken `quit()` cannot prevent reinitialization or fallback to in-memory rate limiting ([TAS-48](https://linear.app/tasteslikegood/issue/TAS-48/catch-quit-failures-before-reinitializing-valkey-client))
- On startup, clear the cached authenticated user when the Flask session is gone instead of downgrading it to guest — prevents the header showing "Sign In" while Kitchen still lists the previously authenticated user's recipes ([TAS-2725](https://linear.app/tasteslikegood/issue/TAS-2725/bug-ui-shows-logged-out-state-login-button-while-still-displaying))
- `.gitmodules` now points `gemstack` at the correct upstream (`adamtasteslikegood/gemstack`) so CI can fetch the recorded SHA

### Removed

- 38MB of stray ImageMagick PostScript dumps committed to repo root with cryptic names (`base64`, `json`, `logging`, `markdown`, `os`, `requests`, `sys`)
- Broken `dependency-submission.yml` workflow — GitHub natively detects npm dependencies from `package-lock.json` ([TAS-2713](https://linear.app/tasteslikegood/issue/TAS-2713/snapshot-github-action-failing-still))
- Standalone pull-based Pub/Sub worker scripts (`Backend/workers/recipe_worker.py`, `image_worker.py`, `run_workers.py`) — replaced by HTTP push endpoints
- Duplicate `gemstack` entry in `.gitmodules`

### Infrastructure

- Cloud Run flask-backend env vars now include `GCP_PROJECT_ID` and `PUBSUB_INVOKER_SA` so the worker endpoints know which OIDC issuer to trust
- New GCP service account `pubsub-pusher@comdottasteslikegood.iam.gserviceaccount.com` with `roles/run.invoker` on flask-backend; flask service account gains `roles/pubsub.publisher`
- Push subscriptions configured with 600s ack-deadline (Imagen takes 30-90s), exponential retry backoff, and dead-letter routing to `generation-dlq` after 5 failed deliveries

### Internal

- Mark all `inject()` service references as `readonly` across Angular components and services ([TAS-2707](https://linear.app/tasteslikegood/issue/TAS-2707/find-a-small-improvement-copy))
- Use `Number.parseInt()` instead of global `parseInt()` in `server/valkey.ts` for consistency with the rest of the codebase
- Add descriptive context to bare `console.error()` in recipe import error handler

## [0.1.0] - 2026-04-13

### Added

- Angular 21 SPA with Signals API — recipe generation, AI food photos, personal cookbook
- Google OAuth 2.0 authentication with guest-session fallback (localStorage)
- Express reverse proxy with Helmet, rate limiting (Valkey / in-memory fallback), request logging
- Flask API with modular blueprint architecture: auth, generation, recipes, collections
- AI recipe generation via Google Gemini; AI food photography via Imagen
- Cloud SQL (PostgreSQL) persistence with Alembic migrations; SQLite for local dev
- Dual-auth pattern: user OAuth credentials → server `GOOGLE_API_KEY` fallback
- Guest-to-authenticated session merge on OAuth login
- Privacy policy page at `/privacy-policy` (KAN-5)
- Valkey IAM auth with periodic token refresh and 3-second graceful shutdown timeout (KAN-16)
- `generation_api_bp` blueprint registered in Flask app (KAN-23)
- `OAUTHLIB_INSECURE_TRANSPORT` guarded behind non-production env check (KAN-29)
- `FLASK_SECRET_KEY` fail-fast on startup in production (KAN-29)
- `client_secret` removed from session cookie; injected at runtime from Secret Manager (KAN-24)
- HTTP 500 error messages sanitized — no internal details exposed to clients (KAN-24)
- Two Cloud Run services: `express-frontend` (public) and `flask-backend` (private VPC) in us-central1
- Cloud Build pipeline with SemVer image tagging (`$SHORT_SHA` + `$_VERSION`) (KAN-32)
- Deploy ordering: Flask backend deploys before Express frontend to prevent version skew (KAN-30)
- Automated CI: PR gate (`pr-gate.yml`) with lint, type-check, build, test, and CHANGELOG checks
- Automated release pipeline (`release.yml`): git tag + GitHub Release + Cloud Build on merge to main
- Branch strategy: `main` (production), `dev` (integration), `fix/KAN-XX` / `feat/KAN-XX` feature branches

### Security

- KAN-23: `generation_api_bp` blueprint registration fix (AI endpoints were unreachable)
- KAN-24: Sanitized all Flask 500 responses; removed `client_secret` from session storage
- KAN-16: Valkey shutdown timeout prevents Cloud Run SIGTERM window exhaustion
- KAN-29: `FLASK_ENV=production` activates production-only guards in Cloud Run

---
