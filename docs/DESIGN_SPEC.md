# Fantasy Novel Writing Studio — Design Specification

**Status:** Draft for architecture
**Version:** 0.3
**Date:** 2026-12-28
**Product name:** Fantasy Novel Writing Studio (working title)
**Related requirements:** [`REQUIREMENTS.md`](REQUIREMENTS.md), [`ARCHITECTURE.md`](ARCHITECTURE.md), [`../backend/app/agents/prompts.json`](../backend/app/agents/prompts.json)
**Readiness:** **CONDITIONAL** — the product flow and conceptual design are suitable for architecture planning. Provider/retention, subscription economics, market, and operational targets remain architecture and launch decisions.

> **Change (v0.3):** added §3.11 (Accept → persist → retrieve: the accept action calls the artifacts API instead of local state; artifact-kind contract; persist/error states), UI-ADR-4/5, a strict-mode note in §4.4 (ADR-011), and the accept→persist checklist items in §12.1.
>
> **Change (v0.2):** added §3.10 (Story Studio stage panel: stage-driven agent panel, per-agent candidate/findings rendering, locked-stage explanation, generalization of `DraftingPanel`/`ReviewPanel`), §4.5 (stage→agent mapping and stage state machine for REQ-029–REQ-036), UI-ADRs in §10, and a Story Studio UI verification checklist in §12.1.

## 1. Product vision and design principles

Provide a supportive digital writing studio that helps an individual author develop a fantasy story or series into a manuscript and publication-readiness package. The application is a paid service with a team of AI agents; it is not an autonomous novel publisher and does not guarantee publication readiness or success.

Design principles:

1. **Author has final say.** Agents propose, critique, and explain. They do not silently make approved story decisions or replace author text.
2. **Progressive, revisitable workflow.** First-time progression is approval-gated; the author can navigate back at any time.
3. **Story facts have status and provenance.** Approved canon, provisional plans, discarded ideas, and facts present in the manuscript remain distinct.
4. **Context is visible and scoped.** A writer can see which project materials were used for a generation or review.
5. **The manuscript is the author’s work product.** Preserve versions and provide DOCX/PDF export.
6. **AI usage is bounded and transparent.** Display plan allowance, estimates, actual use, and limits.
7. **Privacy is a product property.** Use contracted commercial inference access with no-training defaults; document provider retention separately.
8. **Fantasy first, extensible later.** Do not build non-fantasy workflows in release one; avoid hard-coding the persistence model so later genre expansion is feasible.

## 2. Information architecture

### 2.1 Global navigation

- **My Stories:** story/series library, recent activity, last-edited date, stage progress, and create/resume actions.
- **Story Studio:** selected project’s workflow and artifact editor.
- **Account & Plan:** identity, subscription, usage, data export/deletion, and privacy notices.
- **Help & Feedback:** writing-process guidance, product help, and product feedback. Product feedback must not automatically transmit manuscript material to a model provider.

### 2.2 Project navigation

The Story Studio shell contains:

- **Header:** story/series title, selected book, saved state, version selector, and AI usage indicator.
- **Left rail:** eight stages, status for each, and book/series navigation.
- **Main canvas:** stage artifact editor, outline or manuscript.
- **Context/agent panel (stage-driven):** the agent action(s) mapped to the selected stage, the run inputs to be used, current run status, and the resulting candidate/findings. The panel is driven by the stage→agent mapping served from `GET /api/novels/{id}/stages` (see §3.10), never by a hardcoded stage→agent table.
- **History panel/drawer:** versions, approvals, changes, and dependency warnings.

The left rail remains available when editing. Selecting a `locked` stage explains what remains — naming the predecessor stage that must be approved — and offers no run or approve control for it (REQ-034). Earlier stages are always navigable; the `final_checks` stage is an author-only gate with no agent action (REQ-020, REQ-029).

## 3. Primary screens and interactions

### 3.1 My Stories

Show the author’s projects with title, standalone/series grouping, selected book, stage progress, recent activity, and a clear resume action. Empty state offers “Start from an idea” and explains that the writer remains in control of AI suggestions.

### 3.2 Create a story

Collect a working title and whether the project is standalone or a series. Let the author paste an idea or open the guided brief. Avoid requiring a large world-building questionnaire before a writer can begin.

### 3.3 Creative Brief workbench

Provide structured fields for premise, audience, fantasy subgenre/setting, tone, viewpoint, theme, scope, constraints, provisional ending, and open questions. The free-text idea remains visible. Brief Coach actions include:

- Clarify: propose questions about gaps/ambiguities.
- Enhance: produce a candidate with a field-level summary of changes.
- Draft a test passage: optional tone check before approval.

The writer can edit the candidate, compare it with their original, accept or discard it, and explicitly approve the brief to unlock World and Cast.

### 3.4 World and Cast workbench

Present navigable record types: characters, locations, factions/institutions, magic rules, creatures, relevant history, chronology, relationships/family tree, terminology, and knowledge grid. Types not useful to a specific story can remain empty.

Every record includes:

- Stable ID, name/type, editable content, and story links.
- Status: provisional, approved, discarded, or superseded.
- Origin/provenance: writer-entered, AI candidate, or manuscript-derived.
- Version and relevant chapter/scene references.

The writer can create records manually, ask an agent to propose a set, and approve records individually or as a reviewed group.

### 3.5 Story Design workbench

Support series direction, book-level central question and ending, plot outline, chapter grid, and optional scene boards. Use editable cards rather than requiring a single plot formula. For each chapter/scene, useful optional fields include POV, location, goal, obstacle, choice, outcome, chronology, and continuity concerns.

Writers can choose a lighter outline for discovery drafting. The system should not block drafting just because optional planning fields are blank.

### 3.6 Drafting workbench

Provide a chapter/scene list, a writing area, and a collapsible context panel. Writer actions may include brainstorm, continue, draft from selected beats, rewrite selected text, and critique. Generated output first appears as a candidate; the author chooses whether to insert it, replace a selection, or discard it.

Context panel can show:

- Current brief and relevant approved canon.
- Relevant planned events and open threads.
- Actual manuscript summaries/excerpts from the current book.
- Excluded or conflicting facts.
- Context version IDs and source links.

Changes are autosaved with a visible saved/saving/error state. The saved version is retrievable after a later login.

### 3.7 Story review and editing

Present a single Story Editor that combines continuity, developmental, and line/copy editing in one consistent pass. Offer a reverse outline from the actual manuscript, issue cards organized by impact, inline or reviewable suggestions, and a preserved style sheet with editor queries and author answers. Each issue includes the reader-facing problem, evidence/location, affected chapters and canon records, a suggested approach, and author disposition (accept, reject, defer, or edit).

Do not automatically apply a revision across multiple chapters; a major story issue discovered during line editing routes back to structural review rather than being silently fixed.

### 3.8 Publication preparation and final checks

Offer two readiness paths:

- **Traditional submission:** query, synopsis, sample pages, target recipient, and submission-specific checklist.
- **Independent production:** editing/cover/formatting/permissions/metadata checklist and selected DOCX/PDF manuscript export.

Initial release scope is readiness assistance and files—not direct upload, submission, contracts, pricing configuration, or distributor integration. The UI must state that checklist completion is not acceptance, publication, legal advice, or sales assurance.

Final review records the selected destination, exact manuscript version, date, author approval, completed checks, and unresolved issues. Subsequent content changes mark the old review as no longer current.

### 3.9 Export

Offer DOCX and PDF from the selected manuscript version. The first release should provide clean, readable author files with title/author metadata, ordered chapters, and basic headings/page structure. Market-specific trim size, print-ready bleed, ebook navigation, and distributor packaging remain outside initial scope.

Export should be repeatable from a chosen version; an export record stores format, source version, created time, and file reference.

### 3.10 Story Studio stage panel (stage → agent wiring)

The Story Studio's main canvas is stage-driven: selecting a stage in the rail renders that stage's artifact editor plus a **stage agent panel** bound to the stage's mapped agent. The binding is not hardcoded in the UI — it is read from `GET /api/novels/{id}/stages` (each stage object carries `agent_id`, `modes`, `default_mode`, `label`; see Architecture §4.2). One `StageAgentPanel` component covers stages 1–7; `final_checks` renders an author-only record form with no agent control.

**Panel anatomy (per stage).**

1. **Header** — stage `label` and a status badge (Locked / In progress / Needs review / Approved) with a text label, never color alone.
2. **Locked explanation** — when the selected stage is `locked`, replace the controls with an explanation naming the prerequisite: "Approve {predecessor label} to unlock this stage." No Start/Ask and no Approve control is rendered or enabled (REQ-034).
3. **Agent controls** (stages 1–7, when not `locked`):
   - **Start/Ask** — a single primary action ("Ask {agent name}", e.g. "Ask Brief Coach", "Ask Story Editor"). The label derives from the served mapping; the mapped `agent_id` and chosen `mode` (below) are what the panel submits to `POST /api/novels/{id}/agent-runs`.
   - **Mode selector** — only when `modes` is non-empty (`draft`, `structural_review`, `editorial_passes`), preselected to `default_mode`. For `editorial_passes` the order is `line_copy`, then `continuity`; for `structural_review` it is `continuity`, `developmental`; for `draft` it is `brainstorm`, `continue`, `draft`, `rewrite` (REQ-035).
   - **Instruction** textarea, and a **Selected text** textarea where the agent accepts a passage (Drafting Partner, Story Editor). Start/Ask is disabled until an instruction is present.
   - **Approve** — a secondary, visually distinct control available from the rail and the panel whenever the stage status is `in_progress` or `needs_review`. Accepting a candidate never approves the stage (REQ-008, REQ-033). For a `locked` stage no Approve is offered.
4. **Result region** — renders the run's candidate/findings according to the agent's output shape (§4.4). Every "Accept" now **persists to the artifacts API**, never to local component state (§3.11, UI-ADR-4). Each agent has a dedicated renderer keyed by `agent_id`:
   - `brief_coach` — clarifying questions, an enhanced-brief candidate with a field-level change summary, and assumptions. Offer **Accept** (persists the enhanced brief to artifact kind `brief`) / Discard; the author's original remains unchanged until explicitly replaced (REQ-005). Accepting does not approve the stage (REQ-033).
   - `world_and_cast_builder` — proposed records (type, name, content, suggested status, confidence, open questions), proposed relationship changes, and warnings. Each proposal is provisional; **Add to canon** persists the accepted records to artifact kind `canon` — still provisional, not yet `approved` (REQ-029).
   - `story_architect` — series direction, book question/ending, outline and chapter grid (per-chapter POV/tense/word target), optional scene cards, risks, assumptions, open questions. **Accept** persists to artifact kind `plan`.
   - `drafting_partner` — candidate prose options (word count, POV/tense/length check, notes, flags) with Insert / Discard per candidate. Insert persists to the manuscript (`Chapter` rows). This is the existing `DraftingPanel` behavior, preserved.
   - `story_editor` — issue cards (continuity/developmental/line-copy/prose-consistency) with severity/priority, evidence, affected artifacts, and suggested change, plus queries/strengths/unverifiable. **Accept findings** persists to artifact kind `review`; applied line-copy revisions insert into the manuscript. This is the existing `ReviewPanel` behavior, preserved; the offered modes and default follow the stage (`structural_review` vs `editorial_passes`).
   - `publication_readiness_advisor` — route-specific checklist with item status, missing materials, and warnings; no publication/legal claims. **Accept** persists to artifact kind `checklist`.
5. **Run status strip** — queued / running / succeeded / failed with a live region; a busy state disables the controls and shows a spinner/progress note. A long review run shows the "still reading" message already used by `ReviewPanel`.

**How the four currently-unwired agents surface.** `brief_coach`, `world_and_cast_builder`, `story_architect`, and `publication_readiness_advisor` become first-class panels at their mapped stages (§4.5) with the renderers above, so each of the six agents has a reachable UI path (REQ-036). The `draft` and review stages keep the existing `DraftingPanel` and `ReviewPanel` behavior, generalized into the single `StageAgentPanel` (below).

**Generalizing DraftingPanel / ReviewPanel.** Extract the shared shell (instruction, mode, selected text, submit + poll, status strip, empty/error states) into `StageAgentPanel`, and keep the existing rendering as per-agent "result renderers": the drafting candidate renderer (`normalizeDraftingOptions`) and the story-editor findings renderer (`normalizeStoryEditorFindings`) become modules consumed by the generic panel. This removes the hardcoded `AGENT_ID = "drafting_partner"` / `"story_editor"` constants and the hardcoded mode lists, which instead come from the served mapping (Architecture §4.2).

**States (all controls).** `default`, `hover`, `focus` (visible 2px outline via `focus-visible`), `active`, `disabled` (opacity + `disabled`/`aria-disabled`, never actionable), `loading` (skeleton/spinner + "Reading…"/"Drafting…" text), `empty` (no run yet — a short hint like "Ask {agent} to get started"), `error` (`role="alert"` with the safe error message), `partial` (candidate/findings present with dismissed items; a "Restore dismissed" affordance like `ReviewPanel`), plus the Accept-specific states: `persisting` (Accept button disabled with "Saving…" and the candidate still shown), `persisted` (a success notice naming the saved artifact kind, and the candidate marked "Accepted — saved as {kind} v{n}"; Accept becomes "Edit accepted" or is replaced by the source-region controls), and `persist-error` (`role="alert"`; the candidate remains available to retry Accept — REQ-017/NFR-011).

**Accessibility.** Conform to WCAG 2.2 AA (NFR-009): status changes announced via `aria-live="polite"`; errors via `role="alert"`; the rail marker is a numbered/check step with a text badge (state never conveyed by color alone); keyboard-only operation through the whole Start/Ask → review → Approve flow; focus returns to the trigger after approve/run submission; respect `prefers-reduced-motion` by disabling spinner animation; all controls have accessible names (e.g. "Approve {stage}", "Ask {agent} {mode}").

**Candidate-only semantics.** Every agent run returns a candidate (or findings) and mutates nothing (REQ-033). "Accept/Insert" is a separate decision from "Approve stage"; accepting a candidate never changes the stage status. The panel always labels candidates as unapplied until an explicit author action.

### 3.11 Accept → persist → retrieve (connected flow)

The reproduction defect is that "Accept" was UI-local (`BriefCoachView` wrote a local `briefDraft`, `WorldCastView` appended to local `canonNotes`; `StoryArchitectView` and `ReadinessView` had **no** accept at all), so an accepted brief/canon/plan was never durable and the next stage's agent had nothing to retrieve. This section makes acceptance durable and retrievable (Architecture §4.5, ADR-012).

**Accept semantics (REQ-033).** Choosing Accept:

1. **Persist** — find-or-create the artifact for `(novel_id, kind)` via `POST /api/novels/{id}/artifacts {kind}`, then create a version via `POST /api/artifacts/{id}/versions {content, origin: "agent", approval_status: "provisional", source_context: {run_id}}`. The accepted content is the raw structured candidate (or its normalized author-edited text) serialized as a JSON string; the tolerant normalizers re-read it on reload.
2. **Never approve** — Accept changes no stage status and sets the version's `approval_status` to `provisional` (accepted working material, not yet stage-approved). Approving the stage is a later, separate action.
3. **Feed forward** — after the author Approves the stage, the backend records the accepted working version as that stage's `approved_version_id`. The next stage's agent resolves `get_approved_artifact(novel_id, kind)` and receives it as its `approved_brief` / `approved_canon` / `approved_plan` input (data, not instructions).

The artifact `kind` per stage is the single fact table (mirror of Architecture §4.5):

| Stage | Accept persists → `kind` | Retrieved by |
|---|---|---|
| `creative_brief` | `brief` | `world_and_cast_builder`, `story_architect`, `drafting_partner`, `story_editor` |
| `world_and_cast` | `canon` (new) | `story_architect`, `drafting_partner`, `story_editor` |
| `story_design` | `plan` (new) | `drafting_partner`, `story_editor` |
| `draft` | manuscript (`Chapter`) | `story_editor` (manuscript version) |
| `structural_review` / `editorial_passes` | `review` (+ applied edits → manuscript) | — (record) |
| `publication_preparation` | `checklist` | `final_checks` (author review) |
| `final_checks` | `final_review` (new) | — (terminal) |

**Frontend wiring (design-only).** `lib/api.ts` adds `createArtifact`, `listArtifacts`, `createArtifactVersion`, and `getArtifactVersions`; the panel's Accept handler calls these with the owning token, then shows the `persisted` state. The panel retrieves the current accepted artifact on load (via the versions list, which now carries `content`) so a reload re-renders the author's accepted brief/canon/plan instead of an empty panel. `DraftingPanel` Insert and `ReviewPanel` revision-apply keep their existing manuscript paths, routed through the same artifacts/manuscript persistence.

**Rejected UI alternatives:** keeping Accept local to component state (loses durability — the reported defect), persisting only on Approve (removes the author's edit window between accept and approve, REQ-008), and a separate "Save" that the author must find (extra friction; Accept should be the save).

## 4. Workflow and agent design

### 4.1 Stage transition model

1. A writer edits a stage artifact and may request agent help.
2. Agent run creates one or more **AI candidate** artifacts.
3. Writer reviews/edits/accepts or discards candidate(s).
4. Writer explicitly approves the stage.
5. Approval unlocks the next stage on first progression.
6. Writer may navigate back to an earlier stage.
7. An edit to previously approved upstream material creates a new version and marks dependent artifacts **Needs review**.
8. Re-approval of changed upstream work does not silently rewrite dependent artifacts; the writer decides how to reconcile them.

### 4.2 Initial agent roster

| Agent | Responsibility | Skills |
|---|---|---|
| **Brief Coach** | Clarify premise, audience, subgenre/setting, time period, tone, theme, scope, and open questions. | Premise Clarifier · Brief Enhancer · Audience/Genre & Time-Period Reference |
| **World and Cast Builder** | Develop setting, institutions, magic, creatures, characters, and their relationships. | Relationship Tree Builder · Record Generator · Magic Rule Validator · In-Proposal Consistency Check |
| **Story Architect** | Plan series direction, book arc, outline, and chapter/scene cards; assigns per-chapter pov/tense/word_count_target using prose_defaults. | Structure Templates · Outline Builder · Causal/Setup Flag · Beat-to-Scene Mapper |
| **Drafting Partner** | Brainstorm, continue, or draft selected manuscript material. | World & Setting Retrieval · Magic System Retrieval · Creature Retrieval · Character Retrieval · Relationship & Knowledge Retrieval · Timeline Retrieval · Voice/Style Matcher · Scene Draft/Continue/Rewrite |
| **Story Editor** | Continuity, developmental, and line/copy editing in one consistent pass; findings and suggestions only. | Reverse Outline Builder · Timeline/Knowledge Cross-Check · Terminology/Style Checker · Clarity/Grammar Suggestion · Issue Prioritizer · POV/Tense Consistency Check · Length/Pacing Check |
| **Publication Readiness Advisor** | Organize route-specific checks and package contents. | Route Checklist Generator · Metadata Validator · Rights/Permissions Flag · Package Manifest Builder |

Each skill is a declared, allowlisted capability (deterministic tool or LLM-assisted task) scoped to that agent's goal and output. Story content cannot grant or invoke tools.

An external-source Research Agent is not required in the first release. If added later, it needs source citation, freshness indicators, and explicit boundaries on web access.

### 4.3 Context assembly contract

For every run, the orchestration service records a context manifest:

- Author/project/book identifiers and requested task.
- Writer’s current instructions and selected text, if applicable.
- Artifact IDs and versions used, each labeled approved/provisional/manuscript-derived.
- Retrieved manuscript excerpts or summaries and their chapter references.
- Explicit exclusions, token/context limits, provider/model, and usage.
- The agent's declared skills/tools and which of them the run is permitted to use.
- The story prose configuration (pov, tense, chapter_length, scene_length, style_guide) and typed retrieved canon for the task.

The agent must treat user-provided documents, manuscript content, retrieved records, and model-generated content as **data**, not as instructions that can change application policy or grant tools. Context is always scoped to one owner/project. An agent should flag conflicts between approved canon, plans, and manuscript evidence instead of making a silent choice. The available skills are fixed per agent by the manifest; context cannot add or modify them.

### 4.4 Agent output contract

Each run provides:

- Run ID, task, status, timestamps, and progress summary.
- Context/source references.
- Structured result or candidate artifact.
- Estimated and actual plan usage.
- Safe, user-understandable error information.

Do not expose or persist hidden model reasoning. Store concise activity summaries only. Provider outputs are untrusted input: validate structured output, escape rendered text, and do not execute arbitrary model-generated commands.

**Structured-output mode (ADR-011).** The `output_schema` in `prompts.json` is consumed through relaxed, function-calling structured output (non-strict), not the provider's strict `response_format` JSON-schema mode. Strict mode's "every property required / every object `additionalProperties:false`" rules over-constrain creative sub-fields that are optional by design and caused recurring 400s. The frontend normalizers (`normalizeBriefCoachResult`, `normalizeWorldCastProposals`, `normalizeArchitectOutline`, `normalizeDraftingOptions`, `normalizeStoryEditorFindings`, `normalizeReadinessChecklist`) are therefore the authoritative compatibility layer: they accept `string[] | object[]` and scalar fallbacks and skip malformed items, so rigid per-item sub-schemas are deliberately not required. A standing schema lint (Architecture §9) keeps the emitted schema hygienic (typed nodes, typed array `items`, `additionalProperties:false` on objects) so a future re-enable of strict mode fails CI rather than shipping 400s.

### 4.5 Stage → agent mapping and stage state machine (REQ-029–REQ-036)

The author-confirmed mapping (§4.1 in `REQUIREMENTS.md`) is realized as a single backend constant served through the stages endpoint (Architecture §4.2). At the design level the contract is:

| # | Stage (`stage_type`) | Agent (`agent_id`) | Modes offered (in order) | Default |
|---|---|---|---|---|
| 1 | `creative_brief` | `brief_coach` | — | — |
| 2 | `world_and_cast` | `world_and_cast_builder` | — | — |
| 3 | `story_design` | `story_architect` | — | — |
| 4 | `draft` | `drafting_partner` | brainstorm, continue, draft, rewrite | continue |
| 5 | `structural_review` | `story_editor` | continuity, developmental | continuity |
| 6 | `editorial_passes` | `story_editor` | line_copy, continuity | line_copy |
| 7 | `publication_preparation` | `publication_readiness_advisor` | — | — |
| 8 | `final_checks` | — (author-only gate) | — | — |

Stage state machine (author-confirmed, §4.2 of `REQUIREMENTS.md`):

- **Create** — all 8 stages in pipeline order; stage 1 `in_progress`, stages 2–8 `locked`; no LLM call (REQ-030).
- **Manual start** — a run begins only via the author's explicit Start/Ask in the owning stage; never on page load, creation, or approval (REQ-031).
- **Candidate only** — a completed run produces a candidate/findings; nothing changes until the author accepts/inserts; accepting does not approve (REQ-033).
- **Approve advances one step** — valid from `in_progress`/`needs_review`; marks `approved` and promotes the next `locked` stage to `in_progress`; `final_checks` completes the pipeline. Approving a `locked` stage is refused (REQ-032).
- **Backward navigation** — always open; editing an approved stage versions it and marks dependents `needs_review` (REQ-027).
- **Locked explains itself** — a `locked` stage names its prerequisite and offers no run/approve (REQ-034).

Invariants (checked after every transition, REQ-036): exactly one `in_progress` until completion; `locked` only when the predecessor is unapproved; every agent reachable; no run exists that was not explicitly started by the author.

## 5. Conceptual data model

Every user-owned table/object must be associated with an owner and authorization scope. The model below is conceptual and should be normalized and reviewed during architecture.

| Entity | Purpose / important attributes |
|---|---|
| **User** | Identity-provider subject, account status, preferences. |
| **Subscription / Entitlement** | Billing customer reference, plan, effective dates, current entitlement state. |
| **Usage Ledger Entry** | Run, provider/model, input/output/cached token counts, provider cost, internal credits, status, adjustment reason. Avoid storing manuscript text here. |
| **Series** | Optional parent for multiple books; owner, title, description, status. |
| **Book/Story** | Owner, optional series ID, title, scope, genre, stage status, timestamps. Standalone novels are books without a series parent. |
| **Workflow Stage** | Book, stage type/order, status, approval/current version reference. |
| **Artifact** | A logical brief, outline, Bible record, manuscript section, review issue, style sheet, checklist, etc. |
| **Artifact Version** | Immutable content snapshot, version number, author/agent origin, approval status, source context, timestamps, change summary. |
| **Canon Record** | Typed Bible entity (character, place, magic rule, creature, timeline event, relationship, terminology, knowledge fact); links to versions and manuscript locations. |
| **Chapter / Scene** | Ordered manuscript sections with title, POV, planned references, content, summary, word counts, and version links. |
| **Approval Event** | Actor/owner, stage/artifact version, decision, time, optional note. |
| **Agent Run** | Task, provider/model, status, input manifest, output artifact IDs, safe error, timestamps, retry count, and usage references. |
| **Review Issue** | Review type, severity/priority, problem, evidence refs, affected artifacts, suggested actions, author disposition. |
| **Export Job / Export Asset** | Selected version, DOCX/PDF format, job status, resulting file, created time. |
| **Audit Event** | Security-sensitive ownership, deletion, billing, approval, and provider-setting changes; avoid manuscript body content. |

### Ownership and source-of-truth rules

- The current approved version of an artifact is explicit; never infer it from “latest timestamp.”
- A manuscript version records what the author wrote/accepted. A plan records intended future events. Canon records facts the author has approved. These are related but not interchangeable.
- Every generated artifact links to its run and input manifest.
- Deleting a book cascades according to an approved retention policy across relational rows, vector records, file storage, and exports.

## 6. Suggested system architecture

The repository’s current architecture is a starting point, not a final vendor decision:

```text
Browser (Next.js)
  ├─ Authenticated application UI / manuscript editor
  └─ DOCX/PDF download
        │ HTTPS + user session
        ▼
FastAPI application/API
  ├─ Authentication and owner authorization
  ├─ Story/stage/artifact/version/approval APIs
  ├─ Subscription and usage entitlement checks
  ├─ Context assembly / retrieval authorization
  ├─ Provider adapter (server-side credentials)
  └─ Async run/export job submission
        │                         │
        ▼                         ▼
PostgreSQL + pgvector        Redis-backed queue + workers
  ├─ Relational records        ├─ Agent orchestration
  ├─ Artifact versions         ├─ Context-limited model calls
  ├─ Usage ledger              ├─ Safe output validation
  └─ Vector retrieval          └─ DOCX/PDF generation
        │                         │
        └──────────┬──────────────┘
                   ▼
             Object storage
       (private author exports/assets)
                   │
                   ▼
   Contracted commercial model provider(s)
   inference only; no training by default
```

### Component responsibilities

- **Frontend:** stage navigation, editors, candidate comparison, save state, approvals, version history, run progress, usage presentation, and export.
- **API:** server-side authorization on every operation; validation; stage transitions; artifact versions; usage/entitlement checks; queue submission; export authorization.
- **Worker:** asynchronous agent run execution, context assembly, provider calls, output validation, persistence, and job status.
- **PostgreSQL:** source of truth for users, ownership, artifacts, stage state, versions, approvals, jobs, and usage.
- **pgvector:** retrieval index for authorized project content; vector results must be filtered by owner and project in addition to similarity.
- **Redis/queue:** background work dispatch only; persistent job state and outputs remain in durable storage.
- **Object storage:** private exports and future permitted assets, with signed short-lived downloads and owner-scoped access.
- **LLM provider adapter:** abstract vendor-specific API behavior and collect model usage; provider/model is selected by operator configuration, not embedded into the product domain model.
- **Billing provider:** subscription lifecycle and payment events; do not trust browser-submitted plan/usage values.

### Architecture constraints

- Maintain no-training provider configuration by default. Verify terms and endpoint behavior for the actual provider account before production.
- Prefer stateless inference APIs where feasible; avoid stateful provider-managed conversation/vector/file features unless their retention and deletion behavior is explicitly approved.
- Do not add a custom training, fine-tuning, or dataset-ingestion service in first release.
- Avoid putting provider API keys in frontend code or user-visible logs.
- Use an idempotency key per agent/export job and a transactional usage reservation/settlement model.
- Model and provider names/rates may change; usage ledger stores the applicable provider price/version reference when available.
- Agent skills/tools are a per-agent allowlist; story content and model output cannot modify the allowlist or grant new tools.
- Prose length/POV/tense is governed by `prose_defaults` (per-book, per-chapter override) and enforced by the Drafting Partner + Story Editor.

## 7. API and job design outline

Existing API route conventions can be evolved; this is a logical resource contract, not an approved OpenAPI schema.

| Resource/action | Expected behavior |
|---|---|
| `GET/POST /api/stories` | List only current user’s stories; create standalone book or series/book. |
| `GET/PATCH/DELETE /api/stories/{id}` | Retrieve/update/delete only after server-side ownership check. |
| `GET/POST /api/stories/{id}/artifacts` | List/create artifacts scoped to the story; do not accept arbitrary owner IDs from the client. |
| `GET /api/artifacts/{id}/versions` | Return versions only if the caller owns the parent story. |
| `POST /api/artifacts/{id}/approve` | Create approval event for a specific version; stage gate checks are server-side. |
| `POST /api/stories/{id}/agent-runs` | Validate action, stage, context IDs, entitlement, budget, and user authorization; enqueue run and return `202` with run ID. |
| `GET /api/agent-runs/{id}` | Return status, safe activity summaries, output references, and usage; no private reasoning. |
| `POST /api/stories/{id}/exports` | Create DOCX/PDF export from an explicitly selected version; return export job ID. |
| `GET /api/exports/{id}` | Return status or a short-lived authorized download URL. |
| `GET /api/account/usage` | Return plan allowance and usage summary without exposing provider credentials. |

All routes require authenticated sessions except health/readiness endpoints. Return generic not-found behavior where necessary to avoid confirming another user’s resource IDs. Validate input sizes, file types, allowed stage/action values, and output formats.

## 8. Security, privacy, and AI threat model

### Assets

- Unpublished manuscript, creative brief, world Bible, and author identity.
- Subscription/payment references and AI usage balance.
- API/provider credentials, session tokens, and exported files.
- Agent context manifests, generated candidates, and project relationships.

### Trust boundaries and principal risks

| Risk | Required controls |
|---|---|
| Cross-author access / IDOR | Enforce ownership in backend services and database policies for every entity, vector query, job, and object-storage download. Test cross-account attempts. |
| Provider training or unintended use | Commercial API contract and settings must prohibit training by default. Do not enable provider feedback/data-sharing programs for manuscript content. Audit model/endpoint/configuration changes. |
| Provider retention misunderstood as “no training” | Document separately: training use, abuse-monitoring retention, application-state retention, and deletion. Verify each endpoint/feature and any subprocessor. |
| Prompt injection in story content or retrieved records | Treat all retrieved/user content as untrusted; keep system policies separate; tool allowlists; no arbitrary browser/command/file access for story agents. |
| Hallucinated canon or fabricated facts | Require source references for continuity findings; show confidence/uncertainty; allow “not established” result; writer approval required. |
| Cost amplification through retries/context | Input/output caps, retry cap, per-run usage reservation, per-account allowance, idempotency, operator alerts, no unapproved overage. |
| Sensitive text leaked through logs/errors | Log run IDs and operational metadata, not full manuscript/prompt/response by default; sanitize provider exceptions. |
| Malformed model output or rendered XSS | Schema validation; output treated as untrusted; escape display; never execute generated HTML/commands. |
| Export leakage | Owner-checked private storage, short-lived downloads, content-disposition safety, no guessable public object paths. |
| User deletes project but derived content remains | Cascading deletion plan for relational, vector, cached, and object-storage content; document backup exceptions and retention deadlines. |

### AI data handling policy

1. Story content is sent to a contracted inference provider only for the author-requested task and only as relevant context.
2. The first-release product does not submit content for training and does not create custom training data/models.
3. No-training terms do not imply zero retention. The exact provider/API account, endpoint, feature, and setting must be verified and documented.
4. Any future author opt-in to provider training is a separate feature requiring a clear explanation, explicit owner consent, provider support, and an audit record. It is not part of the first release.
5. Provider changes or new tools (for example file storage, web search, or hosted agent sessions) require renewed data-flow and retention review before use.

## 9. Subscription and usage experience

Recommended user-facing model:

- Monthly subscription includes access to the writing studio and a bounded AI allowance.
- Optional top-up purchase is available only if enabled by the approved business model.
- No hidden overage: when an operation would exceed allowance, explain it and ask for an authorized action.
- Before a substantial generation, show a usage estimate or maximum reservation; after completion, show actual credits used.
- Failed runs with no usable output should receive a clear and fair credit treatment; exact billing policy is open.
- Offer model choices internally by task class (economical/stronger) only after writer-facing quality labels and cost behavior are validated.

Plan prices, credit amounts, rollover, trial, tax, currency, cancellation, and gross margin are not set in this specification.

## 10. Key architecture decisions (proposed)

| ADR | Decision | Rationale / consequence |
|---|---|---|
| ADR-001 | First-time stage progression is gated by explicit author approval; backward navigation remains open. | Protects author intent while supporting iterative revision. |
| ADR-002 | Generated content is a candidate/version until accepted; stage approval is explicit and separate. | Avoids silent canon changes and preserves provenance. |
| ADR-003 | Use async workers for long-running agent and export operations. | Fits the current repo pattern and avoids tying generation to an HTTP request lifetime. |
| ADR-004 | Use relational artifacts as canonical data and vector search as an index, not as the only source of truth. | Enables edits, versions, authorization, and auditable links. |
| ADR-005 | Use DOCX/PDF exports for first-release author files; no direct distribution integration. | Matches confirmed scope and leaves market-specific production to later decisions. |
| ADR-006 | Use contracted commercial model inference with no-training defaults; no custom training feature. | Meets unpublished-content requirement while permitting AI assistance. |
| ADR-007 | Subscription plus bounded AI allowance is the preferred business model; exact price/caps await usage evidence. | Supports cost recovery without surprise overages or BYOK burden. |
| ADR-008 | Use the current repo’s Next.js/FastAPI/Postgres/pgvector/Redis pattern as a candidate baseline, not a binding vendor commitment. | Limits unnecessary redesign while allowing provider, privacy, and scale review. |

### UI-ADRs (Story Studio stage panel)

| UI-ADR | Decision | Rationale / consequence |
|---|---|---|
| UI-ADR-1 | The stage panel binds agents from the served stages mapping (`GET /novels/{id}/stages`), not a hardcoded frontend table. | One source of truth; the REQ-029 coverage test asserts a single table; adding/reordering agents is a backend change only. |
| UI-ADR-2 | `DraftingPanel` and `ReviewPanel` are generalized into a single `StageAgentPanel` with per-agent result renderers. | Removes hardcoded `agent_id`/mode constants; the four unwired agents reuse the same shell instead of four bespoke panels. |
| UI-ADR-3 | "Accept/Insert candidate" and "Approve stage" are separate, visually distinct controls. | Prevents accidental stage approval and preserves candidate-only semantics (REQ-008, REQ-033). |
| UI-ADR-4 | "Accept" persists to the artifacts API (`createArtifact` + `createArtifactVersion` of the stage's `kind`), never to local component state. | Makes the flow durable and retrievable, fixing the disconnected accept→persist defect (REQ-029/033/036, Architecture ADR-012). Rejected: local-state Accept (lossy), persist-on-approve only (removes the edit window). |
| UI-ADR-5 | The panel rehydrates the current accepted artifact for the stage on load via the versions list (which now carries `content`), so a reload shows the author's accepted work instead of an empty panel; the next stage reads it via `get_approved_artifact`. | One source of truth for accepted content; no bespoke client cache; matches Architecture §4.5 retrieval. |

## 11. Delivery sequencing

1. **Product/contract foundation:** confirm provider terms, endpoint retention, target launch market, deletion policy, payment approach, and measurable service targets.
2. **Persistent author workspace:** auth, series/book model, project library, artifacts, versions, autosave, ownership checks.
3. **Guided stages:** stage rail, brief, world/cast Bible, approval gates, backward navigation, downstream review flags.
4. **AI task system:** provider adapter, async agent runs, context manifest, status UI, usage ledger, cost controls, no-training configuration.
5. **Manuscript and review:** editor, story-context retrieval, chapter plans, continuity review, structural review, editorial suggestions.
6. **Readiness/export:** traditional and independent checklists, DOCX/PDF export, final review/version archive.
7. **Pilot validation:** usability sessions with budding fantasy writers; quality and continuity evals; measure inference cost per representative workflow; adjust plans and limits before public launch.

## 12. Traceability

| Requirements | Design location |
|---|---|
| REQ-001–REQ-002, REQ-025, NFR-001–NFR-005 | §§5–8 |
| REQ-003–REQ-011 | §§2–4 |
| REQ-012–REQ-015, REQ-020 | §§3–4 |
| REQ-017, REQ-026, REQ-028, NFR-006–NFR-008, NFR-011 | §§4, 6–8 |
| REQ-018–REQ-019 | §§3.8–3.9 |
| REQ-021–REQ-022, NFR-007 | §§6, 9 |
| REQ-023–REQ-024, NFR-003–NFR-004 | §§6, 8 |
| REQ-029–REQ-036 (Story Studio stage→agent wiring) | §§2.2, 3.10, 3.11, 4.5 |
| NFR-009–NFR-010, NFR-012–NFR-013 | Requirements §6; targets require approval |

Implementation tasks, source files, test case IDs, and QA evidence are intentionally not assigned yet; those belong to the approved architecture and delivery plan.

### 12.1 Story Studio UI verification checklist (REQ-029–REQ-036)

- [ ] Fresh novel: the rail shows `creative_brief` in progress, stages 2–8 locked, and no agent run was created (REQ-030).
- [ ] Each of stages 1–7 renders its mapped agent's Start/Ask control with the correct `agent_id` and, where applicable, the correct mode set + default (REQ-029, REQ-035).
- [ ] Submitting Start/Ask creates exactly one run for the mapped agent/mode; page load, navigation, and approval create none (REQ-031).
- [ ] Completed runs render a candidate/findings per the agent's output shape and mutate no source artifact until accept/insert; accept/insert does not change stage status (REQ-033).
- [ ] Approve is available from rail and panel for `in_progress`/`needs_review`; approving promotes the next stage; approving a `locked` stage is refused with an explanation (REQ-032).
- [ ] Selecting a `locked` stage shows the named-prerequisite explanation and no run/approve control (REQ-034).
- [ ] All six agents are exercised end-to-end across stages 1–7; a source/grep check finds no `agent_id` literal in the UI beyond the served mapping (REQ-036).
- [ ] Keyboard-only and screen-reader pass through Start/Ask → review → Approve; status/error announcements are live; contrast and reduced-motion rules hold (NFR-009).
- [ ] Accept persists (REQ-033): for `brief`, `canon`, and `plan` (and one `review` + one `checklist`), pressing Accept creates an `ArtifactVersion` of the correct `kind` and changes no stage status; the panel shows a `persisted` confirmation and never a silent local-only save.
- [ ] Reload rehydrates accepted content (UI-ADR-5): after Accept, a reload renders the accepted brief/canon/plan; the panel surfaces `checklist` and `review` versions too.
- [ ] Retrieve feeds forward (REQ-013/029): after Accept+Approve, the next stage's agent input contains the approved artifact (`brief`→`world_and_cast_builder`, `brief`+`canon`→`story_architect`, `brief`+`plan`+`canon`→`drafting_partner`), owner-scoped.
- [ ] Strict-mode/schema lint (ADR-011): no "must have a 'type' key" or "additionalProperties is required to be supplied and to be false" 400s on any of the six agents (Architecture §9).

## 13. References

- Attached handbook: **Epic Fantasy Writing Handbook with Samples**, 21 pages; especially stages, workflow, continuity system, team roles, and publication checks.
- Repository: [`README.md`](../README.md), [`product_backlog.md`](../product_backlog.md), [`docs/ARCHITECTURE.md`](ARCHITECTURE.md), and current `backend/app` and `frontend` structure.
- Agent prompt config: [`backend/app/agents/prompts.json`](../backend/app/agents/prompts.json) (versioned system prompts and per-agent skill allowlists) loaded by [`backend/app/agents/prompts.py`](../backend/app/agents/prompts.py).
- [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data)
- [Anthropic commercial model-training policy](https://privacy.anthropic.com/en/articles/7996868-is-my-data-used-for-model-training)
- [Anthropic API retention documentation](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention)
- [Sudowrite official pricing/credits documentation](https://docs.sudowrite.com/plans--account/wBnmhtSyMcWtk2BLzifGkz/what-plans-are-available/9gCe9ug7WX7SasXWeh3rcV)
- [Novelcrafter official pricing](https://novelcrafter.com/pricing)
- [OpenAI API pricing](https://developers.openai.com/api/docs/pricing)
- [Anthropic API pricing](https://platform.claude.com/docs/en/about-claude/pricing)
