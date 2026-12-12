# Deployment runbook — first production deploy

This is a step-by-step guide to take NovelEngine from "merged to `main`" to a
working production deployment, for someone who already has GitHub/Codespaces
Pro, Vercel, and OpenAI accounts, but has **not** yet created a Supabase
project, an Upstash Redis database, a Render account, or a Google Cloud OAuth
client. Follow it top to bottom.

**Scope decisions already made** (do not re-litigate these while deploying):

- Single environment: **production only**, no separate staging.
- No custom domain yet — use the default platform URLs (`*.vercel.app`,
  `*.onrender.com`).
- Google OAuth consent screen stays in **Testing** mode (small known user
  group, up to 100 allowlisted test users, no Google verification review
  needed).
- LLM provider is the **direct OpenAI API** (already what the code uses),
  not OpenRouter.
- Render auto-deploys the backend (web + worker) on push to `main`; Vercel
  auto-deploys the frontend on push to `main`. Both are **native platform
  behavior** once the GitHub repo is connected — no custom GitHub Actions
  deploy workflow is added or needed (see [§7](#7-github-actions--cicd)).

Target budget: roughly $20–50/month overall (Supabase free/pro tier, a small
Render instance for each of web + worker, Vercel free tier, Upstash free
tier), per `README.md`.

---

## 0 — Order of operations

Because several services depend on values from earlier steps, follow this
order:

1. [Supabase](#1-supabase) (project + DB; **Google provider configured last**,
   after step 3 produces the OAuth client)
2. [Google Cloud OAuth client](#2-google-cloud-oauth-client)
3. Back to Supabase: paste in the Google Client ID/secret from step 2
4. [Upstash](#3-upstash-redis)
5. [Render](#4-render-backend-web--worker)
6. [Vercel](#5-vercel-frontend)
7. [OpenAI](#6-openai)
8. [Smoke test](#8-end-to-end-smoke-test-checklist)

---

## 1 — Supabase

### 1.1 Create the project

1. Go to [supabase.com](https://supabase.com) → **New project**.
2. Pick an organization, name it (e.g. `novelengine-prod`), generate/save a
   strong database password, pick a region close to your Render region
   (see [§4](#4-render-backend-web--worker)), and create the project.
3. Wait for provisioning (~2 minutes).

### 1.2 Enable the `pgvector` extension

The backend creates this automatically on first boot (see
`backend/app/db/init_db.py`'s `_ensure_pgvector_extension()`, which runs
`CREATE EXTENSION IF NOT EXISTS vector` on FastAPI startup), so **no manual
step is strictly required**. To enable it manually or verify it ahead of
time:

1. Supabase dashboard → **Database** → **Extensions**.
2. Search for `vector`, toggle it on (if not already on).

### 1.3 Run the app's schema init / migrations

There is no separate Alembic/SQL migration step to run by hand. The backend
is self-migrating: `init_db()` runs on every FastAPI startup and:

- ensures the `vector` extension exists,
- creates any missing tables (`Base.metadata.create_all`),
- back-fills any columns added after a table's initial creation
  (idempotent `ALTER TABLE ... ADD COLUMN` checks).

So "running migrations" in production just means: deploy the `web` service
(step 4) pointed at this Supabase database, and its first successful startup
does the schema setup. After that first deploy, sanity-check it:

1. Supabase dashboard → **Table Editor** — confirm `novel`, `chapter`,
   `character`, `creature`, `generation_job`, `agent_log`, and
   `lore_embedding` tables exist.
2. Supabase dashboard → **SQL Editor** → run
   `select extname from pg_extension where extname = 'vector';` — confirm it
   returns one row.

### 1.4 Get connection string + keys

Supabase dashboard → **Project Settings**:

| Value | Where to find it | Used as |
|---|---|---|
| Postgres connection string | **Database** → **Connection string** → **URI** tab, "Transaction" pooler mode recommended (port 6543) for a Render web+worker setup | `DATABASE_URL` (see note below) |
| Project URL | **API** → **Project URL** | `SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_URL` |
| `anon` `public` key | **API** → **Project API keys** → `anon` `public` | `NEXT_PUBLIC_SUPABASE_ANON_KEY` |
| `service_role` key | **API** → **Project API keys** → `service_role` (⚠️ server-only, never expose to the frontend) | `SUPABASE_SERVICE_ROLE_KEY` |
| JWT secret *(older projects only — see note below)* | **API** → **JWT Settings** → **Legacy JWT Secret** | `SUPABASE_JWT_SECRET` *(optional)* |

**Note on `DATABASE_URL` format**: the backend uses SQLAlchemy with the
`psycopg` (v3) driver, so the URL must use the `postgresql+psycopg://` scheme,
not the plain `postgresql://` Supabase gives you by default. Take Supabase's
connection string and change the scheme prefix, e.g.:

```
postgresql+psycopg://postgres.xxxxx:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres
```

**Note on `SUPABASE_JWT_SECRET` and Supabase's "JWT Signing Keys"**: as of
late 2024/2025, Supabase has been migrating projects from a single shared
HS256 **JWT Secret** to asymmetric **JWT Signing Keys** (ES256 by default).
If your project's **API** → **JWT Settings** page shows a banner like
*"Legacy JWT secret has been migrated to new JWT Signing Keys"*, your
project has already moved to the new system and does **not** expose a
usable shared secret — the "key" shown there is a public/private signing
key pair, not a drop-in replacement for `SUPABASE_JWT_SECRET`.

This is fine either way — the backend auto-detects which mode to use:

- **New projects on JWT Signing Keys** (no legacy secret shown/available):
  leave `SUPABASE_JWT_SECRET` **unset** (don't set it to an empty string
  either — just omit it entirely). The backend falls back to verifying
  tokens against Supabase's public JWKS endpoint
  (`{SUPABASE_URL}/auth/v1/.well-known/jwks.json`), which only needs
  `SUPABASE_URL` (already required above) — no extra configuration.
- **Older/unmigrated projects still showing a legacy JWT Secret**: you can
  set `SUPABASE_JWT_SECRET` as before, or simply leave it unset and let the
  backend use JWKS verification instead — both work.

Don't worry about figuring out which mode your project is in: just try
`SUPABASE_URL` alone first (no `SUPABASE_JWT_SECRET`), since every Supabase
project exposes a JWKS endpoint regardless of which signing mode it uses.

### 1.5 Configure Google as an OAuth provider

**Do this after step 2** (you need the Google Client ID/secret first).

1. Supabase dashboard → **Authentication** → **Providers** → **Google**.
2. Toggle it on.
3. Paste in the **Client ID** and **Client Secret** from
   [§2](#2-google-cloud-oauth-client).
4. Copy the **Callback URL (for OAuth)** Supabase shows on this page — it
   looks like `https://<project-ref>.supabase.co/auth/v1/callback`. You'll
   need this exact URL for the Google Cloud OAuth client's authorized
   redirect URI.
5. Save.
6. Authentication → **URL Configuration**: set **Site URL** to your Vercel
   production URL (e.g. `https://novelengine.vercel.app`) once you know it
   from [§5](#5-vercel-frontend), and add
   `https://novelengine.vercel.app/auth/callback` under **Redirect URLs**
   (the app's own callback route at `frontend/app/auth/callback/route.ts`,
   which exchanges Supabase's `?code=` for a session). You can come back and
   fill this in after step 5 if you don't have the Vercel URL yet.

### 1.6 Supabase Storage — not needed

The app does **not** use Supabase Storage. Confirmed from the code: the
`GET /api/novels/{id}/export` endpoint (`backend/app/api/novels.py`) renders
Markdown/PDF content and returns it directly in the HTTP response body
(`Response(content=..., media_type=..., headers={"Content-Disposition": ...})`)
— nothing is written to a bucket. `README.md`'s architecture diagram also
documents this explicitly: `Storage (unused — exports stream directly)`.
**Skip Storage bucket setup entirely.**

---

## 2 — Google Cloud OAuth client

### 2.1 Create a Google Cloud project

1. Go to [console.cloud.google.com](https://console.cloud.google.com) →
   project picker → **New Project**.
2. Name it (e.g. `novelengine-prod`), create it, and switch to it.

### 2.2 Configure the OAuth consent screen (Testing mode)

1. **APIs & Services** → **OAuth consent screen**.
2. User Type: **External** (unless you have a Google Workspace org you want
   to restrict to — not required here).
3. App name: `NovelEngine`. User support email: yours. Developer contact
   email: yours.
4. Scopes: the defaults (`.../auth/userinfo.email`, `.../auth/userinfo.profile`,
   `openid`) are sufficient — Supabase only needs basic profile/email claims.
5. **Publishing status: keep as "Testing"** — per the decision already made,
   no Google verification review is needed since this will only be used by a
   small, known group.
6. **Test users**: add the email addresses of everyone who should be able to
   sign in while in Testing mode (Google caps this at 100). **Placeholder —
   fill in your actual test user emails here:**
   - `you@example.com`
   - `teammate@example.com`

### 2.3 Create the OAuth 2.0 Client ID

1. **APIs & Services** → **Credentials** → **Create Credentials** →
   **OAuth client ID**.
2. Application type: **Web application**.
3. Name: `NovelEngine (Supabase)`.
4. **Authorized redirect URIs**: add the exact callback URL Supabase showed
   you in [§1.5](#15-configure-google-as-an-oauth-provider):
   `https://<project-ref>.supabase.co/auth/v1/callback`

   This is **not** your Vercel app URL — Google redirects to Supabase first,
   and Supabase then redirects onward to the app's `redirectTo` (set in
   `frontend/app/login/page.tsx` as `${window.location.origin}/auth/callback`).
5. Authorized JavaScript origins: not required for this server-side OAuth
   code-exchange flow, but you can add your Vercel URL if Google's console
   complains.
6. Create. Copy the **Client ID** and **Client Secret** — go back to
   [§1.5](#15-configure-google-as-an-oauth-provider) and paste them into
   Supabase.

---

## 3 — Upstash (Redis)

1. Go to [upstash.com](https://upstash.com) → **Redis** → **Create database**.
2. Name it (e.g. `novelengine-prod`), choose a region close to your Render
   region, and leave **Eviction** off (job data shouldn't be evicted).
3. Once created, go to the database's **Details** tab and copy the
   **Redis Connection** URL in the `rediss://` (TLS) form — this is a single
   URL with embedded credentials, e.g.:

   ```
   rediss://default:<password>@<endpoint>.upstash.io:6379
   ```

   Use this as `REDIS_URL` (read by both the Render `web` and `worker`
   services — see `backend/app/core/queue.py`). The app's Redis client
   (`redis-py`) works against any Redis-compatible endpoint including
   Upstash's, with no Upstash-specific SDK required.

### Free-tier limits / when to upgrade

Upstash's free tier (as of writing) caps you at roughly 10,000 commands/day
and a small max database size, with a global max-connections limit shared
across your account. For NovelEngine specifically: each generation job does
a modest number of RQ enqueue/dequeue + status-read Redis commands (not per
LLM-token volume), so free tier is enough for light personal/small-group use.
Upgrade to a paid plan if you start seeing `ERR max requests limit exceeded`
errors in the worker logs, or once you have multiple users running frequent
generations concurrently.

---

## 4 — Render (backend: web + worker)

Both services below build from the **same** `backend/Dockerfile` image —
one running the API, the other the job worker — per `README.md`'s
"Deployment" section (chosen over serverless/Vercel because generation jobs
can run several minutes, longer than typical serverless limits, and because
Render natively supports a persistent background worker alongside a web
service from one repo).

### 4.1 Option A — click-through via the Render dashboard

1. [dashboard.render.com](https://dashboard.render.com) → **New** →
   **Web Service** → **Connect repository** → authorize/select
   `david-sim/fantasy-novel-generator`.
2. Name: `novelengine-api`. **Root Directory**: leave blank (repo root).
   **Environment**: Docker. **Dockerfile Path**: `backend/Dockerfile`.
   **Docker Build Context Directory**: `backend`.
3. **Branch**: `main`.
4. **Instance Type**: Starter (smallest paid tier that doesn't spin down —
   a free instance works but cold-starts and sleeps after inactivity, which
   is painful for a multi-minute generation flow talking to it).
5. Leave **Start Command** blank — the Dockerfile's `CMD` already runs
   `uvicorn app.main:app --host 0.0.0.0 --port 8000`.
6. **Health Check Path**: `/health` (matches the `GET /health` route in
   `backend/app/main.py` and the Dockerfile's own `HEALTHCHECK`).
7. Add the environment variables from the table in [§4.3](#43-environment-variables) below.
8. **Create Web Service**. Render builds and deploys automatically; confirm
   **Auto-Deploy** is set to "Yes" on the service's **Settings** tab (this is
   the default when connecting a GitHub repo — it redeploys on every push to
   the configured branch, `main`).
9. Repeat: **New** → **Background Worker** → same repo.
   Name: `novelengine-worker`. Same Dockerfile/context/branch as above.
   **Start Command**: `python -m app.worker` (overrides the Dockerfile's
   default `CMD`, since this service should run the RQ worker loop instead
   of the API). No health check path (worker is not an HTTP service). Same
   env vars as the web service (minus `CORS_ORIGINS`, which only the API
   needs).

### 4.2 Option B — `render.yaml` Blueprint (IaC)

The repo root now includes a `render.yaml` Blueprint defining both services
with the same build settings as above. To use it: Render dashboard → **New**
→ **Blueprint** → select this repo → Render reads `render.yaml` and
proposes creating `novelengine-api` (web) and `novelengine-worker`
(background worker). You still enter the actual secret values by hand in the
Render dashboard afterwards — Render refuses to store real secrets in a
committed YAML file, so every env var marked `sync: false` in `render.yaml`
prompts you for its value during the Blueprint's apply step.

**Tradeoff**: the Blueprint is reproducible and keeps service config
(build/start commands, health check path, plan) in version control, so a
future environment or a service recreation doesn't rely on remembering
dashboard click-paths — but it's one more file to keep in sync if you change
a setting in the dashboard later without updating `render.yaml` too. Either
option (A or B) produces the same two running services; pick whichever
you're more comfortable maintaining. The dashboard click-through (Option A) is
simpler for a first deploy if you've never used Render before.

### 4.3 Environment variables

Set these on **both** the `web` and `worker` services (same values — both
processes read the same settings via `backend/app/core/config.py`), except
`CORS_ORIGINS` which only the API process uses:

| Variable | Value | Where it comes from |
|---|---|---|
| `DATABASE_URL` | `postgresql+psycopg://...` | [§1.4](#14-get-connection-string--keys) — **you supply** |
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` | [§1.4](#14-get-connection-string--keys) — **you supply** |
| `SUPABASE_SERVICE_ROLE_KEY` | service role key | [§1.4](#14-get-connection-string--keys) — **you supply** |
| `SUPABASE_JWT_SECRET` *(optional)* | JWT secret, **only if** your project still shows a legacy one — otherwise omit entirely | [§1.4](#14-get-connection-string--keys) — **you supply, or leave unset** |
| `REDIS_URL` | `rediss://default:...@....upstash.io:6379` | [§3](#3-upstash-redis) — **you supply** |
| `OPENAI_API_KEY` | `sk-...` | [§6](#6-openai) — **you supply** |
| `LLM_MODEL` | `gpt-4o` | deterministic, same as `.env.example` default |
| `LLM_TEMPERATURE` | `0.7` | deterministic, same as `.env.example` default |
| `MAX_REVISION_LOOPS` | `5` | deterministic, same as `.env.example` default |
| `CORS_ORIGINS` | `https://<your-app>.vercel.app` | **web service only** — **you supply**, once you know the Vercel URL from [§5](#5-vercel-frontend) (comma-separate multiple origins if needed) |

`CORS_ORIGINS` is already read dynamically from the environment by
`backend/app/core/config.py`/`main.py` — nothing to change in code, just set
the right value here. (No `http://localhost:3000` hardcoding exists in this
codebase; that's only the local-dev fallback default.)

---

## 5 — Vercel (frontend)

1. [vercel.com](https://vercel.com) → **Add New** → **Project** → import
   `david-sim/fantasy-novel-generator`.
2. **Root Directory**: `frontend` (click "Edit" next to Root Directory and
   set it — Vercel otherwise assumes the repo root).
3. Framework Preset: Next.js (auto-detected).
4. **Environment Variables** — add for the **Production** environment:

   | Variable | Value |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | same Supabase Project URL as [§1.4](#14-get-connection-string--keys) |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | the `anon` `public` key from [§1.4](#14-get-connection-string--keys) |
   | `NEXT_PUBLIC_API_URL` | your Render web service's URL, e.g. `https://novelengine-api.onrender.com` |

5. **Deploy**. Vercel builds (`next build`) and gives you a
   `*.vercel.app` production URL.
6. Go back to [§1.5](#15-configure-google-as-an-oauth-provider) and
   [§4.3](#43-environment-variables) and fill in this URL (Supabase Site
   URL/Redirect URLs, and Render's `CORS_ORIGINS`) now that you have it —
   redeploy/restart the Render `web` service after changing `CORS_ORIGINS`
   so the new value takes effect.

**Auto-deploy**: connecting a GitHub repo to Vercel enables automatic
production deploys on every push to the production branch (`main`) by
default — no extra configuration and no GitHub Actions workflow needed.
`.github/workflows/frontend.yml` is a lint/build **gate only** (it explicitly
says so in its own comments) — it doesn't deploy anything; Vercel's own
integration handles that independently.

---

## 6 — OpenAI

1. [platform.openai.com](https://platform.openai.com/api-keys) → create an
   API key. Add it as `OPENAI_API_KEY` on both Render services
   ([§4.3](#43-environment-variables)).
2. **Cost control**: NovelEngine's LangGraph pipeline (World Architect →
   Creature Architect → Character Agent → Plot Agent → Scene Writer ⇄ Red
   Team Auditor → Prose Stylist, with up to `MAX_REVISION_LOOPS` = 5 writer/
   auditor cycles) can make dozens of LLM calls per novel. Before going live:
   - Set a **monthly budget/usage limit** in the OpenAI dashboard
     (**Settings** → **Billing** → **Limits**) so a runaway loop or a burst
     of concurrent generations can't produce a surprise bill.
   - Consider also setting a **per-user or global rate limit** at the app
     level later if usage grows beyond the small test-user group — out of
     scope for this first deploy, just a forward-looking note.

---

## 7 — GitHub Actions / CI-CD

No deploy workflow is added, and none is needed, for either platform:

- **Render**: deploys natively on every push to `main` once the GitHub repo
  is connected ([§4](#4-render-backend-web--worker)) — this is Render's
  default "Auto-Deploy" behavior, not something driven by
  `.github/workflows/backend.yml`. That workflow (pytest + Docker build) is a
  **CI gate only**; it doesn't push images anywhere or trigger a deploy.
- **Vercel**: same story via its own GitHub integration
  ([§5](#5-vercel-frontend)); `.github/workflows/frontend.yml` is a lint/build
  gate only, and its own top-of-file comment already says so.

**Existing CI workflows keep passing with no new repository/environment
secrets**: `backend.yml` sets `SUPABASE_JWT_SECRET=test-secret` and
`OPENAI_API_KEY=sk-test` inline for its pytest/worker-import steps (no real
secrets needed — tests mock around live Postgres/Redis), and `frontend.yml`
sets placeholder `NEXT_PUBLIC_*` values inline for its lint/build steps. No
gaps found; no changes needed to either CI workflow for this deploy.

**Should a custom orchestration workflow be added anyway** (e.g. to wait for
the Render backend's health check before promoting a frontend deploy)? Not
for this first deploy — Render typically finishes a Docker build (~1-2 min)
well before Vercel finishes building the much smaller Next.js app, and the
frontend tolerates a briefly-unavailable backend (requests just fail and the
UI shows an error, not a build break). Revisit this only if deploy-ordering
problems actually show up in practice.

---

## 8 — End-to-end smoke test checklist

Once Supabase, Google OAuth, Upstash, Render, and Vercel are all wired up:

- [ ] Visit the Vercel production URL → redirected to `/login`.
- [ ] Click **Sign in with Google** → Google account picker (one of your
      Testing-mode test users) → redirected back to `/novels`.
- [ ] `/novels` loads with an empty state (no 401/500 — confirms
      `NEXT_PUBLIC_API_URL`/CORS/JWT verification are all correctly wired).
- [ ] Create a new novel (title/genre/etc.) → appears in the list.
- [ ] Click into it → trigger **Generate** → job status moves from
      `queued` → `running` → `succeeded` (confirms Render `worker` is
      actually pulling jobs off the Upstash-backed queue and completing
      them, and that `OPENAI_API_KEY` works end-to-end).
- [ ] View the generated chapters/characters/creatures on the novel detail
      page.
- [ ] **Export → Markdown** downloads a `.md` file with the expected content.
- [ ] **Export → PDF** downloads a `.pdf` that opens and renders text
      correctly (not tofu boxes — confirms WeasyPrint's font/Pango/Cairo
      deps are present in the Render runtime image).
- [ ] Sign out and back in again — session persists correctly across a
      fresh browser session (confirms Supabase Auth cookie/middleware flow).

---

## 9 — Rollback / troubleshooting

### Rollback a bad deploy

- **Render**: service page → **Events** (or **Deploys**) tab → find the last
  good deploy → **Rollback to this deploy** (or **Redeploy**). Do this for
  both `novelengine-api` and `novelengine-worker` independently if both were
  affected.
- **Vercel**: project → **Deployments** tab → find the last good production
  deployment → **⋯** menu → **Promote to Production**.

### Where to find logs

- **Render**: service page → **Logs** tab (live-tails stdout/stderr for both
  `web` and `worker` — check the `worker`'s logs specifically for job
  failures, since those won't show up in the API's logs).
- **Vercel**: project → **Deployments** → pick a deployment → **Logs** (build
  logs) or **Functions**/**Runtime Logs** tab for request-time errors (Server
  Components, middleware, route handlers).
- **Supabase**: project → **Logs** → **Postgres Logs** / **Auth Logs** for
  connection errors or failed OAuth exchanges.

### Common first-deploy pitfalls for this stack

- **WeasyPrint system deps missing** — only relevant if you ever deploy the
  backend somewhere *other than* this repo's `backend/Dockerfile` (e.g. a
  from-scratch buildpack). The Dockerfile's runtime stage already installs
  everything WeasyPrint needs (Pango/Cairo/GDK-Pixbuf/fonts) — if PDF export
  fails with a `cannot load library` or similar error on Render, you've
  likely deviated from the Dockerfile build path; double check Render's
  service is actually set to **Docker** environment with
  `backend/Dockerfile`, not a native Python buildpack.
- **`vector` extension not enabled** — shouldn't happen since `init_db()`
  creates it on startup, but if the Supabase Postgres role used in
  `DATABASE_URL` lacks `CREATE EXTENSION` privilege (e.g. if you point at a
  restricted/read replica connection string by mistake), startup will fail.
  Use the direct or pooled **Supabase**-provided connection string, not a
  manually constructed one.
- **CORS errors between Vercel and Render domains** — the browser console
  will show `blocked by CORS policy`. Check that `CORS_ORIGINS` on the Render
  `web` service exactly matches the Vercel URL's origin (scheme + host, no
  trailing slash, comma-separated if you add more than one), and that you
  redeployed/restarted the `web` service after changing it (env var changes
  require a restart to take effect).
- **Cold-start / health-check timing** — if you used Render's **Free** plan
  instead of Starter, the service spins down after inactivity and the first
  request after a cold start can take 30+ seconds, which can make the
  frontend's job-polling or the Render health check itself time out
  intermittently. Use at least the **Starter** plan for a usable first
  deploy, or expect occasional cold-start delays on Free.
- **Google sign-in redirects to the wrong place / `redirect_uri_mismatch`** —
  double-check the Google Cloud OAuth client's authorized redirect URI is
  **Supabase's** callback URL (`https://<project-ref>.supabase.co/auth/v1/callback`),
  not your Vercel app URL — this is the single most common first-deploy
  mistake with this flow.
- **401s on every API call right after deploy** — if you're using
  `SUPABASE_JWT_SECRET`, this usually means it doesn't match the Supabase
  project's actual JWT secret (e.g. copy-pasted with a trailing space, or
  using the wrong project) — re-copy it from **Project Settings** → **API**
  → **JWT Settings**. If your project uses the newer JWT Signing Keys
  system instead (no legacy secret available — see
  [§1.4](#14-get-connection-string--keys)), make sure `SUPABASE_JWT_SECRET`
  is left unset on Render rather than set to a blank/placeholder value, and
  double check `SUPABASE_URL` is correct — the backend verifies tokens
  against that project's JWKS endpoint in this mode.
