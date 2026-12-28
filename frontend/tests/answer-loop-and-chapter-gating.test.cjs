// T-057/T-060 UX-fix tests: multi-turn per-question answer loop + Chapters
// section gating.
//
// Functional parts run against lib/api.ts under Node's type stripping:
//   - `chapterSectionVisible` is the single rule for showing the Chapters
//     nav group / center "Add chapter" hint (T-057 fix 2).
//   - `collectAnsweredQuestions`, `mergeAnsweredQuestions`,
//     `prefillAnswersFromHistory` and `buildAnsweredQuestionsInstruction` are
//     the per-question, multi-turn answer→re-ask composer (T-060).
// The panel/shell are .tsx (JSX — not executable in Node), so their wiring is
// asserted statically: every returned question renders its own labelled input,
// the form pre-fills from and merges into the accumulated history, and submits
// feed the ONE existing enqueue path (no second POST, no auto-run — REQ-031).
// The Chapters group + center hint gating assertions are unchanged.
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

/* ------------------- 2. Per-question + multi-turn answer composition. */

test("buildAnsweredQuestionsInstruction composes accumulated Q/A pairs as numbered pairs", () => {
  const text = api.buildAnsweredQuestionsInstruction(
    [
      { question: "Who pays the ferryman?", answer: "The city guild pays." },
      { question: "What does magic cost?", answer: "Memories." },
    ],
    "Use my answers to produce the enhanced brief now."
  );
  assert.match(text, /^My answers — every round so far\. Do not ask these again:\n/);
  assert.match(text, /Q1: Who pays the ferryman\?\nA1: The city guild pays\./);
  assert.match(text, /Q2: What does magic cost\?\nA2: Memories\./);
  assert.ok(text.endsWith("Use my answers to produce the enhanced brief now."));
});

test("buildAnsweredQuestionsInstruction trims, skips unanswered and has a default purpose", () => {
  const text = api.buildAnsweredQuestionsInstruction([
    { question: "  one  ", answer: "  answered 1  " },
    { question: "two", answer: "   " }, // unanswered → skipped entirely
    { question: "", answer: "orphan answer" }, // blank question → skipped
  ]);
  assert.match(text, /Q1: one\nA1: answered 1\n/);
  assert.doesNotMatch(text, /two|orphan/, "unanswered / blank-question pairs are skipped");
  assert.doesNotMatch(text, /Q2:/, "skipped pairs never consume a number slot");
  assert.match(text, /Use my answers in your next pass\.$/, "default closing purpose");
});

test("buildAnsweredQuestionsInstruction with nothing answered composes no instruction", () => {
  assert.equal(api.buildAnsweredQuestionsInstruction([]), "");
  assert.equal(api.buildAnsweredQuestionsInstruction([{ question: "q?", answer: "  " }]), "");
});

test("collectAnsweredQuestions maps the per-question answer record into pairs", () => {
  const pairs = api.collectAnsweredQuestions(["a?", "b?", "c?"], { 0: "  A  ", 2: "C" });
  assert.deepEqual(pairs, [
    { question: "a?", answer: "A" },
    { question: "c?", answer: "C" },
  ]);
});

test("mergeAnsweredQuestions accumulates rounds: keeps order, newest answer wins", () => {
  const round1 = [
    { question: "Who pays the ferryman?", answer: "The guild." },
    { question: "What does magic cost?", answer: "Memories." },
  ];
  const round2 = [
    { question: " who  pays the ferryman? ", answer: "Actually: the sea temple." },
    { question: "Who inherits the mill?", answer: "Ilse." },
  ];
  const merged = api.mergeAnsweredQuestions(round1, round2);
  assert.deepEqual(
    merged.map((pair) => pair.question),
    ["Who pays the ferryman?", "What does magic cost?", "Who inherits the mill?"],
    "first-seen order is kept, genuinely new questions append"
  );
  assert.equal(merged[0].answer, "Actually: the sea temple.", "round-2 edit overwrites round 1");
  assert.ok(
    merged.some((pair) => pair.question === "What does magic cost?"),
    "untouched round-1 answers survive"
  );
});

test("mergeAnsweredQuestions drops blank pairs", () => {
  const merged = api.mergeAnsweredQuestions(
    [{ question: "keep?", answer: "yes" }],
    [{ question: " blank? ", answer: "   " }, { question: "", answer: "x" }]
  );
  assert.deepEqual(merged, [{ question: "keep?", answer: "yes" }]);
});

test("multi-turn end-to-end: the round-2 instruction carries round-1 Q/A too", () => {
  const round1Answers = api.collectAnsweredQuestions(
    ["Who pays the ferryman?", "What does magic cost?"],
    { 0: "The guild." } // q2 deliberately left unanswered
  );
  assert.equal(round1Answers.length, 1, "unanswered round-1 questions are skipped");
  const round2Answers = api.collectAnsweredQuestions(
    ["Who pays the ferryman?", "What does magic cost?", "Who inherits the mill?"],
    { 1: "Memories.", 2: "Ilse." } // round-1 pre-fill untouched at index 0
  );
  const accumulated = api.mergeAnsweredQuestions(round1Answers, round2Answers);
  const text = api.buildAnsweredQuestionsInstruction(accumulated, "Refine the plan.");
  assert.match(text, /Q1: Who pays the ferryman\?\nA1: The guild\./, "round-1 pair carried over");
  assert.match(text, /Q2: What does magic cost\?\nA2: Memories\./);
  assert.match(text, /Q3: Who inherits the mill\?\nA3: Ilse\./);
});

test("prefillAnswersFromHistory pre-fills settled questions and leaves new ones empty", () => {
  const history = [
    { question: "Who pays the ferryman?", answer: "The guild." },
    { question: "What does magic cost?", answer: "Memories." },
  ];
  const prefilled = api.prefillAnswersFromHistory(
    ["who  pays the ferryman? ", "What does magic cost?", "Who inherits the mill?"],
    history
  );
  assert.equal(prefilled[0], "The guild.", "case/whitespace-insensitive match");
  assert.equal(prefilled[1], "Memories.");
  assert.equal(prefilled[2], undefined, "new questions start empty");
  assert.equal(
    Object.keys(api.prefillAnswersFromHistory(["fresh?"], [])).length,
    0,
    "first round starts fully empty"
  );
});

/* ------------------- 3. Panel wiring: per-question answer form (T-060). */

test("BriefCoachView renders the per-question form while questions arrive without a brief", () => {
  assert.match(panelSource, /function QuestionAnswerForm\(\{/);
  assert.ok(!/function AnswerQuestions\(/.test(panelSource), "the single-textarea box is gone");
  // Questions-only condition: form shows only while no brief exists (loop ends
  // when the agent returns the enhanced brief → Accept affordance takes over).
  assert.match(
    panelSource,
    /ask !== null && data\.questions\.length > 0 && data\.briefFields\.length === 0 \?/
  );
  assert.match(panelSource, /heading="Answer the questions"/);
  assert.match(panelSource, /<QuestionAnswerForm/);
  assert.match(panelSource, /purpose="Use my answers to produce the enhanced brief now\./);
});

test("the Accept bar stays rendered and clearly labeled whenever a brief candidate exists", () => {
  assert.match(panelSource, /data\.briefFields\.length > 0 && \(/);
  assert.match(panelSource, /label="Accept enhanced brief"/);
});

test("every question gets its own labelled input with a stable per-index id", () => {
  assert.match(panelSource, /const inputId = `\$\{fieldId\}-q-\$\{index\}`;/);
  assert.match(panelSource, /<label htmlFor=\{inputId\}[\s\S]{0,120}\{question\}/);
  assert.match(panelSource, /<textarea\s+id=\{inputId\}/);
  // Per-index answer map, not one shared string.
  assert.match(panelSource, /useState<Record<number, string>>\(\(\) =>/);
  assert.match(
    panelSource,
    /setAnswers\(\(current\) => \(\{ \.\.\.current, \[index\]: event\.target\.value \}\)\)/
  );
});

test("answers feed the SINGLE existing enqueue path — no second POST, no auto-run (REQ-031)", () => {
  assert.equal(
    (panelSource.match(/createAgentRun\(/g) ?? []).length,
    1,
    "still exactly one POST /agent-runs call site"
  );
  // handleAsk remains the one run-POST path; the Ask button path is unchanged.
  assert.match(panelSource, /async function handleAsk\(overrideInstruction\?: string\)/);
  assert.match(panelSource, /onClick=\{\(\) => void handleAsk\(\)\}/);
  // Views submit ONLY through the injected ask.submit callback on click,
  // carrying the accumulated history alongside the composed instruction.
  assert.match(
    panelSource,
    /onClick=\{\(\) =>\s*void ask\.submit\(buildAnsweredQuestionsInstruction\(accumulated, purpose\), accumulated\)\s*\}/
  );
  assert.match(
    panelSource,
    /submit: \(next: string, accumulated: readonly AnsweredQuestionPair\[\]\) => \{[\s\S]*?setAnswerHistory\(accumulated\);[\s\S]*?return handleAsk\(next\);/
  );
  // The answer component itself contains no effects and no direct API use.
  const formFn = panelSource.match(/function QuestionAnswerForm\(\{[\s\S]*?\n\}/);
  assert.ok(formFn, "QuestionAnswerForm component exists");
  assert.doesNotMatch(
    formFn[0],
    /useEffect|createAgentRun|fetch\(|setInterval/,
    "answer form never auto-runs"
  );
  // Read-only (accepted-artifact) views never receive the enqueue path.
  assert.match(panelSource, /ask=\{null\}/);
  assert.match(panelSource, /ask=\{askWithAnswers\}/);
});

test("multi-turn accumulation is wired: history state, pre-fill and merge", () => {
  assert.match(
    panelSource,
    /const \[answerHistory, setAnswerHistory\] = useState<readonly AnsweredQuestionPair\[\]>\(\[\]\);/
  );
  assert.match(panelSource, /history: answerHistory,/);
  assert.match(panelSource, /prefillAnswersFromHistory\(questions, ask\.history\)/);
  assert.match(panelSource, /const accumulated = mergeAnsweredQuestions\(ask\.history, answered\);/);
  // Carried-over questions are visually marked so the author sees what is new.
  assert.match(panelSource, /const carriedOver = historyKeys\.has\(questionMatchKey\(question\)\);/);
  assert.match(panelSource, /carried over from your earlier answer/);
});

test("per-question form also covers world+cast, architect and editor questions", () => {
  // World & cast: every record's open questions (record-prefixed) feed ONE form.
  assert.match(
    panelSource,
    /const answerFormOpen =\s+ask !== null && data\.records\.some\(\(record\) => record\.openQuestions\.length > 0\);/
  );
  assert.match(
    panelSource,
    /questions=\{data\.records\.flatMap\(\(record\) =>\s+record\.openQuestions\.map\(\(question\) => `\$\{record\.name\}: \$\{question\}`\)\s+\)\}/
  );
  // While the form is up the per-record question lists are hidden (no dupes).
  assert.match(
    panelSource,
    /\{!answerFormOpen && <NoteList heading="Open questions" items=\{record\.openQuestions\} \/>\}/
  );
  // Architect: top-level open questions.
  assert.match(panelSource, /ask !== null && data\.openQuestions\.length > 0 \?/);
  // Story editor: queries from the same tolerant normalizer.
  assert.match(panelSource, /normalizeStoryEditorFindings\(runId, result\)\.queries/);
  assert.match(panelSource, /heading="Answer the queries"/);
  assert.match(panelSource, /heading="Answer the open questions"/);
});

test("answer-loop controls are labelled and keyboard-operable (WCAG)", () => {
  assert.match(panelSource, /role="group"\s+aria-labelledby=\{`\$\{fieldId\}-heading`\}/s);
  assert.match(panelSource, /aria-describedby=\{`\$\{fieldId\}-hint`\}/);
  assert.match(panelSource, /aria-label=\{`Ask \$\{ask\.agentName\} with my answers`\}/);
  // Submit is disabled until at least one question is answered.
  assert.match(panelSource, /disabled=\{ask\.busy \|\| !canSubmit\}/);
  assert.match(panelSource, /Answer at least one question to enable the follow-up request\./);
  // Progress lives in an aria-live region (WCAG 4.1.3) and inputs disable while busy.
  assert.match(panelSource, /<p aria-live="polite" className="text-xs text-gray-500">\s*\{ask\.busy/);
  assert.match(panelSource, /disabled=\{ask\.busy\}/);
  assert.match(panelSource, /\{ask\.busy \? "Working…" : "Send my answers"\}/);
  // Focus returns to the Ask trigger after a submitted run (handleAsk finally).
  assert.match(panelSource, /startButtonRef\.current\?\.focus\(\);/);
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
