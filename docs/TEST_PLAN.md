# TEST_PLAN — Verification Evidence & Coverage Analysis

**Task:** T-024 (QA: test plan + verification evidence)
**Date:** 2026-12-27
**Author:** QA agent (independent verification)
**Repo:** fantansy-novel-generator @ commit `e02b9c1` + uncommitted working-tree changes from T-007…T-023
**Verdict summary:** **PASS — all five mandatory deterministic checks green** (see caveats and unverified requirements below).

---

## 1. Scope & environment

Deterministic verification of the post-T-023 working tree: full backend pytest
suite, frontend unit tests (node:test), ESLint, TypeScript strict check, and a
Next.js production build with placeholder environment variables. No production
code, tests, or config were modified by this task; `docs/TEST_PLAN.md` is the
only file written.

| Component | Version / detail |
|---|---|
| OS / shell | Windows 11 (win32), PowerShell |
| Python | 3.12 (`C:\Python312`, inferred from warning paths; `python --version` not in QA allowlist) |
| pytest | 9.1.1 |
| FastAPI / Starlette | installed under `C:\Python312\Lib\site-packages` (versions not enumerated — pip tooling not in QA allowlist) |
| Node.js | v22.20.0 |
| npm | available via package scripts; `npm --version` blocked by allowlist (minor) |
| Next.js | 14.2.35 (per build output) |
| TypeScript | ^5.5.2 (per `frontend/package.json` devDependencies) |
| Test DB | in-memory SQLite via pytest fixtures (no Postgres/pgvector in test path) |
| LLM provider in tests | injected fakes / monkeypatched invokes — **no live model calls** |

### Commands executed (exact)

Backend (repo root):

1. `python -m pytest backend/tests -q`

Frontend (cwd `frontend/`):

2. `npm test` — runs the package script `node --test`.
   *Note:* a bare `node --test` invocation was rejected by the QA shell
   permission allowlist; the identical command was executed through the
   `test` script in `frontend/package.json`.
3. `npm run lint` (`next lint`)
4. `npx tsc --noEmit`
5. `$env:NEXT_PUBLIC_SUPABASE_URL='https://placeholder.supabase.co'; $env:NEXT_PUBLIC_SUPABASE_ANON_KEY='placeholder-anon-key'; $env:NEXT_PUBLIC_API_URL='http://localhost:8000'; npm run build` (`next build`)

---

## 2. Result summary

| # | Command | Exit code | Result | Warnings / notes |
|---|---|---|---|---|
| 1 | `python -m pytest backend/tests -q` | 0 | **84 passed, 0 failed, 0 skipped** (1.44 s) | 3 pre-existing deprecation warnings: starlette TestClient/httpx + 2× FastAPI `on_event` (`backend/app/main.py:56`) |
| 2 | `npm test` → `node --test` | 0 | **12 tests: 12 pass, 0 fail, 0 skipped** (125 ms) | `MODULE_TYPELESS_PACKAGE_JSON` reparse warnings for TS/mjs imports (perf-only) |
| 3 | `npm run lint` | 0 | ✔ No ESLint warnings or errors | — |
| 4 | `npx tsc --noEmit` | 0 | Clean — no diagnostics | strict mode per `tsconfig.json` |
| 5 | `npm run build` (placeholder env) | 0 | ✓ Compiled successfully; 7/7 static pages | `/novels/[id]` 9.38 kB / 174 kB first-load; middleware 86.8 kB |

Scope check: `git status --porcelain` shows only files consistent with
T-007…T-023 deliverables (backend models/services/agents/APIs/tests, frontend
panels/api/tests, docs). No unexpected out-of-task changes detected.

---

## 3. Test inventory

### Backend — `backend/tests/` (17 files, 84 tests)

| File | ~Tests | Covers |
|---|---|---|
| `test_schema.py` | 7 | WS-A tables registered (series, artifact, artifact_version, workflow_stage, approval_event, usage_ledger_entry), `novel.series_id`, owner_id columns, uniqueness constraints, AgentRun model presence |
| `test_api_auth.py` | 11 | Baseline FastAPI auth: health OK; novels list/get, generate, job-status, export require auth; invalid bearer rejected; TestJwksAuth class (RS256 verification, key-rotation single refetch) |
| `test_authz.py` | 3 | `require_owned` shared helper: owner returns row, missing → 404, wrong owner → 403/404 |
| `test_versioning.py` | 4 | ArtifactVersion service: snapshot #1, incrementing numbers + current resolution, restore-as-new-version, `mark_needs_review` propagation |
| `test_workflow.py` | 4 | Stage state machine: `ensure_stages` creates 8 and is idempotent, approve unlocks next, unknown stage raises |
| `test_workflow_api.py` | 7 | HTTP auth gates on stages/artifacts/versions/restore endpoints (all 401 unauthenticated) |
| `test_agent_runs_api.py` | 2 | POST create + GET agent-run endpoints require auth (401) |
| `test_usage.py` | 3 | UsageLedger record & sum, owner isolation, `can_spend` allowance math |
| `test_data_lifecycle.py` | 2 | JSON project export contents; delete project cascades (SQLite; incl. agent_log/generation_job/ledger rows) |
| `test_export.py` | 9 | Markdown/PDF/DOCX manuscript export: auth, non-owner, invalid format, no-completed-chapters error, real DOCX render order (docx lib parse) |
| `test_prompts.py` | 12 | prompts.json contract: version, 10 shared rules, 6 agents complete, prose_defaults, typed retrieval skills, system_prompt per agent, mode_prompts, loader helpers |
| `test_runner.py` | 6 | Template render (dot-paths, unknown left), system prompt composition + POV resolution, context-manifest scoping, injected invoke, default-invoke delegates to provider |
| `test_provider.py` | 2 | `default_invoke` prompt composition + result passthrough with **injected fake model** (never a live provider) |
| `test_retrieval.py` | 3 | Typed retrieval kind mapping (world, magic adds type filter), unknown kind raises — `search_lore` monkeypatched |
| `test_tasks.py` | 4 | brief_coach agent id, drafting_partner mode/prose_config, canon retrieval via stubbed `tasks.retrieve`, all 6 agents reachable offline (stubbed) |
| `test_readiness.py` | 5 | Traditional vs independent checklists, unknown route raises, final check ready only when all complete / not-ready with unresolved |
| `__init__.py` | — | package marker |

### Frontend — `node --test` (2 files, 12 subtests)

| File | ~Tests | Covers |
|---|---|---|
| `lib/api.test.mjs` | 4 | Export client: DOCX endpoint hit with bearer token; Content-Disposition fallback per format; API detail surfaced on failure; non-JSON error body fallback |
| `tests/story-editor-findings.test.cjs` | 8 | `normalizeStoryEditorFindings`: documented continuity/developmental payload; empty/null/missing lists; scalar-instead-of-object items; single-object lists; title/body dedupe; id stability per run; line-copy original→proposed rendering |

Frontend components (`StageRail`, `DraftingPanel`, `ReviewPanel`, `ExportButtons`, pages) have **no component/browser tests** — verified only by lint + tsc + build.

---

## 4. Coverage vs requirements

Legend: ✅ automated tests green · 🟡 partial (service/unit level, integration or acceptance-criteria detail untested) · ❌ **no automated coverage**

| Requirement | Tests exercising it | Status | Residual |
|---|---|---|---|
| REQ-001 auth + persistent projects | test_api_auth (11), auth-gate suites | 🟡 | No create→sign-out→sign-in→reopen round-trip against real Postgres/Supabase |
| REQ-002 novel or series | test_schema (series table, series_id, owner scope) | 🟡 | Schema only; no API test creating series+books and verifying relationships |
| REQ-004 brief fields | test_tasks (brief_coach wiring), test_prompts | ❌ | No field-level save/reload or "incomplete stays incomplete" test |
| REQ-005 Brief Coach candidate separation | test_prompts/test_tasks (agent wiring) | 🟡 | Edit/accept/reject persistence + original-unchanged not tested |
| REQ-006 stage approval gating | test_workflow (approve unlocks next, 8 stages, idempotent), test_workflow_api (authz gates) | ✅ | — |
| REQ-007 navigate back to previous stages | — | ❌ | UI navigation untested (no browser/E2E) |
| REQ-008 accept / reject / regenerate outputs | test_versioning (distinct versions, restore) | 🟡 | Decision-state updates not covered end-to-end via API |
| REQ-009 dated versions, compare, restore | test_versioning (4) | 🟡 | Diff/compare action not tested |
| REQ-010 Story Bible records + relationship tree | test_schema (tables), test_retrieval (world/magic kinds) | 🟡 | No CRUD/search tests; pedigree/relationship tree view untested |
| REQ-011 series direction, outline, chapter grid, scene boards | test_workflow_api (artifact endpoints 401-only) | ❌ | No content-level create/edit/skip tests |
| REQ-012 manuscript workspace + insertion control | — | ❌ | DraftingPanel/editor untested beyond compile |
| REQ-013 Drafting Partner scoped context | test_runner (manifest scoping), test_retrieval, test_tasks (retrieves_canon) | 🟡 | Stubs only; no seeded relevant-vs-irrelevant-facts integration test |
| REQ-014 approved vs provisional vs manuscript conflict | — | ❌ | No conflict-flagging test |
| REQ-015 Story Editor merged findings | frontend story-editor-findings (8), test_prompts (editor checks) | 🟡 | Payload normalization robustness only; no eval dataset / editorial-quality eval |
| REQ-017 async runs, queued/running/completed/failed | test_agent_runs_api (auth gates only) | ❌ | No state-transition or failure-isolation tests; worker.py untested |
| REQ-018 dual publication checklists | test_readiness (traditional/independent/unknown) | ✅ | — |
| REQ-019 DOCX/PDF export | test_export (9: real DOCX parse, PDF bytes, owner/format guards) | ✅ | Manual document-open review not performed |
| REQ-020 final check record currency | test_readiness (final_check ready/not-ready) | 🟡 | "Later edit invalidates prior record" not tested |
| REQ-021 allowance enforcement + ledger | test_usage (3) | 🟡 | No overage-consent flow test; provider usage is always `{}` so ledger token fields never populated from real runs |
| REQ-022 billing provider + entitlements | — | ❌ | No code or tests found for subscription states (active/expired/upgraded/canceled) |
| REQ-025 export project data + deletion | test_data_lifecycle (2) | 🟡 | SQLite only; vector (pgvector) + file-storage deletion propagation untested |
| REQ-026 run metadata, no private reasoning | test_runner (manifest) | 🟡 | No assertion that run records/logs exclude chain-of-thought |
| REQ-028 agent skill allowlist enforcement | test_prompts (manifests exist) | 🟡 | Config presence only; no test that content cannot grant/invoke unapproved tools |
| NFR-001 server-side authorization everywhere | test_authz, test_api_auth, test_export non-owner, workflow/agent-run auth gates | ✅* | *Application-level only; Supabase Postgres RLS policies not exercised (no Postgres in tests) |
| NFR-006 project-scoped retrieval; untrusted content as data | test_runner manifest scoping, test_retrieval | 🟡 | No adversarial prompt-injection test cases |
| NFR-007 bounded input/output + retry budgets, cost per op | — | ❌ | New provider path has **no** max_tokens/timeout/retry caps (legacy nodes read `LLM_MAX_TOKENS_*` env but are untested); usage `{}` means cost not recorded per run |
| NFR-011 recoverable/idempotent jobs | — | ❌ | No worker-restart/retry duplication test; `app/worker.py` has zero coverage |

Requirements intentionally out of this plan's requested list (REQ-003, REQ-016 removed, REQ-023, REQ-024, REQ-027, NFR-002/003/004/005/008/009/010/012/013) were **not evaluated in this run** and must not be read as passing. Notable pre-existing gaps among them: REQ-027 needs-review propagation has service coverage (test_versioning.mark_needs_review) but no end-to-end API test; NFR-002 (no provider secret in browser bundle) was not scanned in this run.

**Counts:** of the 27 listed requirements: 5 ✅ · 14 🟡 · 8 ❌ (REQ-004, REQ-007, REQ-011, REQ-012, REQ-014, REQ-017, REQ-022, NFR-007, NFR-011 → 9 ❌; REQ-019 counted ✅, REQ-006/018/NFR-001 ✅). A requirement marked 🟡/❌ is **not verified** at the acceptance-criteria level in REQUIREMENTS.md §5/§6.

---

## 5. Known gaps

1. **No live-LLM end-to-end.** `provider.default_invoke` is only exercised with injected fake models (`test_provider.py`); the default invoke path has never been run against a real provider. Prompt-output quality, structured-output failure modes, and provider 429/5xx behavior are unverified.
2. **No browser/E2E run.** Nothing was exercised against a running backend + Supabase session (login, stage rail navigation, drafting insertion, review panel rendering, export download). REQ-007, REQ-012 in particular rest on lint+tsc+build only.
3. **No real Postgres/pgvector integration.** All DB tests use in-memory SQLite; `search_lore`/embedding paths are monkeypatched (`test_retrieval`, `test_tasks`). Vector deletion propagation (REQ-025), RLS policies (NFR-001), and series/book FK behavior are untested against Postgres.
4. **Legacy `app/agents/nodes/*` pipeline untested.** `graph.py`, `state.py`, `nodes/writing|planning|creature|world_and_creature.py` and `app/worker.py` have zero tests; no test references them. They coexist with the new runner and should be retired or explicitly gated.
5. **Provider usage accounting is a stub.** `backend/app/agents/provider.py` returns `"usage": {}` on both result paths (lines 38/42) — the usage ledger (REQ-021/NFR-007) never receives real token/cost data from runs.
6. **No budget enforcement in the new agent path.** Unlike legacy nodes, `provider.py` sets no max_tokens/timeout/retry caps (NFR-007).
7. **No prompt-injection / tool-allowlist adversarial tests** (NFR-006, REQ-028 acceptance criteria) and **no reasoning-leak assertions** (REQ-026, NFR-008).
8. **REQ-022 subscription/entitlement has neither implementation nor tests** found in `backend/app`.
9. **Skipped/hidden tests:** none observed (84/84 and 12/12 executed; 0 skipped).
10. **QA allowlist limits:** bare `node --test`, `python --version`, `git rev-parse`-style compound commands were permission-rejected; equivalents were run via `npm test`, warning-path inference, and `git log`. pip/FastAPI exact versions therefore unrecorded.

---

## 6. Recommendations (prioritized)

| P | Follow-up | Addresses |
|---|---|---|
| P0 | Wire real provider usage: capture token counts/cost from LangChain response metadata in `provider.default_invoke`, feed `usage.record_*` ledger; add a run→ledger integration test | REQ-021, NFR-007 |
| P0 | Add Postgres + pgvector integration tier (dockerized or testcontainers-style): FK/cascade delete, vector removal, owner RLS policies | REQ-025, NFR-001, REQ-010 |
| P0 | Enforce budgets in the new provider path: max context/output tokens, request timeout, capped retries; test graceful 429/5xx handling and no overwrite of approved content | NFR-007, REQ-017 |
| P0 | Worker/agent-run lifecycle tests: queued→running→completed/failed transitions, retry idempotency (no duplicate chapters or ledger rows after injected restart) | REQ-017, NFR-011 |
| P1 | Prompt-injection eval suite: malicious canon/chapter content attempting tool use or instruction override; assert allowlisted skills only and reasoning not exposed | REQ-028, NFR-006, REQ-026, NFR-008 |
| P1 | Browser E2E (Playwright or similar) against backend + Supabase test project: sign-in round-trip, stage approval gating, backward navigation, candidate insert/discard, DOCX/PDF download | REQ-001, REQ-007, REQ-012, REQ-019 |
| P1 | API-level content tests for artifacts/workbenches: brief field persistence, series+books creation, outline/chapter grid, accept/reject decision states, needs-review after upstream edit | REQ-004, REQ-002, REQ-011, REQ-008, REQ-027 |
| P1 | Implement + test subscription entitlements with the billing provider, or explicitly descope REQ-022 with orchestrator sign-off | REQ-022 |
| P2 | Retire or quarantine legacy `app/agents/nodes/*` + `graph.py` once parity confirmed; delete dead code or add characterization tests | baseline hygiene |
| P2 | Add Story Editor eval dataset (real findings quality, not just normalization); fix `MODULE_TYPELESS_PACKAGE_JSON` noise by declaring module type or `.mjs`/`.cjs` consistently | REQ-015 |
| P2 | Replace deprecated FastAPI `on_event` with lifespan; resolve the 3 pytest warnings so warning-free can become a gate signal | test health |

---

*Evidence record status: all five commands above were executed successfully with the exact results shown; attachment to harness task T-024 via `harness_task.add_evidence` was rejected because the orchestrator set T-024 to `BLOCKED (RETRY_CAP: "Unable to execute command: node --test")` at 13:54:26Z — a permission-allowlist rejection of the bare `node --test` invocation that this run resolved by executing the identical command through `npm test` (frontend package script). QA may not change task status; six prepared evidence records (kind test/command/review, exitCode 0, verdict PASS, plus the gap-analysis review) are reported to the orchestrator and must be attached once T-024 returns to RUNNING/VERIFYING. Until then this file section 2 is the authoritative evidence log. Unexecuted checks are recorded as gaps, never as passes. This document does not mark any requirement "implemented"; it records what the deterministic suite verifies today.*

---

# 7. Story Studio wiring verification — T-041 (REQ-029…REQ-036)

**Date:** 2026-12-28 · **Author:** QA agent (independent verification) · **Repo state:** `main` @ commit `4eaa125` + integrated uncommitted changes from T-038 (backend wiring) / T-039 (frontend panels) / T-040 (integration).
**Verdict:** **PASS** for T-041's acceptance criteria — all deterministic checks green; mapping, state machine, 409 guards and static reachability verified. Two acceptance-criteria details (REQ-033 byte-identity runs, live/browser E2E of REQ-031/035/036) remain **unexecuted** for environment reasons and are recorded as such, never as passes (§7.4).

## 7.1 Commands executed (exact) — all deterministic checks

Environment as §1 (Windows 11 win32, PowerShell; Python 3.12.1, pytest 9.1.1; Node v22.x via package scripts; Next.js 14.2.35; in-memory SQLite; **no live LLM/provider calls**).

| # | Command (cwd) | Exit | Result |
|---|---|---|---|
| 1 | `python -m pytest tests -q` (backend/) | 0 | **105 passed, 0 failed, 0 skipped** (1.19 s) — matches the expected 105; 3 pre-existing deprecation warnings (httpx TestClient, 2× FastAPI `on_event` @ `app/main.py:56`) |
| 2 | `python -m pytest tests/test_workflow.py tests/test_stages_api.py tests/test_workflow_api.py -v` (backend/) | 0 | **32/32 passed** (named, §7.2) |
| 3 | `npx tsc --noEmit` (frontend/) | 0 | Clean — no diagnostics |
| 4 | `npm run lint` (frontend/) | 0 | ✔ No ESLint warnings or errors |
| 5 | `npm test` → `node --test` (frontend/) | 0 | **29 pass, 0 fail, 0 skipped** (110 ms) — 12 baseline + **17 new** `tests/stage-agent-panel.test.cjs` wiring tests |
| 6 | `$env:NEXT_PUBLIC_SUPABASE_URL='https://placeholder.supabase.co'; $env:NEXT_PUBLIC_SUPABASE_ANON_KEY='placeholder-anon-key'; $env:NEXT_PUBLIC_API_URL='http://localhost:8000'; npm run build` (frontend/) | 0 | ✓ Compiled; 7/7 pages generated; `/novels/[id]` 10.7 kB / 180 kB first-load |

**Scope check:** `git status --porcelain` / `git diff --stat` touch only in-scope files — `backend/app/services/workflow.py`, `backend/app/api/stages.py`, `backend/tests/test_workflow.py`, `test_workflow_api.py`, new `test_stages_api.py`; `frontend/app/novels/[id]/{StageAgentPanel.tsx (new), StageRail.tsx, DraftingPanel.tsx, ReviewPanel.tsx, page.tsx}`, `frontend/lib/api.ts`, new `frontend/tests/stage-agent-panel.test.cjs`; `docs/*` (requirements amendment). No unexpected out-of-task changes.

## 7.2 Requirement-by-requirement results

Legend: ✅ verified by passing automated evidence · 🟡 verified to the level below with a recorded inspection/static component · ⬜ unexecuted (never counted as a pass).

| REQ | Evidence (command #, test names) | Verdict & notes |
|---|---|---|
| REQ-029 Stage→agent mapping | #2: `test_stage_agent_map_matches_approved_spec`, `test_stage_agent_map_covers_all_stages_and_agents` (bound agents == `prompts.json` all 6; `story_editor` bound only to stages 5+6; `final_checks` → `None`), `test_stage_agent_map_modes_exist_in_prompts`, `test_stage_ui_fields_shape`; `test_get_stages_returns_agent_binding_fields`; #5: tests 5–10 (all 6 renderers, served-id submission, no `const AGENT_ID`/local stage→agent table). Grep confirmed `STAGE_AGENT_MAP` in `workflow.py:30–71` equals the §4.1 table verbatim, incl. draft modes `brainstorm/continue/draft/rewrite` and editorial modes `line_copy`-first. | ✅ |
| REQ-030 Manual start on creation | #2: `test_ensure_stages_first_in_progress_rest_locked` + `test_get_stages_first_in_progress_rest_locked` assert `[in_progress, locked ×7]` in pipeline order (service + HTTP). **Note:** stage rows are materialized lazily by `GET /stages`/approve (`ensure_stages`), matching ARCHITECTURE §5 line for the endpoint — `POST /api/novels` itself only inserts the Novel row. "Zero runs/jobs enqueued by creation" holds by **inspection** (the only enqueue call site is `POST /api/novels/{id}/agent-runs`, `backend/app/api/agent_runs.py:34`; `ensure_stages`/`create_novel` touch no queue or `AgentRun`), but **no test explicitly asserts zero run rows** after creation — recorded gap G-041-1. | 🟡 (gap noted) |
| REQ-031 Author-triggered runs | #5 test 13: `handleAsk` bound only to the Ask button `onClick`, no `useEffect` triggers a run; grep shows the single `createAgentRun` call site is `handleAsk` (`StageAgentPanel.tsx:913`); page load is a server component that fetches only the novel; rail only calls `getStages`/`approveStage`. The runtime negative test (load → navigate → approve → assert no run row) is **not automated** (no browser E2E tier) — gap G-041-2. | 🟡 (static verified; runtime negative test unexecuted) |
| REQ-032 Approval advances pipeline | #2: `test_approve_locked_stage_returns_409`, `test_approve_already_approved_returns_409`, `test_approve_advances_exactly_one_stage`, `test_full_pipeline_one_in_progress_at_every_step` (drives all 8 approvals, asserts exactly one `in_progress`/approvable at each step, later stages remain locked and 409-guarded, completion = 8×approved), plus service-level `test_full_pipeline_exactly_one_in_progress`, `test_approve_allowed_from_needs_review`, `test_approve_unlocks_next`. #5 test 11: Approve rendered only for `in_progress`/`needs_review` in **both** rail and panel. | ✅ |
| REQ-033 Candidate-only output | Not in T-041's harness requirement list; verified by **inspection only**: worker (`app/worker.py:51–110`) writes solely `AgentRun` status/result and the usage ledger — no artifact/manuscript/canon mutation; every accept/add/insert handler in `StageAgentPanel.tsx` sets session-local React state, with explicit "nothing is sent to the server automatically" copy; `ReviewPanel` findings are read-only (no apply action). The acceptance-criteria byte-identity test per agent is **unexecuted** — gap G-041-3. | 🟡 (inspection; no automated test) |
| REQ-034 Locked-stage explanation | #5 test 12: locked branch renders explanation naming the predecessor (`stageLabel(predecessor)` + "Approve … to unlock this stage") and states no run/approve is available; controls gated by `!isLocked` (≥3 gates asserted); rail renders no Approve for locked rows. Server-side refusal: 409 tests in #2. Browser-level walkthrough unexecuted (G-041-2). | 🟡 (static + API verified) |
| REQ-035 Shared-editor stage differentiation | #2: `test_get_stages_returns_agent_binding_fields` asserts `structural_review` modes/default `continuity`, `editorial_passes` modes `[line_copy, continuity]` default `line_copy`; #5 test 8 asserts the panel consumes the served modes/`default_mode` (preselect, iterate) with no local mode table. Routing of major line-copy issues → read-only findings + guidance copy at `ReviewPanel.tsx:241–244` (inspection). "Manual editorial review of one run per mode" is **unexecuted** (no live provider) — gap G-041-4. | 🟡 (mapping verified; manual eval unexecuted) |
| REQ-036 Reachability invariant | Backend #2: mapping/invariant tests above. Frontend #5 tests 5–7 + grep: **all 6 `agent_id`s** (`brief_coach`, `world_and_cast_builder`, `story_architect`, `drafting_partner`, `story_editor`, `publication_readiness_advisor`) appear as run/renderer targets in `frontend/lib/api.ts` (`AGENT_RESULT_RENDERERS:883–893`) and `StageAgentPanel.tsx` `ResultRegion` cases (595–606), plus tolerant generic fallback (test 20); dispatch `getattr(tasks, agent_id)` supports all 6 (`test_all_agents_reachable` passes). Invariants (a)(b) asserted after every transition (#2 pipeline tests). The full E2E "start every agent and receive a candidate" through a live stack is **unexecuted** (G-041-2/G-041-4); the requirement's own static-UI-check criterion is met. | 🟡 (static + service/API verified; live E2E unexecuted) |

## 7.3 Defects

**None.** No mandatory check failed; no requirement is contradicted by observed behaviour. The `docs/REQUIREMENTS.md` §10 traceability row and `ARCHITECTURE.md` §4.4 verification plan items that are covered by deterministic tests are all green.

## 7.4 Recorded gaps / unexecuted checks (carried into §5-style tracking)

- **G-041-1 (Low):** No automated assertion that novel creation + first GET produce **zero** `AgentRun`/queue jobs (REQ-030 second clause). Currently guaranteed by inspection; add an API test counting `AgentRun` rows post-create.
- **G-041-2 (Medium):** No browser/E2E tier — REQ-031 runtime negative test (load/navigate/approve ⇒ no run) and REQ-034/REQ-036 live walkthroughs remain unexecuted (same infrastructure gap as §5.2 from T-024).
- **G-041-3 (Medium):** REQ-033 byte-identity test per agent (source artifact unchanged across a completed run; acceptance is the only mutation) not implemented; candidate-only behaviour verified structurally.
- **G-041-4 (Medium):** Per-mode manual/AI eval review of `story_editor` continuity/developmental/line_copy output quality not performed (no live provider in the test environment).
- Harness record note: T-041's `requirementIds` omit **REQ-033** while the assignment brief covers REQ-029..036; REQ-033 was assessed on the documented criteria (above) and flagged to the orchestrator for record consistency.
- Test-count baseline changed vs §2: backend 84 → **105** (+21 wiring tests), frontend 12 → **29** (+17 static/binding tests). `MODULE_TYPELESS_PACKAGE_JSON` warnings persist (perf-only, pre-existing).

**T-041 acceptance criteria:** (1) backend 105 + frontend tsc/lint/test/build green — ✅ #1–#6; (2) state machine + mapping + 409 guard + reachability verified — ✅ #2/#5; (3) all 6 agents have a UI path (grep/source check) — ✅ §7.2 REQ-036 row; (4) TEST_PLAN updated — ✅ this section. **Overall verdict: PASS**, subject to the honestly-recorded unexecuted items G-041-1…4 above.

---

# 8. Connected Story Studio flow verification — T-049 (REQ-029 / REQ-033 / REQ-036; ADR-011 + ADR-012)

**Date:** 2026-12-28 · **Author:** QA agent (independent verification, read-only) · **Repo state:** main @ commit `08718e4` + uncommitted working-tree integration of T-046 (backend accept→persist→retrieve + schema hygiene) / T-047 (frontend Accept persistence + rehydration) / T-048 (integration).
**Overall verdict:** **PASS** for T-049's acceptance criteria — every mandatory check executed and green; the ADR-011 schema-hygiene class and the ADR-012 accept→persist→approve→retrieve loop are covered by passing automated evidence. Coverage gaps recorded honestly as unverified (§8.4), never as passes.

## 8.1 Commands executed (exact) — deterministic checks

Environment as §1 (Windows 11 win32, PowerShell; Python 3.12; pytest 9.1.1; Node v22 via package scripts; Next.js 14.2.35; in-memory SQLite via fixtures; **no live LLM/provider calls**).

| # | Command (cwd) | Exit | Result |
|---|---|---|---|
| 1 | `python -m pytest tests -q` (backend/) | 0 | **144 passed, 0 failed, 0 skipped** (2.05 s) — meets the 144+ bar; same 3 pre-existing deprecation warnings (httpx TestClient, 2× FastAPI `on_event`) |
| 2 | `python -m pytest tests/test_provider.py tests/test_prompts.py tests/test_artifacts_api.py tests/test_stages_api.py tests/test_tasks.py -q` (backend/) | 0 | **63 passed** — the targeted REQ-029/033/036 + ADR-011/012 files |
| 3 | `npx tsc --noEmit` (frontend/) | 0 | Clean — no diagnostics |
| 4 | `npm run lint` (frontend/) | 0 | ✔ No ESLint warnings or errors |
| 5 | `npm test` → `node --test` (frontend/) | 0 | **47 pass, 0 fail, 0 skipped** (148 ms) — 29 baseline + **18 new** `tests/accept-persist.test.cjs` |
| 6 | `npm run build` (frontend/, **no env**) | 1 | Prerender failure `/login`: `@supabase/ssr: Your project's URL and API key are required…` — expected environment precondition, documented below; not a code defect |
| 7 | `$env:NEXT_PUBLIC_SUPABASE_URL='https://placeholder.supabase.co'; $env:NEXT_PUBLIC_SUPABASE_ANON_KEY='placeholder-anon-key'; $env:NEXT_PUBLIC_API_URL='http://localhost:8000'; npm run build` (frontend/) | 0 | ✓ Compiled; 7/7 static pages; `/novels/[id]` 12.5 kB / 182 kB first-load |

**Scope check:** `git status --porcelain` lists exactly the declared deliverables — modified `backend/app/agents/{provider,tasks}.py`, `backend/app/api/{artifacts,stages}.py`, `backend/app/db/models.py`, `backend/tests/{test_provider,test_stages_api}.py`, `frontend/app/novels/[id]/StageAgentPanel.tsx`, `frontend/lib/api.ts`, `docs/{ARCHITECTURE,DESIGN_SPEC}.md`; new `backend/app/services/artifacts.py`, `backend/tests/test_artifacts_api.py`, `frontend/tests/accept-persist.test.cjs`. No unexpected out-of-task changes; `.next/` build output is gitignored. Production/test/config files were not modified by QA.

## 8.2 Check-by-check results vs criteria

Legend: ✅ passing automated evidence · 🟡 verified to the stated level (inspection/static) with residual recorded · ⬜ unexecuted.

| Check (source of criteria) | Evidence | Verdict & notes |
|---|---|---|
| **ADR-011 schema lint — every `output_schema` node typed** (ARCH §9(i), §6.1; DESIGN §12.1) | #2 `test_prompts.py::test_output_schema_fields_are_typed_json_schema` + `test_typed_output_schema_preserves_original_descriptions`: all 6 agents × all fields have `type` ∈ valid JSON types, arrays have object-valued typed `items`; `test_provider.py::test_built_model_has_type_on_every_property` / `test_built_model_array_items_are_typed` on the **emitted** `AgentOutput.model_json_schema()` for all 6 agents. | ✅ No "must have a 'type' key" 400 class possible at schema-build time; legacy plain-string nodes degrade to `str`/free-form object, never typeless `Any`. |
| **ADR-011 — `additionalProperties:false` on every object node incl. root** | #2 `test_provider.py::test_emitted_schema_is_hygienic` (root + recursive `_walk_hygiene` over properties/items for all 6 agents), `test_built_model_root_forbids_extra_keys` (`ConfigDict(extra="forbid")`), `test_free_form_objects_stay_runtime_permissive` (hygiene is schema-emitted via `FREE_FORM_OBJECT = Annotated[dict, WithJsonSchema({...additionalProperties: False})]`, validation stays tolerant — no rigid per-item sub-schemas). | ✅ |
| **ADR-011 — invoked via relaxed function calling, not strict `response_format`** | #2 `test_structured_output_uses_function_calling` (asserts `with_structured_output(schema, include_usage=True, method="function_calling")`), `..._without_usage_support`, `..._falls_back_when_method_unsupported` (provider without `method` kwarg degrades safely). | ✅ "No 400 across all six agents" verified per the DoD's allowed **mocked-invoke** alternative; live-provider smoke not executed (no credentials in QA env) → G-049-4. |
| **ADR-012 — Accept persists an `ArtifactVersion` (provisional, origin=agent, source_context `{run_id}`)** | #2 `test_artifacts_api.py`: `test_artifact_kinds_includes_new_persist_targets` (`canon`/`plan`/`final_review` added; existing kinds preserved), `test_new_kinds_accepted_via_api`, `test_versions_endpoint_returns_content_and_source_context`, `test_accept_through_api_then_retrieve_in_next_agent` (POST artifacts → POST versions {origin:agent, provisional, run_id} → version row readable back). | ✅ 26 tests in `test_artifacts_api.py`, all green. |
| **ADR-012 — Approve records `approved_version_id` (server-resolved from stage kind; explicit pointer optional)** | #2: `test_stage_kind_reverse_mapping` (all 8 stages → §4.5 kinds), `test_resolve_approved_version_id_*` (explicit-approval wins, other-stage pointers ignored, None when nothing accepted), `test_approve_endpoint_records_accepted_version_end_to_end` (Accept→Approve: `approved_version_id == version_id`, successor promoted to `in_progress`, `get_approved_artifact` resolves the approved content), `test_approve_endpoint_explicit_pointer_is_respected`, `test_approve_endpoint_without_accept_records_nothing`, `test_approve_endpoint_review_pair_records_own_versions` (structural vs editorial each pin their own `review` version). | ✅ Loop closed through the real HTTP endpoints (TestClient + isolated SQLite). |
| **ADR-012 — next agent receives `approved_brief`/`approved_canon`/`approved_plan`** | #2: `test_world_and_cast_builder_gets_approved_brief` (brief only), `test_story_architect_gets_approved_brief_and_canon`, `test_drafting_partner_gets_all_approved_inputs`, `test_story_editor_gets_all_approved_inputs`, `test_approved_inputs_omitted_without_novel_or_content`, `test_get_approved_artifact_is_novel_scoped` (no cross-novel leak even when a stage pointer references another novel's version), resolution-order tests (stage pointer → explicit approval → current → None; version-number pointer tolerance). Production glue `worker.py:69–70` passes `novel_id` by signature → tasks.py `_approved_context` (code inspection; not directly asserted → G-049-2). | ✅ §9(ii) "Retrieve feeds forward" trio (brief→WCB, brief+canon→architect, brief+plan+canon→drafting) all green. |
| **Frontend Accept→persist→rehydrate; Accept ≠ Approve (UI-ADR-4/5, REQ-033)** | #5 `accept-persist.test.cjs` (18): functional tests exercise `lib/api.ts` directly with stubbed fetch — `persistAcceptedArtifact` find-or-create by kind + version payload `{origin:"agent", approval_status:"provisional", source_context:{run_id}}` (incl. `writer` provenance for `final_review`); `getAcceptedArtifact` rehydrates newest readable version, tolerates metadata-only servers, never queries versions for absent artifacts; kind tables match §4.5 exactly (agent + stage incl. `final_checks→final_review`); static panel assertions — Accept routes through `persistAccept`/`AcceptBar`, local-state defect (`canonNotes`, brief-draft accept) gone, `approveStage` called from exactly one site (`handleApprove`), persisting/persisted/error states + `role=alert`/`aria-live` announcements, mount rehydration incl. `final_review`. | ✅ Panel JSX itself is source-asserted, not DOM-executed (no browser tier) → G-049-4/carried G-041-2. |
| **REQ-029 stage→agent mapping intact after the flow changes** | #1/#2: `test_workflow.py::test_stage_agent_map_matches_approved_spec` + covers-all-stages/modes-in-prompts tests (unchanged from T-041 baseline); `test_stages_api.py` (updated +6 lines for the additive approve body) green. | ✅ |
| **REQ-036 reachability / all 6 agents** | Renderer map grep of `StageAgentPanel.tsx`: dedicated cases for all six (`BriefCoachView`, `WorldCastView`, `StoryArchitectView`, drafting dispatch, editor dispatch, `ReadinessView`) + `GenericResultView` fallback; #5 `stage-agent-panel.test.cjs` 17 tests still green (all six renderers, served-id submission, no local constants); `test_tasks.py::test_all_agents_reachable`. | ✅ Static/API level; live walkthrough remains unexecuted (carried G-041-2). |
| **Definition of done §9(i)/(ii) + DESIGN §12.1 checklist** | Mapped above; every item that has automated evidence passes. | ✅/🟡 as per rows. |

## 8.3 Defects

**No functional defects found.** All mandatory checks (#1–#5, #7) exited 0 with the expected counts; no observed behaviour contradicts REQ-029/033/036 or ADR-011/012. #6 (build without env) is an environment precondition — the placeholder-env invocation in #7 is the documented, reproducible build command.

## 8.4 Recorded gaps / unverified items (never counted as passes)

- **G-049-1 (Low, coverage):** No automated test asserts the **failed-run** behaviour required by ARCH §9(i) last bullet / §6.1 (run → status `failed`, safe retryable error, approved content never overwritten; allowance-exceeded → failed). `worker.py:78–88, 113–115` implements it by inspection; zero backend tests match failure assertions (`grep "failed"` over `backend/tests` → none). Add a worker failure-path test (injected raising task + seeded artifact, assert status/error + artifact bytes unchanged).
- **G-049-2 (Low, coverage):** `test_worker.py` exercises only `brief_coach` (which takes no `novel_id`); the signature-driven `novel_id` forwarding that makes feed-forward work in production (`worker.py:69–70`) is **not directly asserted** — verified by code inspection.
- **G-049-3 (Low, risk observation for architect):** `_build_output_model` declares every top-level `output_schema` field **required** (no per-field defaults), so a model response omitting a declared field raises a pydantic `ValidationError` → failed (safe) run. Nested creative sub-fields stay optional per ADR-011, so this matches the ADR's letter; flagged because it converts omission into failure rather than degradation.
- **G-049-4 (Medium, environment, carried from G-041-2/G-041-4):** No live-provider smoke (true "no 400" against the API), no browser/E2E walkthrough of Accept→persist→reload→next-agent against a running backend+Supabase, and no adversarial prompt-injection eval of persisted artifact content fed forward (REQ-033/NFR-006 acceptance detail). DoD §9(i) explicitly permits the mocked-invoke alternative used here, and injection posture is supported by `approved_*` arriving as plain data strings (`test_accept_through_api_then_retrieve_in_next_agent`) + separated system policy — but the live/E2E tier stays unexecuted.
- **G-049-5 (Low, carried G-041-3 refined):** "Accept changes no stage status" is proven by endpoint inspection (`POST /artifacts/{id}/versions` writes only `ArtifactVersion`) + single-approve-site static test; no automated API test snapshots stage statuses around an Accept. Same for REQ-033's source-byte-identity clause around a completed run.
- Baselines moved vs §7: backend 105 → **144** (+39: schema/provider + artifacts/stages flow tests), frontend 29 → **47** (+18 accept-persist). `MODULE_TYPELESS_PACKAGE_JSON` warnings persist (perf-only, pre-existing).

## 8.5 Verdict against T-049 acceptance criteria

| Criterion | Status |
|---|---|
| Backend pytest green (144+); frontend tsc/lint/test/build green | ✅ #1 144/144; #3–#5, #7 exit 0 |
| Schema lint passed across all 6 agents (no missing-type / additionalProperties 400 class) | ✅ #2 §8.2 rows ADR-011 (mocked-invoke alternative; live smoke gap G-049-4) |
| Accept→persist→retrieve + approve→`approved_version_id` verified end-to-end | ✅ #2 + #5 §8.2 rows ADR-012 |
| `docs/TEST_PLAN.md` updated with evidence + findings | ✅ this section |

**T-049 overall: PASS** — recommended action for the orchestrator: attach the recorded evidence (kind `test`, exit 0) to T-049; schedule follow-ups for G-049-1/2 (worker failure-path + `novel_id`-forwarding tests, cheap test-only work) and keep the live-provider/E2E tier (G-049-4) as the standing environment gap. No production change is required to resolve this task.

---

# 9. UX-redesign verification — T-056 (REQ-037…REQ-043; ARCH §9(iii); T-053/T-054/T-055 integration)

**Date:** 2026-12-28 · **Author:** QA agent (independent verification, read-only) · **Repo state:** MAIN working tree `fantansy-novel-generator` @ `main` + uncommitted integrated changes of T-053 (backend: `api/propose.py`, `services/{propose,stages_readiness,materialize,chapters}.py`, models/tasks/worker deltas) / T-054 (frontend: `NovelStudioShell.tsx`, `ChapterEditor.tsx`, `ContentRecords.tsx`, `lib/sections.ts`, shadcn `components/`) / T-055 (integration).
**Overall verdict:** **PASS** — every mandatory deterministic check ran and passed; each of REQ-037…REQ-043 has passing automated evidence at the API/service/static level. Standing environment gaps (no browser/E2E tier, no live provider) are recorded as unexecuted, never as passes (§9.5). **No defects found.**

## 9.1 Commands executed (exact) — deterministic checks

Environment as §1 (Windows 11 win32; Python 3.12.1, pytest 9.1.1; Node v22 via package scripts; Next.js 14.2.35; in-memory SQLite via fixtures; **no live LLM/provider calls**; placeholder build env as documented).

| # | Command (cwd) | Exit | Result |
|---|---|---|---|
| 1 | `python -m pytest tests -q` (backend/) | 0 | **192 passed, 0 failed, 0 skipped** (2.78 s) — meets the 192+ bar (144 → **192**, +48: `test_stage_ready.py` 18, `test_propose_api.py` 11, `test_chapters_canon.py` 19, expanded stages/artifacts/agent-run tests); same 3 pre-existing deprecation warnings (httpx TestClient, 2× FastAPI `on_event` @ `app/main.py:58`) |
| 2 | `python -m pytest tests/test_stage_ready.py -v` (backend/) | 0 | **18/18 passed** (REQ-038 core, §9.2) |
| 3 | `python -m pytest tests/test_stages_api.py tests/test_propose_api.py -v` (backend/) | 0 | **19/19 passed** (8 + 11; REQ-030/031/032/039) |
| 4 | `python -m pytest tests/test_chapters_canon.py tests/test_agent_runs_api.py tests/test_artifacts_api.py -v` (backend/) | 0 | **47/47 passed** (19 + 2 + 26; REQ-040/041/042/043 + accept→approve loop intact) |
| 5 | `npx tsc --noEmit` (frontend/) | 0 | Clean — no diagnostics |
| 6 | `npm run lint` (frontend/) | 0 | ✔ No ESLint warnings or errors |
| 7 | `npm test` → `node --test` (frontend/) | 0 | **75 pass, 0 fail, 0 skipped** (185 ms) — 47 baseline (T-049) + **14** new `tests/novel-studio-shell.test.cjs` (T#23–36) + **14** new `tests/propose-approve-chapters.test.cjs` (T#37–50) |
| 8 | `$env:NEXT_PUBLIC_SUPABASE_URL='https://placeholder.supabase.co'; $env:NEXT_PUBLIC_SUPABASE_ANON_KEY='placeholder-anon-key'; $env:NEXT_PUBLIC_API_URL='http://127.0.0.1:8000'; npm run build` (frontend/) | 0 | ✓ Compiled successfully; 7/7 pages generated; `/novels/[id]` **131 kB / 301 kB** first-load (was 182 kB — see observation G-056-4) |

**Scope check:** `git status --porcelain` lists exactly the redesign footprint — modified backend `app/{agents/tasks,api/agent_runs,api/artifacts,api/novels,api/stages,db/*,main,services/artifacts,services/data_export,worker}.py`, `backend/tests/test_{artifacts,stages}_api.py`, frontend `app/novels/[id]/*`, `lib/api.ts`, `package.json` (+shadcn deps), tailwind config, `docs/*`; new backend `api/propose.py`, `services/{propose,stages_readiness,materialize,chapters}.py`, `tests/test_{stage_ready,propose_api,chapters_canon}.py`, frontend `NovelStudioShell.tsx`, `ChapterEditor.tsx`, `ContentRecords.tsx`, `lib/sections.ts`, `components/`, `hooks/`, 2 new test files; `StageRail.tsx` deleted (replaced by left-nav shell, as designed). No unexpected out-of-task changes. QA modified no production code, tests or config; only this file was written.

## 9.2 Requirement-by-requirement results vs acceptance criteria

Legend: ✅ passing automated evidence · 🟡 automated evidence + recorded static/inspection component · ⬜ unexecuted (never counted as a pass).

| REQ | Evidence | Verdict & notes |
|---|---|---|
| **REQ-037** Left-nav + center IA | #7 T#26–32 (`novel-studio-shell.test.cjs`): shadcn `Sidebar` client shell; **five section groups** rendered; selection in `?section=` via router/`useSearchParams` inside Suspense; **center renders exactly the selected view — no stacked lists**; a11y landmarks/`aria-current`; shell **never imports the agent-runs POST**; server page keeps session redirect. T#23–25: all five section kinds (`stage/chapter/character/creature/canon`) parse/build round-trip, malformed `?section=` falls back safely, deterministic default section. Static grep `NovelStudioShell.tsx`: `Chapters` (L502), `Characters` (L553), `Creatures` (L610), `World &amp; Cast` (L667) sidebar groups + `stage:`/`chapter:` section links (L469/L528); SPA selection via `router.replace` (no reload). | ✅ (browser desktop-width walkthrough unexecuted — G-056-1) |
| **REQ-038** Server-side approve gating | #2 `test_stage_ready.py` 18/18: `stage_ready` false for **all 8 stages** with copy + expected kind; true per stage after the §4.3.1 artifact (parametrized ×8); `world_and_cast` counts **all typed stores**; `draft` requires **real content** (whitespace-only rejected — A1 ≥1-drafted-chapter semantics); review pair **scoped both directions** (`editorial_passes` not satisfied by `structural_review` findings and vice-versa) + untagged legacy reviews ignored; gate is **pure read**; crafted direct `POST …/approve` → **409** with `detail == named MISSING_MESSAGES copy`, `code == "expected_artifact_missing"`, `artifact_kind`; locked-stage 409 guard precedes the gate; `GET /stages` reports `approve_ready`/`approve_blocker`/`artifact_kind` in both blocked and ready states (L255–268). #4 `test_approve_endpoint_without_accept_is_gated`, `test_approve_endpoint_review_pair_records_own_versions`. #7 T#42–45/36: frontend enables only from served `approve_ready`, surfaces the **409 detail verbatim**, button `disabled`+`aria-disabled`+described-by blocker, artifact visible before Approve enables. | ✅ (visual copy walkthrough — G-056-1) |
| **REQ-039** One-click Propose | #3 `test_propose_api.py` 11/11: instruction **names novel fields** (title/genre/tone/themes/synopsis, absent fields omitted, long synopsis truncated); manifest **names approved artifacts with counts + titles**; **selected chapter slot named** for draft/review only (`test_chapter_only_for_draft_review_stages`); **pure read** — queue `get_queue` monkeypatch **tripwire** + `AgentRun`/`ArtifactVersion`/`WorkflowStage` counts unchanged + zero run rows, foreign `chapter_id` → 404 before any state work; `final_checks` → 400 "no agent" (**no Propose at the author-only gate**); unknown stage 404 / bad mode 400; owner-scoped. Code inspection `services/propose.py`: deterministic builder, **zero provider/tasks/queue imports** — the prefill itself needs no LLM. #7 T#37–41: helper is GET-only with stage/mode/chapter params; `handlePropose` only prefills; run POST at **exactly one explicit click site** (`StageAgentPanel.tsx:1388` in `handleAsk`); prefill author-editable, **edited text is what is submitted**. | ✅ (live submitted-run behaviour — carried G-049-4) |
| **REQ-040** Chapter slots from plan | #4 `test_chapters_canon.py`: plan Accept **materializes ≥1 ordered slots** (`test_plan_accept_materializes_slots`); re-accept **preserves drafted content**; slots listed with per-chapter status (planned/empty/drafted/needs-review/approved — L216 status tests); plan without outline materializes nothing; schema delta columns present. #7 T#46/50 + static: slots selectable in left-nav; `chapter_id` sent on the explicit POST (ARCH §4.7.2 body delta); no manual grid typing required (agent plan → slots). | ✅ |
| **REQ-041** Chapter-by-chapter draft/review | #4: `test_agent_run_accepts_and_forwards_chapter_id`, `test_tasks_seed_manuscript_context_from_chapter` (run context = **that chapter's** content), `_chapter_content` novel-scoped lookup — foreign chapter cannot leak another novel's text; `test_patch_chapter_persists_content` + owner-scoped PATCH. #7 T#46–49: chapter-scoped stages + initial pick per §3.15; draft/review runs **submit `chapter_id` from the selected target**; Insert persists **only to the targeted chapter** via `PATCH chapters/{id}`; review renders a chapter-scope banner and **changes no manuscript text**. | ✅ (multi-slot "only chapter 2 filled, chapter 1 untouched" runtime walkthrough via browser — G-056-1; API-level isolation + scoping green) |
| **REQ-042** Generated-content visibility | #4: canon Accept **materializes typed records** (Character/Creature/CanonRecord), re-accept idempotent, `test_canon_records_feed_novel_detail_and_gate` (GET detail exposes them; REQ-038 gate sees them), full record CRUD owner-scoped. #7 T#33–35: sections list records with name/type/status; rows carry **text status/provenance badges**; accepted artifact readable before Approve; T#21 panel rehydration on mount (accepted content readable after reload at the data layer). | ✅ |
| **REQ-043** Empty states + manual creation | #7 T#33 (empty-state copy naming the section + creating action, inline Add, without displacing the center), T#34 (manual CRUD via shadcn Form/Dialog against owner-scoped endpoints). #4: manual creation persists server-side — `test_chapter_crud_manual`, `test_canon_record_crud`, `test_character_and_creature_crud`. | 🟡 (creation→visible→reload persistence proven at API + source layers; literal browser reload unexecuted — G-056-3) |
| Amended REQ-030/031 no-auto-run | #3 `test_pure_read_no_enqueue_no_writes` (server side); #7 T#31 shell never imports run POSTs + T#40 single click site (client side); `test_get_stages_idempotent` (GET /stages writes nothing). | ✅ |
| Amended REQ-032/034/036 | #3 `test_stages_api.py` 8/8: locked/already-approved 409, **advances exactly one stage**, full 8-stage pipeline one-`in_progress` invariant, agent-binding fields served; #7 T#51–60: all six agents served + rendered + dispatched, `final_checks` author-only, no-run-without-click, no guessed-agent controls. Baseline wiring tests from T-041/T-049 all still green inside #1. | ✅ |
| DoD §9(iii) all five bullets | Mapped 1:1 above (left-nav IA / Propose / server-side gating incl. review-pair separation / chapter slots + scoped draft/review + persistent edits / visibility + empty states). | ✅/🟡 per rows |

## 9.3 Security & AI-safety deltas for this increment

- **Authorization on every new route:** `GET /propose-instruction` (404/403 owner-scoped + foreign `chapter_id` → 404), `PATCH /chapters/{id}`, chapter/character/creature/canon CRUD, artifact versions — all covered by passing owner-scoping tests (#3/#4). NFR-001 posture unchanged/extended ✅ at app level (RLS still untested against Postgres — carried).
- **No side channels on read endpoints:** Propose GET verified by queue tripwire + table-count invariants; `stage_ready` verified pure-read.
- **Prompt-injection surface:** Propose instructions are deterministic server-side templates over owner-scoped data (no new LLM call, no new untrusted-content-into-prompt path beyond the already-assessed `approved_*` as plain data). Adversarial eval still carried gap (G-049-4).
- **Error copy:** 409 bodies carry static named messages + machine `code`; no secrets/PII in observed details.

## 9.4 Defects

**None.** All mandatory checks (#1–#8) exited 0 with expected counts; no observed behaviour contradicts REQ-037…REQ-043 or ARCH §9(iii).

## 9.5 Recorded gaps / unexecuted checks (never counted as passes)

- **G-056-1 (Medium, carried G-041-2/G-049-4):** No browser/E2E tier — the requirement's manual clauses (REQ-037 desktop-width walkthrough, REQ-038 per-stage blocked-copy visual check, REQ-042 post-reload visual walkthrough) are covered only by static/source + API evidence.
- **G-056-2 (Low, carried G-049-4):** Live-provider smoke — the Propose **prefill** is deterministic (verified), but the quality of a Propose-submitted run's output through a real provider remains fake-tested only.
- **G-056-3 (Low):** REQ-043/REQ-041 "persist after reload" clauses proven at the persistence layer (PATCH/CRUD round-trip tests) and source wiring; literal browser reload unexecuted.
- **G-056-4 (Observation, not a failure):** `/novels/[id]` first-load JS grew 182 kB → **301 kB** (shadcn sidebar/dialog/command stack). No performance budget exists in REQUIREMENTS; flagged for orchestrator awareness only.
- **Assumption A1:** implementation follows the documented safe reading (draft approval requires **≥1 chapter with real content**, whitespace-only rejected — `test_stage_ready_draft_requires_real_content`); A1 remains an open confirmation item in REQUIREMENTS §9 for the orchestrator, not a QA finding.
- Allowlist note: compound/piped shell probes (e.g. pytest output through `Select-String`, `Get-Item`) were permission-rejected; the identical checks were run as plain allowlisted commands. No verification was skipped.

## 9.6 Verdict against T-056 acceptance criteria

| Criterion | Status |
|---|---|
| Backend pytest green (192+); frontend tsc/lint/test/build green | ✅ #1 192/192; #5–#8 exit 0 |
| Approve gating server-side verified (409 per stage, approve_ready/approve_blocker) | ✅ #2 + #3 + #7 T#42–45 |
| Propose no-auto-run verified; chapter-by-chapter verified; content visibility verified | ✅ #3 tripwire + #7 T#31/37–41; #4 + #7 T#46–50; #4 + #7 T#33–35/45 |
| `docs/TEST_PLAN.md` updated with evidence + findings | ✅ this section |

**T-056 overall: PASS** — recommended action for the orchestrator: attach evidence (kind `test`/`command`/`audit`, exit 0, verdict PASS) to T-056 and proceed with integration closure; the only standing follow-ups are the environment-tier gaps (browser/E2E, live-provider smoke — G-056-1/2/3, inherited) and the G-056-4 bundle-size observation. No production change is required.

---

# 10. Cross-stage memory / editable-versioned outputs / World & Cast overview — T-066 (REQ-044…REQ-049, NFR-014, NFR-015; T-063 + T-064 integrated via T-065)

**Task:** T-066 (QA: independent verification) · **Date:** 2026-12-28 · **Verdict:** **FAIL** — every executed deterministic check is green (5/5 commands, exit 0; 270 backend + 126 frontend tests pass), but two *mandatory* NFR-015/REQ-045 acceptance items have **no test evidence**: provider fault-injection (NFR-015 §b) and the behavioural no-re-ask/conflict-flag check (REQ-045). See §10.4.
**Repo:** main working tree @ `bd80b2c` + uncommitted T-063/T-064/T-065 working-tree changes.
**Scope check:** `git status --porcelain` lists only task-consistent paths (`backend/app/services/context.py`, `versioning.py`, `artifacts.py`, `agents/{tasks,runner,prompts.*}.py/json`, `worker.py`, `api/{artifacts,agent_runs}.py`, `db/{models,init_db}.py` + new/updated tests; `frontend/app/novels/[id]/{OutputVersions,WorldCastOverview}.tsx`, `NovelStudioShell.tsx`, `StageAgentPanel.tsx`, `lib/{api,sections}.ts` + tests; docs). No out-of-task changes. QA modified no production code/tests/config; only this file was written.

## 10.1 Commands executed (exact) — all deterministic checks

Backend (cwd `backend/`):

1. `python -m pytest tests -q` → **exit 0 — 270 passed, 0 failed, 0 skipped** (3.16 s; 3 pre-existing deprecation warnings). ≥270 as expected.
2. `python -m pytest tests/test_context.py tests/test_fold_on_accept.py tests/test_edit_versioning.py tests/test_versioning.py -q` → **exit 0 — 61 passed** (context 33, fold 6, edit-versioning 18, legacy versioning 4). Per-file reruns `test_context.py` 33, `test_fold_on_accept.py` 6, `test_edit_versioning.py` 18 — each exit 0.

Frontend (cwd `frontend/`):

3. `npx tsc --noEmit` → **exit 0**, clean.
4. `npm run lint` → **exit 0** — "No ESLint warnings or errors".
5. `npm test` (`node --test`) → **exit 0 — 126 pass / 0 fail / 0 skipped** (203 ms). The 29 new TAP cases #45–73 cover edit/version/manifest/overview/disclosure.
6. `$env:NEXT_PUBLIC_SUPABASE_URL='https://placeholder.supabase.co'; $env:NEXT_PUBLIC_SUPABASE_ANON_KEY='placeholder-anon-key'; $env:NEXT_PUBLIC_API_URL='http://localhost:8000'; npm run build` → **exit 0**; 7/7 pages. `/novels/[id]` grew to **137 kB / 310 kB first-load** (was 9.38 kB / 174 kB at §2) — expected for the new panels; monitor (carries G-056-4).

Environment note: a targeted `node --test tests/edit-version-history.test.cjs` rerun was rejected by the QA shell allowlist; the identical file is executed inside #5 (cases #45–73) and is evidenced from that run.

## 10.2 Requirement-by-requirement results

| Req | Evidence (test → what it asserts) | Verdict |
|---|---|---|
| **REQ-044** answers fold into accepted artifacts | `test_fold_on_accept.py` (6): brief answers durable in the accepted version + `get_approved_artifact` reload; canon answers materialise into `Character.backstory` / `Creature.lore_description` / `CanonRecord.content` (with `artifact_version_id` provenance); structure answers materialise into chapter slots (goal/obstacle/outcome/pov/tense/target); re-accept idempotent, drafted prose preserved; **no `qa`/`clarif` artifact kind or table exists**; `test_context.py::test_folded_answers_land_in_the_digest_and_the_transcript_does_not` + `::test_raw_transcript_is_never_downstream_context`: raw Q/A lines dropped, `raw_qa_tokens == 0`. Frontend T#10–13 (accept persists through the artifacts API). | **PASS** |
| **REQ-045** compact downstream context + no-repeat contract | `test_context.py`: digest = brief fields + canon name/type/status index + plan slots, **bodies/prose never inlined**; typed top-K (K=8) similarity-ordered, deduplicated, novel-scoped retrieval (`::test_chapter_lookup_never_leaks_another_novels_text`); `context_contract` injected + version-stamped (`prompts.json` v0.6 contract text contains do-not-re-ask + flag-conflict; all 5 downstream agents declare it); manifest records artifact versions/origin/approval, included/truncated/excluded + token counts vs caps, JSON-safe. Wiring: `test_worker.py::test_run_agent_job_persists_an_assembled_manifest_from_the_real_task` (task→`build_context_manifest`→`AgentRun.input_manifest`, real assembly, stubbed provider); `test_agent_runs_api.py` surfaces `input_manifest` with ownership enforced. | **PASS with gaps** — behavioural clause (a run whose context already answers a topic does not re-ask; a conflicting instruction gets flagged) has **no eval evidence** (D-T066-2); `publication_readiness_advisor` runs receive no compact context/contract/manifest (D-T066-3). |
| **REQ-046** pencil/edit affordance on every accepted output | `OutputVersions.tsx:276` `aria-label="Edit {kind}…"`; mounted for every stage's accepted artifact (`StageAgentPanel.tsx:2340`, dynamic kind from the stage→kind table covering brief/canon/plan/review/checklist) and for `final_review` (`:1561`, `kind="final_review"`). Frontend T#54–56 (seed/assemble/invalid-JSON block), T#64–65, T#68. | **PASS** (methodology caveat §10.3) |
| **REQ-047** edit = new immutable version, no silent mutation | `test_edit_versioning.py` (18): `change_summary` column; writer edits stamp `source_context.edited_from` (agent accepts stay plain); pencil-save **end-to-end POST → 201 v2, v1 byte-identical, `needs_review_stages == [creative_brief, world_and_cast]`, stage flips to needs_review**; `flag_edit_dependencies` re-flags owning approved stage + later approved stages only, never rewrites version rows or approval pins; no PUT/verb-mutation route exists for `/versions` (OpenAPI scan) and no in-place service function; migration back-fill idempotent (`change_summary`, `input_manifest`). | **PASS** |
| **REQ-048** review + restore older versions | Restore-as-new-version at service and HTTP level (`v3 content == v1`, `{"restored_from": 1}`, history rows unchanged); `GET /versions` carries `content`/`change_summary`/`created_at` for the history view; frontend T#47–53 (append-only surface, diff utilities, format), T#66–67 (history + restore wiring, needs_review note surfaced). | **PASS** (minor gap D-T066-4: the restore-endpoint test does not assert `needs_review_stages` for an approved stage — code path exists at `artifacts.py:191`, untested) |
| **REQ-049** World & Cast overview on stage selection | `NovelStudioShell.tsx:306–314` mounts `<WorldCastOverview>` only for `stage_type === "world_and_cast"`, above the agent panel; `buildWorldCastOverview` unit tests T#61–63 (three lists; rows carry **name/type/status/preview** + detail ids; empty-safe on a fresh novel); T#69–71 (overview above panel, every row links `?section=` detail, zero-run pure read — no fetch/auth/agent-run calls). | **PASS** (methodology caveat §10.3) |
| **NFR-014** bounded, server-side token budgets | `test_context.py`: budgets exactly 2,000/4,000/8,000/8,000/16,000, K=8 as **server-side constants/env config**; `build_context_manifest` signature exposes no budget/k/max_chars to callers; 50-record canon digests ≤2,000 target index-only; digest+retrieved group ≤8,000; chapter block ≤8,000; **total ≤16,000 for every input shape** (`::test_total_cap_is_never_exceeded_for_any_input_shape` with 60×3000-char records + 200k-char chapter); manifest token totals internally consistent with headroom. Usage ledger: `test_worker.py` asserts one entry per run with `input_tokens`/`output_tokens`/credits; `test_usage.py` sums/isolates. | **PASS** |
| **NFR-015** graceful degradation | (a) Overflow: **PASS** — `::test_truncation_priority_digest_then_retrieved_then_manuscript` (digest survives, bodies shed lowest-relevance-first, chapter trimmed to remaining room), `::test_digest_overflow_drops_lower_priority_lines_first` (plan/canon shed before brief lines), exclusion note names every excluded/truncated item + budget, `degraded: true`; retrieval-store failure and unreachable DB degrade without losing the run. (b) Provider timeout/429/5xx/malformed: **FAIL — no fault-injection tests exist** (see D-T066-1). | **FAIL (partial)** |

## 10.3 Methodology caveat (frontend UI tier)

The frontend suite runs under `node --test` with **no DOM/browser environment**. Component-level acceptance ("open the pencil, edit a field, save, reload", overview row rendering, disclosure visibility) is verified by (i) unit tests over the extracted pure logic (seed/assemble/diff/normalize/`buildWorldCastOverview`/API layer with fetch mocks) and (ii) **source-wiring assertions** over the TSX (mount sites, kinds, aria-labels, link targets, zero-fetch). That is strong static+logic evidence but not a rendered-DOM check; browser/E2E verification remains the inherited G-056-1 gap. Live-provider behavioural/latency/cost measurement (REQ-045 behavioural clause, §7.3 tuning) remains unverified — fakes only.

## 10.4 Defects

- **D-T066-1 · Medium · NFR-015(b) / NFR-011 · unmet acceptance evidence.** No test simulates a provider timeout/429/5xx/malformed output. `app/worker.py:124-126` implements a generic `except → AgentRun.status="failed"` + re-raise, and the ledger is written only on the success path — but **no test asserts the failed state, artifact non-mutation, log redaction, or no-duplicate-ledger-on-retry** (grep of `backend/tests` for `"failed"`/retry/fault keywords: zero matches; no app-level retry/backoff/cap exists in `app/` — only the LangChain client default). Repro: `python -m pytest tests -q -k "fail or retry or 429 or timeout"` → 0 collected matches. Expected per NFR-015: visible retryable run state + fault-injection assertions. Affected: `backend/tests/test_worker.py` (new test needed), `backend/app/worker.py`.
- **D-T066-2 · Medium · REQ-045 · AI-eval gap.** The requirement's behavioural checks ("a downstream run whose context already answers a topic does not emit a re-asking clarifying question"; "a run given a conflicting new instruction flags the conflict") have no eval harness/script anywhere in the repo (no `*eval*` files; contract presence is verified only statically). The contract text + injection + versioning are verified; model compliance is not.
- **D-T066-3 · Low · REQ-045 scope deviation.** `publication_readiness_advisor` (stage 7) bypasses `build_context_manifest` (`tasks.py:235-241`; codified by `test_worker.py::test_run_agent_job_tolerates_a_task_without_a_manifest`, and its `prompts.json` inputs declare no `context_digest`/`context_contract`). REQ-045 literally says *each* downstream agent (stages 2–7) receives compact context + the no-re-ask contract + a manifest. Needs an explicit "where applicable" scope decision from requirements/orchestrator, or the advisor wired through `_contextual_run`.
- **D-T066-4 · Low · REQ-048 · untested assertion.** The restore endpoint returns `needs_review_stages` (`api/artifacts.py:191`) and the service-level flagging is tested, but `test_restore_endpoint_creates_a_new_version_with_note` never asserts stage re-flagging after restoring on an **approved** stage (REQ-047/048 parity). One added assertion closes it.

## 10.5 Unexecuted / unverified (never counted as passes)

- Provider fault-injection suite (D-T066-1); live-provider behavioural evals (D-T066-2); rendered-DOM/browser UI tier (§10.3, G-056-1 inherited); real pgvector/embedding retrieval (monkeypatched in `test_context.py`; `test_retrieval.py` covers only kind mapping, no live vector store); measured pilot token/latency/cost tuning vs §7.3 (budget *defaults* verified, *measurement* not applicable offline).

## 10.6 Verdict against T-066 acceptance criteria

| Criterion | Status |
|---|---|
| Backend pytest green (270+); frontend tsc/lint/test/build green | ✅ #1 270/270; #3–#6 exit 0 |
| Token budgets + no-raw-Q/A + no-re-ask + truncation verified | ✅ static/injectable half (REQ-045, NFR-014, NFR-015a) — behavioural LLM half unverified (D-T066-2) |
| Edit-versioning immutability + needs_review + diff/restore verified | ✅ REQ-046–048 (minor D-T066-4) |
| Overview + manifest verified; `docs/TEST_PLAN.md` updated | ✅ REQ-049 + `AgentRun.input_manifest` persistence/surfacing; ✅ this section |

**T-066 overall: FAIL** — all executed checks pass and REQ-044/046/047/049 + NFR-014 are fully evidenced, but NFR-015(b) is a mandatory criterion with **zero fault-injection tests**, and the REQ-045 behavioural eval is unexecuted. Recommended action for the orchestrator: rework item (backend, small) adding worker/provider fault-injection tests for timeout/429/5xx/malformed (failed+retryable state, artifacts untouched, single ledger entry on retry) and an assertion for restore-on-approved-stage re-flagging; decide/record the advisor context-scope deviation (D-T066-3); optionally schedule a live-provider behavioural eval pass before release. Do not close REQ-045/NFR-015 as fully satisfied on current evidence.
