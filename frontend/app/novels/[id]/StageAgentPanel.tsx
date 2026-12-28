"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabaseClient";
import {
  agentDisplayName,
  approveStage,
  createAgentRun,
  getAgentRun,
  humanizeIdentifier,
  modePresentation,
  normalizeArchitectOutline,
  normalizeBriefCoachResult,
  normalizeGenericResult,
  normalizeReadinessChecklist,
  normalizeWorldCastProposals,
  type AgentRunStatus,
  type Stage,
  type StageStatus,
} from "@/lib/api";
import { DraftingResults } from "./DraftingPanel";
import { StoryEditorResults } from "./ReviewPanel";

/**
 * Story Studio stage agent panel (DESIGN_SPEC §3.10, UI-ADR-1/2).
 *
 * One generic panel covers every stage the workflow stages API unlocks. It is
 * driven entirely by the served stage object — `agent_id`, `modes`,
 * `default_mode` and `label` from `GET /api/novels/{id}/stages` (the backend's
 * `STAGE_AGENT_MAP`, ADR-010). The panel contains no stage→agent table and no
 * hardcoded `AGENT_ID` constant: the agent id it submits to
 * `POST /api/novels/{id}/agent-runs` is always `stage.agent_id`.
 *
 * Anatomy (DESIGN_SPEC §3.10):
 * 1. Header: stage label + text status badge (never color alone).
 * 2. Locked explanation naming the prerequisite stage, with no run/approve
 *    control rendered or enabled (REQ-034).
 * 3. Agent controls: "Ask {agent}" + mode selector (only when the served
 *    stage carries modes, preselected to `default_mode` — REQ-029/REQ-035),
 *    instruction, optional selected text (passage-based agents are exactly
 *    the mode-carrying stages, `draft`/`structural_review`/`editorial_passes`),
 *    and a visually distinct Approve control available for `in_progress` and
 *    `needs_review` only (REQ-032). Approving is separate from accepting a
 *    candidate (UI-ADR-3).
 * 4. Result region: a dedicated renderer per served `agent_id`, with a
 *    tolerant generic fallback for agents served later.
 * 5. Run status strip: queued/running/succeeded/failed via polling
 *    `GET /api/agent-runs/{run_id}`, announced through an aria-live region.
 *
 * Runs start only on the author's explicit Ask (REQ-031); candidates mutate
 * nothing until the author accepts/inserts (REQ-033). A stage whose served
 * `agent_id` is null (the author-only gate, `final_checks`) renders a final
 * review record form instead of agent controls (REQ-020, REQ-029).
 */

const POLL_INTERVAL_MS = 2500;
/** After this many ms of a running pass, show the "still reading" note. */
const STILL_WORKING_AFTER_MS = 45000;

/* --------------------------------------------------------------------------
 * Shared stage presentation (used by StageRail as well).
 * ------------------------------------------------------------------------ */

/** Stage display labels used only when the served mapping lacks `label`. */
export const FALLBACK_STAGE_LABELS: Record<string, string> = {
  creative_brief: "Creative Brief",
  world_and_cast: "World and Cast",
  story_design: "Story Design",
  draft: "Draft",
  structural_review: "Structural Review",
  editorial_passes: "Editorial Passes",
  publication_preparation: "Publication Preparation",
  final_checks: "Final Checks",
};

export const STAGE_STATUS_LABELS: Record<StageStatus, string> = {
  locked: "Locked",
  in_progress: "In progress",
  needs_review: "Needs review",
  approved: "Approved",
};

// Status pill + step-marker styles. Text labels accompany every color so the
// state is never conveyed by color alone (WCAG 1.4.1); pill colors meet AA
// contrast for the text sizes used here.
const STAGE_STATUS_BADGE_STYLES: Record<StageStatus, string> = {
  locked: "bg-gray-100 text-gray-600",
  in_progress: "bg-blue-100 text-blue-800",
  needs_review: "bg-amber-100 text-amber-800",
  approved: "bg-green-100 text-green-800",
};

const STAGE_STATUS_MARKER_STYLES: Record<StageStatus, string> = {
  locked: "border-gray-300 bg-white text-gray-500",
  in_progress: "border-blue-500 bg-blue-50 text-blue-800",
  needs_review: "border-amber-500 bg-amber-50 text-amber-800",
  approved: "border-green-600 bg-green-600 text-white",
};

/** Stages the author is allowed to approve from the UI (REQ-032). */
export const APPROVABLE_STATUSES: readonly StageStatus[] = ["in_progress", "needs_review"];

export function stageStatusVisual(status: string): {
  badge: string;
  marker: string;
  label: string;
} {
  const key = (Object.keys(STAGE_STATUS_LABELS) as StageStatus[]).includes(status as StageStatus)
    ? (status as StageStatus)
    : "locked";
  return {
    badge: STAGE_STATUS_BADGE_STYLES[key],
    marker: STAGE_STATUS_MARKER_STYLES[key],
    label: STAGE_STATUS_LABELS[key],
  };
}

/** Human name for a stage: served `label` first, fallback mapping second. */
export function stageLabel(stage: Stage): string {
  return stage.label ?? FALLBACK_STAGE_LABELS[stage.stage_type] ?? humanizeIdentifier(stage.stage_type);
}

/** Focus-return helper: move focus to the panel heading after an action. */
function focusHeading(ref: React.RefObject<HTMLHeadingElement>) {
  // The trigger (e.g. Approve) may unmount when the stage status changes,
  // so focus returns to the panel heading, which announces the new status.
  ref.current?.focus();
}

async function getAccessToken(): Promise<string> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("Not signed in.");
  return session.access_token;
}

const RUN_STATUS_LABELS: Record<AgentRunStatus, string> = {
  queued: "Queued",
  running: "Working…",
  succeeded: "Complete",
  failed: "Failed",
};

/* --------------------------------------------------------------------------
 * Per-agent result renderers, keyed by the served `agent_id`
 * (DESIGN_SPEC §3.10 item 4). The keys select how a completed run's `result`
 * is displayed — they never decide which agent a stage runs.
 * ------------------------------------------------------------------------ */

function NoteList({ heading, items }: { heading: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-3">
      <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
        {heading} ({items.length})
      </p>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-relaxed text-gray-700">
        {items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

/** brief_coach — clarifying questions, enhanced-brief candidate, changes. */
function BriefCoachView({ result }: { result: Record<string, unknown> | null }) {
  const data = useMemo(() => normalizeBriefCoachResult(result), [result]);
  const [discarded, setDiscarded] = useState(false);
  const [briefDraft, setBriefDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const fieldId = useId();

  const candidateText = data.briefFields
    .map((entry) => `${entry.field}: ${entry.value}`)
    .join("\n\n");

  if (
    data.questions.length === 0 &&
    data.briefFields.length === 0 &&
    data.changeSummary.length === 0 &&
    data.assumptions.length === 0
  ) {
    return (
      <p className="mt-4 text-sm text-gray-500">
        The Brief Coach finished but returned no questions or brief candidate. Try a more specific
        instruction.
      </p>
    );
  }

  return (
    <div className="mt-4">
      <NoteList heading="Clarifying questions" items={data.questions} />

      {data.briefFields.length > 0 && (
        <div className="mt-4 rounded border border-gray-200 bg-gray-50 p-3">
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
            Enhanced brief candidate — unapplied until you accept it
          </p>
          {discarded ? (
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-gray-500">
              <span>Discarded — your original brief is untouched.</span>
              <button
                type="button"
                onClick={() => setDiscarded(false)}
                className="rounded text-xs font-medium text-gray-500 underline-offset-2 hover:text-gray-800 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                Restore candidate
              </button>
            </div>
          ) : (
            <>
              <dl className="mt-2 space-y-2">
                {data.briefFields.map((entry) => (
                  <div key={entry.field}>
                    <dt className="text-xs font-medium text-gray-600">{entry.field}</dt>
                    <dd className="whitespace-pre-wrap text-sm leading-relaxed text-gray-800">
                      {entry.value}
                    </dd>
                  </div>
                ))}
              </dl>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setBriefDraft(candidateText);
                    setNotice(
                      "Accepted into your brief draft below. Your original brief on the server is unchanged until you save this replacement yourself."
                    );
                  }}
                  aria-label="Accept enhanced brief into your local brief draft"
                  className="rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                >
                  Accept into brief draft
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDiscarded(true);
                    setNotice("Candidate discarded — nothing was changed in your brief.");
                  }}
                  aria-label="Discard enhanced brief candidate"
                  className="rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                >
                  Discard
                </button>
              </div>
            </>
          )}
        </div>
      )}

      <NoteList heading="What changed and why" items={data.changeSummary} />
      <NoteList heading="Assumptions to confirm" items={data.assumptions} />

      <p aria-live="polite" className="contents">
        {notice && <span className="mt-2 block rounded bg-green-50 px-3 py-2 text-sm text-green-800">{notice}</span>}
      </p>

      {briefDraft !== "" && (
        <div className="mt-4">
          <label htmlFor={fieldId} className="block text-sm font-medium text-gray-700">
            Your brief draft (this session)
          </label>
          <textarea
            id={fieldId}
            rows={8}
            value={briefDraft}
            onChange={(event) => setBriefDraft(event.target.value)}
            className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-sm leading-relaxed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          />
          <p className="mt-1 text-xs text-gray-500">
            Edit freely. Copy it into your brief fields to apply it — nothing is sent to the server
            automatically.
          </p>
        </div>
      )}
    </div>
  );
}

/** world_and_cast_builder — provisional canon record proposals. */
function WorldCastView({ result }: { result: Record<string, unknown> | null }) {
  const data = useMemo(() => normalizeWorldCastProposals("run", result), [result]);
  const [addedIds, setAddedIds] = useState<ReadonlySet<string>>(new Set());
  const [canonNotes, setCanonNotes] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const fieldId = useId();

  if (data.records.length === 0 && data.relationshipChanges.length === 0 && data.warnings.length === 0) {
    return (
      <p className="mt-4 text-sm text-gray-500">
        The builder finished but proposed no records. Try naming the setting, factions or cast
        members you want developed.
      </p>
    );
  }

  function addRecord(record: (typeof data.records)[number]) {
    const lines = [
      `[${record.recordType ?? "record"}] ${record.name}`,
      record.content ? record.content : "",
      record.relationships.length ? `Relationships: ${record.relationships.join("; ")}` : "",
    ].filter(Boolean);
    setCanonNotes((prev) => (prev.trim() ? `${prev}\n\n${lines.join("\n")}` : lines.join("\n")));
    setAddedIds((prev) => new Set(prev).add(record.id));
    setNotice(`"${record.name}" added to your canon notes below — still provisional, not canon.`);
  }

  return (
    <div className="mt-4">
      <p className="text-xs text-gray-500">
        Every proposal is provisional. Nothing becomes canon until you add it to your records
        yourself — approve records individually when you enter them.
      </p>

      {data.warnings.length > 0 && (
        <div className="mt-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="text-xs font-medium uppercase tracking-wide">Warnings</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {data.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      <ul className="mt-3 space-y-3">
        {data.records.map((record) => (
          <li key={record.id} className="rounded border border-gray-200 bg-gray-50 p-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
              <span className="font-semibold text-gray-900">{record.name}</span>
              {record.recordType && (
                <span className="rounded-full bg-gray-200 px-2 py-0.5 font-medium">
                  Type: {humanizeIdentifier(record.recordType)}
                </span>
              )}
              <span className="rounded-full bg-gray-200 px-2 py-0.5 font-medium">
                Suggested status: {record.suggestedStatus ?? "provisional"}
              </span>
              {record.confidence && (
                <span className="rounded-full bg-gray-200 px-2 py-0.5 font-medium">
                  Confidence: {record.confidence}
                </span>
              )}
            </div>
            {record.content && (
              <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-gray-800">
                {record.content}
              </p>
            )}
            <NoteList heading="Relationships" items={record.relationships} />
            <NoteList heading="Open questions" items={record.openQuestions} />
            <div className="mt-3">
              <button
                type="button"
                onClick={() => addRecord(record)}
                disabled={addedIds.has(record.id)}
                aria-label={`Add proposed record ${record.name} to your canon notes`}
                className="rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
              >
                {addedIds.has(record.id) ? "Added to canon notes" : "Add to my canon notes"}
              </button>
            </div>
          </li>
        ))}
      </ul>

      <NoteList heading="Proposed relationship changes (provisional)" items={data.relationshipChanges} />

      <p aria-live="polite" className="contents">
        {notice && <span className="mt-2 block rounded bg-green-50 px-3 py-2 text-sm text-green-800">{notice}</span>}
      </p>

      {canonNotes !== "" && (
        <div className="mt-4">
          <label htmlFor={fieldId} className="block text-sm font-medium text-gray-700">
            Your canon notes (this session)
          </label>
          <textarea
            id={fieldId}
            rows={8}
            value={canonNotes}
            onChange={(event) => setCanonNotes(event.target.value)}
            className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-sm leading-relaxed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          />
          <p className="mt-1 text-xs text-gray-500">
            Copy these into your world/cast records when ready — creating canon stays your decision.
          </p>
        </div>
      )}
    </div>
  );
}

/** story_architect — series direction, outline/chapter grid, flags. */
function StoryArchitectView({ result }: { result: Record<string, unknown> | null }) {
  const data = useMemo(() => normalizeArchitectOutline("run", result), [result]);
  const hasBody =
    data.seriesDirection ||
    data.bookQuestion ||
    data.bookEnding ||
    data.outline.length > 0 ||
    data.sceneCards.length > 0 ||
    data.risks.length > 0 ||
    data.assumptions.length > 0 ||
    data.openQuestions.length > 0;

  if (!hasBody) {
    return (
      <p className="mt-4 text-sm text-gray-500">
        The architect finished but returned no plan. Ask for an outline, a chapter grid, or a
        specific structural pass.
      </p>
    );
  }

  return (
    <div className="mt-4">
      <p className="text-xs text-gray-500">
        Plans are provisional scaffolding you can change freely — drafting is never blocked because
        an optional planning field is empty.
      </p>

      {(data.seriesDirection || data.bookQuestion || data.bookEnding) && (
        <dl className="mt-3 space-y-2 rounded border border-gray-200 bg-gray-50 p-3 text-sm">
          {data.seriesDirection && (
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
                Series direction
              </dt>
              <dd className="whitespace-pre-wrap text-gray-800">{data.seriesDirection}</dd>
            </div>
          )}
          {data.bookQuestion && (
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
                Book question
              </dt>
              <dd className="whitespace-pre-wrap text-gray-800">{data.bookQuestion}</dd>
            </div>
          )}
          {data.bookEnding && (
            <div>
              <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
                Ending direction
              </dt>
              <dd className="whitespace-pre-wrap text-gray-800">{data.bookEnding}</dd>
            </div>
          )}
        </dl>
      )}

      {data.outline.length > 0 && (
        <div className="mt-4">
          <h4 className="text-sm font-semibold text-gray-800">
            Chapter grid ({data.outline.length})
          </h4>
          <ul className="mt-2 space-y-3">
            {data.outline.map((entry) => (
              <li key={entry.id} className="rounded border border-gray-200 bg-gray-50 p-3">
                <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
                  <span className="font-semibold text-gray-900">{entry.label}</span>
                  {entry.title && entry.label !== entry.title && (
                    <span className="text-gray-700">{entry.title}</span>
                  )}
                  {entry.pov && (
                    <span className="rounded-full bg-gray-200 px-2 py-0.5">POV: {entry.pov}</span>
                  )}
                  {entry.tense && (
                    <span className="rounded-full bg-gray-200 px-2 py-0.5">Tense: {entry.tense}</span>
                  )}
                  {entry.wordTarget && (
                    <span className="rounded-full bg-gray-200 px-2 py-0.5">
                      Words: {entry.wordTarget}
                    </span>
                  )}
                </div>
                {entry.details.length > 0 && (
                  <dl className="mt-2 space-y-1 text-sm">
                    {entry.details.map((detail) => (
                      <div key={detail.label} className="flex flex-wrap gap-x-2">
                        <dt className="text-xs font-medium uppercase tracking-wide text-gray-500">
                          {detail.label}
                        </dt>
                        <dd className="min-w-0 flex-1 whitespace-pre-wrap text-gray-800">
                          {detail.value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <NoteList heading="Scene cards" items={data.sceneCards} />
      <NoteList heading="Risks & pacing flags" items={data.risks} />
      <NoteList heading="Assumptions to confirm" items={data.assumptions} />
      <NoteList heading="Open questions" items={data.openQuestions} />
    </div>
  );
}

/** publication_readiness_advisor — route checklist, gaps, warnings. */
function ReadinessView({ result }: { result: Record<string, unknown> | null }) {
  const data = useMemo(() => normalizeReadinessChecklist(result), [result]);

  if (data.checklist.length === 0 && data.missingMaterials.length === 0 && data.warnings.length === 0) {
    return (
      <p className="mt-4 text-sm text-gray-500">
        The advisor finished but returned no checklist. Mention your route (traditional submission
        or independent production) in the instruction.
      </p>
    );
  }

  const statusGlyph: Record<string, string> = {
    complete: "✓",
    incomplete: "○",
    not_applicable: "—",
    unknown: "•",
  };

  return (
    <div className="mt-4">
      {data.route && (
        <p className="text-sm text-gray-700">
          <span className="font-medium">Route:</span> {data.route}
        </p>
      )}
      <ul className="mt-3 space-y-2">
        {data.checklist.map((item, index) => (
          <li key={index} className="rounded border border-gray-200 bg-gray-50 px-3 py-2 text-sm">
            <span className="mr-2" aria-hidden="true">
              {statusGlyph[item.status] ?? "•"}
            </span>
            <span className="font-medium text-gray-800">{item.label}</span>
            <span className="ml-2 rounded-full bg-gray-200 px-2 py-0.5 text-xs font-medium text-gray-800">
              {item.statusLabel}
            </span>
            {item.notes && (
              <p className="mt-1 text-xs leading-relaxed text-gray-600">
                <span className="font-medium text-gray-700">Notes:</span> {item.notes}
              </p>
            )}
          </li>
        ))}
      </ul>
      <NoteList heading="Missing materials" items={data.missingMaterials} />
      <NoteList heading="Warnings — verify these yourself" items={data.warnings} />
      <p className="mt-3 text-xs text-gray-500">
        Checklist completion is not acceptance, publication, legal advice, or a sales guarantee.
      </p>
    </div>
  );
}

/** Fallback for a served agent without a dedicated renderer. */
function GenericResultView({ result }: { result: Record<string, unknown> | null }) {
  const sections = useMemo(() => normalizeGenericResult(result), [result]);
  if (sections.length === 0) {
    return <p className="mt-4 text-sm text-gray-500">The run finished but returned no result data.</p>;
  }
  return (
    <div className="mt-4">
      <p className="text-xs text-gray-500">
        No dedicated renderer exists for this agent yet — showing its reported output fields.
      </p>
      {sections.map((section) => (
        <NoteList key={section.heading} heading={section.heading} items={section.lines} />
      ))}
    </div>
  );
}

function ResultRegion({
  agentId,
  runId,
  mode,
  result,
}: {
  agentId: string;
  runId: string;
  mode: string | null;
  result: Record<string, unknown> | null;
}) {
  switch (agentId) {
    case "brief_coach":
      return <BriefCoachView result={result} />;
    case "world_and_cast_builder":
      return <WorldCastView result={result} />;
    case "story_architect":
      return <StoryArchitectView result={result} />;
    case "drafting_partner":
      return <DraftingResults runId={runId} result={result} />;
    case "story_editor":
      return <StoryEditorResults runId={runId} mode={mode} result={result} />;
    case "publication_readiness_advisor":
      return <ReadinessView result={result} />;
    default:
      return <GenericResultView result={result} />;
  }
}

/* --------------------------------------------------------------------------
 * final_checks — author-only record form (no agent; REQ-020).
 * ------------------------------------------------------------------------ */

interface FinalRecord {
  route: string;
  version: string;
  completed: string[];
  unresolved: string[];
  recordedAt: string;
}

const ROUTE_OPTIONS = [
  { value: "traditional", label: "Traditional submission" },
  { value: "independent", label: "Independent production" },
  { value: "undecided", label: "Not decided yet" },
] as const;

function AuthorRecordForm({ stageName }: { stageName: string }) {
  const fieldId = useId();
  const [route, setRoute] = useState<string>("");
  const [version, setVersion] = useState("");
  const [completed, setCompleted] = useState("");
  const [unresolved, setUnresolved] = useState("");
  const [attested, setAttested] = useState(false);
  const [record, setRecord] = useState<FinalRecord | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const lines = (value: string) =>
    value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

  const canRecord = route !== "" && version.trim() !== "" && attested;

  function handleRecord() {
    setRecord({
      route: ROUTE_OPTIONS.find((option) => option.value === route)?.label ?? humanizeIdentifier(route),
      version: version.trim(),
      completed: lines(completed),
      unresolved: lines(unresolved),
      recordedAt: new Date().toLocaleString(),
    });
    setNotice("Final review recorded. Stage approval is still a separate action — use Approve when ready.");
  }

  return (
    <div className="mt-3">
      <p className="text-sm text-gray-600">
        This stage has <span className="font-medium">no agent</span> by design: {stageName} is an
        author-only gate. Record your final review here; the choices and files remain yours.
      </p>

      {record ? (
        <div className="mt-3 rounded border border-gray-200 bg-gray-50 p-3 text-sm">
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
            Final review record — {record.recordedAt}
          </p>
          <dl className="mt-2 space-y-1">
            <div>
              <dt className="inline font-medium text-gray-700">Destination: </dt>
              <dd className="inline text-gray-800">{record.route}</dd>
            </div>
            <div>
              <dt className="inline font-medium text-gray-700">Manuscript version: </dt>
              <dd className="inline text-gray-800">{record.version}</dd>
            </div>
            <div>
              <dt className="block font-medium text-gray-700">Completed checks:</dt>
              {record.completed.length > 0 ? (
                <ul className="mt-1 list-disc pl-5 text-gray-800">
                  {record.completed.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              ) : (
                <dd className="text-gray-500">None listed.</dd>
              )}
            </div>
            <div>
              <dt className="block font-medium text-gray-700">Unresolved issues:</dt>
              {record.unresolved.length > 0 ? (
                <ul className="mt-1 list-disc pl-5 text-gray-800">
                  {record.unresolved.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              ) : (
                <dd className="text-gray-500">None listed.</dd>
              )}
            </div>
          </dl>
          <button
            type="button"
            onClick={() => setRecord(null)}
            className="mt-3 rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            Edit record
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-3 rounded border border-gray-200 bg-gray-50 p-3">
          <div>
            <label htmlFor={`${fieldId}-route`} className="block text-sm font-medium text-gray-700">
              Destination route
            </label>
            <select
              id={`${fieldId}-route`}
              value={route}
              onChange={(event) => setRoute(event.target.value)}
              className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-1.5 text-sm disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              <option value="">Choose a route…</option>
              {ROUTE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${fieldId}-version`} className="block text-sm font-medium text-gray-700">
              Exact manuscript version
            </label>
            <input
              id={`${fieldId}-version`}
              type="text"
              value={version}
              onChange={(event) => setVersion(event.target.value)}
              placeholder="e.g. Chapters 1–24 after the final copy-edit pass"
              className="mt-1 w-full rounded border border-gray-300 px-3 py-1.5 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            />
          </div>
          <div>
            <label htmlFor={`${fieldId}-completed`} className="block text-sm font-medium text-gray-700">
              Completed checks <span className="font-normal text-gray-500">(one per line)</span>
            </label>
            <textarea
              id={`${fieldId}-completed`}
              rows={3}
              value={completed}
              onChange={(event) => setCompleted(event.target.value)}
              placeholder={"Line & copy edit accepted\nMetadata reviewed\nPermissions verified"}
              className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-sm leading-relaxed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            />
          </div>
          <div>
            <label htmlFor={`${fieldId}-unresolved`} className="block text-sm font-medium text-gray-700">
              Unresolved issues <span className="font-normal text-gray-500">(one per line, optional)</span>
            </label>
            <textarea
              id={`${fieldId}-unresolved`}
              rows={2}
              value={unresolved}
              onChange={(event) => setUnresolved(event.target.value)}
              placeholder="Anything you are knowingly leaving open…"
              className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-sm leading-relaxed focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            />
          </div>
          <div>
            <input
              id={`${fieldId}-attest`}
              type="checkbox"
              checked={attested}
              onChange={(event) => setAttested(event.target.checked)}
              className="h-4 w-4 rounded border-gray-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            />
            <label htmlFor={`${fieldId}-attest`} className="ml-2 text-sm text-gray-700">
              I approve this record as my final review decision.
            </label>
          </div>
          <button
            type="button"
            onClick={handleRecord}
            disabled={!canRecord}
            className="rounded bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
          >
            Record final review
          </button>
          {!canRecord && (
            <p className="text-xs text-gray-500">
              Choose a route, name the manuscript version, and confirm approval to record.
            </p>
          )}
        </div>
      )}

      <p aria-live="polite" className="contents">
        {notice && <span className="mt-2 block rounded bg-green-50 px-3 py-2 text-sm text-green-800">{notice}</span>}
      </p>
      <p className="mt-2 text-xs text-gray-500">
        The record is kept in this browser session — a server-side record endpoint is not part of
        the current API, so it is not persisted to your novel yet. A later change to approved
        material should be reflected by re-recording this review.
      </p>
    </div>
  );
}

/* --------------------------------------------------------------------------
 * The panel.
 * ------------------------------------------------------------------------ */

export interface StageAgentPanelProps {
  novelId: number;
  /** The selected stage, as served (including the additive mapping fields). */
  stage: Stage;
  /** All stages in pipeline order — used to name the unlock prerequisite. */
  stages: Stage[];
  /** Ask the rail to re-fetch the stages (after an approval). */
  onStagesChanged?: () => void | Promise<void>;
}

export default function StageAgentPanel({
  novelId,
  stage,
  stages,
  onStagesChanged,
}: StageAgentPanelProps) {
  const fieldId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const startButtonRef = useRef<HTMLButtonElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Everything below comes from the served stage object — no local table.
  const agentId = stage.agent_id;
  const modes = useMemo(() => stage.modes ?? [], [stage]);
  const name = stageLabel(stage);
  const visual = stageStatusVisual(stage.status);
  const isLocked = stage.status === "locked";
  const canApprove = APPROVABLE_STATUSES.includes(stage.status);

  const [mode, setMode] = useState<string | null>(stage.default_mode ?? modes[0] ?? null);
  const [instruction, setInstruction] = useState("");
  const [selectedText, setSelectedText] = useState("");
  const [runId, setRunId] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<AgentRunStatus | null>(null);
  const [runMode, setRunMode] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<Record<string, unknown> | null>(null);
  const [runFailure, setRunFailure] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [stillWorking, setStillWorking] = useState(false);
  const startedAtRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const busy = submitting || runStatus === "queued" || runStatus === "running";
  const displayName = typeof agentId === "string" ? agentDisplayName(agentId) : null;

  const pollOnce = useCallback(
    async (id: string, requestedMode: string | null) => {
      try {
        const token = await getAccessToken();
        const polled = await getAgentRun(id, token);
        setRunStatus(polled.status);
        if (polled.status === "succeeded") {
          stopPolling();
          setRunMode(polled.mode ?? requestedMode);
          setRunResult(polled.result);
          setRunFailure(null);
          setNotice("The run finished. Results are below — nothing changes until you act on them.");
        } else if (polled.status === "failed") {
          stopPolling();
          setRunMode(polled.mode ?? requestedMode);
          setRunResult(null);
          setRunFailure(polled.error_message ?? "The agent run failed.");
        } else if (
          startedAtRef.current !== null &&
          Date.now() - startedAtRef.current > STILL_WORKING_AFTER_MS
        ) {
          setStillWorking(true);
        }
      } catch (err) {
        stopPolling();
        setRunStatus(null);
        setActionError(err instanceof Error ? err.message : "Failed to fetch agent run status.");
      }
    },
    [stopPolling]
  );

  async function handleAsk() {
    if (typeof agentId !== "string") return;
    setActionError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const token = await getAccessToken();
      // REQ-029/REQ-031: exactly one run for the stage's served agent and
      // the author-chosen served mode — started only by this explicit click.
      const created = await createAgentRun(
        novelId,
        {
          agent_id: agentId,
          instruction: instruction.trim(),
          mode: mode ?? null,
          selected_text: selectedText.trim() ? selectedText : null,
        },
        token
      );
      setRunId(created.run_id);
      setRunMode(mode);
      setRunResult(null);
      setRunFailure(null);
      setStillWorking(false);
      startedAtRef.current = Date.now();
      setRunStatus(created.status === "running" ? "running" : "queued");
      stopPolling();
      pollRef.current = setInterval(() => {
        void pollOnce(created.run_id, mode);
      }, POLL_INTERVAL_MS);
    } catch (err) {
      setRunStatus(null);
      setActionError(err instanceof Error ? err.message : "Failed to start the agent run.");
    } finally {
      setSubmitting(false);
      // REQ a11y: focus returns to the trigger after the run is submitted.
      startButtonRef.current?.focus();
    }
  }

  async function handleApprove() {
    setActionError(null);
    setNotice(null);
    setApproving(true);
    try {
      const token = await getAccessToken();
      await approveStage(novelId, stage.stage_type, token);
      setNotice(`${name} approved. Accepting a candidate and approving a stage are separate.`);
      await onStagesChanged?.();
      focusHeading(headingRef);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `Failed to approve ${name}.`);
    } finally {
      setApproving(false);
    }
  }

  /** The stage whose approval unlocks this one (REQ-034). */
  const predecessor = useMemo(() => {
    const ordered = [...stages].sort((a, b) => a.position - b.position);
    const index = ordered.findIndex((item) => item.stage_type === stage.stage_type);
    return index > 0 ? ordered[index - 1] : undefined;
  }, [stages, stage.stage_type]);
  const earliestUnapproved = useMemo(
    () => [...stages].sort((a, b) => a.position - b.position).find((item) => item.status !== "approved"),
    [stages]
  );

  return (
    <section
      className="mt-4 rounded border border-gray-200 bg-white p-4"
      aria-labelledby={`${fieldId}-heading`}
    >
      {/* 1. Header — stage label (served) + text status badge. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          id={`${fieldId}-heading`}
          ref={headingRef}
          tabIndex={-1}
          className="text-base font-semibold focus:outline-none"
        >
          {name}
          {displayName && (
            <span className="ml-2 text-sm font-normal text-gray-500">· {displayName}</span>
          )}
        </h3>
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${visual.badge}`}>
          {visual.label}
        </span>
      </div>
      {stage.status === "approved" && stage.approved_version_id !== null && (
        <p className="mt-1 text-xs text-gray-500">Approved version: v{stage.approved_version_id}</p>
      )}

      {/* Live announcements: run status, notices and errors (WCAG 4.1.3). */}
      <div aria-live="polite" className="contents">
        {notice && (
          <p className="mt-2 rounded bg-green-50 px-3 py-2 text-sm text-green-800">{notice}</p>
        )}
        {actionError && (
          <p role="alert" className="mt-2 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
            {actionError}
          </p>
        )}
        {runFailure && (
          <p role="alert" className="mt-2 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
            {runFailure}
          </p>
        )}
      </div>

      {/* 2. Locked explanation — names the prerequisite, offers no actions
          (REQ-032/REQ-034). */}
      {isLocked && (
        <div className="mt-3 rounded border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
          {predecessor ? (
            <p>
              <span className="font-medium">{name} is locked.</span> Approve{" "}
              <span className="font-medium">{stageLabel(predecessor)}</span> to unlock this stage.
              {predecessor.status !== "approved" &&
                earliestUnapproved &&
                earliestUnapproved.stage_type !== predecessor.stage_type && (
                  <span>
                    {" "}
                    {stageLabel(predecessor)} is {stageStatusVisual(predecessor.status).label.toLowerCase()} —
                    first bring <span className="font-medium">{stageLabel(earliestUnapproved)}</span> to
                    approved.
                  </span>
                )}
            </p>
          ) : (
            <p>
              <span className="font-medium">{name} is locked.</span> Earlier stages must be approved
              before this stage unlocks. Use Refresh to reload the workflow state.
            </p>
          )}
          <p className="mt-1 text-xs text-gray-500">
            No agent run or approval is available while the stage is locked.
          </p>
        </div>
      )}

      {/* Backend predates the additive mapping contract: never guess an agent. */}
      {!isLocked && agentId === undefined && (
        <p className="mt-3 text-sm text-gray-500">
          This stage received no agent mapping from the workflow stages API, so no agent controls
          are shown. Approve is still available when the stage awaits approval.
        </p>
      )}

      {/* 3a. Author-only stage (`agent_id` served as null): record form. */}
      {!isLocked && agentId === null && (
        <AuthorRecordForm stageName={name} />
      )}

      {/* 3b. Mapped agent controls for every other unlocked stage. */}
      {!isLocked && typeof agentId === "string" && (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-gray-500">
            Ask {displayName} for a candidate or findings. Nothing changes in your story until you
            accept it yourself — and accepting never approves the stage.
          </p>

          {/* Mode selector only where the served stage offers modes (REQ-035). */}
          {modes.length > 0 && (
            <div>
              <label htmlFor={`${fieldId}-mode`} className="block text-sm font-medium text-gray-700">
                Mode
              </label>
              <select
                id={`${fieldId}-mode`}
                value={mode ?? ""}
                onChange={(event) => setMode(event.target.value)}
                disabled={busy}
                className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-1.5 text-sm disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                {modes.map((value) => (
                  <option key={value} value={value}>
                    {modePresentation(value).label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label htmlFor={`${fieldId}-instruction`} className="block text-sm font-medium text-gray-700">
              What should {displayName} do?
            </label>
            <textarea
              id={`${fieldId}-instruction`}
              rows={3}
              placeholder={mode ? modePresentation(mode).placeholder : `Describe what ${displayName} should focus on…`}
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              disabled={busy}
              className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-sm leading-relaxed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            />
          </div>

          {/* Passage-based agents are exactly the mode-carrying stages
              (draft, structural review, editorial passes) — DESIGN_SPEC §3.10. */}
          {modes.length > 0 && (
            <div>
              <label htmlFor={`${fieldId}-selection`} className="block text-sm font-medium text-gray-700">
                Selected text{" "}
                <span className="font-normal text-gray-500">
                  (optional — focus this run on a pasted passage)
                </span>
              </label>
              <textarea
                id={`${fieldId}-selection`}
                rows={4}
                placeholder="Paste the passage the agent should work from. Leave empty to work from the whole novel."
                value={selectedText}
                onChange={(event) => setSelectedText(event.target.value)}
                disabled={busy}
                className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-sm leading-relaxed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              />
            </div>
          )}

          {/* 5. Run status strip — announced politely (WCAG 4.1.3). */}
          {runStatus && (
            <p className="flex items-center gap-2 text-sm text-gray-600" aria-live="polite">
              Run status:{" "}
              <span className="font-medium">{RUN_STATUS_LABELS[runStatus] ?? runStatus}</span>
              {(runStatus === "queued" || runStatus === "running") && (
                <span
                  aria-hidden="true"
                  className="inline-block h-3 w-3 animate-spin motion-reduce:animate-none rounded-full border-2 border-gray-400 border-t-transparent"
                />
              )}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              ref={startButtonRef}
              type="button"
              onClick={() => void handleAsk()}
              disabled={busy || !instruction.trim()}
              aria-label={
                mode ? `Ask ${displayName} — ${modePresentation(mode).label}` : `Ask ${displayName}`
              }
              className="rounded bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
            >
              {busy ? "Working…" : `Ask ${displayName}`}
            </button>
            {!instruction.trim() && !busy && (
              <span className="text-xs text-gray-500">Write an instruction to enable the request.</span>
            )}
          </div>

          {busy && (
            <p className="rounded bg-gray-50 px-3 py-2 text-sm text-gray-600">
              {stillWorking
                ? `Still reading your story — ${displayName} is working on a full pass, which can take a minute or two. This panel updates on its own.`
                : `${displayName} is working on your story. A full pass can take a minute or two — this panel updates on its own.`}
            </p>
          )}

          {/* 4. Result region. */}
          {!busy && runStatus === null && !actionError && (
            <p className="text-sm text-gray-500">No run yet. Ask {displayName} to get started.</p>
          )}
          {!busy && runStatus === "succeeded" && runId !== null && (
            <ResultRegion agentId={agentId} runId={runId} mode={runMode} result={runResult} />
          )}
        </div>
      )}

      {/* 3c. Approve — distinct secondary control, only when the stage awaits
          a decision (REQ-032). Never rendered for locked stages. */}
      {!isLocked && canApprove && (
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-gray-100 pt-3">
          <button
            type="button"
            onClick={() => void handleApprove()}
            disabled={approving}
            aria-label={`Approve ${name}`}
            className="rounded border-2 border-emerald-600 bg-white px-4 py-1.5 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:opacity-50"
          >
            {approving ? "Approving…" : `Approve ${name}`}
          </button>
          <span className="text-xs text-gray-500">
            Approves this stage and unlocks the next one. Accepting a candidate is separate and
            never approves automatically.
          </span>
        </div>
      )}
    </section>
  );
}
