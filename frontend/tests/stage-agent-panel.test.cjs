// Story Studio stage-panel tests (T-039, REQ-029..REQ-036).
//
// 1. Functional: the renderer registry dispatches all six §4.1 agents and
//    tolerates schema-shaped and malformed payloads (runs against lib/api.ts
//    — Node >= 22.6 strips its types on require()).
// 2. Source/binding (the panel components are .tsx with JSX, which Node's
//    type-stripping cannot execute, so the binding is asserted statically):
//    the served stage object — never a local table — supplies agent_id,
//    modes, default_mode and label; no hardcoded AGENT_ID/mode bindings
//    remain; approve is gated to in_progress/needs_review; locked stages
//    explain the named prerequisite and offer no actions.
//
// Run from frontend/:  npm test   (auto-discovers tests/*.test.cjs)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const api = require("../lib/api.ts");

const PANEL_DIR = path.join(__dirname, "..", "app", "novels", "[id]");
const read = (file) => fs.readFileSync(path.join(PANEL_DIR, file), "utf8");
const panelSource = read("StageAgentPanel.tsx");
const railSource = read("StageRail.tsx");
const draftingSource = read("DraftingPanel.tsx");
const reviewSource = read("ReviewPanel.tsx");

/**
 * The contract the backend worktree (parallel task) adds to
 * `GET /api/novels/{id}/stages` — mirrors docs/REQUIREMENTS.md §4.1 /
 * docs/ARCHITECTURE.md §4.2. Fixtures only: the UI must consume this, not
 * replicate it.
 */
const SERVED_STAGES = [
  { stage_type: "creative_brief", position: 0, status: "in_progress", approved_version_id: null, agent_id: "brief_coach", modes: [], default_mode: null, label: "Creative Brief" },
  { stage_type: "world_and_cast", position: 1, status: "locked", approved_version_id: null, agent_id: "world_and_cast_builder", modes: [], default_mode: null, label: "World and Cast" },
  { stage_type: "story_design", position: 2, status: "locked", approved_version_id: null, agent_id: "story_architect", modes: [], default_mode: null, label: "Story Design" },
  { stage_type: "draft", position: 3, status: "locked", approved_version_id: null, agent_id: "drafting_partner", modes: ["brainstorm", "continue", "draft", "rewrite"], default_mode: "continue", label: "Draft" },
  { stage_type: "structural_review", position: 4, status: "locked", approved_version_id: null, agent_id: "story_editor", modes: ["continuity", "developmental"], default_mode: "continuity", label: "Structural Review" },
  { stage_type: "editorial_passes", position: 5, status: "locked", approved_version_id: null, agent_id: "story_editor", modes: ["line_copy", "continuity"], default_mode: "line_copy", label: "Editorial Passes" },
  { stage_type: "publication_preparation", position: 6, status: "locked", approved_version_id: null, agent_id: "publication_readiness_advisor", modes: [], default_mode: null, label: "Publication Preparation" },
  { stage_type: "final_checks", position: 7, status: "locked", approved_version_id: null, agent_id: null, modes: [], default_mode: null, label: "Final Checks" },
];

const SIX_AGENTS = [
  "brief_coach",
  "world_and_cast_builder",
  "story_architect",
  "drafting_partner",
  "story_editor",
  "publication_readiness_advisor",
];

/* ------------------------------------------------------------------ 1.
 * Stage → agent binding coverage: every served mapped agent has a
 * dedicated result renderer (REQ-029, REQ-036). */

test("all six §4.1 agents have a dedicated result renderer (REQ-036)", () => {
  for (const agentId of SIX_AGENTS) {
    assert.equal(
      api.hasDedicatedRenderer(agentId),
      true,
      `agent ${agentId} must have a dedicated renderer`
    );
  }
  assert.equal(api.hasDedicatedRenderer("research_agent"), false);
});

test("served stages cover exactly the six agents and one author-only gate", () => {
  const servedAgents = [
    ...new Set(SERVED_STAGES.map((s) => s.agent_id).filter((a) => a !== null)),
  ].sort();
  assert.deepEqual(servedAgents, [...SIX_AGENTS].sort());
  const authorOnly = SERVED_STAGES.filter((s) => s.agent_id === null);
  assert.deepEqual(authorOnly.map((s) => s.stage_type), ["final_checks"]);
});

test("run dispatch produces a renderer payload for every served stage", () => {
  for (const stage of SERVED_STAGES) {
    if (stage.agent_id === null) continue;
    const dispatch = api.AGENT_RESULT_RENDERERS[stage.agent_id];
    assert.equal(typeof dispatch, "function", `no renderer for ${stage.agent_id}`);
    // A completed empty run must normalize without throwing, per agent.
    assert.doesNotThrow(() => dispatch("run-x", null));
    assert.doesNotThrow(() => dispatch("run-x", { unexpected: [{ deep: 1 }] }));
  }
});

test("modes and defaults come from the served mapping, including the story_editor split (REQ-029/REQ-035)", () => {
  const byType = Object.fromEntries(SERVED_STAGES.map((s) => [s.stage_type, s]));
  assert.deepEqual(byType.draft.modes, ["brainstorm", "continue", "draft", "rewrite"]);
  assert.equal(byType.draft.default_mode, "continue");
  assert.deepEqual(byType.structural_review.modes, ["continuity", "developmental"]);
  assert.equal(byType.structural_review.default_mode, "continuity");
  assert.deepEqual(byType.editorial_passes.modes, ["line_copy", "continuity"]);
  assert.equal(byType.editorial_passes.default_mode, "line_copy");
  // Panel preselects default_mode and iterates served modes — it never
  // consults a local mode table.
  assert.match(panelSource, /stage\.modes \?\? \[\]/);
  assert.match(panelSource, /stage\.default_mode \?\? modes\[0\]/);
  assert.match(panelSource, /modes\.map\(\(value\) =>/);
  assert.doesNotMatch(panelSource, /const MODES\s*=/);
});

/* ------------------------------------------------- 2. Static binding. */

test("StageAgentPanel submits the served agent_id and keeps no agent constant (REQ-029/ADR-010)", () => {
  assert.match(panelSource, /const agentId = stage\.agent_id;/);
  assert.match(panelSource, /agent_id: agentId,/);
  for (const source of [panelSource, railSource, draftingSource, reviewSource]) {
    assert.doesNotMatch(source, /const AGENT_ID\s*=/, "hardcoded AGENT_ID constant found");
  }
  // Drafting/Review modules are renderers now — no agent ids left in them.
  assert.doesNotMatch(draftingSource, /["']drafting_partner["']/);
  assert.doesNotMatch(reviewSource, /["']story_editor["']/);
  // Existing panels were generalized into the shared shell (UI-ADR-2).
  assert.match(panelSource, /from "\.\/DraftingPanel"/);
  assert.match(panelSource, /from "\.\/ReviewPanel"/);
});

test("per-agent renderers are keyed by agent_id and reuse the existing panels", () => {
  for (const agentId of SIX_AGENTS) {
    assert.match(
      panelSource,
      new RegExp(`case "${agentId}":`),
      `ResultRegion has no case for ${agentId}`
    );
  }
  // Keyed renderers are the only agent literals allowed in the UI; they
  // never bind a stage to an agent (the binding is stage.agent_id above).
  assert.doesNotMatch(panelSource, /const\s+STAGE_AGENT|stageToAgent|agentForStage/);
});

test("approve is gated to in_progress/needs_review in rail and panel (REQ-032)", () => {
  assert.match(panelSource, /export const APPROVABLE_STATUSES[^\n]*\["in_progress", "needs_review"\]/);
  assert.match(panelSource, /const canApprove = APPROVABLE_STATUSES\.includes\(stage\.status\)/);
  assert.match(panelSource, /!isLocked && canApprove &&/);
  assert.match(railSource, /const canApprove = APPROVABLE_STATUSES\.includes\(stage\.status\)/);
  assert.match(railSource, /\{canApprove && \(/);
});

test("locked stages explain the named prerequisite and render no actions (REQ-034)", () => {
  assert.match(panelSource, /isLocked && \(/);
  assert.match(panelSource, /to unlock this stage/);
  assert.match(panelSource, /stageLabel\(predecessor\)/);
  assert.match(panelSource, /No agent run or approval is available while the stage is locked/);
  // Controls are only rendered for unlocked stages.
  const controls = panelSource.match(/\{!isLocked && /g) ?? [];
  assert.ok(controls.length >= 3, "locked branch must gate mapping, author-only and agent controls");
  assert.match(
    panelSource,
    /\{!isLocked && typeof agentId === "string" && \(/,
    "agent controls must be gated on !isLocked and a served agent id"
  );
});

test("runs start only on explicit Ask and final_checks renders no agent controls (REQ-031/REQ-029)", () => {
  assert.match(panelSource, /onClick=\{\(\) => void handleAsk\(\)\}/);
  assert.doesNotMatch(panelSource, /useEffect\([^)]*handleAsk/s);
  assert.match(panelSource, /agentId === null && \(\s*<AuthorRecordForm/);
  assert.match(panelSource, /no agent[\s\S]{0,80}author-only gate/i);
  // The author-only branch renders before any agent control branch, and the
  // agent branch requires a string agent_id, so final_checks can never show
  // a Start/Ask button.
  assert.match(panelSource, /typeof agentId === "string" &&/);
});

test("unserved mapping (pre-additive backend) shows no guessed agent controls", () => {
  assert.match(panelSource, /agentId === undefined && \(/);
  assert.match(panelSource, /no agent mapping from the workflow stages API/);
});

/* ----------------------------------------- 3. Per-agent renderers. */

test("brief_coach: documented schema renders questions, candidate, changes, assumptions", () => {
  const brief = api.normalizeBriefCoachResult({
    clarifying_questions: ["Who pays the ferryman?", "What does magic cost?"],
    enhanced_brief: { premise: "A stablehand must smuggle a dragon's egg.", time_period: "Bronze Age" },
    change_summary: { tone: " sharpened toward grim fairness", audience: "YA -> adult" },
    assumptions: ["Standalone book unless the author says otherwise"],
  });
  assert.deepEqual(brief.questions, ["Who pays the ferryman?", "What does magic cost?"]);
  assert.deepEqual(brief.briefFields, [
    { field: "Premise", value: "A stablehand must smuggle a dragon's egg." },
    { field: "Time Period", value: "Bronze Age" },
  ]);
  assert.deepEqual(brief.changeSummary, [
    "Tone: sharpened toward grim fairness",
    "Audience: YA -> adult",
  ]);
  assert.equal(brief.assumptions.length, 1);
});

test("brief_coach: null, string brief and missing keys degrade without crashing (REQ-033 candidates only)", () => {
  const empty = api.normalizeBriefCoachResult(null);
  assert.deepEqual(empty, { questions: [], briefFields: [], changeSummary: [], assumptions: [] });
  const stringy = api.normalizeBriefCoachResult({
    clarifying_questions: "why does the ward fail?",
    enhanced_brief: "A one-paragraph brief.",
    change_summary: "tightened the premise",
  });
  assert.deepEqual(stringy.questions, ["why does the ward fail?"]);
  assert.deepEqual(stringy.briefFields, [{ field: "Enhanced brief", value: "A one-paragraph brief." }]);
  assert.deepEqual(stringy.changeSummary, ["tightened the premise"]);
});

test("world_and_cast_builder: proposal records keep type, status, confidence, questions", () => {
  const world = api.normalizeWorldCastProposals("run-3", {
    records: [
      {
        type: "character",
        name: "Mara",
        content: "Stablehand turned courier.",
        suggested_status: "provisional",
        relationships: ["apprentice of Bryn"],
        confidence: "medium",
        open_questions: ["Does she know the egg's origin?"],
      },
      { type: "place", name: "Whispering Wood" },
      "a stray string proposal",
    ],
    relationship_changes: [{ from: "Mara", to: "Bryn", kind: "mentor" }],
    warnings: ["Magic rules for eggs are not yet established"],
  });
  assert.equal(world.records.length, 3);
  const mara = world.records[0];
  assert.equal(mara.id, "run-3-record-0");
  assert.equal(mara.recordType, "character");
  assert.equal(mara.suggestedStatus, "provisional");
  assert.equal(mara.confidence, "medium");
  assert.deepEqual(mara.relationships, ["apprentice of Bryn"]);
  assert.deepEqual(mara.openQuestions, ["Does she know the egg's origin?"]);
  assert.equal(world.records[2].name, "Record 3");
  assert.match(world.records[2].content, /stray string/);
  assert.equal(world.relationshipChanges.length, 1);
  assert.match(world.relationshipChanges[0], /from: Mara/);
  assert.equal(world.warnings.length, 1);

  assert.deepEqual(api.normalizeWorldCastProposals("run-3", null), {
    records: [],
    relationshipChanges: [],
    warnings: [],
  });
});

test("story_architect: outline grid rows carry pov/tense/word targets and beat details", () => {
  const design = api.normalizeArchitectOutline("run-5", {
    series_direction: "Two-book arc about inherited debts.",
    book_question: "What does the egg owe?",
    book_ending_direction: "Bittersweet release.",
    outline: [
      { chapter: 1, title: "Ferry Debt", pov: "third_limited", tense: "past", word_count_target: 3000, goal: "Reach the granary", continuity_notes: "nine-day siege clock starts" },
      { chapter: 2, location: "The Wharf" },
      "fallback beat list",
    ],
    scene_cards: ["Egg sold twice in one night"],
    risks: ["Ch. 4 payoff lacks setup"],
    assumptions: ["Prose config stands"],
    open_questions: ["Is Bryn guilty or a scapegoat?"],
  });
  assert.equal(design.seriesDirection, "Two-book arc about inherited debts.");
  assert.equal(design.bookQuestion, "What does the egg owe?");
  assert.equal(design.bookEnding, "Bittersweet release.");
  assert.equal(design.outline.length, 3);
  const first = design.outline[0];
  assert.equal(first.label, "Chapter 1");
  assert.equal(first.title, "Ferry Debt");
  assert.equal(first.pov, "third_limited");
  assert.equal(first.tense, "past");
  assert.equal(first.wordTarget, "3000");
  assert.deepEqual(first.details, [
    { label: "Goal", value: "Reach the granary" },
    { label: "Continuity Notes", value: "nine-day siege clock starts" },
  ]);
  assert.equal(design.outline[2].label, "Outline entry 3");
  assert.deepEqual(design.outline[2].details, [{ label: "Plan", value: "fallback beat list" }]);
  assert.equal(design.risks.length, 1);
  assert.deepEqual(api.normalizeArchitectOutline("run-5", {}), {
    seriesDirection: null,
    bookQuestion: null,
    bookEnding: null,
    outline: [],
    sceneCards: [],
    risks: [],
    assumptions: [],
    openQuestions: [],
  });
});

test("publication_readiness_advisor: route checklist items classify status textually", () => {
  const ready = api.normalizeReadinessChecklist({
    route: "traditional",
    checklist: [
      { item: "query letter", status: "complete", notes: "drafted twice" },
      { item: "synopsis", status: "incomplete" },
      { item: "rights", status: "not applicable" },
      { item: "sample pages", status: "needs author review" },
      "permissions and rights",
    ],
    missing_materials: ["cover mockup"],
    warnings: ["Verify submission guidelines per recipient"],
  });
  assert.equal(ready.route, "Traditional");
  assert.deepEqual(
    ready.checklist.map((item) => item.status),
    ["complete", "incomplete", "not_applicable", "unknown", "unknown"]
  );
  assert.equal(ready.checklist[0].statusLabel, "Complete");
  assert.equal(ready.checklist[1].statusLabel, "Incomplete");
  assert.equal(ready.checklist[2].statusLabel, "Not applicable");
  assert.equal(ready.checklist[3].statusLabel, "Needs Author Review");
  assert.equal(ready.checklist[4].label, "permissions and rights");
  assert.equal(ready.checklist[0].notes, "drafted twice");
  assert.deepEqual(ready.missingMaterials, ["cover mockup"]);
  assert.equal(ready.warnings.length, 1);

  assert.deepEqual(api.normalizeReadinessChecklist(null), {
    route: null,
    checklist: [],
    missingMaterials: [],
    warnings: [],
  });
});

test("unknown agents fall back to a generic renderer instead of vanishing (REQ-036 invariant)", () => {
  const sections = api.normalizeGenericResult({
    notes: "did something",
    nested: { a: 1 },
    list: ["x", "y"],
    empties: null,
  });
  assert.deepEqual(
    sections.map((s) => s.heading),
    ["Notes", "Nested", "List"]
  );
  assert.deepEqual(sections[2].lines, ["x", "y"]);
});

test("existing drafting + editor renderers remain reachable through dispatch", () => {
  const options = api.AGENT_RESULT_RENDERERS.drafting_partner("run-1", {
    options: [{ text: "The gate groaned.", word_count: 3 }],
  });
  assert.deepEqual(options, [{ text: "The gate groaned.", word_count: 3 }]);
  const findings = api.AGENT_RESULT_RENDERERS.story_editor("run-2", {
    continuity_findings: [{ issue_type: "Weather jump", description: "snow then drought" }],
  });
  assert.equal(findings.total, 1);
});
