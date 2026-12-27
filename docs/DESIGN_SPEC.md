# Fantasy Novel Writing Studio — Design Specification

**Status:** Draft for architecture
**Version:** 0.1
**Date:** 2026-12-26
**Product name:** Fantasy Novel Writing Studio (working title)
**Related requirements:** [`REQUIREMENTS.md`](REQUIREMENTS.md), [`ARCHITECTURE.md`](ARCHITECTURE.md), [`../backend/app/agents/prompts.json`](../backend/app/agents/prompts.json)
**Readiness:** **CONDITIONAL** — the product flow and conceptual design are suitable for architecture planning. Provider/retention, subscription economics, market, and operational targets remain architecture and launch decisions.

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
- **Context/agent panel:** available agent actions, inputs to be used, current run status, and resulting candidate.
- **History panel/drawer:** versions, approvals, changes, and dependency warnings.

The left rail remains available when editing. An incomplete later stage is visibly locked until the previous stage has an author approval; clicking it explains what remains. Earlier stages are always navigable.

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
| NFR-009–NFR-010, NFR-012–NFR-013 | Requirements §6; targets require approval |

Implementation tasks, source files, test case IDs, and QA evidence are intentionally not assigned yet; those belong to the approved architecture and delivery plan.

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
