// Accept → persist → retrieve tests (T-047, REQ-029/REQ-033/REQ-036; ADR-012,
// DESIGN_SPEC §3.11 + UI-ADR-4/5, ARCHITECTURE §4.5).
//
// 1. Functional: the lib/api.ts artifact helpers hit the committed endpoints
//    (POST /api/novels/{id}/artifacts, GET /api/novels/{id}/artifacts,
//    POST /api/artifacts/{id}/versions, GET /api/artifacts/{id}/versions) with
//    the accept payload contract — origin "agent", approval_status
//    "provisional", source_context {run_id} — find-or-create by kind, and
//    rehydrate the newest readable version. Runs against lib/api.ts directly
//    (Node >= 22.6 strips its types on require()) with a stubbed fetch.
// 2. Kind table: complete across the six §4.1 agents plus final_checks.
// 3. Static: StageAgentPanel's Accept handlers call the artifacts API rather
//    than local state (its JSX cannot execute under Node, so the wiring is
//    asserted from source), Accept never touches the approve endpoint, and the
//    panel rehydrates accepted content on mount.
//
// Run from frontend/:  npm test   (auto-discovers tests/*.test.cjs)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const api = require("../lib/api.ts");

const TOKEN = "test-access-token";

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

const panelSource = fs.readFileSync(
  path.join(__dirname, "..", "app", "novels", "[id]", "StageAgentPanel.tsx"),
  "utf8"
);

/* ---------------------------------------------------------------- 1.
 * Accept → kind fact table (ARCHITECTURE §4.5, DESIGN_SPEC §3.11). */

test("accept→kind mapping covers exactly the six agents (REQ-029/REQ-036)", () => {
  assert.deepEqual(api.AGENT_ARTIFACT_KINDS, {
    brief_coach: "brief",
    world_and_cast_builder: "canon",
    story_architect: "plan",
    drafting_partner: "manuscript",
    story_editor: "review",
    publication_readiness_advisor: "checklist",
  });
});

test("stage→kind table covers all 8 stages incl. final_checks → final_review", () => {
  assert.deepEqual(api.STAGE_ARTIFACT_KINDS, {
    creative_brief: "brief",
    world_and_cast: "canon",
    story_design: "plan",
    draft: "manuscript",
    structural_review: "review",
    editorial_passes: "review",
    publication_preparation: "checklist",
    final_checks: "final_review",
  });
  // Every agent-mapped stage kind exists in the agent table; draft (manuscript)
  // and final_checks (final_review) are the two stage-only kinds.
  for (const [stageType, kind] of Object.entries(api.STAGE_ARTIFACT_KINDS)) {
    assert.ok(
      kind === "manuscript" ||
        kind === "final_review" ||
        Object.values(api.AGENT_ARTIFACT_KINDS).includes(kind),
      `${stageType} kind ${kind} must come from an agent (or be manuscript/final_review)`
    );
  }
});

test("acceptArtifactKindFor prefers the stage table and falls back to the agent", () => {
  assert.equal(api.acceptArtifactKindFor({ stage_type: "creative_brief", agent_id: "brief_coach" }), "brief");
  assert.equal(api.acceptArtifactKindFor({ stage_type: "final_checks", agent_id: null }), "final_review");
  assert.equal(api.acceptArtifactKindFor({ stage_type: "future_stage", agent_id: "story_architect" }), "plan");
  assert.equal(api.acceptArtifactKindFor({ stage_type: "future_stage", agent_id: null }), null);
  assert.equal(api.acceptArtifactKindFor({ stage_type: "future_stage" }), null);
});

/* ---------------------------------------------------------------- 2.
 * Artifacts API client contract (backend app/api/artifacts.py). */

test("createArtifact POSTs {kind} to /api/novels/{id}/artifacts with the bearer token", async () => {
  await withRoutes(
    [{ method: "POST", url: /\/api\/novels\/7\/artifacts$/, status: 201, json: { id: 42, kind: "brief", current_version_number: 0 } }],
    async ({ calls }) => {
      const created = await api.createArtifact(7, "brief", TOKEN);
      assert.deepEqual(created, { id: 42, kind: "brief", current_version_number: 0 });
      assert.equal(calls[0].method, "POST");
      assert.deepEqual(calls[0].body, { kind: "brief" });
      assert.equal(calls[0].auth, `Bearer ${TOKEN}`);
    }
  );
});

test("createArtifactVersion POSTs content/origin/approval_status/source_context", async () => {
  await withRoutes(
    [{ method: "POST", url: /\/api\/artifacts\/42\/versions$/, status: 201, json: { id: 99, version_number: 3 } }],
    async ({ calls }) => {
      const body = {
        content: '{"enhanced_brief":{"premise":"x"}}',
        origin: "agent",
        approval_status: "provisional",
        source_context: { run_id: "run-77" },
      };
      const created = await api.createArtifactVersion(42, body, TOKEN);
      assert.deepEqual(created, { id: 99, version_number: 3 });
      assert.deepEqual(calls[0].body, body);
    }
  );
});

/* ---------------------------------------------------------------- 3.
 * Accept = find-or-create + provisional version write (UI-ADR-4, REQ-033). */

test("persistAcceptedArtifact reuses the existing artifact of the kind (find, not duplicate)", async () => {
  await withRoutes(
    [
      { method: "GET", url: /\/api\/novels\/7\/artifacts$/, status: 200, json: [
        { id: 5, kind: "brief", current_version_number: 1 },
        { id: 6, kind: "canon", current_version_number: 2 },
      ] },
      { method: "POST", url: /\/api\/artifacts\/6\/versions$/, status: 201, json: { id: 61, version_number: 3 } },
    ],
    async ({ calls }) => {
      const saved = await api.persistAcceptedArtifact(7, "canon", '{"records":[]}', "run-8", TOKEN);
      assert.equal(saved.artifact.id, 6);
      assert.equal(saved.version.version_number, 3);
      // No artifact was created — the existing canon row was found.
      assert.equal(calls.filter((c) => c.method === "POST" && /\/artifacts$/.test(c.url)).length, 0);
      const versionCall = calls.find((c) => /\/versions$/.test(c.url));
      assert.deepEqual(versionCall.body, {
        content: '{"records":[]}',
        origin: "agent",
        approval_status: "provisional",
        source_context: { run_id: "run-8" },
      });
    }
  );
});

test("persistAcceptedArtifact creates the artifact when the kind is new", async () => {
  await withRoutes(
    [
      { method: "GET", url: /\/api\/novels\/7\/artifacts$/, status: 200, json: [{ id: 5, kind: "brief", current_version_number: 1 }] },
      { method: "POST", url: /\/api\/novels\/7\/artifacts$/, status: 201, json: { id: 10, kind: "plan", current_version_number: 0 } },
      { method: "POST", url: /\/api\/artifacts\/10\/versions$/, status: 201, json: { id: 71, version_number: 1 } },
    ],
    async ({ calls }) => {
      const saved = await api.persistAcceptedArtifact(7, "plan", '{"outline":[]}', "run-9", TOKEN);
      assert.equal(saved.artifact.id, 10);
      assert.equal(saved.version.version_number, 1);
      const createCall = calls.find((c) => c.method === "POST" && /\/artifacts$/.test(c.url));
      assert.deepEqual(createCall.body, { kind: "plan" });
      assert.equal(calls.find((c) => /\/versions$/.test(c.url)).body.origin, "agent");
    }
  );
});

test("persistAcceptedArtifact supports author provenance for the final_checks record", async () => {
  await withRoutes(
    [
      { method: "GET", url: /\/api\/novels\/7\/artifacts$/, status: 200, json: [] },
      { method: "POST", url: /\/api\/novels\/7\/artifacts$/, status: 201, json: { id: 11, kind: "final_review", current_version_number: 0 } },
      { method: "POST", url: /\/api\/artifacts\/11\/versions$/, status: 201, json: { id: 72, version_number: 1 } },
    ],
    async ({ calls }) => {
      await api.persistAcceptedArtifact(7, "final_review", '{"route":"traditional"}', null, TOKEN, "writer");
      const versionCall = calls.find((c) => /\/versions$/.test(c.url));
      assert.equal(versionCall.body.origin, "writer");
      assert.equal(versionCall.body.approval_status, "provisional");
      assert.deepEqual(versionCall.body.source_context, {});
    }
  );
});

/* ---------------------------------------------------------------- 4.
 * Rehydration (UI-ADR-5): reload shows accepted content, not an empty panel. */

test("getAcceptedArtifact returns the newest version carrying readable JSON content", async () => {
  const accepted = { enhanced_brief: { premise: "A stablehand must smuggle a dragon's egg." } };
  await withRoutes(
    [
      { method: "GET", url: /\/api\/novels\/7\/artifacts$/, status: 200, json: [{ id: 5, kind: "brief", current_version_number: 3 }] },
      { method: "GET", url: /\/api\/artifacts\/5\/versions$/, status: 200, json: [
        { version_number: 1, origin: "agent", approval_status: "provisional", content: '{"enhanced_brief":{"premise":"older"}}' },
        { version_number: 3, origin: "writer", approval_status: "provisional", content: JSON.stringify(accepted) },
        { version_number: 2, origin: "agent", approval_status: "provisional", content: '{"enhanced_brief":{"premise":"middle"}}' },
      ] },
    ],
    async () => {
      const found = await api.getAcceptedArtifact(7, "brief", TOKEN);
      assert.equal(found.artifact.id, 5);
      assert.equal(found.version.version_number, 3);
      assert.deepEqual(found.content, accepted);
    }
  );
});

test("getAcceptedArtifact tolerates metadata-only servers (content stays null)", async () => {
  await withRoutes(
    [
      { method: "GET", url: /\/api\/novels\/7\/artifacts$/, status: 200, json: [{ id: 6, kind: "plan", current_version_number: 2 }] },
      { method: "GET", url: /\/api\/artifacts\/6\/versions$/, status: 200, json: [
        { version_number: 1, origin: "agent", approval_status: "provisional" },
        { version_number: 2, origin: "agent", approval_status: "provisional" },
      ] },
    ],
    async () => {
      const found = await api.getAcceptedArtifact(7, "plan", TOKEN);
      assert.equal(found.version.version_number, 2);
      assert.equal(found.content, null);
    }
  );
});

test("getAcceptedArtifact returns null when the kind has no artifact yet", async () => {
  await withRoutes(
    [{ method: "GET", url: /\/api\/novels\/7\/artifacts$/, status: 200, json: [{ id: 5, kind: "brief", current_version_number: 1 }] }],
    async ({ calls }) => {
      assert.equal(await api.getAcceptedArtifact(7, "checklist", TOKEN), null);
      // Never queried versions for an absent artifact.
      assert.equal(calls.filter((c) => /\/versions$/.test(c.url)).length, 0);
    }
  );
});

test("accepted canon documents round-trip through the world/cast normalizer", () => {
  // Shape written by WorldCastView's canonDocument:
  const document = {
    records: [
      {
        name: "Mara",
        type: "character",
        content: "Stablehand turned courier.",
        suggested_status: "provisional",
        confidence: "medium",
        relationships: ["apprentice of Bryn"],
        open_questions: ["Does she know the egg's origin?"],
      },
    ],
  };
  const parsed = api.normalizeWorldCastProposals("run", JSON.parse(JSON.stringify(document)));
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].name, "Mara");
  assert.equal(parsed.records[0].recordType, "character");
  assert.equal(parsed.records[0].suggestedStatus, "provisional");
  assert.deepEqual(parsed.records[0].openQuestions, ["Does she know the egg's origin?"]);
});

/* ---------------------------------------------------------------- 5.
 * Static: StageAgentPanel Accept persists via the API (UI-ADR-4). */

test("every agent Accept calls the artifacts API through the shared accept flow", () => {
  assert.match(panelSource, /persistAcceptedArtifact\(/, "Accept must call the artifacts API helper");
  assert.match(panelSource, /function AcceptBar\(/, "shared persist state machine exists");
  for (const label of [
    'label="Accept enhanced brief"',
    'label="Accept plan"',
    'label="Accept findings"',
    'label="Accept checklist"',
  ]) {
    assert.match(panelSource, new RegExp(label.replace(/[$()*+.?[\\\]^{|}]/g, "\\$&")), `missing Accept control ${label}`);
  }
  assert.match(panelSource, /persistAccept\(accept, content\)/, "canon Add-to-canon persists via the shared helper");
});

test("local-state-only accept code from the defect report is gone", () => {
  assert.doesNotMatch(panelSource, /canonNotes/, "local canon scratchpad state removed");
  assert.doesNotMatch(panelSource, /Accept into brief draft/, "brief Accept is now an API persist");
  assert.doesNotMatch(panelSource, /to your canon notes/, "canon add wording targets the durable artifact");
});

test("Accept never calls the approve endpoint and copy says so (REQ-033, UI-ADR-3)", () => {
  const approveCalls = panelSource.match(/approveStage\(/g) ?? [];
  assert.equal(approveCalls.length, 1, "approveStage is called only from handleApprove");
  assert.match(panelSource, /async function handleApprove\(\)[\s\S]{0,400}approveStage\(/);
  assert.match(panelSource, /stage status is unchanged/);
  assert.match(panelSource, /never approves the stage|never approved automatically|neither is approved|Approve remains\s*\n?\s*a separate action/);
});

test("Accept surfaces persisting / persisted / persist-error states", () => {
  assert.match(panelSource, /=== "persisting" \|\| status === "persisted"/); // state machine gate…
  assert.match(panelSource, /\? "Saving…"/);
  assert.match(panelSource, /Accepted — saved as \{accept\.kind\} v\{savedVersion\}/);
  assert.match(panelSource, /Failed to save: \{failure\}/);
  assert.match(panelSource, /you can retry Accept/);
  // Errors announce, progress is polite (WCAG 4.1.3):
  const errorAlerts = panelSource.match(/role="alert"/g) ?? [];
  assert.ok(errorAlerts.length >= 4, "persist errors across the accept surfaces use role=alert");
  const liveRegions = panelSource.match(/aria-live="polite"/g) ?? [];
  assert.ok(liveRegions.length >= 5, "saving/persisted announcements are live");
});

test("panels rehydrate accepted content on mount (UI-ADR-5)", () => {
  assert.match(panelSource, /getAcceptedArtifact\(novelId, artifactKind, token\)/);
  assert.match(panelSource, /getAcceptedArtifact\(novelId, "final_review", token\)/);
  assert.match(panelSource, /acceptArtifactKindFor\(stage\)/);
  // Draft persists through Chapter inserts, not an artifact accept.
  assert.match(panelSource, /acceptKind !== "manuscript"/);
  assert.match(panelSource, /Showing your\s*\n?\s*accepted work from the server|accepted work from the server/);
});

test("final_checks author form persists a writer-provenance final_review version", () => {
  assert.match(panelSource, /persistAcceptedArtifact\(\s*novelId,\s*"final_review",/);
  assert.match(panelSource, /token,\s*"writer"/);
  assert.match(panelSource, /recorded as final_review v\$\{saved\.version\.version_number\}/);
  assert.match(panelSource, /Failed to save your final review/);
});
