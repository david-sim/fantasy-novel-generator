// T-057 UX-fix tests: Brief-Coach answer loop + Chapters section gating.
//
// Functional parts run against lib/api.ts under Node's type stripping:
//   - `chapterSectionVisible` is the single rule for showing the Chapters
//     nav group / center "Add chapter" hint (fix 2).
//   - `buildAnsweredQuestionsInstruction` is the answer→re-ask instruction
//     composer (fix 1).
// The panel/shell are .tsx (JSX — not executable in Node), so their wiring is
// asserted statically: the questions-only answer affordance exists, feeds the
// ONE existing enqueue path (no second POST, no auto-run — REQ-031), the
// Accept bar keeps its label, and the Chapters group + center hint are gated.
//
// Run from frontend/:  npm test   (auto-discovers tests/*.test.cjs)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const api = require("../lib/api.ts");

const appDir = path.join(__dirname, "..", "app", "novels", "[id]");
const panelSource = fs.readFileSync(path.join(appDir, "StageAgentPanel.tsx"), "utf8");
const shellSource = fs.readFileSync(path.join(appDir, "NovelStudioShell.tsx"), "utf8");

/* ------------------------------------------------- 1. Chapter gating rule. */

test("chapterSectionVisible: hidden during creative_brief/world_and_cast with no chapters", () => {
  assert.equal(api.chapterSectionVisible(0, "creative_brief"), false);
  assert.equal(api.chapterSectionVisible(0, "world_and_cast"), false);
  assert.ok(!api.CHAPTER_EXPECTED_STAGES.includes("creative_brief"));
  assert.ok(!api.CHAPTER_EXPECTED_STAGES.includes("world_and_cast"));
});

test("chapterSectionVisible: shown from story_design onward even with zero chapters", () => {
  for (const stage of [
    "story_design",
    "draft",
    "structural_review",
    "editorial_passes",
    "publication_preparation",
    "final_checks",
  ]) {
    assert.equal(api.chapterSectionVisible(0, stage), true, `${stage} must expect chapter slots`);
  }
});

test("chapterSectionVisible: existing chapters always show the section, whatever the stage", () => {
  assert.equal(api.chapterSectionVisible(1, "creative_brief"), true);
  assert.equal(api.chapterSectionVisible(24, "world_and_cast"), true);
  assert.equal(api.chapterSectionVisible(3, null), true);
  assert.equal(api.chapterSectionVisible(3, undefined), true);
});

test("chapterSectionVisible: absent/unknown stage with no chapters stays hidden", () => {
  for (const stage of [null, undefined, "", "some_future_stage"]) {
    assert.equal(api.chapterSectionVisible(0, stage), false, String(stage));
  }
});

/* ------------------------------ 2. Answer→re-ask instruction composer. */

test("buildAnsweredQuestionsInstruction leads with answers and keeps questions as context", () => {
  const text = api.buildAnsweredQuestionsInstruction(
    ["Who pays the ferryman?", "What does magic cost?"],
    "The city guild pays — and magic costs memories.",
    "Use my answers to produce the enhanced brief now."
  );
  assert.ok(
    text.startsWith("The city guild pays — and magic costs memories."),
    "answers are the instruction body"
  );
  assert.match(text, /Answering your questions:/);
  assert.match(text, /- Who pays the ferryman\?/);
  assert.match(text, /- What does magic cost\?/);
  assert.match(text, /Use my answers to produce the enhanced brief now\.$/);
});

test("buildAnsweredQuestionsInstruction trims, drops blank questions and has a default purpose", () => {
  const text = api.buildAnsweredQuestionsInstruction(["  one  ", "", "two"], "  a\nb  ");
  assert.ok(text.startsWith("a\nb"), "answers are trimmed");
  assert.match(text, /- one\n- two\n/);
  assert.doesNotMatch(text, /^-\s*$/m, "blank questions are dropped");
  assert.match(text, /Use my answers in your next pass\.$/, "default closing purpose");
});

test("buildAnsweredQuestionsInstruction with no questions is just the author's answers", () => {
  assert.equal(api.buildAnsweredQuestionsInstruction([], "  just answers  "), "just answers");
});

/* ------------------- 3. Panel wiring: questions-only answer loop (fix 1). */

test("BriefCoachView offers the answer affordance when questions arrive without a brief", () => {
  assert.match(panelSource, /function AnswerQuestions\(\{/);
  // Questions-only condition: answer box shows only while no brief exists.
  assert.match(
    panelSource,
    /ask !== null && data\.questions\.length > 0 && data\.briefFields\.length === 0 &&/
  );
  assert.match(panelSource, /heading="Answer the questions"/);
  assert.match(panelSource, /Answer these, then ask again to get your enhanced brief/);
  assert.match(panelSource, /"Ask with my answers"/);
});

test("the Accept bar stays rendered and clearly labeled whenever a brief candidate exists", () => {
  assert.match(panelSource, /data\.briefFields\.length > 0 && \(/);
  assert.match(panelSource, /label="Accept enhanced brief"/);
});

test("answers feed the SINGLE existing enqueue path — no second POST, no auto-run (REQ-031)", () => {
  assert.equal(
    (panelSource.match(/createAgentRun\(/g) ?? []).length,
    1,
    "still exactly one POST /agent-runs call site"
  );
  // handleAsk now takes an explicit override; the Ask button path is unchanged.
  assert.match(panelSource, /async function handleAsk\(overrideInstruction\?: string\)/);
  assert.match(panelSource, /onClick=\{\(\) => void handleAsk\(\)\}/);
  // Views submit ONLY through the injected ask.submit callback on click.
  assert.match(panelSource, /onClick=\{\(\) => void ask\.submit\(/);
  assert.match(panelSource, /submit: \(next: string\) => \{[\s\S]*?return handleAsk\(next\);/);
  // The answer component itself contains no effects and no direct API use.
  const answerFn = panelSource.match(/function AnswerQuestions\(\{[\s\S]*?\n\}/);
  assert.ok(answerFn, "AnswerQuestions component exists");
  assert.doesNotMatch(answerFn[0], /useEffect|createAgentRun|fetch\(/, "answer box never auto-runs");
  // Read-only (accepted-artifact) views never receive the enqueue path.
  assert.match(panelSource, /ask=\{null\}/);
  assert.match(panelSource, /ask=\{askWithAnswers\}/);
});

test("answer/follow-up affordance also covers world+cast, architect and editor questions", () => {
  // World & cast: every record's open questions feed one answer input.
  assert.match(panelSource, /flatMap\(\(record\) => record\.openQuestions\)/);
  assert.match(panelSource, /ask !== null && data\.records\.some\(\(record\) => record\.openQuestions\.length > 0\)/);
  // Architect: top-level open questions.
  assert.match(panelSource, /ask !== null && data\.openQuestions\.length > 0/);
  // Story editor: queries from the same tolerant normalizer.
  assert.match(panelSource, /normalizeStoryEditorFindings\(runId, result\)\.queries/);
  assert.match(panelSource, /heading="Answer the queries"/);
  assert.match(panelSource, /heading="Answer the open questions"/);
});

test("answer-loop controls are labelled and keyboard-operable (WCAG)", () => {
  assert.match(panelSource, /role="group"\s+aria-label=\{heading\}/s);
  assert.match(panelSource, /<label htmlFor=\{fieldId\}[\s\S]{0,160}\{heading\} — your answers/);
  assert.match(panelSource, /aria-describedby=\{`\$\{fieldId\}-hint`\}/);
  assert.match(panelSource, /aria-label=\{`Ask \$\{ask\.agentName\} with my answers`\}/);
  assert.match(panelSource, /disabled=\{ask\.busy \|\| trimmed === ""\}/);
  assert.match(panelSource, /Write an answer to enable the follow-up request\./);
});

/* ----------------------- 4. Shell wiring: Chapters gating (fix 2). */

test("shell renders the Chapters nav group only when chapterSectionVisible says so", () => {
  assert.match(shellSource, /const showChapters = chapterSectionVisible\(/);
  assert.match(
    shellSource,
    /\{showChapters && \(\s*<SidebarGroup>\s*<SidebarGroupLabel>Chapters/
  );
  assert.equal(
    (shellSource.match(/<SidebarGroupLabel>Chapters</g) ?? []).length,
    1,
    "the Chapters group exists exactly once — and it is gated"
  );
});

test("shell center 'Add chapter' empty state is gated the same way", () => {
  assert.match(
    shellSource,
    /\{showChapters &&\s+effective\?\.kind === "stage" &&\s+chapters\.length === 0 &&/
  );
});

test("gating keeps the manual add path mounted (no dead end once the section returns)", () => {
  assert.match(shellSource, /<AddChapterDialog/);
  // The gate is presentation-only: chapter data fetching is untouched.
  assert.doesNotMatch(shellSource, /createAgentRun|getChapters\(/);
});
