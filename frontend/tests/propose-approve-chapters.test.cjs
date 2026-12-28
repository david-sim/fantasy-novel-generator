// Propose-first, approve gating, and per-chapter targeting tests
// (T-054, REQ-038/039/040/041; DESIGN_SPEC §3.13–§3.15; UI-ADR-7/8/9).
//
// Functional parts run against lib/api.ts under Node's type stripping with a
// stubbed global fetch: the Propose helper must be a pure GET that enqueues
// nothing, and a gated approve must surface the server's named 409 detail.
// The StageAgentPanel is .tsx (JSX — not executable in Node), so its
// no-auto-run and gating contracts are asserted statically on source.
//
// Run from frontend/:  npm test
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const api = require("../lib/api.ts");
const sections = require("../lib/sections.ts");

const panelPath = path.join(__dirname, "..", "app", "novels", "[id]", "StageAgentPanel.tsx");
const panelSource = fs.readFileSync(panelPath, "utf8");
const draftingSource = fs.readFileSync(path.join(path.dirname(panelPath), "DraftingPanel.tsx"), "utf8");

/** Record-only fetch stub; resolves `responses` in order or a generic ok. */
function stubFetch(run) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: (init && init.method) || "GET" });
    if (typeof run === "function") return run(String(url), init);
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({ instruction: "Draft Chapter 2 — the ferry crossing." }),
    };
  };
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

/* ---------------------------------------------------- 1. Propose GET. */

test("getProposeInstruction is a pure GET with stage/mode/chapter params (REQ-039, ADR-013)", async () => {
  const stub = stubFetch();
  try {
    const out = await api.getProposeInstruction(
      5,
      { stage_type: "draft", mode: "continue", chapter_id: 7 },
      "tok"
    );
    assert.equal(stub.calls.length, 1, "exactly one request");
    assert.equal(stub.calls[0].method, "GET", "propose must never POST");
    assert.match(stub.calls[0].url, /\/api\/novels\/5\/propose-instruction\?/);
    assert.match(stub.calls[0].url, /stage_type=draft/);
    assert.match(stub.calls[0].url, /mode=continue/);
    assert.match(stub.calls[0].url, /chapter_id=7/);
    assert.equal(out.instruction, "Draft Chapter 2 — the ferry crossing.");
  } finally {
    stub.restore();
  }
});

test("propose helper omits absent mode/chapter and still issues only a GET", async () => {
  const stub = stubFetch();
  try {
    await api.getProposeInstruction(9, { stage_type: "creative_brief", mode: null, chapter_id: null }, "tok");
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].method, "GET");
    assert.doesNotMatch(stub.calls[0].url, /mode=/);
    assert.doesNotMatch(stub.calls[0].url, /chapter_id=/);
  } finally {
    stub.restore();
  }
});

/* ------------------------------------ 2. Panel wiring: no auto-run. */

test("handlePropose only GETs + prefills the field — it never submits a run (UI-ADR-7)", () => {
  const fn = panelSource.match(/async function handlePropose\(\) \{[\s\S]*?\n  \}/);
  assert.ok(fn, "handlePropose exists");
  assert.match(fn[0], /getProposeInstruction\(/);
  assert.match(fn[0], /setInstruction\(proposal\.instruction/);
  assert.doesNotMatch(fn[0], /createAgentRun/, "propose must not enqueue runs");
  assert.doesNotMatch(fn[0], /handleAsk/, "propose must not auto-submit");
});

test("the panel POSTs a run at exactly one explicit click site (REQ-031/039)", () => {
  assert.equal(
    (panelSource.match(/createAgentRun\(/g) ?? []).length,
    1,
    "single POST /agent-runs call site"
  );
  // Submit sites are click handlers only — mount, section change and approve
  // never submit, and never submit the pre-filled field.
  assert.equal((panelSource.match(/void handleAsk\(\)/g) ?? []).length, 1);
  assert.match(panelSource, /onClick=\{\(\) => void handleAsk\(\)\}/);
  assert.match(panelSource, /onClick=\{\(\) => void handlePropose\(\)\}/);
  // Each useEffect body (up to the next member) must not run/submit anything.
  const effectBlocks = panelSource
    .split(/\n  useEffect\(/)
    .slice(1)
    .map((segment) => segment.split(/\n  (?:const|async function|function|return\b)/)[0]);
  assert.ok(effectBlocks.length >= 3, "expected rehydration + chapter-target + shortcut effects");
  for (const block of effectBlocks) {
    assert.doesNotMatch(
      block,
      /createAgentRun|handleAsk\(|handlePropose\(/,
      "no run may start on render/effects"
    );
  }
  const approve = panelSource.match(/async function handleApprove\(\) \{[\s\S]*?\n  \}/);
  assert.ok(approve);
  assert.doesNotMatch(approve[0], /createAgentRun/, "approval never starts a run");
});

test("prefilled instruction is author-editable and the edited text is submitted", () => {
  assert.match(panelSource, /Auto-generated from your novel and approved work/);
  assert.match(panelSource, /Preparing proposal instruction…/);
  assert.match(panelSource, /spellCheck/);
  assert.match(panelSource, /onChange=\{\(event\) => \{\s*setInstruction\(event\.target\.value\)/);
  // The submitted body is the field's current (possibly edited) text — via the
  // override-aware resolve, which defaults to the field (T-057 answer loop).
  assert.match(
    panelSource,
    /const requestInstruction = \(overrideInstruction \?\? instruction\)\.trim\(\);/
  );
  assert.match(panelSource, /instruction: requestInstruction,/);
  // Prefill failure falls back to the editable empty field (role=alert).
  assert.match(panelSource, /prefillError && \(\s*<span role="alert"/);
});

/* ------------------------------------------------ 3. Approve gating. */

test("approveGateFor enables only from served approve_ready and names blockers (REQ-038)", () => {
  assert.deepEqual(api.approveGateFor({ approve_ready: true }), { enabled: true, blocker: null });
  const blocked = api.approveGateFor({
    approve_ready: false,
    approve_blocker: "No accepted brief yet. Ask the Brief Coach (Propose or Start), accept a brief, then Approve.",
    artifact_kind: "brief",
  });
  assert.equal(blocked.enabled, false);
  assert.match(blocked.blocker, /No accepted brief yet/);
  // Missing message: fallback names the artifact kind.
  assert.match(api.approveGateFor({ approve_ready: false, artifact_kind: "plan" }).blocker, /plan/);
  // Legacy backend without the additive fields: status-only behavior, never a
  // guessed block (the server 409 remains the gate).
  assert.equal(api.approveGateFor({}).enabled, true);
  assert.equal(api.approveGateFor({ approve_ready: null }).enabled, true);
});

test("a gated approve surfaces the named 409 detail verbatim (REQ-038)", async () => {
  const stub = stubFetch(() => ({
    ok: false,
    status: 409,
    statusText: "Conflict",
    json: async () => ({
      detail: "No chapter grid yet. Run the Story Architect (Propose or Start) and accept a plan with at least one chapter slot, then Approve.",
      code: "expected_artifact_missing",
      artifact_kind: "plan",
      missing: "plan",
    }),
  }));
  try {
    await assert.rejects(
      () => api.approveStage(1, "story_design", "tok"),
      (err) => {
        assert.ok(err instanceof api.ApiError || err.name === "ApiError");
        assert.match(err.message, /No chapter grid yet\./);
        assert.equal(err.status, 409);
        assert.equal(err.code, "expected_artifact_missing");
        return true;
      }
    );
  } finally {
    stub.restore();
  }
});

test("Approve button: disabled + aria-disabled + described by the blocker", () => {
  assert.match(panelSource, /const gate = approveGateFor\(stage\);/);
  assert.match(panelSource, /disabled=\{approving \|\| !gate\.enabled\}/);
  assert.match(panelSource, /aria-disabled=\{approving \|\| !gate\.enabled\}/);
  assert.match(panelSource, /aria-describedby=\{!gate\.enabled \? `\$\{fieldId\}-approve-blocker`/);
  assert.match(panelSource, /id=\{`\$\{fieldId\}-approve-blocker`\}[\s\S]{0,120}role="status"/);
});

test("accepted artifact is visible before Approve enables (REQ-038/042, §3.14)", () => {
  // Tabs split the workbench: generation vs accepted artifact (§3.17).
  assert.match(panelSource, /<Tabs value=\{workbenchTab\} onValueChange=\{setWorkbenchTab\}>/);
  assert.match(panelSource, /TabsTrigger value="accepted"/);
  assert.match(panelSource, /TabsContent value="accepted"/);
  assert.match(panelSource, /Review the accepted \{artifactKind\} before approving/);
  // Rehydration on mount is unchanged (UI-ADR-5) and Accept refreshes readiness.
  assert.match(panelSource, /getAcceptedArtifact\(novelId, artifactKind, token\)/);
  assert.match(
    panelSource,
    /onAccepted: \(versionNumber, content, artifactId\) => \{[\s\S]*?void onStagesChanged\?\.\(\);/
  );
  // Accept writes stage-scoped provenance so the two review stages gate apart.
  assert.match(panelSource, /stageType: stage\.stage_type,/);
  assert.match(panelSource, /accept\.stageType \?\? null/);
});

/* ----------------------------------------- 4. Per-chapter targeting. */

test("chapter-scoped stages + initial chapter pick follow §3.15", () => {
  assert.equal(sections.isChapterScopedStage("draft"), true);
  assert.equal(sections.isChapterScopedStage("structural_review"), true);
  assert.equal(sections.isChapterScopedStage("editorial_passes"), true);
  assert.equal(sections.isChapterScopedStage("creative_brief"), false);
  const chapters = [
    { id: 11, chapter_number: 1, content: "written prose" },
    { id: 12, chapter_number: 2, content: "" },
    { id: 13, chapter_number: 3, content: "more" },
  ];
  // Left-nav focused chapter wins…
  assert.equal(sections.pickInitialChapter(chapters, 13).id, 13);
  // …else the first undrafted slot…
  assert.equal(sections.pickInitialChapter(chapters, null).id, 12);
  assert.equal(sections.pickInitialChapter(chapters, 999).id, 12);
  // …else the first chapter; empty list → null.
  assert.equal(
    sections.pickInitialChapter([{ id: 1, chapter_number: 1, content: "x" }], null).id,
    1
  );
  assert.equal(sections.pickInitialChapter([], 5), null);
});

test("draft/review runs submit chapter_id from the selected target (REQ-040/041)", () => {
  assert.match(panelSource, /const chapterScoped = isChapterScopedStage\(stage\.stage_type\)/);
  assert.match(
    panelSource,
    /chapter_id: chapterScoped && targetChapter \? targetChapter\.id : null,/
  );
  assert.match(panelSource, /Working on chapter/);
  // Propose also names the target chapter in its GET.
  const propose = panelSource.match(/async function handlePropose\(\) \{[\s\S]*?\n  \}/)[0];
  assert.match(propose, /chapter_id: chapterScoped && targetChapter \? targetChapter\.id : null/);
});

test("draft Insert persists to the targeted chapter via PATCH chapters/{id} (REQ-012/041)", () => {
  assert.match(
    draftingSource,
    /await updateChapter\(\s*novelId,\s*chapter\.id,\s*\{\s*content: text\s*\},\s*token\s*\)/
  );
  assert.match(draftingSource, /Saving to Chapter \{chapter\.chapter_number\}/);
  assert.match(draftingSource, /Saved on the server — Chapter/);
  // Old local-only copy is gone; error keeps the text with a retry.
  assert.doesNotMatch(draftingSource, /kept on this page only and is not saved/);
  assert.match(draftingSource, /Retry save to chapter/);
  assert.match(draftingSource, /role="alert"/);
});

test("review runs render a chapter-scope banner and change no manuscript text (§3.15)", () => {
  assert.match(panelSource, /This review was scoped to Chapter \{targetChapter\.chapter_number\}/);
  assert.match(panelSource, /no manuscript text was changed by the run/);
});

/* ----------------------------------- 5. AgentRunCreateInput contract. */

test("agent-runs request sends chapter_id on the explicit POST (ARCH §4.7.2 body delta)", async () => {
  const stub = stubFetch(() => ({
    ok: true,
    status: 202,
    statusText: "Accepted",
    json: async () => ({ run_id: "run-1", status: "queued" }),
  }));
  try {
    const created = await api.createAgentRun(
      3,
      { agent_id: "drafting_partner", instruction: "x", chapter_id: 12 },
      "tok"
    );
    assert.equal(created.run_id, "run-1");
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].method, "POST");
    assert.match(stub.calls[0].url, /\/api\/novels\/3\/agent-runs$/);
  } finally {
    stub.restore();
  }
});
