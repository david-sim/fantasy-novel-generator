"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabaseClient";
import {
  createAgentRun,
  getAgentRun,
  normalizeStoryEditorFindings,
  type AgentRunStatus,
  type StoryEditorFindings,
  type StoryEditorIssue,
  type StoryEditorSuggestion,
} from "@/lib/api";

const POLL_INTERVAL_MS = 2500;
const AGENT_ID = "story_editor";

/** Story Editor modes offered by the backend (prompts.json mode_prompts). */
const MODES = [
  {
    value: "continuity",
    label: "Continuity — timeline, facts and world rules",
    short: "Continuity",
    placeholder:
      "e.g. Check whether the siege timeline and Mara's injury still agree with chapters 1-4…",
  },
  {
    value: "developmental",
    label: "Developmental — plot, pacing and character arcs",
    short: "Developmental",
    placeholder:
      "e.g. Is the mid-book slump real? Where does Kal's arc lose momentum, and why…",
  },
  {
    value: "line_copy",
    label: "Line & copy edit — sentence-level suggestions",
    short: "Line & copy",
    placeholder: "e.g. Tighten repeated phrasing and flag POV slips in this passage…",
  },
] as const;

type ReviewMode = (typeof MODES)[number]["value"];

const STATUS_LABELS: Record<AgentRunStatus, string> = {
  queued: "Queued",
  running: "Reviewing…",
  succeeded: "Complete",
  failed: "Failed",
};

function modeShort(mode: ReviewMode | null): string {
  return MODES.find((item) => item.value === mode)?.short ?? "Review";
}

async function getAccessToken(): Promise<string> {
  const supabase = createClient();
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("Not signed in.");
  return session.access_token;
}

/** Neutral pill for severity / priority / category — always paired with text. */
function LevelPill({ label }: { label: string }) {
  return (
    <span className="rounded-full bg-gray-200 px-2 py-0.5 font-medium text-gray-800">{label}</span>
  );
}

function IssueCard({
  item,
  onDismiss,
}: {
  item: StoryEditorIssue;
  onDismiss: (item: StoryEditorIssue) => void;
}) {
  return (
    <li className="rounded border border-gray-200 bg-gray-50 p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
        <span className="font-semibold text-gray-900">{item.title}</span>
        {item.levelLabel && <LevelPill label={item.levelLabel} />}
      </div>
      {item.body && (
        <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-gray-800">{item.body}</p>
      )}
      {item.evidence && (
        <p className="mt-2 text-xs leading-relaxed text-gray-600">
          <span className="font-medium text-gray-700">Evidence:</span> {item.evidence}
        </p>
      )}
      {item.artifacts && (
        <p className="mt-1 text-xs leading-relaxed text-gray-600">
          <span className="font-medium text-gray-700">Affected:</span> {item.artifacts}
        </p>
      )}
      {item.fix && (
        <p className="mt-2 rounded border-l-2 border-indigo-300 bg-white px-2 py-1 text-xs leading-relaxed text-gray-700">
          <span className="font-medium text-gray-800">Suggested fix:</span> {item.fix}
        </p>
      )}
      <div className="mt-3">
        <button
          type="button"
          onClick={() => onDismiss(item)}
          aria-label={`Dismiss finding: ${item.title}`}
          className="rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          Dismiss
        </button>
      </div>
    </li>
  );
}

function SuggestionRow({
  item,
  groupHeading,
  onDismiss,
}: {
  item: StoryEditorSuggestion;
  groupHeading: string;
  onDismiss: (item: StoryEditorSuggestion) => void;
}) {
  const dismissLabel = item.location
    ? `Dismiss ${groupHeading} suggestion at ${item.location}`
    : `Dismiss ${groupHeading} suggestion: ${item.after ?? item.before ?? item.detail ?? "untitled"}`;
  return (
    <li className="p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600">
        <span className="font-medium text-gray-800">
          {item.location ? `Location: ${item.location}` : "Suggestion"}
        </span>
        {item.category && <LevelPill label={`Category: ${item.category}`} />}
      </div>
      {(item.before || item.after) && (
        <div className="mt-2 space-y-1 text-sm">
          {item.before && (
            <p className="whitespace-pre-wrap font-serif leading-relaxed text-gray-700">
              <span className="font-sans text-xs font-medium uppercase tracking-wide text-gray-500">
                {item.beforeLabel}
              </span>
              <br />
              {item.before}
            </p>
          )}
          {item.before && item.after && (
            <p aria-hidden="true" className="text-xs text-gray-500">
              ↓
            </p>
          )}
          {item.after && (
            <p className="whitespace-pre-wrap font-serif leading-relaxed text-gray-900">
              <span className="font-sans text-xs font-medium uppercase tracking-wide text-gray-500">
                {item.afterLabel}
              </span>
              <br />
              {item.after}
            </p>
          )}
        </div>
      )}
      {item.detail && (
        <p className="mt-2 text-xs leading-relaxed text-gray-600">
          <span className="font-medium text-gray-700">Why:</span> {item.detail}
        </p>
      )}
      <div className="mt-3">
        <button
          type="button"
          onClick={() => onDismiss(item)}
          aria-label={dismissLabel}
          className="rounded border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
        >
          Dismiss
        </button>
      </div>
    </li>
  );
}

/**
 * Review & Editorial workbench: runs the Story Editor agent in one of three
 * modes via `POST /api/novels/{id}/agent-runs` + polling, then renders the
 * findings as reviewable issue cards and text-level suggestion rows.
 *
 * Writer-controlled: the panel only reports. There is no apply action — no
 * finding, suggestion or style-sheet change reaches the manuscript, chapters or
 * artifacts. Findings can be dismissed (and restored) purely for triage, and
 * the dismissal state lives only in this component.
 */
export default function ReviewPanel({ novelId }: { novelId: number }) {
  const [mode, setMode] = useState<ReviewMode>("continuity");
  const [instruction, setInstruction] = useState("");
  const [selectedText, setSelectedText] = useState("");
  const [runStatus, setRunStatus] = useState<AgentRunStatus | null>(null);
  const [run, setRun] = useState<{ id: string; mode: ReviewMode | null } | null>(null);
  const [findings, setFindings] = useState<StoryEditorFindings | null>(null);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  function stopPolling() {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }

  const busy = submitting || runStatus === "queued" || runStatus === "running";

  function dismissItem(id: string, label: string) {
    setDismissed((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    setNotice(`Dismissed "${label}" from your list. Nothing was changed in your manuscript.`);
  }

  function restoreAll() {
    setDismissed(new Set());
    setNotice("Restored all dismissed findings for this review.");
  }

  async function pollOnce(runId: string, requestedMode: ReviewMode) {
    try {
      const token = await getAccessToken();
      const polled = await getAgentRun(runId, token);
      setRunStatus(polled.status);
      if (polled.status === "succeeded") {
        stopPolling();
        const normalized = normalizeStoryEditorFindings(runId, polled.result);
        setRun({ id: runId, mode: (polled.mode as ReviewMode) ?? requestedMode });
        setFindings(normalized);
        setDismissed(new Set());
        setNotice(
          normalized.total > 0
            ? `Review complete: ${normalized.total} finding${
                normalized.total === 1 ? "" : "s"
              } to triage. Nothing has been applied to your manuscript.`
            : "Review complete, but the editor reported no findings. Try another mode or a narrower instruction."
        );
      } else if (polled.status === "failed") {
        stopPolling();
        setFindings(null);
        setRun({ id: runId, mode: (polled.mode as ReviewMode) ?? requestedMode });
        setError(polled.error_message ?? "The review run failed.");
      }
    } catch (err) {
      stopPolling();
      setRunStatus(null);
      setError(err instanceof Error ? err.message : "Failed to fetch agent run status.");
    }
  }

  async function handleRunReview() {
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const token = await getAccessToken();
      const created = await createAgentRun(
        novelId,
        {
          agent_id: AGENT_ID,
          instruction: instruction.trim(),
          mode,
          selected_text: selectedText.trim() ? selectedText : null,
        },
        token
      );
      setFindings(null);
      setRun({ id: created.run_id, mode });
      setDismissed(new Set());
      setRunStatus(created.status === "running" ? "running" : "queued");
      pollRef.current = setInterval(() => {
        void pollOnce(created.run_id, mode);
      }, POLL_INTERVAL_MS);
    } catch (err) {
      setRunStatus(null);
      setError(err instanceof Error ? err.message : "Failed to start review run.");
    } finally {
      setSubmitting(false);
    }
  }

  const dismissIssue = (item: StoryEditorIssue) => dismissItem(item.id, item.title);
  const dismissSuggestion = (item: StoryEditorSuggestion) =>
    dismissItem(item.id, item.location ?? item.after ?? item.detail ?? "suggestion");

  const visibleIssueGroups = (findings?.issueGroups ?? [])
    .map((group) => ({ ...group, items: group.items.filter((item) => !dismissed.has(item.id)) }))
    .filter((group) => group.items.length > 0);
  const visibleSuggestionGroups = (findings?.suggestionGroups ?? [])
    .map((group) => ({ ...group, items: group.items.filter((item) => !dismissed.has(item.id)) }))
    .filter((group) => group.items.length > 0);
  const visibleCount =
    visibleIssueGroups.reduce((sum, group) => sum + group.items.length, 0) +
    visibleSuggestionGroups.reduce((sum, group) => sum + group.items.length, 0);
  const dismissedCount = findings ? findings.total - visibleCount : 0;

  const noteSections = findings
    ? [
        { heading: "Queries for you", items: findings.queries },
        { heading: "Strengths", items: findings.strengths },
        { heading: "Could not verify", items: findings.unverifiable },
      ].filter((section) => section.items.length > 0)
    : [];
  const notesCount = noteSections.reduce((sum, section) => sum + section.items.length, 0);

  const hasFindings = findings !== null && findings.total > 0;
  const runLabel = run ? modeShort(run.mode) : "Review";

  return (
    <section className="rounded border border-gray-200 p-4" aria-labelledby="review-heading">
      <h2 id="review-heading" className="text-lg font-semibold">
        Review &amp; Editorial
      </h2>
      <p className="mt-1 text-sm text-gray-500">
        Ask the Story Editor for a continuity, developmental, or line &amp; copy pass. The editor
        only reports: nothing is applied to your chapters, artifacts or manuscript — you dismiss
        each finding once you have acted on it.
      </p>

      {/* Live announcements: run status changes, notices and errors. */}
      <div aria-live="polite" className="contents">
        {runStatus && (
          <p className="mt-2 text-sm text-gray-600">
            Run status: <span className="font-medium">{STATUS_LABELS[runStatus]}</span>
            {busy && <span aria-hidden="true"> ⏳</span>}
          </p>
        )}
        {notice && (
          <p className="mt-2 rounded bg-green-50 px-3 py-2 text-sm text-green-800">{notice}</p>
        )}
        {error && (
          <p role="alert" className="mt-2 rounded bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
      </div>

      <div className="mt-3 space-y-3">
        <div>
          <label htmlFor="review-mode" className="block text-sm font-medium text-gray-700">
            Review mode
          </label>
          <select
            id="review-mode"
            value={mode}
            onChange={(event) => setMode(event.target.value as ReviewMode)}
            disabled={busy}
            className="mt-1 w-full rounded border border-gray-300 bg-white px-3 py-1.5 text-sm disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            {MODES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="review-instruction" className="block text-sm font-medium text-gray-700">
            What should the Story Editor check?
          </label>
          <textarea
            id="review-instruction"
            rows={3}
            placeholder={MODES.find((item) => item.value === mode)?.placeholder}
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            disabled={busy}
            className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-sm leading-relaxed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          />
        </div>

        <div>
          <label htmlFor="review-selection" className="block text-sm font-medium text-gray-700">
            Selected text{" "}
            <span className="font-normal text-gray-500">
              (optional — focus the review on this passage)
            </span>
          </label>
          <textarea
            id="review-selection"
            rows={4}
            placeholder="Paste the passage to review. Leave empty to review the whole novel."
            value={selectedText}
            onChange={(event) => setSelectedText(event.target.value)}
            disabled={busy}
            className="mt-1 w-full rounded border border-gray-300 px-3 py-2 text-sm leading-relaxed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          />
        </div>

        <button
          type="button"
          onClick={() => void handleRunReview()}
          disabled={busy || !instruction.trim()}
          className="rounded bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-50"
        >
          {busy ? "Reviewing…" : "Run review"}
        </button>
        {!instruction.trim() && !busy && (
          <p className="text-xs text-gray-500">Write an instruction to enable the review run.</p>
        )}
      </div>

      {busy && (
        <p className="mt-4 rounded bg-gray-50 px-3 py-2 text-sm text-gray-600">
          The Story Editor is reading your story. A full-novel pass can take a minute or two — this
          panel updates on its own.
        </p>
      )}

      {!busy && !findings && !error && !run && (
        <p className="mt-4 text-sm text-gray-500">
          No review yet. Pick a mode, describe what to check, and run the editor to see findings
          here.
        </p>
      )}

      {!busy && findings && !hasFindings && (
        <p className="mt-4 text-sm text-gray-500">
          {runLabel} review returned no findings
          {notesCount > 0 ? " — see the notes below." : "."}
        </p>
      )}

      {hasFindings && findings && (
        <div className="mt-5 border-t border-gray-100 pt-4">
          <div className="flex flex-wrap items-center gap-2 text-sm text-gray-600">
            <h3 className="font-semibold text-gray-800">{runLabel} review</h3>
            <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs">
              Showing {visibleCount} of {findings.total}
            </span>
            {dismissedCount > 0 && (
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs">
                {dismissedCount} dismissed
              </span>
            )}
            {dismissedCount > 0 && (
              <button
                type="button"
                onClick={restoreAll}
                className="rounded text-xs font-medium text-gray-500 underline-offset-2 hover:text-gray-800 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                Restore dismissed
              </button>
            )}
          </div>

          <p className="mt-1 text-xs text-gray-500">
            Findings are read-only. Apply any change yourself in the Drafting panel or your chapter
            text.
          </p>

          {visibleCount === 0 && (
            <p className="mt-2 text-sm text-gray-500">
              All {findings.total} findings are dismissed for this run. Nothing was applied to your
              manuscript.
            </p>
          )}

          {visibleIssueGroups.map((group) => (
            <div key={group.heading} className="mt-4">
              <h4 className="text-sm font-semibold text-gray-800">
                {group.heading} ({group.items.length})
              </h4>
              <ul className="mt-2 space-y-3">
                {group.items.map((item) => (
                  <IssueCard key={item.id} item={item} onDismiss={dismissIssue} />
                ))}
              </ul>
            </div>
          ))}

          {visibleSuggestionGroups.map((group) => (
            <div key={group.heading} className="mt-4">
              <h4 className="text-sm font-semibold text-gray-800">
                {group.heading} ({group.items.length})
              </h4>
              <ul className="mt-2 divide-y divide-gray-200 rounded border border-gray-200 bg-white">
                {group.items.map((item) => (
                  <SuggestionRow
                    key={item.id}
                    item={item}
                    groupHeading={group.heading}
                    onDismiss={dismissSuggestion}
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {findings && notesCount > 0 && (
        <div className="mt-5 border-t border-gray-100 pt-4">
          <h3 className="text-sm font-semibold text-gray-800">Additional notes</h3>
          <div className="mt-2 space-y-3">
            {noteSections.map((section) => (
              <div key={section.heading}>
                <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
                  {section.heading}
                </p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-xs leading-relaxed text-gray-700">
                  {section.items.map((note, index) => (
                    <li key={`${run?.id ?? "run"}-${section.heading}-${index}`}>{note}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
