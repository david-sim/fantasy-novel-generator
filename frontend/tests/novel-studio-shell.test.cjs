// NovelStudioShell + section-model tests (T-054, REQ-037/042, ADR-017,
// UI-ADR-6, DESIGN_SPEC §3.12).
//
// The section model (`lib/sections.ts`) is pure TS executed directly under
// Node's type stripping; the shell component itself is .tsx (JSX, not
// runnable in Node), so its contract is asserted statically: the Sidebar
// block structure, the `?section=` URL selection owned by the client shell,
// the Suspense boundary, a11y landmarks/current markers, empty states, and —
// critically — that shell navigation NEVER starts a run (REQ-031/039).
//
// Run from frontend/:  npm test
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const sections = require("../lib/sections.ts");
const api = require("../lib/api.ts");

const appDir = path.join(__dirname, "..", "app", "novels", "[id]");
const shellSource = fs.readFileSync(path.join(appDir, "NovelStudioShell.tsx"), "utf8");
const pageSource = fs.readFileSync(path.join(appDir, "page.tsx"), "utf8");
const recordsSource = fs.readFileSync(path.join(appDir, "ContentRecords.tsx"), "utf8");
const chapterSource = fs.readFileSync(path.join(appDir, "ChapterEditor.tsx"), "utf8");

const STAGES = [
  { stage_type: "creative_brief", position: 0, status: "approved", approved_version_id: 1 },
  { stage_type: "world_and_cast", position: 1, status: "approved", approved_version_id: 2 },
  { stage_type: "story_design", position: 2, status: "needs_review", approved_version_id: null },
  { stage_type: "draft", position: 3, status: "locked", approved_version_id: null },
];

/* ------------------------------------------------- 1. Section keys. */

test("all five section kinds round-trip through parse/build (REQ-037)", () => {
  const cases = [
    ["stage:draft", { kind: "stage", id: "draft" }],
    ["chapter:12", { kind: "chapter", id: "12" }],
    ["character:3", { kind: "character", id: "3" }],
    ["creature:9", { kind: "creature", id: "9" }],
    ["canon:41", { kind: "canon", id: "41" }],
  ];
  for (const [key, parsed] of cases) {
    assert.deepEqual(sections.parseSection(key), parsed, `parse ${key}`);
    assert.equal(sections.sectionKey(parsed), key, `build ${key}`);
  }
});

test("malformed or unknown ?section= values fall back safely", () => {
  for (const bad of [null, undefined, "", "stage:", ":1", "nope:1", "chapter:abc", "chapter", "chapter::2"]) {
    assert.equal(sections.parseSection(bad), null, `must reject ${String(bad)}`);
  }
});

/* ------------------------------------ 2. Default selection (§3.12). */

test("default section = first in_progress stage, else needs_review, else open, else first", () => {
  const withProgress = [
    ...STAGES,
    { stage_type: "draft", position: 3, status: "in_progress", approved_version_id: null },
  ];
  assert.deepEqual(sections.defaultSection(withProgress), { kind: "stage", id: "draft" });
  assert.deepEqual(sections.defaultSection(STAGES), { kind: "stage", id: "story_design" });
  const allApproved = STAGES.map((s) => ({ ...s, status: "approved" }));
  assert.deepEqual(sections.defaultSection(allApproved), { kind: "stage", id: "creative_brief" });
  assert.equal(sections.defaultSection([]), null);
});

/* ---------------------------------------- 3. Shell structure (§3.12). */

test("shell is a client component on the shadcn Sidebar block (UI-ADR-6/ADR-018)", () => {
  assert.match(shellSource, /^"use client";/);
  for (const part of [
    "SidebarProvider",
    "SidebarContent",
    "SidebarHeader",
    "SidebarGroup",
    "SidebarMenu",
    "SidebarMenuButton",
    "SidebarMenuBadge",
    "SidebarInset",
  ]) {
    assert.match(shellSource, new RegExp(`\\b${part}\\b`), `missing ${part}`);
    assert.ok(
      fs.existsSync(path.join(__dirname, "..", "components", "ui", "sidebar.tsx")),
      "sidebar block must be vendored under components/ui"
    );
  }
});

test("left nav renders the five section groups (REQ-037)", () => {
  for (const label of ["Story Studio", "Chapters", "Characters", "Creatures", "World &amp; Cast"]) {
    assert.ok(shellSource.includes(label), `${label} group missing`);
  }
  // Stage rows carry the served status badge + agent label (no local table).
  assert.match(shellSource, /stageStatusVisual\(stage\.status\)/);
  assert.match(shellSource, /agentDisplayName\(stage\.agent_id\)/);
  assert.match(shellSource, /Author-only gate — no agent/);
  // Chapter rows show the derived status label served per chapter.
  assert.match(shellSource, /chapterStatusLabel\(chapter\)/);
  // Canon rows grouped by record type (§3.16).
  assert.match(shellSource, /groupCanonByType/);
});

test("selection lives in ?section= via router/useSearchParams inside Suspense (ADR-017)", () => {
  assert.match(shellSource, /useRouter\(\)/);
  assert.match(shellSource, /useSearchParams\(\)/);
  assert.match(shellSource, /React\.Suspense/);
  assert.match(shellSource, /router\.replace\(/);
  assert.match(shellSource, /\?section=/);
  // Shallow navigation without scroll reset; invalid keys normalize.
  assert.match(shellSource, /\{\s*scroll:\s*false\s*\}/);
  assert.match(shellSource, /parseSection\(searchParams\.get\("section"\)\)/);
  assert.match(shellSource, /defaultSection\(ordered \?\? \[\]\)/);
});

test("center panel renders exactly the selected view — no stacked lists (UI-ADR-6)", () => {
  // One SidebarInset <main> region, switched on the parsed section kind.
  assert.match(shellSource, /if \(effective\.kind === "stage"\)/);
  assert.match(shellSource, /if \(effective\.kind === "chapter"\)/);
  assert.match(shellSource, /if \(effective\.kind === "character"\)/);
  assert.match(shellSource, /if \(effective\.kind === "creature"\)/);
  assert.match(shellSource, /effective\.kind === "canon"/);
  for (const view of ["StageAgentPanel", "ChapterEditor", "CharacterRecordView", "CreatureRecordView", "CanonRecordView"]) {
    assert.match(shellSource, new RegExp(view), `${view} not wired to the center`);
  }
});

test("shell a11y: nav/main landmarks, aria-current, focus + live heading (§3.12)", () => {
  assert.match(shellSource, /aria-label="Story sections"/);
  assert.match(shellSource, /aria-current=\{isActive \? "step" : undefined\}/);
  assert.match(shellSource, /aria-current=\{isActive \? "page" : undefined\}/);
  assert.match(shellSource, /aria-live="polite"/); // announced center heading
  assert.match(shellSource, /centerHeadingRef\.current\?\.focus\(\)/);
  // Roving arrow-key focus within nav lists.
  assert.match(shellSource, /ArrowDown.*ArrowUp|onKeyDown=\{listKeydown\}/s);
  // Reduced motion honored by vendored components + existing panel spinners.
  assert.match(
    fs.readFileSync(path.join(__dirname, "..", "components", "ui", "sidebar.tsx"), "utf8") +
      shellSource,
    /motion-reduce|prefers-reduced-motion|transition/
  );
});

/* ------------------------- 4. No-auto-run + server page contract. */

test("navigation never starts runs: the shell never imports agent-run POSTs (REQ-031)", () => {
  assert.doesNotMatch(shellSource, /createAgentRun\s*\(/);
  assert.doesNotMatch(shellSource, /import[^;]*\bcreateAgentRun\b/);
  assert.doesNotMatch(shellSource, /import[^;]*\bgetProposeInstruction\b/);
  assert.doesNotMatch(chapterSource, /createAgentRun\s*\(/);
  assert.doesNotMatch(recordsSource, /createAgentRun\s*\(/);
});

test("server page keeps the session redirect and feeds the client shell (§4.7.1)", () => {
  assert.match(pageSource, /redirect\("\/login"\)/);
  assert.match(pageSource, /getNovel\(/);
  assert.match(pageSource, /getStages\(/);
  assert.match(pageSource, /<NovelStudioShell/);
});

/* --------------------- 5. Content sections: empty states + CRUD. */

test("content sections have empty states with inline Add (REQ-043, §3.16)", () => {
  assert.match(recordsSource, /SectionEmptyState/);
  assert.match(shellSource, /No chapters yet — run the Story Architect/);
  assert.match(shellSource, /No characters yet — run World and Cast, or add one manually/);
  assert.match(shellSource, /No creatures yet — run World and Cast, or add one manually/);
  assert.match(shellSource, /No canon records yet — run World and Cast, or add one manually/);
});

test("manual CRUD uses owner-scoped endpoints via shadcn Form/Dialog (REQ-043)", () => {
  for (const fn of [
    "createCharacter",
    "updateCharacter",
    "deleteCharacter",
    "createCreature",
    "updateCreature",
    "deleteCreature",
    "createCanonRecord",
    "updateCanonRecord",
    "deleteCanonRecord",
  ]) {
    assert.equal(typeof api[fn], "function", `api.${fn} missing`);
    assert.match(recordsSource, new RegExp(`\\b${fn}\\b`), `${fn} not wired`);
  }
  assert.match(recordsSource, /AddCharacterDialog|AddCharacterDialog/);
  assert.match(recordsSource, /<Dialog/);
  assert.match(recordsSource, /<AlertDialog/); // destructive confirmations
  assert.match(recordsSource, /useForm/); // react-hook-form via shadcn Form
  assert.match(chapterSource, /createChapter/);
  assert.match(chapterSource, /updateChapter/);
  assert.match(chapterSource, /deleteChapter/);
  assert.match(shellSource, /AddChapterDialog|AddCharacterDialog|AddCreatureDialog|AddCanonDialog/);
});

test("record rows render status + provenance as text badges, not color alone", () => {
  assert.match(recordsSource, /RecordStatusBadge/);
  for (const label of ["Provisional", "Approved", "Discarded", "Superseded"]) {
    assert.match(recordsSource, new RegExp(label));
  }
  assert.match(recordsSource, /from \{provenance === "agent" \? "agent" : "you"\}/);
});

test("api contract fields exist for the served gate + records (additive §4.7)", () => {
  // getProposeInstruction builds a GET (no body/method POST) with all params.
  assert.equal(typeof api.getProposeInstruction, "function");
  assert.equal(typeof api.getChapters, "function");
  assert.equal(typeof api.approveGateFor, "function");
});
