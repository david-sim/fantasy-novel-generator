// Deterministic unit tests for the tolerant Story Editor result normalization
// used by the Review & Editorial panel (frontend/app/novels/[id]/ReviewPanel.tsx).
//
// Runs on Node's built-in test runner — no new npm dependencies:
//   npm test                       (from frontend/)
//   node --test                    (same thing, auto-discovers tests/*.test.cjs)
// Node >= 22.6 strips the TypeScript types from lib/api.ts on require().
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { normalizeStoryEditorFindings } = require("../lib/api.ts");

test("missing, null and empty lists yield no findings and no crashes", () => {
  for (const result of [null, {}, { continuity_findings: null }, { continuity_findings: [] }]) {
    const findings = normalizeStoryEditorFindings("run-1", result);
    assert.equal(findings.total, 0);
    assert.deepEqual(findings.issueGroups, []);
    assert.deepEqual(findings.suggestionGroups, []);
    assert.deepEqual(findings.queries, []);
    assert.deepEqual(findings.strengths, []);
    assert.deepEqual(findings.unverifiable, []);
  }
});

test("a scalar where a list is documented still renders as one readable item", () => {
  const findings = normalizeStoryEditorFindings("run-1", {
    continuity_findings: "the dragon is suddenly alive again",
  });
  assert.equal(findings.total, 1);
  assert.match(findings.issueGroups[0].heading, /Continuity/);
  assert.equal(findings.issueGroups[0].items[0].title, "the dragon is suddenly alive again");
});

test("documented continuity + developmental payload renders cards", () => {
  const findings = normalizeStoryEditorFindings("run-42", {
    continuity_findings: [
      {
        issue_type: "Timeline conflict",
        severity: "high",
        description: "Chapter 3 says the siege lasted nine days; chapter 7 says twelve.",
        evidence: "Ch.3 '…nine days before the granary ran dry…' vs Ch.7 '…on the twelfth day…'",
        affected_artifacts: ["chapter:3", "chapter:7"],
        suggested_resolution: "Pick one length and update chapter 7.",
      },
    ],
    developmental_issues: [
      {
        priority: "P1",
        problem: "Kal's arc stalls between chapters 5-8.",
        evidence: "He reacts but never chooses.",
        affected_artifacts: [{ chapter: 6, note: "campfire scene" }],
        suggested_approach: "Give him a decision that costs him something.",
      },
    ],
  });

  assert.equal(findings.total, 2);
  assert.deepEqual(
    findings.issueGroups.map((group) => group.heading),
    ["Continuity findings", "Developmental issues"]
  );

  const continuity = findings.issueGroups[0].items[0];
  assert.equal(continuity.id, "run-42-continuity-0");
  assert.equal(continuity.title, "Timeline conflict");
  assert.equal(continuity.levelLabel, "Severity: high");
  assert.match(continuity.body, /nine days/);
  assert.match(continuity.evidence, /twelfth day/);
  assert.match(continuity.artifacts, /chapter:3 · chapter:7/);
  assert.match(continuity.fix, /update chapter 7/);

  const developmental = findings.issueGroups[1].items[0];
  assert.equal(developmental.levelLabel, "Priority: P1");
  assert.equal(developmental.title, "Kal's arc stalls between chapters 5-8.");
  assert.match(developmental.fix, /decision that costs/);
});

test("long descriptions become card titles when no issue_type is given", () => {
  const longBody = "x".repeat(120);
  const findings = normalizeStoryEditorFindings("run-1", {
    continuity_findings: [{ description: longBody, severity: "medium" }],
  });
  const item = findings.issueGroups[0].items[0];
  assert.ok(item.title.length <= 70, `title truncated, got ${item.title.length}`);
  assert.ok(item.title.endsWith("…"));
  // The full text is preserved in the card body so nothing is lost.
  assert.equal(item.body, longBody);
  assert.equal(item.levelLabel, "Severity: medium");
});

test("a title that repeats the body is not rendered twice", () => {
  const problem = "Kal's arc stalls between chapters 5-8.";
  const findings = normalizeStoryEditorFindings("run-1", { developmental_issues: [{ problem }] });
  const item = findings.issueGroups[0].items[0];
  assert.equal(item.title, problem);
  assert.equal(item.body, null);

  const empty = normalizeStoryEditorFindings("run-1", { continuity_findings: [{}] });
  assert.equal(empty.issueGroups[0].items[0].title, "Continuity finding 1");
});

test("line copy renders original -> proposed, prose consistency actual -> expected", () => {
  const findings = normalizeStoryEditorFindings("run-7", {
    line_copy_suggestions: [
      {
        location: "Chapter 2, paragraph 4",
        original: "She felt sad.",
        proposed: "Her throat tightened.",
        reason: "Tell instead of show.",
        category: "prose",
      },
    ],
    prose_consistency_findings: [
      {
        location: "Chapter 4",
        expected: "Whispering Wood",
        actual: "Whispering Forest",
        suggestion: "Standardize on the style sheet name.",
      },
    ],
  });

  assert.equal(findings.total, 2);
  const line = findings.suggestionGroups[0].items[0];
  assert.deepEqual(
    [line.beforeLabel, line.afterLabel, line.before, line.after, line.category],
    ["Original", "Proposed", "She felt sad.", "Her throat tightened.", "prose"]
  );
  assert.match(line.detail, /show/);

  const prose = findings.suggestionGroups[1].items[0];
  assert.deepEqual(
    [prose.beforeLabel, prose.afterLabel, prose.before, prose.after],
    ["In manuscript", "Expected", "Whispering Forest", "Whispering Wood"]
  );
  assert.match(prose.detail, /style sheet/);
});

test("string items and scalar note lists are accepted where objects are documented", () => {
  const findings = normalizeStoryEditorFindings("run-9", {
    line_copy_suggestions: ["Trim the prologue dream sequence"],
    queries: ["Does Ilse know about the debt?"],
    strengths: ["Clean scene transitions", "restrained magic system"],
    unverifiable: { chapter: 12, detail: "cannot check the map distances" },
  });

  assert.equal(findings.total, 1);
  const only = findings.suggestionGroups[0].items[0];
  assert.equal(only.before, "Trim the prologue dream sequence");
  assert.equal(only.after, null);

  assert.deepEqual(findings.queries, ["Does Ilse know about the debt?"]);
  assert.equal(findings.strengths.length, 2);
  assert.equal(findings.unverifiable.length, 1);
  assert.match(findings.unverifiable[0], /chapter: 12/);
});

test("single-object results behave like one-item lists and ids stay unique per run", () => {
  const a = normalizeStoryEditorFindings("run-a", {
    continuity_findings: { issue_type: "Naming drift", description: "Bren/Bran" },
  });
  const b = normalizeStoryEditorFindings("run-b", {
    continuity_findings: [
      { issue_type: "Naming drift", description: "Bren/Bran" },
      { issue_type: "Weather jump", description: "snow then drought" },
    ],
  });
  assert.equal(a.total, 1);
  assert.equal(b.total, 2);
  assert.equal(a.issueGroups[0].items[0].id, "run-a-continuity-0");
  assert.deepEqual(
    b.issueGroups[0].items.map((item) => item.id),
    ["run-b-continuity-0", "run-b-continuity-1"]
  );
});
