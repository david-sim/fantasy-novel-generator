// Editable + versioned outputs, World & Cast overview, and the surfaced
// context manifest (T-064, REQ-046–REQ-049; UI-ADR-12/13/14, ADR-021/022,
// DESIGN_SPEC §3.18–§3.20, ARCHITECTURE §4.8.3/§4.8.2).
//
// 1. Functional: the lib/api.ts + lib/sections.ts helpers run directly under
//    Node's type stripping — version create/update (change_summary +
//    edited_from), list/diff/restore, the edit-form round-trip, the manifest
//    normalizer, and the overview model — against a stubbed fetch.
// 2. Static: the .tsx views (JSX, not executable in Node) are asserted from
//    source — pencil/edit affordance, history/restore wiring, the needs_review
//    refresh, the overview links + zero-run guarantee, and the Context
//    disclosure — plus the immutability guard (no in-place version updates).
//
// Run from frontend/:  npm test   (auto-discovers tests/*.test.cjs)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const api = require("../lib/api.ts");
const sections = require("../lib/sections.ts");

const TOKEN = "test-access-token";
const appDir = path.join(__dirname, "..", "app", "novels", "[id]");
const read = (file) => fs.readFileSync(path.join(appDir, file), "utf8");
const apiSource = fs.readFileSync(path.join(__dirname, "..", "lib", "api.ts"), "utf8");
const panelSource = read("StageAgentPanel.tsx");
const versionsSource = read("OutputVersions.tsx");
const overviewSource = read("WorldCastOverview.tsx");
const shellSource = read("NovelStudioShell.tsx");

/** Stub fetch with ordered route patterns; records every request made. */
function withRoutes(routes, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({
      method,
      url,
      body: init.body ? JSON.parse(init.body) : null,
      auth: init.headers && init.headers.Authorization,
    });
    const route = routes.find((r) => r.method === method && r.url.test(url));
    if (!route) throw new Error(`Unstubbed request: ${method} ${url}`);
    return {
      ok: true,
      status: route.status ?? 201,
      statusText: route.status === 200 ? "OK" : "Created",
      json: async () => route.json,
    };
  };
  return Promise.resolve(run({ calls })).finally(() => {
    globalThis.fetch = original;
  });
}

/* ================================================================ 1.
 * Edit → new version (REQ-046/047: never mutate a prior row). */

test("editArtifactVersion POSTs a NEW writer version with edited_from + change_summary", async () => {
  await withRoutes(
    [
      {
        method: "POST",
        url: /\/api\/artifacts\/42\/versions$/,
        status: 201,
        json: { id: 99, version_number: 4 },
      },
    ],
    async ({ calls }) => {
      const created = await api.editArtifactVersion(
        42,
        {
          content: '{"premise":"edited"}',
          editedFrom: 3,
          changeSummary: "  Expanded tone and viewpoint.  ",
          stageType: "creative_brief",
        },
        TOKEN
      );
      assert.equal(created.version_number, 4);
      assert.equal(calls.length, 1, "the edit is exactly one append-only version POST");
      assert.equal(calls[0].method, "POST");
      assert.deepEqual(calls[0].body, {
        content: '{"premise":"edited"}',
        origin: "writer",
        approval_status: "provisional",
        source_context: { edited_from: 3, stage_type: "creative_brief" },
        change_summary: "Expanded tone and viewpoint.",
      });
      assert.equal(calls[0].auth, `Bearer ${TOKEN}`);
    }
  );
});

test("editArtifactVersion omits blank change notes but keeps edited_from", async () => {
  await withRoutes(
    [{ method: "POST", url: /\/api\/artifacts\/7\/versions$/, json: { id: 8, version_number: 2 } }],
    async ({ calls }) => {
      await api.editArtifactVersion(
        7,
        { content: "{}", editedFrom: 1, changeSummary: "   ", stageType: null },
        TOKEN
      );
      assert.deepEqual(calls[0].body.source_context, { edited_from: 1 });
      assert.equal("change_summary" in calls[0].body, false);
    }
  );
});

test("the API surface has no in-place version update: no PUT verb, versions only append", () => {
  assert.equal(apiSource.match(/method:\s*"PUT"/g), null, "no PUT anywhere in lib/api.ts");
  // The version endpoints are exactly list / create / restore — the restore
  // path never targets a content field (§4.8.3 guard).
  assert.match(apiSource, /`\/api\/artifacts\/\$\{artifactId\}\/versions\/\$\{versionNumber\}\/restore`/);
  assert.doesNotMatch(apiSource, /\/versions\/[^`"]*\/(content|update|edit)/);
});

/* ================================================================ 2.
 * Version history list + restore (REQ-048). */

test("getArtifactVersions carries change_summary + created_at for the history view", async () => {
  await withRoutes(
    [
      {
        method: "GET",
        url: /\/api\/artifacts\/42\/versions$/,
        status: 200,
        json: [
          {
            version_number: 1,
            origin: "agent",
            approval_status: "provisional",
            content: '{"a":1}',
            source_context: { run_id: "r1" },
            change_summary: "Accepted candidate",
            created_at: "2026-12-28T10:00:00Z",
          },
          { version_number: 2, origin: "writer", content: '{"a":2}' },
        ],
      },
    ],
    async () => {
      const versions = await api.getArtifactVersions(42, TOKEN);
      assert.equal(versions[0].change_summary, "Accepted candidate");
      assert.equal(versions[0].created_at, "2026-12-28T10:00:00Z");
      // Pre-change rows keep working (optional fields).
      assert.equal(versions[1].change_summary, undefined);
    }
  );
});

test("restoreArtifactVersion POSTs the restore route and returns the NEW version", async () => {
  await withRoutes(
    [
      {
        method: "POST",
        url: /\/api\/artifacts\/42\/versions\/2\/restore$/,
        json: { version_number: 5 },
      },
    ],
    async ({ calls }) => {
      const restored = await api.restoreArtifactVersion(42, 2, TOKEN);
      assert.equal(restored.version_number, 5, "restore copies v2 into a new current version");
      assert.equal(calls.length, 1);
      assert.match(calls[0].url, /\/artifacts\/42\/versions\/2\/restore$/);
      assert.equal(calls[0].body, null, "no body — the chosen row is never rewritten");
    }
  );
});

test("describeVersionRow renders origin/timestamp/change-summary as text", () => {
  const edited = api.describeVersionRow({
    version_number: 3,
    origin: "writer",
    change_summary: " Tightened theme. ",
    created_at: "2026-12-28T10:00:00Z",
  });
  assert.equal(edited.label, "v3");
  assert.equal(edited.originLabel, "you");
  assert.notEqual(edited.timestampLabel, "timestamp not reported");
  assert.equal(edited.summaryLabel, "Tightened theme.");

  const legacy = api.describeVersionRow({ version_number: 1, origin: "agent" });
  assert.equal(legacy.originLabel, "agent");
  assert.equal(legacy.timestampLabel, "timestamp not reported");
  assert.equal(legacy.summaryLabel, "No change note recorded");
});

/* ================================================================ 3.
 * Read-only client diff between versions (§3.19 history state). */

test("diffLineTexts marks added / removed lines and keeps shared context", () => {
  const diff = api.diffLineTexts("a\nb\nc", "a\nx\nc");
  assert.deepEqual(diff, [
    { type: "same", text: "a" },
    { type: "del", text: "b" },
    { type: "add", text: "x" },
    { type: "same", text: "c" },
  ]);
});

test("diffLineTexts handles pure additions/removals and empty sides", () => {
  assert.deepEqual(api.diffLineTexts("", "one\ntwo"), [
    { type: "del", text: "" },
    { type: "add", text: "one" },
    { type: "add", text: "two" },
  ]);
  assert.deepEqual(
    api.diffLineTexts("same\nsame", "same\nsame").map((line) => line.type),
    ["same", "same"]
  );
});

test("formatVersionContentForDisplay pretty-prints JSON docs and passes text through", () => {
  assert.equal(
    api.formatVersionContentForDisplay('{"b":1,"a":[1,2]}'),
    '{\n  "b": 1,\n  "a": [\n    1,\n    2\n  ]\n}'
  );
  assert.equal(api.formatVersionContentForDisplay("not json at all"), "not json at all");
  assert.equal(api.formatVersionContentForDisplay(null), "");
});

/* ================================================================ 4.
 * Edit form <-> content round-trip (field-structured §3.19). */

test("seedEditFields flattens brief-style scalar objects and JSON-structs the rest", () => {
  const fields = api.seedEditFields({
    enhanced_brief: { premise: "A dragon egg.", tone: "grim" },
    clarifying_questions: ["Who pays the ferryman?"],
    notes: null,
  });
  assert.deepEqual(
    fields.map((f) => [f.key, f.kind]),
    [
      ["enhanced_brief.premise", "text"],
      ["enhanced_brief.tone", "text"],
      ["clarifying_questions", "json"],
      ["notes", "json"],
    ]
  );
  const premise = fields.find((f) => f.key === "enhanced_brief.premise");
  assert.equal(premise.seed, "A dragon egg.");
  assert.match(premise.label, /Enhanced Brief — Premise/);
});

test("assembleEditedContent round-trips unchanged content and applies edits", () => {
  const content = {
    enhanced_brief: { premise: "A dragon egg.", word_target: 90000, ready: true },
    clarifying_questions: ["Who pays the ferryman?"],
  };
  const seeds = Object.fromEntries(api.seedEditFields(content).map((f) => [f.key, f.seed]));
  const untouched = JSON.parse(api.assembleEditedContent(content, seeds).content);
  assert.deepEqual(untouched, content, "no edits → byte-equal document");

  const edited = api.assembleEditedContent(content, {
    ...seeds,
    "enhanced_brief.premise": "A stolen egg.",
    "enhanced_brief.word_target": "110000",
    "enhanced_brief.ready": "false",
  });
  assert.deepEqual(JSON.parse(edited.content), {
    enhanced_brief: { premise: "A stolen egg.", word_target: 110000, ready: false },
    clarifying_questions: ["Who pays the ferryman?"],
  });
});

test("assembleEditedContent blocks the save with field errors on invalid JSON", () => {
  const content = { records: [{ name: "Mara" }] };
  const result = api.assembleEditedContent(content, { records: "{ not json" });
  assert.equal(result.content, null);
  assert.match(result.errors.records, /valid JSON/);
});

/* ================================================================ 5.
 * Surfaced context manifest (REQ-045/NFR-015, UI-ADR-13). */

test("getAgentRun surfaces the additive input_manifest field", async () => {
  const manifest = { versions: [{ kind: "brief", version_number: 3 }] };
  await withRoutes(
    [
      {
        method: "GET",
        url: /\/api\/agent-runs\/run-9$/,
        status: 200,
        json: {
          run_id: "run-9",
          status: "succeeded",
          agent_id: "story_architect",
          mode: null,
          result: {},
          error_message: null,
          input_manifest: manifest,
        },
      },
    ],
    async () => {
      const polled = await api.getAgentRun("run-9", TOKEN);
      assert.deepEqual(polled.input_manifest, manifest);
    }
  );
});

test("normalizeContextManifest renders versions/included/truncated/excluded + note", () => {
  const view = api.normalizeContextManifest({
    versions: [
      { kind: "brief", version_number: 3, origin: "agent", approval_status: "approved" },
      { kind: "canon", version_number: 2, origin: "writer", approval_status: "approved" },
    ],
    included: [{ name: "Mara", type: "character", status: "approved" }],
    truncated: [{ name: "Chapter 3", from: 9200, to: 6000, reason: "over the chapter cap" }],
    excluded: [{ name: "Ferry Ledger", reason: "past top-K=8" }],
    token_counts: { digest: 1840, retrieved: 4020 },
    total_tokens: 12480,
    cap_tokens: 16000,
    degraded: true,
    exclusion_note:
      "Context was trimmed to fit the budget: 1 canon record was excluded and Chapter 3 was shortened.",
    context_contract: "Do not re-ask questions whose answers are already established.",
  });
  assert.ok(view);
  assert.deepEqual(view.versions, [
    "brief v3 — agent — approved",
    "canon v2 — writer — approved",
  ]);
  assert.deepEqual(view.included, ["Mara — character — approved"]);
  assert.deepEqual(view.truncated, ["Chapter 3 — 9,200 → 6,000 tokens — over the chapter cap"]);
  assert.deepEqual(view.excluded, ["Ferry Ledger — past top-K=8"]);
  assert.equal(view.tokenSummary, "12,480 of 16,000 est. tokens");
  assert.deepEqual(view.blockTokens, [
    { label: "Digest", value: "1,840" },
    { label: "Retrieved", value: "4,020" },
  ]);
  assert.equal(view.degraded, true);
  assert.match(view.exclusionNote, /trimmed to fit the budget/);
  assert.match(view.contract, /Do not re-ask/);
});

test("normalizeContextManifest degrades safely: absent/garbage/empty → null", () => {
  assert.equal(api.normalizeContextManifest(null), null);
  assert.equal(api.normalizeContextManifest(undefined), null);
  assert.equal(api.normalizeContextManifest({}), null);
  assert.equal(api.normalizeContextManifest([]), null);
  assert.equal(api.normalizeContextManifest({ unrelated: 1 }), null);
});

test("normalizeContextManifest tolerates string entries and notes without lists", () => {
  const view = api.normalizeContextManifest({
    excluded: ["Old Ferry Ledger"],
    exclusion_note: "1 record excluded to fit the budget.",
  });
  assert.ok(view);
  assert.deepEqual(view.excluded, ["Old Ferry Ledger"]);
  assert.equal(view.degraded, true, "an exclusion note alone marks the run degraded");

  const clean = api.normalizeContextManifest({ included: [{ name: "Mara", type: "character" }] });
  assert.ok(clean);
  assert.equal(clean.degraded, false);
});

/* ================================================================ 6.
 * World & Cast overview model (REQ-049, §3.18). */

test("buildWorldCastOverview is empty-safe on a fresh novel (REQ-043 copy targets)", () => {
  const model = sections.buildWorldCastOverview({});
  assert.deepEqual(model.characters, []);
  assert.deepEqual(model.creatures, []);
  assert.deepEqual(model.canonGroups, []);
  assert.equal(model.total, 0);
});

test("buildWorldCastOverview rows carry name/type/status/preview + detail ids", () => {
  const model = sections.buildWorldCastOverview({
    characters: [
      {
        id: 3,
        name: "Mara",
        role: "reluctant heir",
        status: "approved",
        backstory: "First line of backstory.\nSecond line stays hidden.",
      },
    ],
    creatures: [{ id: 9, name: "Bog wyrm", species_type: "wyrm", status: "provisional", lore_description: "Sleeps under the fen." }],
    canon_records: [
      { id: 41, name: "Whispering Wood", record_type: "place", status: "approved", content: "A wood that remembers.\nMore lore." },
      { id: 42, name: "Nine-day Siege", record_type: "timeline_event", status: "discarded", content: "Spring, year 12." },
      { id: 43, name: "No-type Record", record_type: "", status: null, content: null },
    ],
  });
  assert.equal(model.total, 5);
  assert.deepEqual(model.characters[0], {
    kind: "character",
    id: 3,
    name: "Mara",
    type: "reluctant heir",
    status: "approved",
    preview: "First line of backstory.",
  });
  assert.equal(model.creatures[0].preview, "Sleeps under the fen.");
  assert.deepEqual(
    model.canonGroups.map((g) => g.recordType),
    ["place", "timeline_event", "other"]
  );
  assert.deepEqual(
    model.canonGroups[0].rows.map((row) => [row.id, row.status, row.preview]),
    [[41, "approved", "A wood that remembers."]]
  );
  const untyped = model.canonGroups.find((g) => g.recordType === "other");
  assert.equal(untyped.rows[0].type, null);
  assert.equal(untyped.rows[0].preview, null);
});

test("firstLinePreview truncates long bodies to one readable snippet", () => {
  assert.equal(sections.firstLinePreview("   \nshort"), "short");
  assert.equal(sections.firstLinePreview("x".repeat(200), 50), `${"x".repeat(49)}…`);
  assert.equal(sections.firstLinePreview(null), null);
  assert.equal(sections.firstLinePreview("  \n\n "), null);
});

/* ================================================================ 7.
 * Static: the panel wires pencil/edit + history + needs_review (UI-ADR-12). */

test("the accepted-artifact tab mounts the version tools for the stage kind", () => {
  assert.match(panelSource, /import OutputVersions from "\.\/OutputVersions"/);
  assert.match(
    panelSource,
    /<OutputVersions[\s\S]{0,400}kind=\{artifactKind\}[\s\S]{0,120}stageType=\{stage\.stage_type\}/
  );
  assert.match(panelSource, /stageStatus=\{stage\.status\}/);
  // The snapshot keeps the artifact id so version writes address the row.
  assert.match(panelSource, /artifactId: found\.artifact\.id/);
  assert.match(panelSource, /onAccepted: \(versionNumber, content, artifactId\) =>/);
});

test("OutputVersions: pencil opens a seeded form and saves as a NEW writer version", () => {
  assert.match(versionsSource, /✎ Edit \$\{kind\}/);
  assert.match(versionsSource, /Edit \{kind\}" opens|seeded with the current/);
  assert.match(versionsSource, /editArtifactVersion\(/);
  assert.match(versionsSource, /editedFrom: snapshot\.versionNumber/);
  assert.match(versionsSource, /Save as new \$\{kind\} version/);
  assert.match(versionsSource, /What changed\?/);
  assert.match(versionsSource, /Saving…/);
  assert.match(versionsSource, /Saved as \{kind\} v\{savedVersion\}/);
  assert.match(versionsSource, /Failed to save: \{failure\}[\s\S]{0,80}is untouched/);
  // Immutability guard: this module never PUTs nor updates a version row.
  assert.doesNotMatch(versionsSource, /"PUT"/);
  assert.doesNotMatch(versionsSource, /method:\s*"PATCH"/);
  assert.match(versionsSource, /stored versions are never modified in place/);
});

test("OutputVersions: history lists versions with diff + restore-as-new-version", () => {
  assert.match(versionsSource, /getArtifactVersions\(/);
  assert.match(versionsSource, /describeVersionRow\(/);
  assert.match(versionsSource, /diffLineTexts\(/);
  assert.match(versionsSource, /formatVersionContentForDisplay\(/);
  assert.match(versionsSource, /Restore this version/);
  assert.match(versionsSource, /restoreArtifactVersion\(/);
  assert.match(versionsSource, /was left untouched/);
  assert.match(versionsSource, /\(current\)/);
});

test("approved-stage edit/restore refreshes stages and surfaces the needs_review note", () => {
  assert.match(versionsSource, /if \(stageStatus === "approved"\)/);
  assert.match(versionsSource, /await onStagesChanged\?\.\(\)/);
  assert.match(versionsSource, /Needs review/);
  assert.match(versionsSource, /Dependent artifacts were flagged, never rewritten/);
  // The panel header already renders the served badge; the note is live text.
  assert.match(versionsSource, /role="status"/);
});

test("final_review (author-only stage) gets the same pencil/history contract", () => {
  assert.match(panelSource, /✎ Edit final review/);
  assert.match(panelSource, /editArtifactVersion\([\s\S]{0,240}editedFrom: savedVersion/);
  assert.match(panelSource, /<OutputVersions[\s\S]{0,400}kind="final_review"/);
  assert.match(panelSource, /This stage was approved, so re-recording[\s\S]{0,120}Needs review/);
});

/* ================================================================ 8.
 * Static: World & Cast overview wiring (UI-ADR-14, REQ-049). */

test("selecting world_and_cast renders the overview ABOVE the agent panel", () => {
  const overviewAt = shellSource.indexOf("{stage.stage_type === \"world_and_cast\" && (");
  const panelAt = shellSource.indexOf("<StageAgentPanel");
  assert.ok(overviewAt > 0, "shell gates the overview on the world_and_cast stage");
  assert.ok(shellSource.indexOf("<WorldCastOverview") > overviewAt);
  assert.ok(overviewAt < panelAt, "overview renders in addition to — before — the panel");
  assert.match(shellSource, /onSelect=\{selectSection\}/);
});

test("the overview links every row to its ?section= detail view", () => {
  assert.match(overviewSource, /sectionKey\(section\)/);
  assert.match(overviewSource, /kind: "character" \| "creature" \| "canon"|row\.kind/);
  assert.match(overviewSource, /data-section-link/);
  assert.match(overviewSource, /event\.preventDefault\(\)[\s\S]{0,80}onSelect\(section\)/);
});

test("the overview is a zero-run read: no fetch, no auth, no agent-runs (REQ-031)", () => {
  assert.doesNotMatch(overviewSource, /fetch\(|createAgentRun|agent-runs|getAccessToken|createClient/);
  assert.doesNotMatch(overviewSource, /\bawait\b/);
  // Records render through the shared text badges + empty states (REQ-043).
  assert.match(overviewSource, /RecordStatusBadge/);
  assert.match(overviewSource, /SectionEmptyState/);
  assert.match(overviewSource, /No characters yet — run World and Cast, or add one manually\./);
  assert.match(overviewSource, /No creatures yet — run World and Cast, or add one manually\./);
  assert.match(overviewSource, /No canon records yet — run World and Cast, or add one manually\./);
  assert.match(overviewSource, /<ul /);
  assert.match(overviewSource, /aria-labelledby="world-cast-overview-heading"/);
});

/* ================================================================ 9.
 * Static: context manifest disclosure (UI-ADR-13). */

test("polling captures input_manifest and the panel renders the Context disclosure", () => {
  assert.match(panelSource, /normalizeContextManifest\(polled\.input_manifest\)/);
  assert.match(panelSource, /<RunContextDisclosure manifest=\{runManifest\} \/>/);
  assert.match(panelSource, /setRunManifest\(null\)/, "a fresh run clears the previous manifest");
  assert.match(panelSource, /export function RunContextDisclosure/);
  // Disclosure content: included/truncated/excluded + tokens + exclusion note.
  assert.match(panelSource, /Context this run used/);
  assert.match(panelSource, /Artifact versions used/);
  assert.match(panelSource, /Included records/);
  assert.match(panelSource, /Truncated \(\$\{manifest\.truncated\.length\}\)/);
  assert.match(panelSource, /Excluded \(\$\{manifest\.excluded\.length\}\)/);
  assert.match(panelSource, /Token budget:/);
  // NFR-015: degraded runs announce the exclusion note as role="status".
  assert.match(panelSource, /role="status"[\s\S]{0,200}\{manifest\.exclusionNote\}/);
  assert.match(panelSource, /No-re-ask \/ flag-conflict contract given to the agent/);
});

test("the disclosure is hidden when the server build sends no manifest", () => {
  // Rendered ONLY from normalized state (null → nothing), never unconditionally.
  assert.match(panelSource, /\{runManifest !== null && <RunContextDisclosure/);
  assert.equal(
    api.normalizeContextManifest(undefined),
    null,
    "absent input_manifest normalizes to null → no disclosure"
  );
});
