"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createClient } from "@/lib/supabaseClient";
import {
  acceptArtifactKindFor,
  agentDisplayName,
  approveGateFor,
  approveStage,
  buildAnsweredQuestionsInstruction,
  collectAnsweredQuestions,
  createAgentRun,
  editArtifactVersion,
  getAcceptedArtifact,
  getAgentRun,
  getProposeInstruction,
  humanizeIdentifier,
  mergeAnsweredQuestions,
  modePresentation,
  normalizeArchitectOutline,
  normalizeBriefCoachResult,
  normalizeContextManifest,
  normalizeGenericResult,
  normalizeReadinessChecklist,
  normalizeStoryEditorFindings,
  normalizeWorldCastProposals,
  persistAcceptedArtifact,
  prefillAnswersFromHistory,
  questionMatchKey,
  updateChapter,
  type AgentRunStatus,
  type AnsweredQuestionPair,
  type ChapterOut,
  type ContextManifestView,
  type Stage,
  type StageStatus,
} from "@/lib/api";
import { isChapterScopedStage, pickInitialChapter } from "@/lib/sections";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import OutputVersions from "./OutputVersions";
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
 *    tolerant generic fallback for agents served later. "Accept" persists the
 *    candidate through the artifacts API — find-or-create the stage's artifact
 *    kind, then write a provisional version (UI-ADR-4, REQ-033) — never to
 *    component state, and it never changes the stage status. On mount the
 *    panel rehydrates the stage's accepted artifact from the server (UI-ADR-5)
 *    so a reload shows the author's accepted work (DESIGN_SPEC §3.11).
 * 5. Run status strip: queued/running/succeeded/failed via polling
 *    `GET /api/agent-runs/{run_id}`, announced through an aria-live region.
 * 6. Version tools on the accepted-artifact tab (UI-ADR-12, §3.19): pencil/
 *    "Edit {kind}" opens a form seeded with the accepted content; saving
 *    posts a NEW `writer` version (`edited_from`, `change_summary`).
 *    "History" lists versions with a read-only diff vs current and a
 *    restore-as-new-version action; editing an approved stage refreshes the
 *    stages and shows the needs_review note (REQ-046–REQ-048).
 * 7. Context disclosure under a completed run (UI-ADR-13, §3.20): the polled
 *    run's `input_manifest` rendered as versions used + included/truncated/
 *    excluded records + token counts + the author-visible exclusion note.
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
 * Shared stage presentation (consumed by NovelStudioShell's stage nav).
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
 * Accept → persist (DESIGN_SPEC §3.11, UI-ADR-4/5, ADR-012, REQ-033).
 * Accepting a candidate writes it to the artifacts API instead of component
 * state: find-or-create the novel's artifact for the stage's kind
 * (`POST /api/novels/{id}/artifacts` + `POST /api/artifacts/{id}/versions`
 * with origin "agent", approval_status "provisional" and source_context
 * {run_id}). Accept never changes the stage status — Approve is the separate
 * control above (UI-ADR-3). On mount the panel reads the accepted artifact
 * back (see `getAcceptedArtifact`) so a reload shows saved work (UI-ADR-5).
 * ------------------------------------------------------------------------ */

interface AcceptContext {
  novelId: number;
  /** Artifact kind the stage's Accept persists (`acceptArtifactKindFor`). */
  kind: string;
  /** Run the candidate came from — recorded as version provenance. */
  runId: string | null;
  /**
   * Owning stage_type, recorded in `source_context` so the two shared-`review`
   * stages gate Approve independently (ARCHITECTURE §4.7.3, ADR-016).
   */
  stageType?: string | null;
  /** Lets the panel update its rehydrated snapshot after a save. */
  onAccepted: (versionNumber: number, content: string, artifactId: number) => void;
}

async function persistAccept(accept: AcceptContext, content: string) {
  const token = await getAccessToken();
  return persistAcceptedArtifact(
    accept.novelId,
    accept.kind,
    content,
    accept.runId,
    token,
    "agent",
    accept.stageType ?? null
  );
}

/**
 * Shared Accept control implementing the persist state machine of
 * DESIGN_SPEC §3.10/§3.11: idle → `persisting` ("Saving…", candidate kept
 * visible) → `persisted` ("Saved as {kind} v{n}", Accept disabled, stage
 * status untouched), and `persist-error` (`role="alert"`, retry keeps the
 * candidate — REQ-017/NFR-011). Announcements go through an aria-live region
 * (WCAG 4.1.3); copy always states that accepting never approves the stage.
 */
function AcceptBar({
  accept,
  label,
  buildContent,
  onSaved,
}: {
  accept: AcceptContext;
  label: string;
  /** Serializes the accepted content (JSON string of the raw candidate). */
  buildContent: () => string;
  /** Extra per-view follow-up after a successful save (e.g. seed a draft). */
  onSaved?: (content: string) => void;
}) {
  const [status, setStatus] = useState<"idle" | "persisting" | "persisted" | "error">("idle");
  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  async function handleAccept() {
    setStatus("persisting");
    setFailure(null);
    try {
      const content = buildContent();
      const saved = await persistAccept(accept, content);
      setSavedVersion(saved.version.version_number);
      setStatus("persisted");
      accept.onAccepted(saved.version.version_number, content, saved.artifact.id);
      onSaved?.(content);
    } catch (err) {
      setStatus("error");
      setFailure(err instanceof Error ? err.message : "The artifacts API request failed.");
    }
  }

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => void handleAccept()}
        disabled={status === "persisting" || status === "persisted"}
        aria-label={`${label} — saves as ${accept.kind}, does not approve the stage`}
        className="rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
      >
        {status === "persisting"
          ? "Saving…"
          : status === "persisted"
            ? `Saved as ${accept.kind} v${savedVersion}`
            : status === "error"
              ? `Retry: ${label}`
              : label}
      </button>
      <p aria-live="polite" className="contents">
        {status === "persisting" && (
          <span className="mt-1 block text-xs text-gray-500">
            Saving your accepted candidate to the artifact store…
          </span>
        )}
        {status === "persisted" && savedVersion !== null && (
          <span className="mt-1 block text-xs text-green-800">
            Accepted — saved as {accept.kind} v{savedVersion}. The stage status is unchanged; use
            Approve when the stage itself is ready.
          </span>
        )}
      </p>
      {status === "error" && (
        <p role="alert" className="mt-1 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
          Failed to save: {failure}. Your candidate is still here — you can retry Accept.
        </p>
      )}
    </div>
  );
}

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

/**
 * The panel's single explicit enqueue path, handed to result views (T-057,
 * multi-turn per T-060). `submit` runs the SAME one-POST path as the Ask
 * button (`handleAsk` → `createAgentRun`); views never call the API directly
 * and nothing auto-runs (REQ-031). `accumulated` is the FULL Q/A history after
 * the current round is merged in — the panel stores it so the next round
 * pre-fills from it. Null in read-only views (the accepted-artifact tab), so
 * the answer loop only appears on live run results.
 */
interface AskWithAnswers {
  submit: (
    instruction: string,
    accumulated: readonly AnsweredQuestionPair[]
  ) => void | Promise<void>;
  /** Every Q/A pair answered so far in this stage's clarification loop. */
  history: readonly AnsweredQuestionPair[];
  /** True while a run is submitting/active — never enqueue a second one. */
  busy: boolean;
  agentName: string;
}

/**
 * Per-question answer form shared by every question-returning agent (T-060):
 * each returned question renders with its OWN labelled answer textarea (stable
 * ids keyed by question index), the questions stay visible as the labels, and
 * ONE "Send my answers" button enqueues exactly one follow-up run through
 * `ask.submit`. The loop is multi-turn: inputs pre-fill from the accumulated
 * history (`prefillAnswersFromHistory`), submitted answers merge into that
 * history (`mergeAnsweredQuestions`), and the composed instruction carries
 * every prior round's Q/A pairs so the agent stops re-asking settled ones.
 * Nothing runs until the author presses the button (REQ-031).
 */
function QuestionAnswerForm({
  heading,
  hint,
  questions,
  ask,
  purpose,
}: {
  heading: string;
  hint: string;
  questions: string[];
  ask: AskWithAnswers;
  purpose: string;
}) {
  const fieldId = useId();
  // Answers per question index; earlier rounds arrive pre-filled so the
  // author only adds or edits the genuinely new questions.
  const [answers, setAnswers] = useState<Record<number, string>>(() =>
    prefillAnswersFromHistory(questions, ask.history)
  );
  const answered = collectAnsweredQuestions(questions, answers);
  const accumulated = mergeAnsweredQuestions(ask.history, answered);
  const canSubmit = answered.length > 0;
  // Which displayed questions already have an answer on the record from an
  // earlier round (drives the "carried over" affordance and progress note).
  const historyKeys = useMemo(
    () => new Set(ask.history.map((entry) => questionMatchKey(entry.question))),
    [ask.history]
  );

  return (
    <div
      role="group"
      aria-labelledby={`${fieldId}-heading`}
      className="mt-3 rounded border border-indigo-200 bg-indigo-50/60 p-3"
    >
      <p id={`${fieldId}-heading`} className="text-sm font-medium text-gray-700">
        {heading}
      </p>
      <p id={`${fieldId}-hint`} className="mt-1 text-xs text-gray-600">
        {hint}
      </p>
      <ol className="mt-3 space-y-3">
        {questions.map((question, index) => {
          const inputId = `${fieldId}-q-${index}`;
          const value = answers[index] ?? "";
          const carriedOver = historyKeys.has(questionMatchKey(question));
          return (
            <li key={inputId}>
              <label htmlFor={inputId} className="block text-sm font-medium text-gray-700">
                {question}
                {carriedOver && (
                  <span className="ml-2 text-xs font-normal text-gray-500">
                    (carried over from your earlier answer — edit to update)
                  </span>
                )}
              </label>
              <textarea
                id={inputId}
                rows={2}
                value={value}
                onChange={(event) =>
                  setAnswers((current) => ({ ...current, [index]: event.target.value }))
                }
                aria-describedby={`${fieldId}-hint`}
                disabled={ask.busy}
                placeholder="Type your answer… (leave empty to skip this question)"
                className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-2 text-sm leading-relaxed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              />
            </li>
          );
        })}
      </ol>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={ask.busy || !canSubmit}
          aria-label={`Ask ${ask.agentName} with my answers`}
          onClick={() =>
            void ask.submit(buildAnsweredQuestionsInstruction(accumulated, purpose), accumulated)
          }
          className="rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
        >
          {ask.busy ? "Working…" : "Send my answers"}
        </button>
        <p aria-live="polite" className="text-xs text-gray-500">
          {ask.busy
            ? "Working…"
            : canSubmit
              ? `${answered.length} of ${questions.length} answered${
                  accumulated.length > answered.length
                    ? ` — sending ${accumulated.length} in total, including your earlier rounds.`
                    : "."
                }`
              : "Answer at least one question to enable the follow-up request."}
        </p>
      </div>
    </div>
  );
}

/** brief_coach — clarifying questions, enhanced-brief candidate, changes. */
function BriefCoachView({
  result,
  accept,
  ask,
}: {
  result: Record<string, unknown> | null;
  accept: AcceptContext | null;
  /** Explicit answer→re-ask enqueue for live runs; null in read-only views. */
  ask: AskWithAnswers | null;
}) {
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
      {/* Multi-turn clarification loop (T-060): while the run returns questions
          and no enhanced brief exists yet, EVERY question gets its own answer
          field, pre-filled from the accumulated history; once a brief candidate
          arrives the form hides and the Accept affordance below takes over —
          that is the loop's natural termination. Read-only views (ask=null)
          and brief-already-returned states keep the plain question list. */}
      {ask !== null && data.questions.length > 0 && data.briefFields.length === 0 ? (
        <QuestionAnswerForm
          heading="Answer the questions"
          hint="Each question has its own box — answer any you like, then send once. Your answers carry across every round, so the coach won't re-ask settled ones. Nothing runs until you press the button."
          questions={data.questions}
          ask={ask}
          purpose="Use my answers to produce the enhanced brief now. If nothing essential is still missing, return the enhanced brief instead of more questions."
        />
      ) : (
        <NoteList heading="Clarifying questions" items={data.questions} />
      )}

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
              {accept ? (
                <div className="mt-3 flex flex-wrap items-start gap-3">
                  <AcceptBar
                    accept={accept}
                    label="Accept enhanced brief"
                    buildContent={() => JSON.stringify(result ?? {})}
                    onSaved={() => setBriefDraft(candidateText)}
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setDiscarded(true);
                      setNotice("Candidate discarded — nothing was saved and your brief is unchanged.");
                    }}
                    aria-label="Discard enhanced brief candidate"
                    className="mt-3 rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                  >
                    Discard
                  </button>
                </div>
              ) : (
                <p className="mt-2 text-xs text-gray-500">
                  This is your accepted brief, reloaded from the saved artifact. Asking the Brief
                  Coach again produces a fresh candidate; your original brief stays unchanged until
                  you replace it yourself.
                </p>
              )}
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
            Your accepted brief is saved as a durable artifact version. This box is only a scratch
            copy for editing — edits here stay in this browser until you copy them into your brief
            fields yourself; the server copy of your original brief is unchanged.
          </p>
        </div>
      )}
    </div>
  );
}

/** world_and_cast_builder — provisional canon record proposals. */
function WorldCastView({
  result,
  accept,
  ask,
}: {
  result: Record<string, unknown> | null;
  accept: AcceptContext | null;
  /** Explicit answer→re-ask enqueue for live runs; null in read-only views. */
  ask: AskWithAnswers | null;
}) {
  const data = useMemo(() => normalizeWorldCastProposals("run", result), [result]);
  const [addedIds, setAddedIds] = useState<ReadonlySet<string>>(new Set());
  const [savingId, setSavingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  if (data.records.length === 0 && data.relationshipChanges.length === 0 && data.warnings.length === 0) {
    return (
      <p className="mt-4 text-sm text-gray-500">
        The builder finished but proposed no records. Try naming the setting, factions or cast
        members you want developed.
      </p>
    );
  }

  /**
   * Serialize the accepted records into the single `canon` document container
   * (ARCHITECTURE §4.5) using the keys `normalizeWorldCastProposals` re-reads,
   * so the rehydrated panel renders exactly what was saved.
   */
  function canonDocument(added: ReadonlySet<string>): string {
    return JSON.stringify({
      records: data.records
        .filter((record) => added.has(record.id))
        .map((record) => ({
          name: record.name,
          type: record.recordType,
          content: record.content,
          suggested_status: record.suggestedStatus,
          confidence: record.confidence,
          relationships: record.relationships,
          open_questions: record.openQuestions,
        })),
    });
  }

  async function addRecord(record: (typeof data.records)[number]) {
    if (!accept) return;
    const next = new Set(addedIds);
    next.add(record.id);
    const content = canonDocument(next);
    setSavingId(record.id);
    setFailure(null);
    try {
      const saved = await persistAccept(accept, content);
      setAddedIds(next);
      setNotice(
        `"${record.name}" added to canon — saved as ${accept.kind} v${saved.version.version_number}. Still provisional: nothing is approved and the stage status is unchanged.`
      );
      accept.onAccepted(saved.version.version_number, content, saved.artifact.id);
    } catch (err) {
      setFailure(
        `Failed to save "${record.name}" to canon: ${
          err instanceof Error ? err.message : "the artifacts API request failed"
        }. Nothing was added — try again.`
      );
    } finally {
      setSavingId(null);
    }
  }

  /**
   * Multi-turn loop parity (T-060): every record's open questions across the
   * whole proposal set feed ONE per-question form (record name prefixes each
   * question for context), submitted in a single explicit re-ask. While the
   * form is up it replaces the per-record "Open questions" lists — the form's
   * labels keep every question visible, so nothing is shown twice.
   */
  const answerFormOpen =
    ask !== null && data.records.some((record) => record.openQuestions.length > 0);

  return (
    <div className="mt-4">
      <p className="text-xs text-gray-500">
        Every proposal is provisional. “Add to canon” saves the record into a durable{" "}
        <span className="font-medium">canon</span> artifact version — still provisional, never
        approved automatically, and reloaded here on your next visit (REQ-029).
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
            {!answerFormOpen && <NoteList heading="Open questions" items={record.openQuestions} />}
            <div className="mt-3">
              {accept ? (
                <button
                  type="button"
                  onClick={() => void addRecord(record)}
                  disabled={addedIds.has(record.id) || savingId !== null}
                  aria-label={`Add proposed record ${record.name} to canon — saves as ${accept.kind}`}
                  className="rounded bg-indigo-600 px-3 py-1 text-xs font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
                >
                  {addedIds.has(record.id)
                    ? "In canon (saved)"
                    : savingId === record.id
                      ? "Saving…"
                      : "Add to canon"}
                </button>
              ) : (
                <span className="text-xs text-gray-500">Included in your accepted canon</span>
              )}
            </div>
          </li>
        ))}
      </ul>

      <NoteList heading="Proposed relationship changes (provisional)" items={data.relationshipChanges} />

      {/* Multi-turn answer loop (T-060): one per-question form for every
          record's open questions; answers accumulate across rounds. */}
      {answerFormOpen && ask !== null && (
        <QuestionAnswerForm
          heading="Answer the open questions"
          hint="Each open question has its own box — answer any you like, then send once. Your answers carry across every round, so the builder won't re-ask settled ones. Nothing runs until you press the button."
          questions={data.records.flatMap((record) =>
            record.openQuestions.map((question) => `${record.name}: ${question}`)
          )}
          ask={ask}
          purpose="Use my answers to resolve the open questions in your proposals. If a question below is already answered, don't ask it again."
        />
      )}

      <p aria-live="polite" className="contents">
        {notice && <span className="mt-2 block rounded bg-green-50 px-3 py-2 text-sm text-green-800">{notice}</span>}
      </p>
      {failure && (
        <p role="alert" className="mt-2 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
          {failure}
        </p>
      )}
    </div>
  );
}

/** story_architect — series direction, outline/chapter grid, flags. */
function StoryArchitectView({
  result,
  accept,
  ask,
}: {
  result: Record<string, unknown> | null;
  accept: AcceptContext | null;
  /** Explicit answer→re-ask enqueue for live runs; null in read-only views. */
  ask: AskWithAnswers | null;
}) {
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

      {/* Multi-turn clarification loop (T-060): open questions get per-question
          answer fields whose history accumulates across rounds; once the
          architect returns a clean plan the form hides and Accept remains. */}
      {ask !== null && data.openQuestions.length > 0 ? (
        <QuestionAnswerForm
          heading="Answer the open questions"
          hint="Each question has its own box — answer any you like, then send once. Your answers carry across every round, so the architect won't re-ask settled ones. Nothing runs until you press the button."
          questions={data.openQuestions}
          ask={ask}
          purpose="Use my answers to refine the plan. If nothing essential is still missing, return the refined plan instead of more questions."
        />
      ) : (
        <NoteList heading="Open questions" items={data.openQuestions} />
      )}

      {accept ? (
        <AcceptBar
          accept={accept}
          label="Accept plan"
          buildContent={() => JSON.stringify(result ?? {})}
        />
      ) : (
        <p className="mt-3 text-xs text-gray-500">
          This is your accepted plan, reloaded from the saved artifact version.
        </p>
      )}
    </div>
  );
}

/** publication_readiness_advisor — route checklist, gaps, warnings. */
function ReadinessView({
  result,
  accept,
}: {
  result: Record<string, unknown> | null;
  accept: AcceptContext | null;
}) {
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

      {accept ? (
        <AcceptBar
          accept={accept}
          label="Accept checklist"
          buildContent={() => JSON.stringify(result ?? {})}
        />
      ) : (
        <p className="mt-3 text-xs text-gray-500">
          This is your accepted checklist, reloaded from the saved artifact version.
        </p>
      )}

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
  accept,
  ask,
  novelId,
  targetChapter = null,
  onChapterSaved,
}: {
  agentId: string;
  runId: string;
  mode: string | null;
  result: Record<string, unknown> | null;
  /** Null while rehydrating saved work (nothing left to accept) or when the
   * served stage has no artifact kind to persist. */
  accept: AcceptContext | null;
  /** Explicit answer→re-ask enqueue (T-057). Null for the read-only accepted
   * snapshot, so the answer loop never appears on saved artifacts. */
  ask: AskWithAnswers | null;
  /** Novel the chapter insert persists into (PATCH /api/novels/{id}/chapters). */
  novelId: number;
  /** Chapter the run targeted (§3.15): Insert persists into this slot only. */
  targetChapter?: ChapterOut | null;
  /** Notify the shell that chapter rows changed server-side. */
  onChapterSaved?: () => void;
}) {
  switch (agentId) {
    case "brief_coach":
      return <BriefCoachView result={result} accept={accept} ask={ask} />;
    case "world_and_cast_builder":
      return <WorldCastView result={result} accept={accept} ask={ask} />;
    case "story_architect":
      return <StoryArchitectView result={result} accept={accept} ask={ask} />;
    case "drafting_partner":
      // Insert now persists per chapter via PATCH /chapters/{id}
      // (ARCHITECTURE §4.7.4, UI-ADR-9 — fixes the local-only insert defect).
      return (
        <DraftingResults
          runId={runId}
          result={result}
          novelId={novelId}
          chapter={targetChapter ?? null}
          onSaved={onChapterSaved}
        />
      );
    case "story_editor": {
      // Answer-loop parity (T-057): the editor's author-facing queries become
      // answerable too — one explicit re-ask carries the replies forward.
      const queries = ask !== null ? normalizeStoryEditorFindings(runId, result).queries : [];
      return (
        <div className="mt-4">
          {accept && (
            <div className="rounded border border-gray-200 bg-gray-50 p-3">
              <p className="text-xs text-gray-600">
                Accepting records this findings pass as a durable{" "}
                <span className="font-medium">{accept.kind}</span> artifact version. It changes no
                manuscript text — applied line-copy still goes through the Draft stage, and the
                stage stays unapproved until you Approve it.
              </p>
              <AcceptBar
                accept={accept}
                label="Accept findings"
                buildContent={() => JSON.stringify(result ?? {})}
              />
            </div>
          )}
          {targetChapter && (
            <p role="status" className="mt-2 rounded bg-blue-50 px-3 py-2 text-xs text-blue-900">
              This review was scoped to Chapter {targetChapter.chapter_number}
              {targetChapter.title ? `: ${targetChapter.title}` : ""} — the findings reference that
              chapter only, and no manuscript text was changed by the run (REQ-033/041).
            </p>
          )}
          <StoryEditorResults runId={runId} mode={mode} result={result} />
          {ask !== null && queries.length > 0 && (
            <QuestionAnswerForm
              heading="Answer the queries"
              hint="Each query has its own box — answer any you like, then send once. Your answers carry across every round, so the editor won't re-ask settled ones. Nothing runs until you press the button."
              questions={queries}
              ask={ask}
              purpose="Use my answers to your review queries on the next pass. If a query below is already answered, don't ask it again."
            />
          )}
        </div>
      );
    }
    case "publication_readiness_advisor":
      return <ReadinessView result={result} accept={accept} />;
    default:
      return <GenericResultView result={result} />;
  }
}

/* --------------------------------------------------------------------------
 * Surfaced context manifest (DESIGN_SPEC §3.20, UI-ADR-13, ADR-020,
 * REQ-045/NFR-015). Collapsible disclosure over the completed run's result:
 * the versions the run used, included / truncated / excluded records,
 * per-block + total token counts vs the cap, the author-visible exclusion
 * note (never a silent trim), and the injected no-re-ask/flag-conflict
 * contract. Hidden entirely when the server build predates `input_manifest`.
 * ------------------------------------------------------------------------ */

function ManifestList({ heading, items, tone }: { heading: string; items: string[]; tone?: string }) {
  if (items.length === 0) return null;
  return (
    <div className="mt-2">
      <p className="text-xs font-medium uppercase tracking-wide text-gray-500">{heading}</p>
      <ul className={`mt-1 list-disc space-y-0.5 pl-5 text-xs leading-relaxed ${tone ?? "text-gray-700"}`}>
        {items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

/** One collapsible manifest disclosure; `heading` names the run it covers. */
export function RunContextDisclosure({
  manifest,
  heading = "Context this run used",
}: {
  manifest: ContextManifestView;
  heading?: string;
}) {
  return (
    <details className="mt-3 rounded border border-gray-200 bg-gray-50 p-3">
      <summary className="cursor-pointer text-sm font-medium text-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600">
        {heading}
        {manifest.degraded && (
          <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
            trimmed
          </span>
        )}
      </summary>
      {/* NFR-015: a degraded run names what was excluded/truncated — the
          note is announced politely and never dropped silently. */}
      {manifest.exclusionNote && (
        <p
          role="status"
          aria-live="polite"
          className="mt-2 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          {manifest.exclusionNote}
        </p>
      )}
      {manifest.tokenSummary && (
        <p className="mt-2 text-xs text-gray-600">
          <span className="font-medium">Token budget:</span> {manifest.tokenSummary} (estimated)
        </p>
      )}
      {manifest.blockTokens.length > 0 && (
        <p className="mt-1 text-xs text-gray-600">
          {manifest.blockTokens.map((block) => `${block.label}: ${block.value}`).join(" · ")}
        </p>
      )}
      <ManifestList heading={`Artifact versions used (${manifest.versions.length})`} items={manifest.versions} />
      <ManifestList heading={`Included records (${manifest.included.length})`} items={manifest.included} />
      <ManifestList
        heading={`Truncated (${manifest.truncated.length})`}
        items={manifest.truncated}
        tone="text-amber-900"
      />
      <ManifestList
        heading={`Excluded (${manifest.excluded.length})`}
        items={manifest.excluded}
        tone="text-amber-900"
      />
      {manifest.contract && (
        <div className="mt-2 rounded border border-gray-200 bg-white p-2">
          <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
            No-re-ask / flag-conflict contract given to the agent
          </p>
          <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-gray-700">
            {manifest.contract}
          </p>
        </div>
      )}
    </details>
  );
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

/** Author-only `final_checks` gate: the record persists as a `final_review` artifact version. */
function AuthorRecordForm({
  stageName,
  novelId,
  stageStatus,
  onStagesChanged,
}: {
  stageName: string;
  novelId: number;
  /** Served status of `final_checks` — an edit while approved flags needs_review. */
  stageStatus: StageStatus;
  /** Re-fetch the served stages after an approved-stage edit/restore (REQ-047). */
  onStagesChanged?: () => void | Promise<void>;
}) {
  const fieldId = useId();
  const [route, setRoute] = useState<string>("");
  const [version, setVersion] = useState("");
  const [completed, setCompleted] = useState("");
  const [unresolved, setUnresolved] = useState("");
  const [attested, setAttested] = useState(false);
  const [changeSummary, setChangeSummary] = useState("");
  const [record, setRecord] = useState<FinalRecord | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedVersion, setSavedVersion] = useState<number | null>(null);
  const [persistFailure, setPersistFailure] = useState<string | null>(null);
  const [unreadableNote, setUnreadableNote] = useState<string | null>(null);
  // Version tools state (UI-ADR-12): the artifact row + last readable raw
  // content so re-records write `edited_from` and history/diff/restore can
  // address the same artifact.
  const [artifactId, setArtifactId] = useState<number | null>(null);
  const [currentContent, setCurrentContent] = useState<Record<string, unknown> | null>(null);
  const [reviewNote, setReviewNote] = useState<string | null>(null);

  const lines = (value: string) =>
    value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

  const canRecord = route !== "" && version.trim() !== "" && attested;

  /** Map a stored final_review content object onto the record view. */
  function recordFromContent(content: Record<string, unknown>): FinalRecord {
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    const list = (value: unknown) =>
      Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
    const routeValue = text(content.route);
    return {
      route:
        text(content.route_label) || (routeValue ? humanizeIdentifier(routeValue) : "Recorded route"),
      version: text(content.version) || "Unspecified manuscript version",
      completed: list(content.completed),
      unresolved: list(content.unresolved),
      recordedAt: text(content.recorded_at) || "an earlier session",
    };
  }

  // UI-ADR-5 rehydration: a reload shows the author's saved final review.
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const token = await getAccessToken();
        const found = await getAcceptedArtifact(novelId, "final_review", token);
        if (!active || !found) return;
        setSavedVersion(found.version.version_number);
        setArtifactId(found.artifact.id);
        setCurrentContent(found.content);
        if (found.content) {
          setRecord(recordFromContent(found.content));
        } else {
          setUnreadableNote(
            `A final review record exists (final_review v${found.version.version_number}), but this backend build does not return saved version content — re-record to update it.`
          );
        }
      } catch {
        // Best-effort read; saving surfaces any API problem explicitly.
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [novelId]);

  async function handleRecord() {
    const payload = {
      route,
      route_label: ROUTE_OPTIONS.find((option) => option.value === route)?.label ?? humanizeIdentifier(route),
      version: version.trim(),
      completed: lines(completed),
      unresolved: lines(unresolved),
      recorded_at: new Date().toLocaleString(),
    };
    setSaving(true);
    setPersistFailure(null);
    setNotice(null);
    try {
      // Author-authored provenance: origin "writer", no run behind it.
      const token = await getAccessToken();
      const raw = JSON.stringify(payload);
      let versionNumber: number;
      if (artifactId !== null && savedVersion !== null) {
        // Re-recording edits the SAME artifact as a NEW immutable version
        // with `edited_from` + change_summary (REQ-046/047, §4.8.3).
        const updated = await editArtifactVersion(
          artifactId,
          { content: raw, editedFrom: savedVersion, changeSummary, stageType: "final_checks" },
          token
        );
        versionNumber = updated.version_number;
      } else {
        const created = await persistAcceptedArtifact(novelId, "final_review", raw, null, token, "writer");
        versionNumber = created.version.version_number;
        setArtifactId(created.artifact.id);
      }
      setRecord(recordFromContent(payload));
      setCurrentContent(payload);
      setSavedVersion(versionNumber);
      setUnreadableNote(null);
      setChangeSummary("");
      setNotice(
        `Final review recorded as final_review v${versionNumber} — durable and provisional. Approving ${stageName} is still a separate action.`
      );
      if (stageStatus === "approved") {
        // Approved-stage edit: the server flags this stage + downstream
        // stages needs_review (never rewrites them); refresh + surface it.
        await onStagesChanged?.();
        setReviewNote(
          `This stage was approved, so re-recording ${stageName} as final_review v${versionNumber} marked it ` +
            `“Needs review”. Re-approving the stage pins the new version; nothing downstream was rewritten.`
        );
      } else {
        void onStagesChanged?.();
      }
    } catch (err) {
      setPersistFailure(
        err instanceof Error ? err.message : "Failed to save the final review record."
      );
    } finally {
      setSaving(false);
    }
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
            {savedVersion !== null && ` · saved as final_review v${savedVersion}`}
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
            aria-label="Edit final review — opens the record form seeded with the current content"
            className="mt-3 rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            ✎ Edit final review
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
          {savedVersion !== null && (
            <div>
              <label htmlFor={`${fieldId}-change-summary`} className="block text-sm font-medium text-gray-700">
                What changed?{" "}
                <span className="font-normal text-gray-500">
                  (optional — stored with final_review v{savedVersion + 1}+)
                </span>
              </label>
              <input
                id={`${fieldId}-change-summary`}
                type="text"
                value={changeSummary}
                onChange={(event) => setChangeSummary(event.target.value)}
                placeholder="e.g. Rights verified after the last pass."
                className="mt-1 w-full rounded border border-gray-300 px-3 py-1.5 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              />
            </div>
          )}
          <button
            type="button"
            onClick={() => void handleRecord()}
            disabled={!canRecord || saving}
            className="rounded bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
          >
            {saving
              ? "Saving…"
              : savedVersion !== null
                ? "Update final review record"
                : "Record final review"}
          </button>
          {!canRecord && !saving && (
            <p className="text-xs text-gray-500">
              Choose a route, name the manuscript version, and confirm approval to record.
            </p>
          )}
        </div>
      )}

      <p aria-live="polite" className="contents">
        {saving && (
          <span className="mt-2 block text-xs text-gray-500">
            Saving your final review to the artifact store…
          </span>
        )}
        {notice && <span className="mt-2 block rounded bg-green-50 px-3 py-2 text-sm text-green-800">{notice}</span>}
        {reviewNote && (
          <span
            role="status"
            className="mt-2 block rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
          >
            {reviewNote}
          </span>
        )}
      </p>
      {persistFailure && (
        <p role="alert" className="mt-2 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
          Failed to save your final review: {persistFailure}. The form still holds everything —
          press “{savedVersion !== null ? "Update final review record" : "Record final review"}” to
          retry.
        </p>
      )}
      {unreadableNote && !record && (
        <p className="mt-2 rounded bg-amber-50 px-3 py-2 text-xs text-amber-900">{unreadableNote}</p>
      )}
      <p className="mt-2 text-xs text-gray-500">
        The record is saved to your novel as a durable <span className="font-medium">final_review</span>{" "}
        artifact version (provisional until you approve this stage) and reappears after a reload.
        Recording again saves a newer version — a later change to approved upstream material should
        be reflected by re-recording this review.
      </p>

      {/* Version history + diff + restore for the final_review output, on the
          same pencil/version contract as the agent stages (UI-ADR-12). */}
      {artifactId !== null && savedVersion !== null && (
        <OutputVersions
          key={artifactId}
          kind="final_review"
          stageType="final_checks"
          stageStatus={stageStatus}
          snapshot={{ artifactId, versionNumber: savedVersion, content: currentContent }}
          onSaved={(versionNumber, content) => {
            setSavedVersion(versionNumber);
            setCurrentContent(content);
            if (content) setRecord(recordFromContent(content));
            setNotice(`final_review v${versionNumber} is now the current accepted record.`);
          }}
          onStagesChanged={onStagesChanged}
        />
      )}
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
  /**
   * Ordered chapter slots (DESIGN_SPEC §3.15): at draft/review stages the
   * work panel is chapter-scoped and these feed the target selector.
   */
  chapters?: ChapterOut[];
  /** Chapter the author last selected in the left nav (default run target). */
  focusedChapterId?: number | null;
  /** Ask the shell to re-fetch chapter/record rows (Insert persistence etc.). */
  onChaptersChanged?: () => void | Promise<void>;
}

export default function StageAgentPanel({
  novelId,
  stage,
  stages,
  onStagesChanged,
  chapters = [],
  focusedChapterId = null,
  onChaptersChanged,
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

  // Approve gating from the served readiness fields (UI-ADR-8 / REQ-038):
  // enabled only when `approve_ready` is true; disabled with the named
  // missing-artifact blocker otherwise. The backend 409 is the real gate.
  const gate = approveGateFor(stage);

  // Chapter-scoped workbench (DESIGN_SPEC §3.15, UI-ADR-9): draft and the two
  // story_editor review stages target one chapter slot at a time.
  const chapterScoped = isChapterScopedStage(stage.stage_type);
  const [targetChapterId, setTargetChapterId] = useState<number | null>(null);
  const orderedChaptersMemo = useMemo(
    () => [...chapters].sort((a, b) => a.chapter_number - b.chapter_number),
    [chapters]
  );
  const targetChapter = useMemo(
    () => orderedChaptersMemo.find((chapter) => chapter.id === targetChapterId) ?? null,
    [orderedChaptersMemo, targetChapterId]
  );
  // Default target: the chapter focused in the left nav, else the first
  // undrafted slot (§3.15). An explicit pick survives chapter refreshes.
  useEffect(() => {
    if (!chapterScoped || orderedChaptersMemo.length === 0) {
      if (targetChapterId !== null) setTargetChapterId(null);
      return;
    }
    const exists = orderedChaptersMemo.some((chapter) => chapter.id === targetChapterId);
    if (!exists) {
      setTargetChapterId(pickInitialChapter(orderedChaptersMemo, focusedChapterId)?.id ?? null);
    }
  }, [chapterScoped, orderedChaptersMemo, focusedChapterId, targetChapterId]);

  // Accept→persist contract for this stage (DESIGN_SPEC §3.11). The draft
  // stage's "manuscript" kind is persisted through chapter inserts
  // (DraftingResults), not artifact versions, so it opts out of this flow.
  const acceptKind = useMemo(() => acceptArtifactKindFor(stage), [stage]);
  const artifactKind = acceptKind && acceptKind !== "manuscript" ? acceptKind : null;

  const [mode, setMode] = useState<string | null>(stage.default_mode ?? modes[0] ?? null);
  const [instruction, setInstruction] = useState("");
  const [selectedText, setSelectedText] = useState("");
  const [runId, setRunId] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<AgentRunStatus | null>(null);
  const [runMode, setRunMode] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<Record<string, unknown> | null>(null);
  const [runFailure, setRunFailure] = useState<string | null>(null);
  // Surfaced context manifest for the current run (UI-ADR-13 / REQ-045):
  // captured from `GET /api/agent-runs/{id}` when the server sends the
  // additive `input_manifest`; null renders no disclosure (older builds).
  const [runManifest, setRunManifest] = useState<ContextManifestView | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [stillWorking, setStillWorking] = useState(false);
  // Multi-turn clarification history (T-060): every Q/A pair the author has
  // sent in this stage's answer loop, across all rounds. The panel is mounted
  // per stage (`key={stage.stage_type}` in NovelStudioShell), so switching
  // stages naturally resets the loop.
  const [answerHistory, setAnswerHistory] = useState<readonly AnsweredQuestionPair[]>([]);
  const startedAtRef = useRef<number | null>(null);
  // Propose-first flow (DESIGN_SPEC §3.13): the GET prefill state machine —
  // idle → prefilling → prefilled | prefill-error. It NEVER submits a run.
  const [prefillState, setPrefillState] = useState<"idle" | "prefilling" | "prefilled">("idle");
  const [prefillError, setPrefillError] = useState<string | null>(null);
  // Rehydrated accepted artifact for this stage's kind (UI-ADR-5): updated on
  // mount and after each successful Accept. The artifact id is kept so the
  // pencil/history/restore controls (UI-ADR-12) can address the version rows.
  const [acceptedSnapshot, setAcceptedSnapshot] = useState<{
    kind: string;
    versionNumber: number;
    content: Record<string, unknown> | null;
    artifactId: number;
  } | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  // Workbench tab state (DESIGN_SPEC §3.17: Tabs split the generation
  // controls from the accepted-artifact view for pre-approve visibility).
  const [workbenchTab, setWorkbenchTab] = useState("generate");

  // Rehydrate the author's accepted work on mount so a reload shows the saved
  // brief/canon/plan/review/checklist instead of an empty panel (§3.11).
  useEffect(() => {
    if (isLocked || !artifactKind || typeof agentId !== "string") return;
    let active = true;
    (async () => {
      try {
        const token = await getAccessToken();
        const found = await getAcceptedArtifact(novelId, artifactKind, token);
        if (active && found) {
          setAcceptedSnapshot({
            kind: artifactKind,
            versionNumber: found.version.version_number,
            content: found.content,
            artifactId: found.artifact.id,
          });
        }
      } catch {
        // Best-effort read: a failed rehydration must not block asking the agent.
      }
    })();
    return () => {
      active = false;
    };
  }, [novelId, artifactKind, agentId, isLocked]);

  const acceptContext: AcceptContext | null =
    artifactKind && typeof agentId === "string"
      ? {
          novelId,
          kind: artifactKind,
          runId,
          stageType: stage.stage_type,
          onAccepted: (versionNumber, content, artifactId) => {
            let parsed: Record<string, unknown> | null = null;
            try {
              const value = JSON.parse(content);
              if (value && typeof value === "object" && !Array.isArray(value)) {
                parsed = value as Record<string, unknown>;
              }
            } catch {
              parsed = null;
            }
            setAcceptedSnapshot({
              kind: artifactKind,
              versionNumber,
              content: parsed,
              artifactId,
            });
            // Accepting may complete the stage's expected artifact — refresh
            // the served approve_ready/approve_blocker (ARCHITECTURE §4.7.3).
            void onStagesChanged?.();
          },
        }
      : null;

  const busy = submitting || runStatus === "queued" || runStatus === "running";
  const displayName = typeof agentId === "string" ? agentDisplayName(agentId) : null;

  // Explicit answer→re-ask enqueue handed to the result views (T-057 fix 1,
  // multi-turn per T-060). `submit` stores the accumulated Q/A history (used
  // to pre-fill the next round), mirrors the composed instruction into the
  // editable field, and routes through the single `handleAsk` POST path — no
  // second call site, no auto-run.
  const askWithAnswers: AskWithAnswers | null =
    typeof agentId === "string"
      ? {
          submit: (next: string, accumulated: readonly AnsweredQuestionPair[]) => {
            setAnswerHistory(accumulated);
            setInstruction(next);
            if (prefillState === "prefilled") setPrefillState("idle");
            return handleAsk(next);
          },
          history: answerHistory,
          busy,
          agentName: displayName ?? "the agent",
        }
      : null;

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
          setRunManifest(normalizeContextManifest(polled.input_manifest));
          setRunFailure(null);
          setNotice("The run finished. Results are below — nothing changes until you act on them.");
        } else if (polled.status === "failed") {
          stopPolling();
          setRunMode(polled.mode ?? requestedMode);
          setRunResult(null);
          setRunManifest(null);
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

  async function handleAsk(overrideInstruction?: string) {
    if (typeof agentId !== "string") return;
    // The editable field's current text is submitted; the answer-loop follow-up
    // ("Ask with my answers", T-057) passes its composed instruction as an
    // explicit override. Either way this is the ONE run-POST path, and it only
    // runs from a direct button press (REQ-031).
    const requestInstruction = (overrideInstruction ?? instruction).trim();
    if (requestInstruction === "") return;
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
          instruction: requestInstruction,
          mode: mode ?? null,
          selected_text: selectedText.trim() ? selectedText : null,
          // Per-chapter targeting (REQ-040/041): draft/review runs carry the
          // selected slot so generation/review is scoped to that chapter only.
          chapter_id: chapterScoped && targetChapter ? targetChapter.id : null,
        },
        token
      );
      setRunId(created.run_id);
      setRunMode(mode);
      setRunResult(null);
      setRunFailure(null);
      setRunManifest(null);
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

  /**
   * Propose (DESIGN_SPEC §3.13, UI-ADR-7, REQ-039): one click fetches the
   * server-built instruction via `GET /propose-instruction` (a pure read that
   * enqueues nothing) and fills the editable field. The author reviews/edits
   * it and only an explicit Ask/Run press POSTs a single run — never on
   * render, navigation or approval (REQ-031). On error the empty field is
   * restored to the Start/Ask semantics.
   */
  async function handlePropose() {
    if (typeof agentId !== "string") return;
    setPrefillError(null);
    setActionError(null);
    setPrefillState("prefilling");
    try {
      const token = await getAccessToken();
      const proposal = await getProposeInstruction(
        novelId,
        {
          stage_type: stage.stage_type,
          mode: mode ?? null,
          chapter_id: chapterScoped && targetChapter ? targetChapter.id : null,
        },
        token
      );
      setInstruction(proposal.instruction ?? "");
      setPrefillState("prefilled");
    } catch (err) {
      setPrefillState("idle");
      setPrefillError(
        err instanceof Error
          ? `${err.message} You can still type your own instruction and ask.`
          : "Could not prepare a proposal instruction. You can still type your own and ask."
      );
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
      // The server-side gate answers 409 with the named missing-artifact
      // message (ApiError carries `detail`); show it verbatim (REQ-038) and
      // re-read stages in case the decision changed in another tab.
      setActionError(err instanceof Error ? err.message : `Failed to approve ${name}.`);
      await onStagesChanged?.();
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
        <Badge
          variant="outline"
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${visual.badge}`}
        >
          {visual.label}
        </Badge>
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

      {/* 3a. Author-only stage (`agent_id` served as null): record form,
          persisted as a `final_review` artifact version (REQ-020/REQ-033). */}
      {!isLocked && agentId === null && (
        <AuthorRecordForm
          stageName={name}
          novelId={novelId}
          stageStatus={stage.status}
          onStagesChanged={onStagesChanged}
        />
      )}

      {/* 3b. Mapped agent controls for every other unlocked stage. */}
      {!isLocked && typeof agentId === "string" && (
        <div className="mt-3 space-y-3">
          <p className="text-sm text-gray-500">
            Ask {displayName} for a candidate or findings — or press{" "}
            <span className="font-medium">Propose</span> to auto-draft the instruction from your
            novel and approved work (editable; nothing runs until you press{" "}
            <span className="font-medium">Ask</span>). Nothing changes in your story until you
            accept it yourself — accepting saves it to your novel as a durable, provisional
            artifact version (it reloads with your accepted work), and it never approves the
            stage.
          </p>

          {/* Chapter target selector (§3.15, UI-ADR-9): draft/review runs and
              the persisted Insert target one chapter slot. */}
          {chapterScoped && orderedChaptersMemo.length > 0 && (
            <div>
              <label htmlFor={`${fieldId}-chapter-target`} className="block text-sm font-medium text-gray-700">
                Working on chapter
              </label>
              <select
                id={`${fieldId}-chapter-target`}
                value={targetChapterId ?? ""}
                onChange={(event) => setTargetChapterId(Number(event.target.value))}
                disabled={busy}
                className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-1.5 text-sm disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                {orderedChaptersMemo.map((chapter) => (
                  <option key={chapter.id} value={chapter.id}>
                    {`Chapter ${chapter.chapter_number}${chapter.title ? `: ${chapter.title}` : ""}`}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-gray-500" aria-live="polite">
                {stage.stage_type === "draft"
                  ? "Runs draft into this chapter only; inserting a candidate saves it here on the server — other chapters stay untouched."
                  : "Findings reference this chapter only; a review run never changes manuscript text."}
              </p>
            </div>
          )}
          {chapterScoped && orderedChaptersMemo.length === 0 && (
            <p className="rounded bg-gray-50 px-3 py-2 text-sm text-gray-600" role="status">
              No chapter slots yet — approve Story Design or add a chapter first, then pick the
              chapter to work on.
            </p>
          )}

          {/* Workbench Tabs (§3.17): generation controls vs the accepted artifact. */}
          <Tabs value={workbenchTab} onValueChange={setWorkbenchTab}>
            <TabsList aria-label={`${name} workbench`}>
              <TabsTrigger value="generate">Propose / Ask</TabsTrigger>
              {artifactKind !== null && (
                <TabsTrigger value="accepted">
                  Accepted {artifactKind}
                  {acceptedSnapshot?.kind === artifactKind ? ` v${acceptedSnapshot.versionNumber}` : ""}
                </TabsTrigger>
              )}
            </TabsList>
            <TabsContent value="generate" className="space-y-3">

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
              spellCheck
              aria-describedby={`${fieldId}-instruction-status`}
              placeholder={
                prefillState === "prefilling"
                  ? "Preparing proposal instruction…"
                  : mode
                    ? modePresentation(mode).placeholder
                    : `Describe what ${displayName} should focus on…`
              }
              value={instruction}
              onChange={(event) => {
                setInstruction(event.target.value);
                if (prefillState === "prefilled") setPrefillState("idle");
              }}
              disabled={busy || prefillState === "prefilling"}
              className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-sm leading-relaxed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            />
            {/* Prefill states (DESIGN_SPEC §3.13): prefilling / prefilled /
                prefill-error — the field stays author-editable either way. */}
            <p id={`${fieldId}-instruction-status`} aria-live="polite" className="contents">
              {prefillState === "prefilling" && (
                <span className="mt-1 flex items-center gap-2 text-xs text-gray-500">
                  <span
                    aria-hidden="true"
                    className="inline-block h-3 w-3 animate-spin motion-reduce:animate-none rounded-full border-2 border-gray-400 border-t-transparent"
                  />
                  Preparing proposal instruction…
                </span>
              )}
              {prefillState === "prefilled" && (
                <span className="mt-1 block text-xs text-gray-600">
                  Auto-generated from your novel and approved work — edit it if you like.
                </span>
              )}
              {prefillError && (
                <span role="alert" className="mt-1 block text-xs text-red-700">
                  {prefillError}
                </span>
              )}
            </p>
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
            {/* Propose beside Start/Ask (§3.13, UI-ADR-7): GETs the
                server-built instruction into the editable field only — both
                controls submit exactly one run, and only on press. */}
            <button
              type="button"
              onClick={() => void handlePropose()}
              disabled={busy || prefillState === "prefilling"}
              aria-label={`Propose an instruction for ${displayName}`}
              className="rounded bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
            >
              {prefillState === "prefilling" ? "Preparing…" : "Propose"}
            </button>
            <button
              ref={startButtonRef}
              type="button"
              onClick={() => void handleAsk()}
              disabled={busy || !instruction.trim() || prefillState === "prefilling"}
              aria-label={
                mode ? `Ask ${displayName} — ${modePresentation(mode).label}` : `Ask ${displayName}`
              }
              className="rounded border border-indigo-600 bg-white px-4 py-1.5 text-sm font-medium text-indigo-700 hover:bg-indigo-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
            >
              {busy ? "Working…" : `Ask ${displayName}`}
            </button>
            {!instruction.trim() && !busy && prefillState !== "prefilling" && (
              <span className="text-xs text-gray-500">
                Propose an instruction or write one to enable the request.
              </span>
            )}
          </div>

          {busy && (
            <p className="rounded bg-gray-50 px-3 py-2 text-sm text-gray-600">
              {stillWorking
                ? `Still reading your story — ${displayName} is working on a full pass, which can take a minute or two. This panel updates on its own.`
                : `${displayName} is working on your story. A full pass can take a minute or two — this panel updates on its own.`}
            </p>
          )}

          {/* 4. Result region: the run's candidate (with Accept persisting to
              the artifacts API), or — when there is no live run — the stage's
              accepted artifact rehydrated from the server (UI-ADR-4/5). The
              collapsible Context disclosure under a completed run surfaces the
              run's input manifest + exclusion note (UI-ADR-13, REQ-045). */}
          {!busy && runStatus === "succeeded" && runId !== null && (
            <>
              <ResultRegion
                agentId={agentId}
                runId={runId}
                mode={runMode}
                result={runResult}
                accept={acceptContext}
                ask={askWithAnswers}
                novelId={novelId}
                targetChapter={chapterScoped ? targetChapter : null}
                onChapterSaved={() => void onChaptersChanged?.()}
              />
              {runManifest !== null && <RunContextDisclosure manifest={runManifest} />}
            </>
          )}
          {!busy &&
            runStatus !== "succeeded" &&
            artifactKind !== null &&
            acceptedSnapshot !== null &&
            acceptedSnapshot.kind === artifactKind && (
              <div className="mt-4 rounded border border-green-200 bg-green-50/60 p-3">
                <p aria-live="polite" className="text-sm text-green-900">
                  Accepted — saved as {acceptedSnapshot.kind} v{acceptedSnapshot.versionNumber}.
                  Showing your accepted work from the server (see the “Accepted {artifactKind}”
                  tab). A new request produces a fresh candidate, and Approve remains a separate
                  action.
                </p>
                <button
                  type="button"
                  onClick={() => setWorkbenchTab("accepted")}
                  className="mt-2 rounded border border-green-600 bg-white px-3 py-1 text-xs font-medium text-green-800 hover:bg-green-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green-600"
                >
                  Review the accepted {artifactKind}
                </button>
                {acceptedSnapshot.content === null && (
                  <p className="mt-1 text-xs text-green-900/80">
                    The accepted version is durable on the server, but this backend build does not
                    return version content yet, so it cannot be re-displayed here.
                  </p>
                )}
              </div>
            )}
          {!busy &&
            runStatus === null &&
            !actionError &&
            !(artifactKind !== null && acceptedSnapshot?.kind === artifactKind) && (
              <p className="text-sm text-gray-500">
                No run yet. Press Propose to start from an auto-written instruction, or ask{" "}
                {displayName} in your own words.
              </p>
            )}
            </TabsContent>

            {/* Accepted-artifact tab — pre-approve visibility (REQ-038): the
                rehydrated accepted artifact (UI-ADR-5) is rendered here, so
                the author always sees it before Approve enables. */}
            {artifactKind !== null &&
              acceptedSnapshot !== null &&
              acceptedSnapshot.kind === artifactKind && (
                <TabsContent value="accepted" className="space-y-3">
                  <div className="rounded border border-green-200 bg-green-50/60 p-3">
                    <p aria-live="polite" className="text-sm text-green-900">
                      Your accepted {artifactKind} v{acceptedSnapshot.versionNumber} —
                      rehydrated from the artifacts API. Review it before Approve; Approving the
                      stage stays a separate action.
                    </p>
                    {acceptedSnapshot.content ? (
                      <ResultRegion
                        agentId={agentId}
                        runId="accepted"
                        mode={null}
                        result={acceptedSnapshot.content}
                        accept={null}
                        ask={null}
                        novelId={novelId}
                        targetChapter={null}
                      />
                    ) : (
                      <p className="mt-1 text-xs text-green-900/80">
                        The accepted version is durable on the server, but this backend build does
                        not return version content yet, so it cannot be re-displayed here.
                      </p>
                    )}
                  </div>
                  {/* Pencil/edit + version history + diff + restore on every
                      accepted output (UI-ADR-12, REQ-046–REQ-048): saves append
                      new `writer` versions — stored rows are never rewritten —
                      and an approved-stage edit refreshes the stages and shows
                      the needs_review note. */}
                  <OutputVersions
                    key={acceptedSnapshot.artifactId}
                    kind={artifactKind}
                    stageType={stage.stage_type}
                    stageStatus={stage.status}
                    snapshot={{
                      artifactId: acceptedSnapshot.artifactId,
                      versionNumber: acceptedSnapshot.versionNumber,
                      content: acceptedSnapshot.content,
                    }}
                    onSaved={(versionNumber, content) => {
                      setAcceptedSnapshot({
                        kind: artifactKind,
                        versionNumber,
                        content,
                        artifactId: acceptedSnapshot.artifactId,
                      });
                    }}
                    onStagesChanged={onStagesChanged}
                  />
                </TabsContent>
              )}
          </Tabs>
        </div>
      )}

      {/* 3c. Approve — distinct secondary control, only when the stage awaits
          a decision (REQ-032). Never rendered for locked stages. Enabled only
          from the served `approve_ready` (UI-ADR-8 / REQ-038); when blocked,
          the button is disabled + described by the named missing-artifact
          message, and the server-side 409 stays the actual gate. */}
      {!isLocked && canApprove && (
        <div className="mt-4 space-y-2 border-t border-gray-100 pt-3">
          {!gate.enabled && gate.blocker && (
            <p
              id={`${fieldId}-approve-blocker`}
              role="status"
              aria-live="polite"
              className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
            >
              {gate.blocker}
            </p>
          )}
          {gate.enabled &&
            artifactKind !== null &&
            acceptedSnapshot !== null &&
            acceptedSnapshot.kind === artifactKind &&
            acceptedSnapshot.content !== null && (
              <button
                type="button"
                onClick={() => setWorkbenchTab("accepted")}
                className="rounded text-xs font-medium text-green-800 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-green-600"
              >
                Review the accepted {artifactKind} before approving
              </button>
            )}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void handleApprove()}
              disabled={approving || !gate.enabled}
              aria-disabled={approving || !gate.enabled}
              aria-describedby={!gate.enabled ? `${fieldId}-approve-blocker` : undefined}
              aria-label={`Approve ${name}`}
              className="rounded border-2 border-emerald-600 bg-white px-4 py-1.5 text-sm font-semibold text-emerald-700 hover:bg-emerald-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600 disabled:opacity-50"
            >
              {approving ? "Approving…" : `Approve ${name}`}
            </button>
            <span className="text-xs text-gray-500">
              {gate.enabled
                ? "Approves this stage and unlocks the next one. Accepting a candidate is separate and never approves automatically."
                : "Approve unlocks once this stage's expected artifact exists."}
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
