# Fantasy Novel Writing Studio — Product Requirements

**Status:** Draft for architecture
**Version:** 0.2
**Date:** 2026-12-28
**Product name:** Fantasy Novel Writing Studio (working title)
**Readiness:** **CONDITIONAL** — suitable for architecture decomposition with the assumptions below; provider contract, pricing limits, target market, and service-level targets require confirmation before production launch. The Story Studio stage→agent wiring amendment (§4.1–§4.2, REQ-029–REQ-036, task T-036) is complete and testable; the remaining conditional items are unchanged (§9).

## 1. Purpose

Specify the first release of a subscription web application that helps individual authors develop fantasy novel ideas into publication-ready manuscripts with AI assistance. The author retains creative authority: AI produces proposals and editorial assistance, while the author reviews, edits, accepts, and approves work.

The handbook, **The Epic Fantasy Writer’s Production Handbook**, supplies the proposed eight-stage writing lifecycle. It explicitly treats the sequence as flexible and recommends recording versions, decisions, canon, and handoffs. The repository is useful evidence of existing implementation capabilities, not automatic product approval.

## 2. Scope and evidence

### 2.1 First-release scope

- Fantasy fiction, including standalone novels and series.
- Individual authors; no human co-author/editor collaboration features.
- A web-based project workspace with persistent account-owned content.
- A progressive first-time workflow with author approval between stages and navigation back to earlier stages.
- Specialized AI agents available as service features at appropriate workflow stages.
- Author-controlled review and editing of generated content.
- Publication-readiness checklists and exports in DOCX and PDF.
- Subscription and cost-recovery model to be validated through usage measurement.
- Contracted model-provider inference with no-training use of author content by default.
- No custom model training, fine-tuning, or dataset-training feature in the first release.

### 2.2 Explicitly out of scope for first release

- Non-fantasy writing workflows (future release; keep the design extensible without implementing them now).
- Human collaboration, shared projects, and editor/team roles.
- Direct submission to publishers/agents or upload to distributors.
- Guaranteeing publication, sales, legal clearance, copyright protection, or market success.
- Custom model training or fine-tuning.
- Market-specific print/ebook production requirements beyond the agreed DOCX/PDF export.

### 2.3 Evidence labels

| Label | Meaning |
|---|---|
| **U — User-confirmed** | Explicitly requested or clarified by the user. |
| **H — Handbook** | Supported by the attached writing handbook; craft guidance, not a mandatory formula. |
| **R — Repository evidence** | Existing behavior or structure in the reference repository; not automatically approved product scope. |
| **P — Proposed** | A product or quality recommendation requiring approval. |
| **O — Open** | An unresolved decision or value to confirm. |

### 2.4 Existing repository baseline

The local repository currently includes Google sign-in, user-scoped novel records, async generation jobs, lore retrieval, and Markdown/PDF export. Its Next.js, FastAPI, Supabase/Postgres/pgvector, and Redis/RQ structure can inform architecture. The current agent flow and data model are more chapter-generation-oriented and fantasy-specific than this product scope. Existing behavior must not be mistaken for an approved requirement.

## 3. Users and primary outcomes

### Primary user

An individual budding or experienced fantasy author who has an idea, may not know how to structure a novel or series, and wants a persistent workspace and AI assistance without giving up creative control.

### User outcomes

1. Turn an idea into a usable, revisable creative brief.
2. Develop and maintain a coherent world, cast, chronology, and story plan.
3. Draft and revise with relevant story context.
4. Find continuity and structural issues with evidence and actionable suggestions.
5. Prepare a submission or independent-publication package and export the selected manuscript.
6. Return to the project later and resume with saved work and version history.

## 4. Workflow and content status model

The default stages are: **Creative Brief → World and Cast → Story Design → Draft → Structural Review → Editorial Passes → Publication Preparation → Final Checks**.

Each stage and artifact should distinguish:

- **Locked / Not started:** prior stage approval is required for first-time progression.
- **In progress:** writer is editing or preparing material.
- **AI candidate:** generated proposal not yet accepted as working material.
- **Needs author review:** output awaits a decision.
- **Approved:** author approved the artifact/stage for downstream use.
- **Needs review:** upstream changes may affect this artifact.
- **Superseded:** retained for history but not current.
- **Discarded:** not used as current work, retained only according to the agreed history policy.

The stage rail allows navigation back at all times. A change to an approved upstream artifact creates a new version and marks dependent downstream artifacts **Needs review**. It must not silently overwrite them. “Accept candidate” and “Approve stage” are separate decisions: accepting an output does not automatically approve the entire stage.

### 4.1 Stage → agent mapping (author-confirmed)

Every stage must present the agent action(s) that belong to it. An agent is identified by its `prompts.json` agent id; a *mode* is the `mode_prompts` key used for agents that define one (`drafting_partner`, `story_editor`). Stage identifiers are the `STAGE_TYPES` values in `backend/app/services/workflow.py`, in pipeline order.

| # | Stage (`stage_type`) | Agent (`agent_id`) | Mode(s) offered | Notes |
|---|---|---|---|---|
| 1 | `creative_brief` | `brief_coach` | — (single pass) | Clarify / enhance the brief; candidate only (REQ-005, REQ-029). |
| 2 | `world_and_cast` | `world_and_cast_builder` | — | Proposes provisional canon records; approval creates canon (REQ-029). |
| 3 | `story_design` | `story_architect` | — | Proposes series direction, outline, chapter grid (REQ-029). |
| 4 | `draft` | `drafting_partner` | `brainstorm`, `continue`, `draft`, `rewrite` | Already wired; remains the only agent at this stage (REQ-013, REQ-029). |
| 5 | `structural_review` | `story_editor` | `continuity`, `developmental` | First of two stages sharing `story_editor`; see §4.2 note. |
| 6 | `editorial_passes` | `story_editor` | `line_copy` (primary); `continuity` check permitted | Second stage sharing `story_editor`; line/copy is the constitutive pass here. |
| 7 | `publication_preparation` | `publication_readiness_advisor` | — | Route checklists (traditional / independent); requires REQ-018 checklists. |
| 8 | `final_checks` | — (author-only gate) | — | No agent runs here; the author records the final review (REQ-020). **Deliberate exception** to "every stage has an agent" — see REQ-029. |

Coverage check: all 6 agents appear at least once (`brief_coach`, `world_and_cast_builder`, `story_architect`, `drafting_partner`, `story_editor`, `publication_readiness_advisor`); `story_editor` is the only agent bound to two stages, differentiated by mode; `final_checks` is the only stage with no agent. The agent-runs API (`POST /api/novels/{id}/agent-runs` accepting any `agent_id`, worker dispatch via `getattr(tasks, agent_id)`) already supports this mapping — the requirement is on UI reachability and stage state, not new backend capability.

### 4.2 Stage state machine (author-confirmed rules)

Normative rules for creating and advancing stages. "Locked" may only mean *a later stage whose predecessor is not yet approved*; it must never describe the first stage of a new novel.

1. **Creation — first stage starts in progress.** When a novel is created, all 8 stages are created in pipeline order; stage order 1 (`creative_brief`) is created with status **`in_progress`**, and stages 2–8 are created **`locked`**. Exactly one stage is `in_progress` at creation. No LLM/agent call is made during creation ("manual start").
2. **Manual agent start.** An agent run for a stage is started only by the author's explicit *Start/Ask* action in that stage's UI, which submits the stage's mapped agent (and chosen mode, where applicable) via the agent-runs API. A run must never be triggered automatically by page load, by novel creation, or by an approval of another stage.
3. **Candidate, never a mutation.** A completed run produces an AI candidate (or, for `story_editor`, findings/suggestions). Nothing in the manuscript, canon, brief, or plan is changed until the author explicitly accepts/inserts it (REQ-008). Accepting a candidate does **not** approve the stage.
4. **Approval advances exactly one step.** Approving the current stage (only valid from `in_progress` or `needs_review`) marks it **`approved`** (recording the approved version when the stage has one) and promotes the immediately following stage from `locked` to `in_progress`. Approving the final stage (`final_checks`) leaves no successor to promote and completes the pipeline.
5. **Backward navigation is always open.** Approved and earlier stages remain navigable/editable at any time (REQ-007); editing an approved stage creates a new version and marks dependents `needs_review` (§4, REQ-027). Re-approving an upstream stage must not silently rewrite downstream artifacts.
6. **Locked stages explain themselves.** A `locked` stage cannot be run or approved; selecting it shows why it is locked (e.g. "Approve Creative Brief to unlock this stage") rather than a blank or broken panel. The current `in_progress` stage is always approvable — the rail must never reach a state where no stage is approvable while the pipeline is unfinished.

Invariants that must hold at all times (checked by REQ-036): (a) exactly one stage is `in_progress` until all 8 are approved; (b) a stage is `locked` only if its predecessor is not `approved`; (c) every agent in §4.1 is reachable from its stage's UI; (d) no agent run exists that was not explicitly started by the author.

## 5. Functional requirements

Each requirement includes an acceptance criterion and verification method. Priorities: **P0** = required for first release; **P1** = desired for first release if feasible; **P2** = future consideration.

| ID | Priority / Source | Requirement | Acceptance criteria and verification |
|---|---|---|---|
| REQ-001 | P0 / U, R | The application shall authenticate authors and persist each author’s projects so they can be retrieved after a later sign-in. | Create a project, sign out, sign in as the same user, and reopen it with its saved artifacts. Automated integration test plus manual end-to-end check. |
| REQ-002 | P0 / U, H, P | An author shall create either a standalone novel or a series containing books. | Tests create both structures, retrieve them, and verify book-to-series relationships and owner scope. |
| REQ-003 | P0 / U, H | The first-release workflow shall be designed and labeled for fantasy fiction. | Fantasy brief, world/cast, story-design, draft, review, and publication-preparation screens are available in the first release. Product acceptance walkthrough. |
| REQ-004 | P0 / U, H | The Creative Brief shall support premise, intended audience, fantasy subgenre/setting, time period, tone, viewpoint, theme, scope, constraints, ending direction, and open questions. | Save and reload a brief containing all fields; incomplete optional fields remain visibly incomplete rather than receiving invented defaults. Form and persistence tests. |
| REQ-005 | P0 / U | The author may ask the Brief Coach to clarify or enhance a brief; generated suggestions shall be separate from the author’s original text. | Generate a candidate, edit it, accept or reject it, and verify the original remains available and unchanged until explicitly replaced. UI/API tests. |
| REQ-006 | P0 / U, H | On first progression, the next workflow stage shall require author approval of the current stage. | Attempting forward progression before approval is blocked with an explanation; approval unlocks the next stage. Workflow-state tests. |
| REQ-007 | P0 / U | Authors shall be able to navigate back to any previous stage through persistent navigation. | Navigate backward from a later stage, view/edit prior work, and return without losing current downstream work. UI end-to-end test. |
| REQ-008 | P0 / U, H, P | AI outputs shall be reviewable and editable, and authors shall be able to accept, reject, or request another candidate. | Tests confirm each decision updates status, accepted text remains editable, rejected output does not replace current content, and regeneration creates a distinct candidate/version. |
| REQ-009 | P0 / H, P | The application shall retain dated versions of key artifacts and expose comparison and restore actions. | Edit an approved artifact, inspect a diff, restore an earlier version, and verify both versions remain in history. Automated version-service tests and UI check. |
| REQ-010 | P0 / H, P | The Story Bible shall support fantasy-relevant records, including characters, places, factions, history/timeline, magic rules, creatures, terminology, relationships/family trees, and knowledge of secrets. A relationship/pedigree tree view shall be generated from stored relationship records. | Create, edit, search, and link representative records; mark records approved, provisional, or discarded. CRUD/search tests. |
| REQ-011 | P0 / H, P | Authors shall create series direction, a book-level central question/ending, a book outline, a chapter grid, and optional scene boards. | Create and edit each supported artifact; scene boards can be skipped and text cards remain usable. UI and persistence tests. |
| REQ-012 | P0 / U, H, P | The manuscript workspace shall support author-written chapter/scene content and insertion of selected AI suggestions. | Manual edits persist; generated text is not inserted unless the author chooses; chapter ordering and version references remain correct. Editor integration tests. |
| REQ-013 | P0 / U, H, P | The Drafting Partner shall use the relevant approved brief, approved canon, current plans, and actual manuscript context for the selected task. | A test project with relevant and irrelevant facts produces a context manifest containing only the selected project’s relevant records; no cross-project retrieval. Integration tests. |
| REQ-014 | P0 / H, P | The application shall distinguish approved canon, provisional plans, and facts actually present in the manuscript. | Context display and agent run records show source type and version; tests seed a conflict and verify the agent flags it rather than silently selecting a fact. |
| REQ-015 | P0 / H, P | A single Story Editor shall provide continuity, developmental, and line/copy editing as reviewable findings and suggestions that are actionable, prioritized, and linked to relevant manuscript locations or Bible records. | Findings/suggestions include type, priority/severity, explanation, evidence/reference, affected artifacts, proposed change, and author decision state; continuity, developmental, and line/copy outputs are each produced without overwriting the manuscript. Evaluation dataset and manual editorial review. |
| REQ-017 | P0 / U, R, P | Long-running AI operations shall run asynchronously and expose queued, running, completed, and failed states. | API returns a run identifier without waiting for generation; UI shows current stage/agent and failure outcome; a failure does not corrupt approved content. API and worker integration tests. |
| REQ-018 | P0 / U, H | Publication preparation shall provide separate checklists for traditional submission and independent production. | Each route displays its own relevant package checklist; readiness status reflects incomplete checks and does not claim publication success. Acceptance walkthrough. |
| REQ-019 | P0 / U | The author shall be able to export the selected manuscript as DOCX and PDF. | Exported files open as valid DOCX/PDF, contain the selected version in chapter order, and include title and author-selected metadata. Automated format validation plus manual document review. |
| REQ-020 | P0 / U, H, P | Final checks shall record which manuscript/package version was reviewed and whether it is ready for the selected destination. | A final review record identifies route, version, date, reviewer (author), check outcomes, and unresolved issues. Tests verify a later edit makes the prior record no longer current. |
| REQ-021 | P0 / U, P | The application shall show subscription entitlement and AI usage, and shall prevent AI usage from exceeding the account’s authorized allowance without explicit overage consent. | Simulated plan/usage tests show allowance, estimated and actual run usage, reject or request consent at the limit, and reconcile a completed run to its usage ledger. |
| REQ-022 | P0 / U, P | Subscription plans shall be manageable through an approved billing provider; access to paid AI features shall follow server-verified entitlements. | Test active, expired, upgraded, and canceled subscription states against entitlement rules. Cancellation/data-access policy is an open commercial decision and must be approved before release. |
| REQ-023 | P0 / U | The product shall not train or fine-tune models on author content in the first release. Contracted inference providers and configured API features shall be selected and operated so author content is not used for model training by default. | Verify provider contract/terms and production account settings; inspect application calls and configuration for training, fine-tuning, or dataset-upload paths; confirm none exist. Provider review and configuration audit. |
| REQ-024 | P2 / U, P | Any future option to share author materials for provider model training shall require explicit, informed, owner-authorized consent and a provider-supported opt-in path. | Not a first-release feature. Before enabling it in a future release, test that default is off, consent is scoped and recorded, and no content is sent without consent. |
| REQ-025 | P0 / U, P | Authors shall be able to export their project data and request deletion of a story and associated data. | Export contains the author’s selected project data; deletion removes associated database/vector/file records according to the published retention policy. Integration tests. |
| REQ-026 | P0 / P | Agent runs shall retain task/status/usage/context-version metadata and concise activity summaries without exposing private model reasoning. | Run detail shows selected context references, result status, and usage; tests/log review confirm chain-of-thought or hidden reasoning fields are not returned or logged. |
| REQ-027 | P1 / P | The application should warn when an upstream edit makes a dependent approved artifact potentially stale. | Edit an upstream canon item; the system marks linked downstream artifacts “Needs review” and explains the dependency without rewriting them. Dependency tests. |
| REQ-028 | P0 / P | Each agent shall be equipped with a defined, allowlisted set of skills/tools supporting its goal and output, and shall not be able to invoke unapproved tools. | Per-agent skill manifests exist; tests verify each agent can only call its declared skills/tools and that story content cannot grant or invoke tools. |
| REQ-029 | P0 / U | **Stage → agent mapping.** Every stage in §4.1 shall offer its mapped agent action from that stage's UI: `creative_brief`→`brief_coach`; `world_and_cast`→`world_and_cast_builder`; `story_design`→`story_architect`; `draft`→`drafting_partner` (modes `brainstorm`/`continue`/`draft`/`rewrite`); `structural_review`→`story_editor` modes `continuity`/`developmental`; `editorial_passes`→`story_editor` mode `line_copy` (with `continuity` check permitted); `publication_preparation`→`publication_readiness_advisor`; `final_checks`→no agent (author-only gate per REQ-020). | UI walkthrough from a fresh novel: for each of stages 1–7 the mapped agent's action control is present and submitting it creates an agent run with the correct `agent_id` (and `mode` where applicable), verified by API/test capture of the run request. Automated coverage test asserts the mapping table in §4.1 matches the UI's stage→agent binding. |
| REQ-030 | P0 / U | **Manual start on creation.** Creating a novel shall set stage 1 (`creative_brief`) to `in_progress` (not `locked`), stages 2–8 to `locked`, and shall make **no** LLM/agent call. | Unit/API test: create a novel, assert stage statuses are `[in_progress, locked ×7]` in pipeline order and zero agent runs/jobs were enqueued by creation. |
| REQ-031 | P0 / U | **Author-triggered runs.** An agent run shall be started only by the author's explicit Start/Ask action in the owning stage's UI. Page load, novel creation, approving another stage, and navigating the rail shall never start a run automatically. | UI/API tests: load the novel page, navigate stages, and approve a stage with no run control pressed; assert no new agent run exists. Pressing Start creates exactly one run for the mapped agent/mode. |
| REQ-032 | P0 / U | **Approval advances the pipeline.** `Approve` shall be available (from the rail and the stage panel) for every stage in `in_progress` or `needs_review`; approving marks the stage `approved` and promotes the next `locked` stage to `in_progress`. Approving `final_checks` completes the pipeline with no successor. The pipeline shall never reach a state with no approvable stage before completion. | Workflow-state tests: drive a novel through all 8 approvals in order, asserting after each approval the approved stage is `approved`, the next stage is `in_progress`, all later stages remain `locked`, and at every step exactly one stage is approvable. Negative test: approving a `locked` stage is refused/blocked. |
| REQ-033 | P0 / U | **Candidate-only output.** Every agent run reachable from the Story Studio shall return a candidate (or findings/suggestions for `story_editor`) and shall not mutate the manuscript, canon, brief, or plan until the author explicitly accepts/inserts it. Accepting a candidate shall not approve the stage (REQ-008, REQ-015). | For each agent in §4.1: run it, assert the source artifact is byte-identical before and after the run, then accept/insert and assert only that explicit action changes it. Assert stage status is unchanged by run completion and by candidate acceptance. |
| REQ-034 | P0 / U, H | **Locked-stage explanation.** Selecting a `locked` stage shall explain what unlocks it (the predecessor stage that must be approved) and shall not offer a run or approve action for that stage. | UI test: with stage 1 `in_progress`, select stage 2+ and assert the lock explanation naming the required predecessor approval is shown and no Start/Approve control for the locked stage is enabled. |
| REQ-035 | P0 / U | **Shared-editor stage differentiation.** `structural_review` and `editorial_passes` shall both use `story_editor` but offer stage-appropriate modes: structural review defaults to `continuity`/`developmental`; editorial passes defaults to `line_copy` (a `continuity` re-check remains permitted). A major issue found in `line_copy` work shall route the author back to structural review rather than being auto-fixed (REQ-015). | UI tests: open each stage and assert the offered modes and default mode match §4.1; run each mode and assert findings carry type/priority/evidence and no manuscript change occurs. Manual editorial review of one run per mode. |
| REQ-036 | P0 / U | **Reachability invariant / no unreachable agent.** At any point in the pipeline, every agent in §4.1 shall be reachable from its stage's UI once that stage is unlocked; the four agents `brief_coach`, `world_and_cast_builder`, `story_architect`, `publication_readiness_advisor` shall have a UI path (today they are API-only). The invariants in §4.2 (exactly one `in_progress` until completion; `locked` only when predecessor unapproved) shall hold after every transition. | End-to-end test: from a fresh novel, approve through all 8 stages, and at each unlocked stage start its mapped agent and receive a candidate/findings; assert all 6 agents were exercised. Static UI check (grep/source test) asserts each `agent_id` in §4.1 appears as a run target in the novel detail UI. State-machine property test over random approve/edit sequences asserts the invariants. |

## 6. Non-functional requirements

| ID | Priority / Source | Requirement | Acceptance criteria and verification |
|---|---|---|---|
| NFR-001 | P0 / U, P | Authorization shall be enforced server-side for every story, artifact, agent run, usage record, and stored export. | Cross-account tests cover read, update, delete, generation, retrieval, and export. Use owner filters and database row-level policies where available. |
| NFR-002 | P0 / P | Data shall be encrypted in transit and at rest; provider credentials shall remain server-side. | Configuration review confirms TLS, managed encryption, secret storage, and no provider secret in browser bundles or API responses. |
| NFR-003 | P0 / U, P | Unpublished content sent to a provider shall be used for inference only under provider terms/configuration that prohibit training by default. | Verify model/provider, API product, endpoint, terms, settings, and subprocessors before production; repeat on provider/model/configuration change. |
| NFR-004 | P0 / P | Provider data retention and application-state behavior shall be documented per endpoint/feature; the application shall minimize prompt, output, and log retention outside its own storage. | Data-flow inventory maps each external call to data, purpose, retention, and deletion. Confirm API storage flags and provider settings in deployment review. Zero retention is not assumed unless contract/configuration verifies it. |
| NFR-005 | P0 / U, P | Successfully saved story data shall persist across logout/login and application-process restart. | Integration tests create/edit, restart the application, and retrieve the latest acknowledged version. Backup restoration shall be tested in a non-production environment. Numeric RPO/RTO remain open. |
| NFR-006 | P0 / P | AI context and retrieval shall be scoped to the author and selected project; retrieved content shall be treated as untrusted data, not instructions. | Security tests attempt cross-tenant retrieval and prompt-injection content; agent tools are allowlisted and cannot perform unapproved external actions. |
| NFR-007 | P0 / P | AI requests shall have bounded input/output and retry budgets, with cost recorded per operation. | Tests enforce configured context, output, retry, and account budgets; provider timeouts/429/5xx fail gracefully and do not leak secrets or overwrite approved content. Exact ceilings require cost testing. |
| NFR-008 | P0 / P | Sensitive manuscript text shall not appear in routine application logs or analytics unless explicitly required and approved. | Log inspection verifies redaction; observability still records request/run IDs, states, timings, provider model, and usage. |
| NFR-009 | P1 / P | Core workflow screens should conform to WCAG 2.2 AA. | Automated accessibility scan plus keyboard and screen-reader review of sign-in, stage navigation, editor, approval, and export flows. |
| NFR-010 | P0 / O, P | Performance targets shall be agreed before production launch; AI generation must not block ordinary web requests. | Worker/API test confirms generation is queued asynchronously. Candidate targets for review: p95 project load under 3 seconds and save acknowledgement under 2 seconds at an agreed pilot load. These targets are proposed, not approved. |
| NFR-011 | P0 / P | Job processing shall be recoverable and idempotent enough to avoid duplicate chapters or duplicate charges after worker retries. | Inject worker restarts/timeouts; verify a retry cannot create duplicate output or duplicate usage entries and that the run reaches a visible terminal state. |
| NFR-012 | P0 / O, P | Backup retention, account deletion completion, and disaster-recovery targets shall be defined and published. | Architecture and operational runbook specify approved retention, RPO/RTO, deletion propagation, and tested restore evidence before production. |
| NFR-013 | P0 / P | The product shall present AI-generated text and review as assistance, not as guaranteed publication quality, fact-checking, legal advice, or rights clearance. | UI copy and export/readiness screens include appropriate scope language; product review verifies no unsupported guarantee claims. |

## 7. Business and AI-cost requirements

### 7.1 Proposed subscription approach

**Recommendation:** a managed subscription that includes a bounded monthly AI allowance, with optional author-approved top-ups. Avoid unmetered AI use and avoid requiring authors to supply their own model-provider API keys in the initial release. The product should not apply overage charges without explicit consent.

Do not set plan prices or allowances from competitor comparisons alone. Establish them by instrumenting representative end-to-end author workflows and measuring provider and infrastructure costs.

### 7.2 Public pricing evidence (checked 2026-12-26)

- Sudowrite’s official help page describes monthly bundled credit plans: Hobby & Student, 300,000 credits, $19 month-to-month or $10/month equivalent billed annually; Professional, 1,500,000 credits, $29 monthly or $22/month annual equivalent; Max, 6,000,000 credits, $100 monthly or $75/month annual equivalent. These are U.S. web prices before tax. [Official plans page](https://docs.sudowrite.com/plans--account/wBnmhtSyMcWtk2BLzifGkz/what-plans-are-available/9gCe9ug7WX7SasXWeh3rcV)
- Novelcrafter’s official pricing page lists $4, $8, $14, and $20 USD/month tiers; AI-enabled tiers use bring-your-own-key, separating the software subscription from model-provider usage. Prices may be localized. [Official pricing page](https://novelcrafter.com/pricing)
- Official provider API pages publish model-dependent token rates. At the time checked, OpenAI lists GPT-4.1 mini at $0.40 per million input tokens and $1.60 per million output tokens; Anthropic lists Claude Sonnet 5.6 at $2 and $10 per million input and output tokens. Rates and models change; use the provider’s current pricing and contract when forecasting. [OpenAI pricing](https://developers.openai.com/api/docs/pricing) · [Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing)

These are market references, not recommended prices or a claim that one model/provider is selected.

### 7.3 Cost model

For each agent run, record:

- Provider/model, endpoint, input/output/cached tokens, and tool/embedding charges.
- Retry and failure outcomes, including provider-side charges when known.
- Project/author/run identifiers, with content omitted from ordinary usage records.
- Actual usage and the author-facing allowance/credit amount.

Estimate service cost as:

`provider inference + embeddings/tools + allocated hosting/storage + payment fees + support/operations`

Set included plan allowances against measured high-usage cases and an approved gross-margin target. Use cost-efficient models for bounded extraction/summarization and evaluate higher-capability models for prose and substantive critique. Provide transparent estimated and actual credits; avoid promising a fixed “cost to write a novel” before pilot measurements.

### 7.4 Commercial decisions still open

- Plan names, price, billing cadence, currency, taxes, and refund policy.
- Included allowance, top-up sizes, credit expiry/rollover, and failed-run credit policy.
- Whether a capped trial is offered and its AI allowance.
- Cancellation and post-cancellation access to manuscripts/exports.
- Gross-margin target and expected monthly/peak usage.

## 8. Privacy and data lifecycle

1. The author’s workspace is the system of record for briefs, canon, manuscript, versions, agent outputs, and exports.
2. Only task-relevant project context is sent to the configured provider for an explicitly initiated AI task.
3. Provider inference is not the same as provider training. First release must not enable training on author content.
4. No custom fine-tuning/training pipeline or training dataset management is included.
5. Provider retention is endpoint- and contract-dependent. Disclose it accurately; do not claim zero retention unless verified for the actual account, endpoint, feature, and configuration.
6. Maintain a content/data-flow inventory and review it when adding a provider, model, endpoint, external tool, or feedback mechanism.
7. Define application retention, backup retention, user-requested deletion, and deletion propagation to vectors and object storage before production.
8. A future training-sharing option, if pursued, requires explicit informed consent from the story owner, provider support for that consent, and auditable scope. It must not be conflated with submitting ordinary product feedback.

### Provider evidence

Provider documentation reviewed for this draft says:

- OpenAI API content is not used for model training by default, while abuse-monitoring retention and endpoint application-state behavior vary. [API data controls](https://developers.openai.com/api/docs/guides/your-data)
- Anthropic commercial product inputs/outputs are not used to train models by default; feedback reporting may share related conversation content for model improvement, and API retention depends on feature/arrangement. [Commercial training policy](https://privacy.anthropic.com/en/articles/7996868-is-my-data-used-for-model-training) · [API retention](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention)

These statements are time-sensitive and are not a substitute for provider contract review, DPA review, or legal advice.

## 9. Open decisions and architecture gates

| Decision | Why it matters | Recommended next action |
|---|---|---|
| Model provider(s), commercial terms, supported endpoints, and retention controls | Determines data flows, operational guarantees, feature eligibility, cost, and vendor fallback. | Compare providers against quality, no-training terms, retention, endpoint state, regions, and API prices; approve before production. |
| Subscription plan, usage unit, allowance, and top-up policy | Required for cost recovery and billing implementation. | Measure a representative pilot before setting prices or quotas. |
| Initial market, language, currency, tax, and applicable privacy rules | Affects payment, terms, localization, and content/privacy duties. | Select launch market(s) and obtain appropriate product/legal review. |
| DOCX/PDF layout requirements | “Export” can mean a working manuscript or market-specific production file. | First release exports readable author files; specify templates/metadata and later production profiles separately. |
| RPO/RTO, availability, scale, and retention periods | Needed for production operations and trustworthy data-persistence claims. | Define measurable service targets using expected pilot usage and cost limits. |
| Canceled-subscription access and data deletion time | Affects user trust, legal notices, billing rules, and storage lifecycle. | Decide access grace/read-only behavior and publish retention/deletion policy. |
| Future training-sharing preference | Provider opt-in may not support per-author or per-project granularity. | Exclude from MVP; evaluate only after provider capability and consent design are confirmed. |

## 10. Verification and traceability

| Objective | Requirement IDs | Design section | Verification evidence |
|---|---|---|---|
| Persist and protect author projects | REQ-001, REQ-025, NFR-001–NFR-005, NFR-012 | Design §§5–7 | Authz, persistence, deletion, backup/restore, provider configuration tests |
| Guide authors from idea through drafting | REQ-002–REQ-014 | Design §§2–4 | End-to-end workflow tests and writer usability sessions |
| Review and prepare a manuscript | REQ-015, REQ-017–REQ-020 | Design §§3–4 | Editorial evaluation, route checklist, DOCX/PDF validation |
| Operate AI agents with cost/privacy controls | REQ-017, REQ-021–REQ-024, REQ-026, REQ-028; NFR-003–NFR-008, NFR-011 | Design §§4, 6–8 | Agent evals, usage/cost tests, provider/endpoint review, prompt-injection tests |
| Support a subscription business | REQ-021–REQ-022 | Design §§5, 8 | Billing entitlement and ledger tests; plan economics approval |
| Story Studio stage→agent wiring (T-036) | REQ-005, REQ-006, REQ-008, REQ-013, REQ-015, REQ-017–REQ-020, REQ-029–REQ-036 | Design §§2–4 (esp. §4.1 roster, §4.2 `story_editor`); Architecture §4 | Workflow-state tests, UI reachability/coverage test, manual-start and locked-stage UI checks (REQ-029–REQ-036 criteria) |

No requirement is marked implemented or verified by this document. Test cases and QA results are to be linked after implementation.

## 11. Change history

| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-12-26 | Initial draft for architecture planning. |
| 0.2 | 2026-12-28 | Story Studio wiring amendment (task T-036, orchestrator-verified defects and user-confirmed decisions): added §4.1 stage→agent mapping for all 8 stages / 6 agents, §4.2 stage state machine (manual start; first stage `in_progress` on creation; approval unlocks the next stage), and REQ-029–REQ-036 with acceptance criteria. No existing requirement was removed or renumbered; REQ-028 restored verbatim. Readiness remains CONDITIONAL for the unrelated open decisions in §9. |
